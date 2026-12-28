// Notifikasi ke Telegram: login, perangkat baru, dan peringatan keamanan.
// Tujuan: VIPBOT_TELEGRAM_GROUP; bila kosong, ke tiap ID di TELEGRAM_ADMIN_IDS.
// Notifikasi tidak pernah boleh menggagalkan permintaan pengguna.
import { errorRef, getClientIp, getHeader, getLocation, getSupabase, getUserAgent, limit } from "./core.js";
import { api, box, code, cut, date, deviceName, html, remaining, status, who } from "./telegram.js";

const list = (s) => (s || "").split(",").map((x) => x.trim()).filter(Boolean);
// disembunyikan sampai diketuk, tetap bisa disalin
const secret = (s) => `<tg-spoiler>${code(s)}</tg-spoiler>`;
const MAX_DEVICES = 5;

async function deliver(text) {
	if (!process.env.VIPBOT_TELEGRAM_TOKEN) return;
	const group = process.env.VIPBOT_TELEGRAM_GROUP;
	const targets = group ? [group] : list(process.env.TELEGRAM_ADMIN_IDS);
	await Promise.all(targets.map((chat_id) =>
		api("sendMessage", { chat_id, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } })));
}

const network = (req) => box("🌐 JARINGAN", [
	`📍 IP: ${code(getClientIp(req))}`,
	`🗺 Lokasi: ${html(getLocation(req) || "tidak diketahui")}`,
	`🧭 User-Agent: ${code(cut(getUserAgent(req) || "(kosong)", 250))}`,
	`🔏 Sign-Client: ${code(cut(getHeader(req.headers, "sign-client") || "(kosong)", 60))}`,
]);

/** Data akun, slot, dan perangkat. deviceId menandai perangkat yang sedang dipakai. */
async function accountBlock({ accountId, token, deviceId }) {
	const query = getSupabase().from("vip_users").select("*");
	const { data } = await (accountId ? query.eq("id", accountId) : query.eq("token", token));
	const u = data?.[0];
	if (!u) return "";
	const devices = [...u.device_list].sort((a, b) => Date.parse(b.last_seen_at) - Date.parse(a.last_seen_at));
	const s = status(u);
	const used = u.device_enter;
	// perangkat yang sedang dipakai selalu di urutan pertama
	const sorted = [...devices].sort((a, b) => (b.id === deviceId) - (a.id === deviceId));
	const items = sorted.slice(0, MAX_DEVICES).map((d, i) => [
		`${d.status === "active" ? "🟢" : "🚫"} <b>${i + 1}. ${html(d.label || deviceName(d.user_agent))}</b>${d.id === deviceId ? " 👈 <i>dipakai sekarang</i>" : ""}`,
		`🧭 ${code(cut(d.user_agent, 120))}`,
		`🆔 ${code(d.id)}`,
		`📌 Daftar: ${date(d.created_at)}`,
		`🕘 Terakhir: ${date(d.last_seen_at)}`,
	].join("\n"));
	if (devices.length > MAX_DEVICES) items.push(`➕ ${devices.length - MAX_DEVICES} perangkat lain (lihat di bot)`);

	return [
		box("👤 AKUN", [
			`🙍 Pemilik: ${who(u.telegram)}`,
			`🔑 Token: ${secret(u.token)}`,
			`🆔 Account ID: ${code(u.id)}`,
			`${s.icon} Status: <b>${s.text}</b>`,
			`📅 Expired: ${date(u.expired)}`,
			`⏳ Sisa: ${remaining(u)}`,
			`🖥 Server: ${code(u.access_server)}`,
			`⭐ Fitur khusus: ${u.access_level ? "ON" : "OFF"}`,
			`🛠 Dibuat: ${date(u.created_at)} oleh ${html(u.created_by)}`,
		]),
		box(`📱 SLOT DEVICE: ${used}/${u.device_limit}${used >= u.device_limit ? " 🔴 FULL" : ""}`,
			items.length ? [items.join("\n\n")] : ["Belum ada perangkat."]),
	].join("\n");
}

async function safely(fn) {
	try {
		await fn();
	} catch (err) {
		console.error("notify:", err?.message);
	}
}

export const notifyLogin = ({ req, accountId, token, deviceId, session }) => safely(async () => {
	await deliver([
		"✅ <b>LOGIN BERHASIL</b>",
		`🕒 ${date(Date.now())}`,
		"",
		await accountBlock({ accountId, token, deviceId }),
		box("🔐 SESI", [
			`🎫 Session ID: ${code(session.session_id)}`,
			`🕒 Dibuat: ${date(session.created_at)}`,
			`⏱ Access sampai: ${date(session.access_expires_at)}`,
			`🔁 Refresh sampai: ${date(session.refresh_expires_at)}`,
		]),
		network(req),
	].join("\n"));
});

export const notifyNewDevice = ({ req, accountId, deviceId }) => safely(async () => {
	await deliver(["🆕 <b>PERANGKAT BARU TERDAFTAR</b>", `🕒 ${date(Date.now())}`, "",
		await accountBlock({ accountId, deviceId }), network(req)].join("\n"));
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
	TOKEN_INVALID: [false, "Token salah"],
	CLIENT_REJECTED: [false, "Akses tanpa Sign-Client yang benar"],
	CHALLENGE_INVALID: [false, "Challenge tidak cocok"],
	DEVICE_REVOKED: [false, "Perangkat yang diblokir mencoba masuk"],
	DEVICE_LIMIT_REACHED: [false, "Slot Device telah Full"],
	ACCOUNT_BANNED: [false, "Token diblokir mencoba masuk"],
	ACCOUNT_SUSPENDED: [false, "Token ditangguhkan mencoba masuk"],
	LICENSE_EXPIRED: [false, "Token kedaluwarsa mencoba masuk"],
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

export const securityAlert = (kind, { req, token, accountId, deviceId, note, source } = {}) => safely(async () => {
	if (!Object.hasOwn(ALERTS, kind)) return;
	// tebakan token berulang dari satu IP dinaikkan menjadi darurat
	if (kind === "TOKEN_INVALID" && req) {
		try {
			await limit("bad-token", getClientIp(req), 4, 600);
		} catch (err) {
			if (err?.code === "RATE_LIMITED") kind = "TOKEN_GUESSING";
		}
	}
	if (!(await mayAlert(kind, req ? getClientIp(req) : source || accountId || "-"))) return;
	const [urgent, title] = ALERTS[kind];
	const tag = process.env.TELEGRAM_ALERT_USERNAME?.replace(/^@?/, "@");
	const parts = [
		urgent ? `🚨 <b>DARURAT</b>${tag && tag !== "@" ? ` ${html(tag)}` : ""}` : "⚠️ <b>PERINGATAN</b>",
		`<b>${title}</b>`,
		`🕒 ${date(Date.now())}`,
		"",
		box("📋 KEJADIAN", [
			`🏷 Kode: ${code(kind)}${errorRef(kind) ? ` · di script: ${code(`HOOK Detected [${errorRef(kind)}]`)}` : ""}`,
			note && `📝 Rincian: ${html(cut(String(note), 300))}`,
			req && `🔗 Alamat: ${code(cut(`${req.method} ${req.url}`, 150))}`,
		]),
	];
	let account = "";
	if (accountId || token) account = await accountBlock({ accountId, token, deviceId }).catch(() => "");
	if (account) parts.push(account);
	else if (token) parts.push(`🔑 Token yang dicoba: ${secret(cut(String(token), 128))}`);
	if (req) parts.push(network(req));
	await deliver(parts.join("\n"));
});
