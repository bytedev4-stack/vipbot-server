// Notifikasi ke Telegram: login, /main, perangkat, dan peringatan keamanan.
// Tujuan: VIPBOT_TELEGRAM_GROUP; bila kosong, ke tiap ID di TELEGRAM_ADMIN_IDS.
// Notifikasi tidak pernah boleh menggagalkan permintaan pengguna.
import { errorRef, getClientIp, getHeader, getLocation, getSupabase, getUserAgent, limit } from "./core.js";
import { api, box, code, cut, date, deviceName, field, head, html, remaining, status, who } from "./telegram.js";

const list = (s) => (s || "").split(",").map((x) => x.trim()).filter(Boolean);
const MAX_MESSAGE = 3800; // margin aman dari batas Telegram 4096

/** Gabungkan bagian tanpa memotong tag HTML. Bagian dibuat kecil oleh accountBlock(). */
function pack(sections) {
	const out = [];
	let current = "";
	for (const part of sections.filter(Boolean)) {
		if (part.length > MAX_MESSAGE) {
			// Jangan kirim HTML yang terpotong. Tandai bagian abnormal agar mudah ditelusuri.
			if (current) out.push(current);
			out.push(box("⚠️ BAGIAN NOTIFIKASI TERLALU BESAR", [html(cut(part.replace(/<[^>]*>/g, " "), 1200))]));
			current = "";
			continue;
		}
		if (current && current.length + part.length + 2 > MAX_MESSAGE) {
			out.push(current);
			current = "";
		}
		current = current ? `${current}\n\n${part}` : part;
	}
	if (current) out.push(current);
	return out;
}

async function deliver(sections) {
	if (!process.env.VIPBOT_TELEGRAM_TOKEN) return;
	const group = process.env.VIPBOT_TELEGRAM_GROUP;
	const targets = group ? [group] : list(process.env.TELEGRAM_ADMIN_IDS);
	const rawMessages = pack(sections);
	const messages = rawMessages.map((message, index) =>
		`<b>VIPBOT • DETAIL ${index + 1}/${rawMessages.length}</b>\n━━━━━━━━━━━━━━━━\n${message}`);
	const failures = [];
	await Promise.all(targets.map(async (chat_id) => {
		for (const [index, text] of messages.entries()) {
			try {
				const result = await api("sendMessage", {
					chat_id, text, parse_mode: "HTML",
					link_preview_options: { is_disabled: true },
				});
				if (!result?.ok) failures.push({ chat_id, index: index + 1, error: result?.description || "unknown Telegram error" });
			} catch (err) {
				failures.push({ chat_id, index: index + 1, error: err?.message || "send failed" });
			}
			// Jeda kecil mengurangi risiko flood saat satu event memiliki banyak perangkat.
			if (index + 1 < messages.length) await new Promise((done) => setTimeout(done, 120));
		}
	}));
	if (failures.length) console.error("telegram delivery failures:", JSON.stringify(failures));
}

/** Alamat yang mudah dibaca; signature dan nonce disamarkan. */
function address(req) {
	try {
		const url = new URL(req.url, "http://server");
		const rewritten = url.searchParams.get("__path");
		if (url.pathname === "/api/router" && rewritten !== null) {
			url.pathname = `/${rewritten}`;
			url.searchParams.delete("__path");
		}
		for (const key of ["sig", "nonce"]) if (url.searchParams.has(key)) url.searchParams.set(key, "***");
		return `${req.method} ${url.pathname}${url.search}`;
	} catch {
		return `${req.method} ${req.url}`;
	}
}

const network = (req) => box("🌐 JARINGAN", [
	field("📍", "IP", code(getClientIp(req))),
	field("🗺", "Lokasi", html(getLocation(req) || "tidak diketahui")),
	field("🧭", "User-Agent", code(cut(getUserAgent(req) || "(kosong)", 250))),
	field("🔏", "Sign-Client", code(cut(getHeader(req.headers, "sign-client") || "(kosong)", 60))),
]);

/** Data yang dikirim client ke /main (belum tentu benar, ditampilkan apa adanya). */
function clientData(req) {
	let query;
	try {
		query = new URL(req.url, "http://server").searchParams;
	} catch {
		query = new URLSearchParams();
	}
	const value = (s, n = 100) => (s ? code(cut(s, n)) : "<i>tidak dikirim</i>");
	const ts = query.get("ts");
	return box("📦 DATA DARI CLIENT", [
		field("👤", "x-user", value(getHeader(req.headers, "x-user"))),
		field("🎮", "x-package", value(getHeader(req.headers, "x-package"))),
		field("🔖", "Versi", value(query.get("v"), 20)),
		field("⏰", "Waktu client", /^\d{10}$/.test(ts ?? "") ? date(Number(ts) * 1000) : value(ts, 20)),
	]);
}

const isMain = (req) => /^\/main(?:[/?]|$)|[?&]__path=main(?:&|$)/.test(req.url);

const responseBox = ({ status: http, code: name, message }) => box("📤 RESPONSE KE CLIENT", [
	field("🔢", "Status", code(http)),
	field("🏷", "Kode", code(name)),
	field("💬", "Pesan", html(cut(message, 500))),
]);

/** Data akun, lalu slot perangkat (dua bagian). compact = ringkas, tanpa daftar perangkat. */
async function accountBlock({ accountId, token, deviceId, compact = false }) {
	const query = getSupabase().from("vip_users").select("*");
	const { data, error } = await (accountId ? query.eq("id", accountId) : query.eq("token", token));
	if (error) throw error;
	const u = data?.[0];
	if (!u) return [];
	const s = status(u);
	const devices = Array.isArray(u.device_list) ? u.device_list : [];
	const used = Number(u.device_enter ?? devices.filter((d) => d.status === "active").length);
	const slot = `${used}/${u.device_limit}${used >= u.device_limit ? " 🔴 FULL" : ""}`;
	const identity = [
		field("🙍", "Pemilik", who(u.telegram)),
		field("🆔", "Account ID", code(u.id)),
		field("🔎", "Referensi token", code(`${String(u.token || "").slice(0, 8)}••••`)),
		field(s.icon, "Status", s.text),
		field("📅", "Expired", date(u.expired)),
		field("⏳", "Sisa", remaining(u)),
		field("📱", "Slot device", slot),
	];
	if (compact) {
		const current = devices.find((d) => d.id === deviceId);
		return [box("👤 AKUN", [...identity, current && field("📲", "Perangkat", html(cut(current.label || deviceName(current.user_agent), 100)))])];
	}

	const sections = [box("👤 AKUN", [
		...identity,
		field("🖥", "Server", code(cut(u.access_server ?? "-", 100))),
		field("⭐", "Fitur khusus", u.access_level ? "ON" : "OFF"),
		field("🛠", "Dibuat", `${date(u.created_at)} oleh ${html(cut(u.created_by ?? "-", 80))}`),
	])];
	// Kirim seluruh perangkat, bukan hanya lima perangkat pertama. Satu perangkat per blok
	// menjaga pesan tetap pendek dan mencegah data terpotong oleh batas Telegram.
	const sorted = [...devices].sort((a, b) =>
		Number(b.id === deviceId) - Number(a.id === deviceId) ||
		(Date.parse(b.last_seen_at) || 0) - (Date.parse(a.last_seen_at) || 0));
	if (!sorted.length) sections.push(box("📱 DAFTAR PERANGKAT", ["Belum ada perangkat."]));
	for (const [i, d] of sorted.entries()) {
		sections.push(box(`📱 PERANGKAT ${i + 1}/${sorted.length}`, [
			field("📌", "Status", d.status === "active" ? "🟢 Aktif" : "🚫 Diblokir"),
			field("📲", "Nama", html(cut(d.label || deviceName(d.user_agent), 100))),
			field("🧭", "UA", code(cut(d.user_agent || "-", 120))),
			field("🆔", "ID", code(cut(d.id || "-", 100))),
			field("📌", "Terdaftar", date(d.created_at)),
			field("🕘", "Terakhir aktif", date(d.last_seen_at)),
			d.id === deviceId ? "👈 <i>Perangkat yang sedang digunakan</i>" : null,
		]));
	}
	return sections;
}

async function safely(fn) {
	try {
		await fn();
	} catch (err) {
		console.error("notify:", err?.message);
	}
}

const title = (icon, text) => head(icon, text, `🕒 ${date(Date.now())}`);

export const notifyLogin = ({ req, accountId, token, deviceId, session }) => safely(async () => {
	await deliver([
		title("✅", "LOGIN BERHASIL"),
		...await accountBlock({ accountId, token, deviceId }),
		box("🔐 SESI", [
			field("🎫", "Session ID", code(session.session_id)),
			field("🕒", "Dibuat", date(session.created_at)),
			field("⏱", "Access sampai", date(session.access_expires_at)),
			field("🔁", "Refresh sampai", date(session.refresh_expires_at)),
		]),
		network(req),
	]);
});

export const notifyNewDevice = ({ req, accountId, deviceId }) => safely(async () => {
	await deliver([title("🆕", "PERANGKAT BARU TERDAFTAR"), ...await accountBlock({ accountId, deviceId }), network(req)]);
});

export const notifyDeviceChange = ({ req, accountId, deviceId, action }) => safely(async () => {
	await deliver([
		action === "revoke" ? title("🚫", "PENGGUNA MENCABUT PERANGKAT") : title("🔓", "PENGGUNA MENGIZINKAN PERANGKAT"),
		box("🎯 PERANGKAT TUJUAN", [field("🆔", "ID", code(deviceId))]),
		...await accountBlock({ accountId, deviceId }),
		network(req),
	]);
});

export const notifyMain = ({ req, accountId, deviceId, response }) => safely(async () => {
	await deliver([
		title("✅", "AKSES /main DITERIMA"),
		...await accountBlock({ accountId, deviceId, compact: true }),
		clientData(req),
		responseBox({ status: 200, code: "MAIN_OK", message: response }),
		network(req),
	]);
});

// [darurat (tag admin), judul]
const ALERTS = {
	CLIENT_TAMPER: [true, "Script dimanipulasi di perangkat pengguna"],
	REFRESH_REUSED: [true, "Refresh token dipakai ulang (kemungkinan dicuri)"],
	FORGED_TOKEN: [true, "Token sesi palsu"],
	CHALLENGE_USED: [true, "Permintaan lama diputar ulang (replay)"],
	RATE_LIMITED: [true, "Permintaan beruntun (kemungkinan brute force)"],
	TOKEN_GUESSING: [true, "Menebak-nebak token berulang kali"],
	WEBHOOK_FORGED: [true, "Ada yang memalsukan webhook bot"],
	BOT_INTRUDER: [true, "Bukan admin mencoba perintah admin"],
	SENSITIVE_PROBE: [true, "Mencari file rahasia server"],
	INTERNAL_ERROR: [true, "Server error"],
	DEVICE_UNKNOWN: [true, "Sesi dipakai dari perangkat berbeda"],
	MAIN_SIGNATURE_INVALID: [true, "Signature /main salah atau dipalsukan"],
	MAIN_REPLAY: [true, "Permintaan /main diputar ulang (replay)"],
	MAIN_USER_MISMATCH: [true, "x-user tidak cocok dengan pemilik sesi"],
	TOKEN_INVALID: [false, "Token salah"],
	CLIENT_REJECTED: [false, "Akses tanpa Sign-Client yang benar"],
	CHALLENGE_INVALID: [false, "Challenge tidak cocok"],
	SESSION_REVOKED: [false, "Sesi yang sudah dibatalkan dipakai lagi"],
	DEVICE_REVOKED: [false, "Perangkat yang diblokir mencoba masuk"],
	DEVICE_LIMIT_REACHED: [false, "Slot Device telah Full"],
	ACCOUNT_BANNED: [false, "Token diblokir mencoba masuk"],
	ACCOUNT_SUSPENDED: [false, "Token ditangguhkan mencoba masuk"],
	LICENSE_EXPIRED: [false, "Token kedaluwarsa mencoba masuk"],
	MAIN_BROWSER: [false, "/main dibuka lewat browser"],
	MAIN_BAD_REQUEST: [false, "Data /main tidak lengkap atau tidak valid"],
	MAIN_PACKAGE_REJECTED: [false, "Package tidak diizinkan"],
	MAIN_TIMESTAMP_INVALID: [false, "Jam client tidak sesuai"],
	MAIN_REQUIRED: [false, "Mengambil data VIP tanpa lolos /main"],
	VERSION_OUTDATED: [false, "Versi script tidak diizinkan"],
	MAIN_REJECTED: [false, "Permintaan /main ditolak"],
};

/** Jenis yang sama dari sumber yang sama sekali per 10 menit. Kuota total darurat dan peringatan terpisah,
 *  agar banjir peringatan ringan tidak membungkam alarm darurat. */
async function mayAlert(kind, source) {
	try {
		await limit("alert", `${kind}|${source}`, 1, 600);
		await limit("alert-all", ALERTS[kind][0] ? "darurat" : "peringatan", 30, 600);
		return true;
	} catch (err) {
		// database mati: server error tetap dikabarkan
		return err?.code !== "RATE_LIMITED" && kind === "INTERNAL_ERROR";
	}
}

export const securityAlert = (kind, { req, token, accountId, deviceId, note, source, response, fallback } = {}) => safely(async () => {
	if (!Object.hasOwn(ALERTS, kind)) {
		if (!fallback) return;
		kind = fallback;
	}
	// tebakan token berulang dari satu IP dinaikkan menjadi darurat
	if (kind === "TOKEN_INVALID" && req) {
		try {
			await limit("bad-token", getClientIp(req), 4, 600);
		} catch (err) {
			if (err?.code === "RATE_LIMITED") kind = "TOKEN_GUESSING";
		}
	}
	const from = req ? `${getClientIp(req)}|${accountId ?? ""}` : source || accountId || "-";
	if (!(await mayAlert(kind, from))) return;

	const [urgent, subject] = ALERTS[kind];
	const tag = process.env.TELEGRAM_ALERT_USERNAME?.trim().replace(/^@?/, "@");
	const ref = errorRef(kind) ?? errorRef(response?.code);
	const sections = [
		head(urgent ? "🚨" : "⚠️", urgent ? "DARURAT" : "PERINGATAN", `<b>${html(subject)}</b>`, `🕒 ${date(Date.now())}`,
			urgent && tag && tag !== "@" && `👮 ${html(tag)}`),
		box("📋 KEJADIAN", [
			field("🏷", "Jenis", code(kind)),
			ref && field("💬", "Di script", code(`HOOK Detected [${ref}]`)),
			note && field("📝", "Rincian", html(cut(String(note), 300))),
			req && field("🔗", "Alamat", code(cut(address(req), 200))),
		]),
		response && responseBox(response),
		req && isMain(req) && clientData(req),
	];
	let account = [];
	if (accountId || token) account = await accountBlock({ accountId, token, deviceId }).catch(() => []);
	sections.push(...account);
	if (!account.length && token) sections.push(box("🔑 AKUN", ["Token diterima untuk pemeriksaan; nilainya disembunyikan demi keamanan."]));
	if (req) sections.push(network(req));
	await deliver(sections);
});
