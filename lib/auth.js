// Autentikasi login: token, challenge, UserAgent/slot, session.
import crypto from "node:crypto";
import { ApiError, assertDbOk, audit, getConfig, getHeader, getUserAgent, limit, requestInfo, requireEnv, rpc, sha256, v } from "./core.js";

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
// Challenge
// =========================================================
export const loginChallenge = async ({ body, cfg }) => {
	const token = v.token(body.token);
	const value = randomString(32);
	const row = await rpc("app_create_challenge", {
		p_nonce_hash: sha256(value), p_purpose: "login", p_username: sha256(token), p_ttl_sec: cfg.challengeTtl,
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
export async function authenticate({ req, token, challengeId, nonceValue, ip }) {
	if (!getUserAgent(req)) throw new ApiError("USER_AGENT_REQUIRED");
	const tokenHash = sha256(token);
	// batas per IP+token mencegah tebakan cepat; batas per token jauh lebih longgar
	await limit("login-ip-token", `${ip}|${tokenHash}`, 15, 300, 900); // termasuk yang berhasil; lewat batas diblokir 15 menit
	await limit("login-token", tokenHash, 100, 3600);

	const state = await rpc("app_consume_challenge", {
		p_id: challengeId, p_nonce_hash: sha256(nonceValue), p_purpose: "login", p_username: tokenHash,
	});
	if (state !== "ok") {
		throw new ApiError({ used: "CHALLENGE_USED", expired: "CHALLENGE_EXPIRED" }[state] || "CHALLENGE_INVALID");
	}

	const account = await rpc("app_get_account", { p_token: token });
	if (!account) {
		await audit("login_failed", { ip, detail: requestInfo(req) });
		throw new ApiError("TOKEN_INVALID");
	}
	if (account.status !== "active") {
		const reason = { banned: "Token diblokir", suspended: "Token ditangguhkan", expired: "Token kedaluwarsa" }[account.status];
		await audit("login_rejected", { account: account.id, ip, detail: { ...requestInfo(req), reason } });
		assertDbOk({ result: `account_${account.status}` });
	}
	return account;
}

// =========================================================
// Perangkat: UserAgent dicek dulu, baru account-id (atomik di app_bind_device)
// =========================================================
export async function bindDevice({ req, ip, account, label = null }) {
	const r = await rpc("app_bind_device", {
		p_account: account.id, p_user_agent: getUserAgent(req), p_label: label,
		p_exclusive: getConfig().uaExclusive,
	});
	if (r?.result === "ok") return r;

	const reason = {
		limit_reached: `Slot penuh (${r?.used}/${r?.limit})`,
		ua_other_account: `UserAgent sudah terikat di Account ID ${r?.other_account}`,
		device_revoked: "Perangkat diblokir admin",
	}[r?.result];
	if (reason) {
		await audit("login_rejected", { account: account.id, device: r.device_id, ip, detail: { ...requestInfo(req), reason } });
	}
	const code = { limit_reached: "DEVICE_LIMIT_REACHED", ua_other_account: "DEVICE_LIMIT_REACHED" }[r?.result];
	if (code) throw new ApiError(code, { note: reason });
	assertDbOk(r);
}

/** Autentikasi Bearer: tanda tangan token, lalu session/akun/perangkat di database. */
export async function requireSession(req) {
	const m = /^Bearer (\S+)$/.exec(getHeader(req.headers, "authorization"));
	if (!m) throw new ApiError("TOKEN_INVALID");
	const res = await rpc("app_check_session", { p_access_hash: verifyToken(m[1], "at"), p_user_agent: getUserAgent(req) });
	return assertDbOk(res, { invalid: "TOKEN_INVALID", expired: "TOKEN_EXPIRED", revoked: "SESSION_REVOKED", ua_mismatch: "DEVICE_UNKNOWN" });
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
