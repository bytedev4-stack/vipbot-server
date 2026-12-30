// Penjaga /main: penolakan browser, signature client, tiket /main, dan tanda tangan jawaban.
import crypto from "node:crypto";
import { ApiError, getHeader, requireEnv } from "./core.js";
import { ADMIN_TELEGRAM_USERNAME, ALLOWED_VERSIONS } from "./settings.js";

// Header yang hanya dikirim browser. Ini saringan awal; pengaman utamanya sesi + signature.
const BROWSER_HEADERS = [
	"sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest", "sec-fetch-user",
	"sec-ch-ua", "origin", "referer", "upgrade-insecure-requests",
];

export const isBrowserRequest = (req) =>
	BROWSER_HEADERS.some((name) => req.headers[name] !== undefined) ||
	getHeader(req.headers, "accept").includes("application/xhtml+xml");

const hmac = (key, text) => crypto.createHmac("sha256", key).update(text, "utf8").digest();
const sameBytes = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

/**
 * Signature client: HMAC-SHA256 dengan token pengguna sebagai kunci (token tidak ikut dikirim ke /main).
 * Susunan teks harus sama persis di client.
 */
export function validClientSignature(token, { user, pkg, version, ts, nonce, sig }) {
	const text = ["GET", "/main", user, pkg, version, ts, nonce].join("\n");
	return sameBytes(hmac(token, text), Buffer.from(sig, "hex"));
}

export function adminContact() {
	const name = (ADMIN_TELEGRAM_USERNAME || process.env.TELEGRAM_ALERT_USERNAME || "").trim().replace(/^@/, "");
	return /^[A-Za-z0-9_]{4,32}$/.test(name) ? `https://t.me/${name}` : null;
}

export function outdatedError(version, extra) {
	const latest = ALLOWED_VERSIONS[0];
	const contact = adminContact();
	return new ApiError("VERSION_OUTDATED", {
		...extra,
		note: `Versi client ${version}, versi yang diizinkan: ${ALLOWED_VERSIONS.join(", ")}`,
		message: `Versi ${version} tidak diizinkan. Wajib update script ke versi ${latest}, atau hubungi Administrator lewat Telegram${contact ? `: ${contact}` : ""}`,
		data: { update_required: true, your_version: version, latest_version: latest, admin_contact: contact },
	});
}

// Tiket bukti lolos /main: terikat pada session dan versi, tanpa tabel tambahan.
const ticketMac = (sessionId, version) =>
	hmac(requireEnv("SESSION_TOKEN_SECRET", 32), `main-ticket\n${sessionId}\n${version}`).toString("base64url");

export const issueMainTicket = (sessionId, version) => `${version}~${ticketMac(sessionId, version)}`;

export function requireMainTicket(req, session) {
	const [version, tag, rest] = getHeader(req.headers, "x-main-ticket").split("~");
	const extra = { accountId: session.account.id, deviceId: session.device_id };
	if (!tag || rest !== undefined || !sameBytes(Buffer.from(tag), Buffer.from(ticketMac(session.session_id, version)))) {
		throw new ApiError("MAIN_REQUIRED", extra);
	}
	// versi yang dicabut dari ALLOWED_VERSIONS langsung ditolak walau tiketnya asli
	if (!ALLOWED_VERSIONS.includes(version)) throw outdatedError(version, extra);
}

/**
 * Menandatangani jawaban (RSA-SHA256) agar client dapat menolak jawaban palsu.
 * RSA dipilih karena verifikasinya cukup ringan untuk Lua murni di GameGuardian.
 */
export function signResponse(payload) {
	const key = crypto.createPrivateKey({
		key: Buffer.from(requireEnv("RESPONSE_SIGNING_KEY"), "base64"), format: "der", type: "pkcs8",
	});
	const signed = JSON.stringify(payload);
	return { signed, signature: crypto.sign("sha256", Buffer.from(signed, "utf8"), key).toString("hex") };
}
