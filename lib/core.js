// Dasar bersama semua endpoint: konfigurasi, database, error, HTTP, validasi, rate limit.
// Kontrak API: docs/API.md
import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";

// =========================================================
// Konfigurasi
// =========================================================
// Seluruh konfigurasi dibaca dari environment saat dipakai (bukan saat import).

function int(name, fallback) {
	const v = Number.parseInt(process.env[name] ?? "", 10);
	return Number.isFinite(v) && v > 0 ? v : fallback;
}

export function getConfig() {
	const env = process.env;
	return {
		// nilai header Sign-Client yang diterima; harus sama dengan SIGN_CLIENT di Login.lua
		clientSigns: (env.CLIENT_SIGN || "VipNotzClient/2.0").split(",").map((s) => s.trim()).filter(Boolean),
		clientSignRequired: env.CLIENT_SIGN_REQUIRED !== "false",
		maintenance: env.MAINTENANCE_MODE === "true",
		challengeTtl: int("CHALLENGE_TTL_SEC", 90),
		accessTtl: int("ACCESS_TOKEN_TTL_SEC", 600),
		refreshTtl: int("REFRESH_TOKEN_TTL_SEC", 7 * 86400),
		dgmTtl: int("DGM_TTL_SEC", 30 * 86400),
		dgmRenewBefore: int("DGM_RENEW_BEFORE_SEC", 7 * 86400),
		maxBodyBytes: 8192,
	};
}

export function requireEnv(name, minLength = 1) {
	const v = process.env[name];
	if (!v || v.length < minLength) throw new Error(`Missing or weak environment variable ${name}`);
	return v;
}

// =========================================================
// Database
// =========================================================
let client;

export function getSupabase() {
	if (!client) {
		// Service-role hanya boleh ada di backend.
		client = createClient(requireEnv("VIPBOT_SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
			auth: { persistSession: false, autoRefreshToken: false },
		});
	}
	return client;
}

/** Memanggil fungsi SQL. Melempar error bila database gagal (fail closed). */
export async function rpc(name, args) {
	const { data, error } = await getSupabase().rpc(name, args);
	if (error) throw new Error(`rpc ${name} failed: ${error.code || ""} ${error.message}`);
	return data;
}

// =========================================================
// Kode kesalahan
// =========================================================
const ERRORS = {
	NOT_FOUND: [404, "Tidak ditemukan"],
	METHOD_NOT_ALLOWED: [405, "Metode tidak diizinkan"],
	CLIENT_REJECTED: [403, "Client tidak dikenali"],
	INVALID_REQUEST: [400, "Permintaan tidak valid"],
	UNSUPPORTED_MEDIA_TYPE: [415, "Content-Type harus application/json"],
	PAYLOAD_TOO_LARGE: [413, "Ukuran permintaan terlalu besar"],
	RATE_LIMITED: [429, "Terlalu banyak permintaan, coba lagi nanti"],
	MAINTENANCE: [503, "Server sedang dalam perbaikan"],
	CHALLENGE_INVALID: [401, "Challenge tidak valid"],
	CHALLENGE_USED: [401, "Challenge sudah digunakan"],
	CHALLENGE_EXPIRED: [401, "Challenge kedaluwarsa"],
	INVALID_CREDENTIALS: [401, "Token tidak valid"],
	ACCOUNT_SUSPENDED: [403, "Akun ditangguhkan"],
	ACCOUNT_BANNED: [403, "Akun diblokir"],
	LICENSE_EXPIRED: [403, "Lisensi sudah kedaluwarsa"],
	DEVICE_LIMIT_REACHED: [403, "Batas maksimal perangkat telah tercapai"],
	DEVICE_REVOKED: [403, "Akses perangkat ini telah dicabut"],
	DEVICE_UNKNOWN: [401, "Perangkat tidak terdaftar"],
	DEVICE_NOT_FOUND: [404, "Perangkat tidak ditemukan"],
	DGM_INVALID: [401, "File identitas perangkat tidak valid"],
	DGM_EXPIRED: [401, "File identitas perangkat kedaluwarsa"],
	DGM_KEY_REVOKED: [401, "Kunci penanda file perangkat sudah dicabut"],
	DGM_ACCOUNT_MISMATCH: [401, "File perangkat bukan milik akun ini"],
	TOKEN_INVALID: [401, "Token tidak valid"],
	TOKEN_EXPIRED: [401, "Token kedaluwarsa"],
	SESSION_REVOKED: [401, "Session sudah dibatalkan, silakan login ulang"],
	REFRESH_REUSED: [401, "Refresh token pernah dipakai, session dibatalkan"],
	INTERNAL_ERROR: [500, "Terjadi kesalahan pada server"],
};

export class ApiError extends Error {
	constructor(code, extra) {
		super(code);
		this.code = ERRORS[code] ? code : "INTERNAL_ERROR";
		[this.status, this.publicMessage] = ERRORS[this.code];
		this.retryAfter = extra?.retryAfter;
		this.forged = extra?.forged === true;
	}
}

// Kode hasil fungsi SQL -> kode API
const DB_RESULTS = {
	account_suspended: "ACCOUNT_SUSPENDED",
	account_banned: "ACCOUNT_BANNED",
	account_expired: "LICENSE_EXPIRED",
	no_account: "INVALID_CREDENTIALS",
	limit_reached: "DEVICE_LIMIT_REACHED",
	device_revoked: "DEVICE_REVOKED",
	device_unknown: "DEVICE_UNKNOWN",
	not_found: "DEVICE_NOT_FOUND",
};

export function assertDbOk(res, extra = {}) {
	if (res?.result === "ok") return res;
	throw new ApiError(extra[res?.result] || DB_RESULTS[res?.result] || "INTERNAL_ERROR");
}

// =========================================================
// HTTP
// =========================================================
export function getHeader(headers, name) {
	const val = headers?.[name];
	return typeof val === "string" ? val.trim() : "";
}

export function getClientIp(req) {
	// Di Vercel kedua header ini diisi oleh platform, bukan oleh client.
	const ip = getHeader(req.headers, "x-real-ip") || getHeader(req.headers, "x-forwarded-for").split(",")[0].trim();
	return (ip || req.socket?.remoteAddress || "unknown").slice(0, 64);
}

// =========================================================
// Validasi input
// =========================================================
const validators = (() => {
	function match(value, regex) {
		if (typeof value !== "string" || !regex.test(value)) throw new ApiError("INVALID_REQUEST");
		return value;
	}

	// Token adalah kredensial tunggal. Dibatasi karakter cetak ASCII tanpa spasi.
	const token = (v) => match(v, /^[!-~]{4,128}$/);
	const uuid = (v) => match(v, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
	const nonce = (v) => match(v, /^[A-Za-z0-9_-]{43}$/);
	const installKey = (v) => match(v, /^[A-Za-z0-9_-]{32,64}$/);
	const oneOf = (v, list) => {
		if (!list.includes(v)) throw new ApiError("INVALID_REQUEST");
		return v;
	};
	const label = (v) => (typeof v === "string" ? v.replace(/[^\w .()-]/g, "").slice(0, 40) || null : null);

	return { token, uuid, nonce, installKey, oneOf, label };
})();
export const v = validators;

// =========================================================
// Hash, rate limit, audit
// =========================================================
export const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

/** Counter atomik di Postgres (persisten antar instance serverless). */
export async function limit(scope, id, max, windowSec) {
	const r = await rpc("app_rate_limit", { p_key: `${scope}:${sha256(String(id))}`, p_window_sec: windowSec, p_max: max });
	if (!r?.allowed) throw new ApiError("RATE_LIMITED", { retryAfter: r?.retry_after || windowSec });
}

export const audit = (event, { account = null, device = null, ip = null, detail = {} } = {}) =>
	rpc("app_audit", { p_event: event, p_account: account, p_device: device, p_ip: ip, p_detail: detail });
