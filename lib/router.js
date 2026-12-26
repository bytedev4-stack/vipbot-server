// Pintu tunggal server. Urutan pemeriksaan tiap permintaan:
// alamat terdaftar -> metode -> Sign-Client -> batas per IP -> maintenance -> body -> sesi -> handler.
// Alamat yang tidak ada di tabel ROUTES atau folder files/ selalu ditolak.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { ApiError, getClientIp, getConfig, getHeader, limit } from "./core.js";
import { requireSession } from "./auth.js";
import { securityAlert } from "./notify.js";
import { handleUpdate } from "./bot.js";

import loginChallenge from "../routes/login/challenge.js";
import loginVerify from "../routes/login/verify.js";
import loginRefresh from "../routes/login/refresh.js";
import loginLogout from "../routes/login/logout.js";
import registerChallenge from "../routes/register/challenge.js";
import registerDevice from "../routes/register/device.js";
import deviceMe from "../routes/device/me.js";
import deviceRevoke from "../routes/device/revoke.js";
import licenseValidate from "../routes/license/validate.js";
import securityReport from "../routes/security/report.js";

// auth: "client"  = hanya Sign-Client (handler memeriksa kredensialnya sendiri)
//       "session" = Sign-Client + Bearer; diperiksa di sini sebelum handler dipanggil
// limit: [nama, maksimal, detik] per IP
export const ROUTES = {
	"/login/challenge": { method: "POST", auth: "client", limit: ["challenge-ip", 30, 60], run: loginChallenge },
	"/register/challenge": { method: "POST", auth: "client", limit: ["challenge-ip", 30, 60], run: registerChallenge },
	"/register/device": { method: "POST", auth: "client", limit: ["register-ip", 10, 300], run: registerDevice },
	"/login/verify": { method: "POST", auth: "client", limit: ["login-ip", 20, 60], run: loginVerify },
	"/login/refresh": { method: "POST", auth: "client", limit: ["refresh-ip", 30, 60], run: loginRefresh },
	"/login/logout": { method: "POST", auth: "session", limit: ["session-ip", 60, 60], run: loginLogout },
	"/device/me": { method: "GET", auth: "session", limit: ["session-ip", 60, 60], run: deviceMe },
	"/device/revoke": { method: "POST", auth: "session", limit: ["session-ip", 60, 60], run: deviceRevoke },
	// longgar per IP: banyak pengguna seluler berbagi satu IP dan client memeriksa berkala
	"/license/validate": { method: "GET", auth: "session", limit: ["license-ip", 300, 60], run: licenseValidate },
	"/security/report": { method: "POST", auth: "session", limit: ["report-ip", 10, 600], run: securityReport },
};

// File statis: folder menentukan siapa yang boleh mengambil. Semua beralamat /nama-file.
const FILE_FOLDERS = [["publik", "public"], ["client", "client"], ["vip", "session"]];
const FILE_NAME = /^\/([A-Za-z0-9_][A-Za-z0-9_-]{0,60}\.(json|txt|png|jpg))$/;
const TYPES = { json: "application/json; charset=utf-8", txt: "text/plain; charset=utf-8", png: "image/png", jpg: "image/jpeg" };
const SENSITIVE = /\.env|\.git|\.\.|%2e|schema\.sql|login\.lua|main-login|\/(lib|routes|files)\/|\.pem|\.key/i;

async function findFile(path) {
	const m = FILE_NAME.exec(path);
	if (!m || m[1] === "README.txt") return null;
	for (const [folder, auth] of FILE_FOLDERS) {
		try {
			const data = await fs.readFile(new URL(`../files/${folder}/${m[1]}`, import.meta.url));
			return { auth, data, type: TYPES[m[2]] };
		} catch (err) {
			if (err.code !== "ENOENT") throw err;
		}
	}
	return null;
}

function pathOf(req) {
	const url = new URL(req.url, "http://server");
	// rewrite Vercel bisa menyerahkan alamat asli lewat __path
	const path = url.pathname === "/api/router" ? `/${url.searchParams.getAll("__path").at(-1) ?? ""}` : url.pathname;
	return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function readBody(req, maxBytes) {
	if (!getHeader(req.headers, "content-type").toLowerCase().startsWith("application/json")) {
		throw new ApiError("UNSUPPORTED_MEDIA_TYPE");
	}
	if (Number(getHeader(req.headers, "content-length") || 0) > maxBytes) throw new ApiError("PAYLOAD_TOO_LARGE");
	let body;
	try {
		body = req.body; // getter Vercel melempar bila JSON rusak
	} catch {
		throw new ApiError("INVALID_REQUEST");
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError("INVALID_REQUEST");
	if (Buffer.byteLength(JSON.stringify(body)) > maxBytes) throw new ApiError("PAYLOAD_TOO_LARGE");
	return body;
}

const digest = (s) => crypto.createHash("sha256").update(s).digest();

async function telegramWebhook(req, res) {
	if (req.method !== "POST") throw new ApiError("METHOD_NOT_ALLOWED");
	// tanpa secret yang dikonfigurasi, semua permintaan ditolak
	const secret = process.env.TELEGRAM_WEBHOOK_SECRET || "";
	const given = getHeader(req.headers, "x-telegram-bot-api-secret-token");
	if (secret.length < 16 || !crypto.timingSafeEqual(digest(given), digest(secret))) {
		await securityAlert("WEBHOOK_FORGED", { req });
		return res.status(401).json({ ok: false });
	}
	try {
		await handleUpdate(readBody(req, 256_000), req);
	} catch (err) {
		console.error("telegram:", err?.message);
	}
	// selalu 200 agar Telegram tidak mengirim ulang perintah yang sama terus-menerus
	return res.status(200).json({ ok: true });
}

export default async function router(req, res) {
	res.setHeader("X-Content-Type-Options", "nosniff");
	res.setHeader("X-Frame-Options", "DENY");
	res.setHeader("Cache-Control", "no-store, max-age=0");
	let body = {};
	try {
		const path = pathOf(req);
		if (path === "/telegram") return await telegramWebhook(req, res);

		const route = Object.hasOwn(ROUTES, path) ? ROUTES[path] : null;
		const file = route ? null : await findFile(path);
		if (!route && !file) {
			if (SENSITIVE.test(path) || SENSITIVE.test(req.url)) await securityAlert("SENSITIVE_PROBE", { req });
			throw new ApiError("NOT_FOUND");
		}
		const method = route ? route.method : "GET";
		if (req.method !== method) {
			res.setHeader("Allow", method);
			throw new ApiError("METHOD_NOT_ALLOWED");
		}
		const auth = route ? route.auth : file.auth;
		const cfg = getConfig();
		const ip = getClientIp(req);
		if (auth !== "public") {
			if (cfg.clientSignRequired && !cfg.clientSigns.includes(getHeader(req.headers, "sign-client"))) {
				throw new ApiError("CLIENT_REJECTED");
			}
			if (route) await limit(route.limit[0], ip, route.limit[1], route.limit[2]);
			if (cfg.maintenance) throw new ApiError("MAINTENANCE");
		}
		if (method === "POST") body = readBody(req, cfg.maxBodyBytes);
		const session = auth === "session" ? await requireSession(req) : null;

		if (file) {
			if (auth === "public") res.setHeader("Cache-Control", "public, max-age=60");
			res.setHeader("Content-Type", file.type);
			res.statusCode = 200;
			return res.end(file.data);
		}
		const out = await route.run({ req, body, ip, cfg, session });
		return res.status(200).json({ success: true, code: out.code, message: out.message, data: out.data ?? {} });
	} catch (err) {
		const e = err instanceof ApiError ? err : new ApiError("INTERNAL_ERROR");
		// Hanya pesan error internal yang dicatat; body permintaan tidak pernah dicatat.
		if (!(err instanceof ApiError)) console.error("internal:", err?.message);
		if (e.retryAfter) res.setHeader("Retry-After", String(e.retryAfter));
		await securityAlert(e.forged ? "FORGED_TOKEN" : e.code, {
			req,
			token: typeof body.token === "string" ? body.token : undefined,
			note: e.code === "INTERNAL_ERROR" ? err?.message : undefined,
		});
		return res.status(e.status).json({ success: false, code: e.code, message: e.publicMessage });
	}
}
