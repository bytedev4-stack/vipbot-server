// Dasar bersama semua endpoint: konfigurasi, database, error, HTTP, validasi, rate limit.
// Kontrak API /main: README.md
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
		// satu UserAgent hanya untuk satu akun aktif
		uaExclusive: env.UA_SATU_AKUN !== "false",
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
// [status HTTP, pesan, kode singkat yang tampil di script sebagai "HOOK Detected [kode]"]
const ERRORS = {
	NOT_FOUND: [404, "Tidak ditemukan", "G5"],
	METHOD_NOT_ALLOWED: [405, "Metode tidak diizinkan", "G6"],
	CLIENT_REJECTED: [403, "Client tidak dikenali", "G1"],
	INVALID_REQUEST: [400, "Permintaan tidak valid", "G2"],
	UNSUPPORTED_MEDIA_TYPE: [415, "Content-Type harus application/json", "G3"],
	PAYLOAD_TOO_LARGE: [413, "Ukuran permintaan terlalu besar", "G4"],
	RATE_LIMITED: [429, "Terlalu banyak permintaan, coba lagi nanti", "R1"],
	MAINTENANCE: [503, "Server sedang dalam perbaikan", "M1"],
	CHALLENGE_INVALID: [401, "Challenge tidak valid", "C1"],
	CHALLENGE_USED: [401, "Challenge sudah digunakan", "C2"],
	CHALLENGE_EXPIRED: [401, "Challenge kedaluwarsa", "C3"],
	INVALID_CREDENTIALS: [401, "Token tidak valid", "A1"],
	ACCOUNT_SUSPENDED: [403, "Akun ditangguhkan", "A2"],
	ACCOUNT_BANNED: [403, "Akun diblokir", "A3"],
	LICENSE_EXPIRED: [403, "Lisensi sudah kedaluwarsa", "A4"],
	DEVICE_LIMIT_REACHED: [403, "Slot Device telah Full", "D1"],
	USER_AGENT_REQUIRED: [400, "User-Agent tidak dikirim", "D4"],
	DEVICE_REVOKED: [403, "Akses perangkat ini telah dicabut", "D2"],
	DEVICE_UNKNOWN: [401, "Perangkat tidak terdaftar", "D3"],
	DEVICE_NOT_FOUND: [404, "Perangkat tidak ditemukan", "D5"],
	TOKEN_INVALID: [401, "Token tidak valid", "A1"],
	TOKEN_EXPIRED: [401, "Token kedaluwarsa", "S1"],
	SESSION_REVOKED: [401, "Session sudah dibatalkan, silakan login ulang", "S2"],
	REFRESH_REUSED: [401, "Refresh token pernah dipakai, session dibatalkan", "S3"],
	MAIN_BAD_REQUEST: [400, "Data permintaan tidak lengkap atau tidak valid", "P1"],
	MAIN_USER_MISMATCH: [403, "Data pengguna tidak cocok", "P2"],
	MAIN_PACKAGE_REJECTED: [403, "Package tidak diizinkan", "P3"],
	MAIN_TIMESTAMP_INVALID: [401, "Jam perangkat tidak sesuai, aktifkan waktu otomatis lalu coba lagi", "P4"],
	MAIN_SIGNATURE_INVALID: [401, "Signature tidak valid", "P5"],
	MAIN_REPLAY: [401, "Permintaan sudah pernah digunakan", "P6"],
	VERSION_OUTDATED: [403, "Versi script tidak diizinkan, silakan update", "P7"],
	MAIN_REQUIRED: [403, "Verifikasi /main diperlukan", "P8"],
	INTERNAL_ERROR: [500, "Terjadi kesalahan pada server", "E1"],
};

export const errorRef = (code) => ERRORS[code]?.[2];

export class ApiError extends Error {
	constructor(code, extra) {
		super(code);
		this.code = ERRORS[code] ? code : "INTERNAL_ERROR";
		[this.status, this.publicMessage, this.ref] = ERRORS[this.code];
		this.retryAfter = extra?.retryAfter;
		this.forged = extra?.forged === true;
		this.accountId = extra?.accountId;
		this.deviceId = extra?.deviceId;
		this.note = extra?.note; // rincian untuk admin, tidak pernah dikirim ke client
		this.alert = extra?.alert; // jenis notifikasi bila berbeda dari code
		this.data = extra?.data; // data tambahan yang boleh dilihat client
		if (extra?.message) this.publicMessage = extra.message;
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

// Dipotong agar muat di indeks database
export const getUserAgent = (req) => getHeader(req.headers, "user-agent").slice(0, 512);

export function getLocation(req) {
	let city = getHeader(req.headers, "x-vercel-ip-city");
	try {
		city = decodeURIComponent(city);
	} catch {}
	return [city, getHeader(req.headers, "x-vercel-ip-country-region"), getHeader(req.headers, "x-vercel-ip-country")]
		.filter(Boolean).join(", ");
}

/** Keterangan yang disimpan di riwayat (audit_log.detail). */
export const requestInfo = (req) => ({ ua: getUserAgent(req), lokasi: getLocation(req) });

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
	const oneOf = (v, list) => {
		if (!list.includes(v)) throw new ApiError("INVALID_REQUEST");
		return v;
	};

	return { token, uuid, nonce, oneOf };
})();
export const v = validators;

// =========================================================
// Hash, rate limit, audit
// =========================================================
export const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

/** Counter atomik di Postgres (persisten antar instance serverless). */
export async function limit(scope, id, max, windowSec, blockSec = 0) {
	const r = await rpc("check_rate_limit", {
		p_key: `${scope}:${sha256(String(id))}`, p_window_sec: windowSec, p_max_req: max, p_block_sec: blockSec,
	});
	if (!r?.allowed) throw new ApiError("RATE_LIMITED", { retryAfter: r?.retry_after || windowSec });
}

export const audit = (event, { account = null, device = null, ip = null, detail = {} } = {}) =>
	rpc("app_audit", { p_event: event, p_account: account, p_device: device, p_ip: ip, p_detail: detail });
