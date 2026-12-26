// Notifikasi ke Telegram: login, perangkat baru, dan peringatan keamanan.
// Tujuan: VIPBOT_TELEGRAM_GROUP; bila kosong, ke tiap ID di TELEGRAM_ADMIN_IDS.
// Notifikasi tidak pernah boleh menggagalkan permintaan pengguna.
import { getClientIp, getHeader, getSupabase, limit } from "./core.js";
import { api, date, html, remaining, status, who } from "./telegram.js";

const list = (s) => (s || "").split(",").map((x) => x.trim()).filter(Boolean);
const code = (s) => `<code>${html(s)}</code>`;
// disembunyikan sampai diketuk, tetap bisa disalin
const secret = (s) => `<tg-spoiler>${code(s)}</tg-spoiler>`;
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

async function deliver(text) {
	if (!process.env.VIPBOT_TELEGRAM_TOKEN) return;
	const group = process.env.VIPBOT_TELEGRAM_GROUP;
	const targets = group ? [group] : list(process.env.TELEGRAM_ADMIN_IDS);
	await Promise.all(targets.map((chat_id) =>
		api("sendMessage", { chat_id, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } })));
}

function network(req) {
	const h = (name) => getHeader(req.headers, name);
	let city = h("x-vercel-ip-city");
	try {
		city = decodeURIComponent(city);
	} catch {}
	const place = [city, h("x-vercel-ip-country-region"), h("x-vercel-ip-country")].filter(Boolean).join(", ");
	return [
		`IP: ${code(getClientIp(req))}`,
		`Lokasi: ${html(place || "tidak diketahui")}`,
		`User-Agent: ${code(cut(h("user-agent") || "(kosong)", 200))}`,
		`Sign-Client: ${code(cut(h("sign-client") || "(kosong)", 60))}`,
	].join("\n");
}

/** Data akun dan perangkat selengkap yang tersimpan. */
async function accountBlock({ accountId, token, deviceId }) {
	const query = getSupabase().from("vip_users").select("*");
	const { data } = await (accountId ? query.eq("id", accountId) : query.eq("token", token));
	const u = data?.[0];
	if (!u) return "";
	const devices = (await getSupabase().from("devices").select("*").eq("account_id", u.id)).data ?? [];
	const s = status(u);
	const lines = [
		"<b>👤 Akun</b>",
		`Pemilik: ${who(u.telegram)}`,
		`Token: ${secret(u.token)}`,
		`Account ID: ${code(u.id)}`,
		`Status: ${s.icon} ${s.text}`,
		`Expired: ${date(u.expired)} (sisa ${remaining(u)})`,
		`Server: ${code(u.access_server)}`,
		`Fitur khusus: ${u.access_level ? "ON" : "OFF"}`,
		`Dibuat: ${date(u.created_at)} oleh ${html(u.created_by)}`,
		`Perangkat aktif: ${devices.filter((d) => d.status === "active").length} / ${u.device_limit}`,
	];
	const d = devices.find((x) => x.id === deviceId);
	if (deviceId) {
		lines.push("", "<b>📱 Perangkat</b>", `Device ID: ${code(deviceId)}`);
		if (d) {
			lines.push(`Label: ${html(d.label || "-")}`, `Status: ${d.status === "active" ? "aktif" : "diblokir"}`,
				`Terdaftar: ${date(d.created_at)}`, `Terakhir: ${date(d.last_seen_at)}`);
		}
	}
	return lines.join("\n");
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
		"<b>✅ LOGIN BERHASIL</b>",
		`🕒 ${date(Date.now())}`,
		"",
		await accountBlock({ accountId, token, deviceId }),
		"",
		"<b>🔐 Sesi</b>",
		`Session ID: ${code(session.session_id)}`,
		`Access sampai: ${date(session.access_expires_at)}`,
		`Refresh sampai: ${date(session.refresh_expires_at)}`,
		"",
		"<b>🌐 Jaringan</b>",
		network(req),
	].join("\n"));
});

export const notifyNewDevice = ({ req, accountId, deviceId }) => safely(async () => {
	await deliver(["<b>🆕 PERANGKAT BARU TERDAFTAR</b>", `🕒 ${date(Date.now())}`, "",
		await accountBlock({ accountId, deviceId }), "", "<b>🌐 Jaringan</b>", network(req)].join("\n"));
});

// [darurat (tag admin), judul]
const ALERTS = {
	CLIENT_TAMPER: [true, "Script dimanipulasi di perangkat pengguna"],
	REFRESH_REUSED: [true, "Refresh token dipakai ulang (kemungkinan dicuri)"],
	FORGED_TOKEN: [true, "Token sesi palsu"],
	DGM_INVALID: [true, "File perangkat palsu atau rusak"],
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
	DGM_ACCOUNT_MISMATCH: [false, "File perangkat milik akun lain"],
	DEVICE_REVOKED: [false, "Perangkat yang diblokir mencoba masuk"],
	DEVICE_LIMIT_REACHED: [false, "Batas perangkat terlampaui"],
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
		urgent ? `<b>🚨 DARURAT</b>${tag && tag !== "@" ? ` ${html(tag)}` : ""}` : "<b>⚠️ Peringatan</b>",
		`<b>${title}</b>`,
		`Kode: ${code(kind)}`,
		`🕒 ${date(Date.now())}`,
	];
	if (note) parts.push(`Rincian: ${html(cut(String(note), 300))}`);
	if (req) parts.push(`Alamat: ${code(cut(`${req.method} ${req.url}`, 150))}`);
	let account = "";
	if (accountId || token) account = await accountBlock({ accountId, token, deviceId }).catch(() => "");
	if (account) parts.push("", account);
	else if (token) parts.push(`Token yang dicoba: ${secret(cut(String(token), 128))}`);
	if (req) parts.push("", "<b>🌐 Jaringan</b>", network(req));
	await deliver(parts.join("\n"));
});
