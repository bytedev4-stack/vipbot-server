// Autentikasi bersama login dan register: token, file perangkat, challenge, session.
import crypto from "node:crypto";
import { ApiError, assertDbOk, audit, getConfig, getHeader, limit, requireEnv, rpc, sha256, v } from "./core.js";

// =========================================================
// Token
// =========================================================
export const randomString = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");

const mac = (s) => crypto.createHmac("sha256", requireEnv("SESSION_TOKEN_SECRET", 32)).update(s).digest("base64url");

/** Token acak 256-bit + HMAC. Database hanya menyimpan hash-nya. */
export function issueToken(prefix) {
	const head = `${prefix}_${randomString()}`;
	const token = `${head}.${mac(head)}`;
	return { token, hash: sha256(token) };
}

export function verifyToken(token, prefix) {
	const forged = () => new ApiError("TOKEN_INVALID", { forged: true });
	if (typeof token !== "string" || token.length > 128) throw forged();
	const [head, tag, rest] = token.split(".");
	if (rest !== undefined || !tag || !head.startsWith(`${prefix}_`)) throw forged();
	const a = Buffer.from(tag);
	const b = Buffer.from(mac(head));
	if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw forged();
	return sha256(token);
}

// =========================================================
// File identitas perangkat (.dgm)
// =========================================================

const DGM_FIELDS = [
	"account_reference", "device_reference", "expires_at", "format_version",
	"issued_at", "key_id", "random_identifier", "signature_algorithm",
];
const NUMBERS = new Set(["expires_at", "format_version", "issued_at"]);
const DGM_MAX_BYTES = 2048;

/** Serialisasi kanonis: awalan domain + JSON dengan urutan field tetap, tanpa spasi. */
export function canonicalize(payload) {
	return Buffer.from("DGM1\n" + JSON.stringify(Object.fromEntries(DGM_FIELDS.map((f) => [f, payload[f]]))), "utf8");
}

const privateKey = () =>
	crypto.createPrivateKey({ key: Buffer.from(requireEnv("DGM_PRIVATE_KEY"), "base64"), format: "der", type: "pkcs8" });

function publicKeyFor(keyId) {
	const revoked = (process.env.DGM_REVOKED_KEY_IDS || "").split(",").map((s) => s.trim());
	if (revoked.includes(keyId)) throw new ApiError("DGM_KEY_REVOKED");
	if (keyId === requireEnv("DGM_ACTIVE_KEY_ID")) return crypto.createPublicKey(privateKey());
	const old = JSON.parse(process.env.DGM_PUBLIC_KEYS || "{}");
	if (!Object.hasOwn(old, keyId)) throw new ApiError("DGM_INVALID");
	return crypto.createPublicKey({ key: Buffer.from(old[keyId], "base64"), format: "der", type: "spki" });
}

export function issueDgm({ accountId, deviceId }, now = Math.floor(Date.now() / 1000)) {
	const payload = {
		format_version: 1,
		key_id: requireEnv("DGM_ACTIVE_KEY_ID"),
		random_identifier: randomString(24),
		account_reference: accountId,
		device_reference: deviceId,
		issued_at: now,
		expires_at: now + getConfig().dgmTtl,
		signature_algorithm: "Ed25519",
	};
	const signature = crypto.sign(null, canonicalize(payload), privateKey()).toString("base64");
	return JSON.stringify({ ...payload, signature });
}

/** Memverifikasi struktur, tanda tangan, lalu masa berlaku. Otorisasi tetap diperiksa di database. */
export function verifyDgm(text, now = Math.floor(Date.now() / 1000)) {
	const bad = () => new ApiError("DGM_INVALID");
	if (typeof text !== "string" || text.length > DGM_MAX_BYTES) throw bad();
	let doc;
	try {
		doc = JSON.parse(text);
	} catch {
		throw bad();
	}
	if (!doc || typeof doc !== "object" || Object.keys(doc).length !== DGM_FIELDS.length + 1) throw bad();
	for (const f of DGM_FIELDS) {
		const ok = NUMBERS.has(f) ? Number.isSafeInteger(doc[f]) : typeof doc[f] === "string";
		if (!ok) throw bad();
	}
	if (doc.format_version !== 1 || doc.signature_algorithm !== "Ed25519" || typeof doc.signature !== "string") throw bad();
	const sig = Buffer.from(doc.signature, "base64");
	// base64 harus kanonis agar satu dokumen hanya punya satu bentuk tanda tangan
	if (sig.length !== 64 || sig.toString("base64") !== doc.signature) throw bad();
	if (!crypto.verify(null, canonicalize(doc), publicKeyFor(doc.key_id), sig)) throw bad();
	if (doc.expires_at <= now) throw new ApiError("DGM_EXPIRED");
	return doc;
}

// =========================================================
// Challenge
// =========================================================
/** Handler challenge untuk satu tujuan ("login" atau "register"). */
export const challengeHandler = (purpose) => async ({ body, cfg }) => {
	const token = v.token(body.token);
	const value = randomString(32);
	const row = await rpc("app_create_challenge", {
		p_nonce_hash: sha256(value), p_purpose: purpose, p_username: sha256(token), p_ttl_sec: cfg.challengeTtl,
	});
	return {
		code: "CHALLENGE_CREATED",
		message: "Challenge dibuat",
		data: { challenge_id: row.id, nonce: value, expires_at: row.expires_at, expires_in: cfg.challengeTtl },
	};
};

// =========================================================
// Autentikasi
// =========================================================
/** Konsumsi challenge sekali pakai (terikat token), cari akun lewat token, cek status. */
export async function authenticate({ token, challengeId, nonceValue, purpose, ip }) {
	const tokenHash = sha256(token);
	// batas per IP+token mencegah tebakan cepat; batas per token jauh lebih longgar
	await limit("login-ip-token", `${ip}|${tokenHash}`, 15, 300); // termasuk yang berhasil
	await limit("login-token", tokenHash, 100, 3600);

	const state = await rpc("app_consume_challenge", {
		p_id: challengeId, p_nonce_hash: sha256(nonceValue), p_purpose: purpose, p_username: tokenHash,
	});
	if (state !== "ok") {
		throw new ApiError({ used: "CHALLENGE_USED", expired: "CHALLENGE_EXPIRED" }[state] || "CHALLENGE_INVALID");
	}

	const account = await rpc("app_get_account", { p_token: token });
	if (!account) {
		await audit("login_failed", { ip });
		throw new ApiError("TOKEN_INVALID");
	}
	if (account.status !== "active") assertDbOk({ result: `account_${account.status}` });
	return account;
}

/** Autentikasi Bearer: tanda tangan token, lalu session/akun/perangkat di database. */
export async function requireSession(req) {
	const m = /^Bearer (\S+)$/.exec(getHeader(req.headers, "authorization"));
	if (!m) throw new ApiError("TOKEN_INVALID");
	const res = await rpc("app_check_session", { p_access_hash: verifyToken(m[1], "at") });
	return assertDbOk(res, { invalid: "TOKEN_INVALID", expired: "TOKEN_EXPIRED", revoked: "SESSION_REVOKED" });
}

// =========================================================
// Lisensi
// =========================================================
export function publicLicense(account) {
	return {
		status: account.status,
		expired_at: account.expired_at,
		access_level: account.access_level,
		device_limit: account.device_limit,
		devices_active: account.devices_active,
	};
}
