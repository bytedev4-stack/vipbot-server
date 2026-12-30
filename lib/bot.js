// Bot admin Telegram: buat dan kelola token VIP.
// Tanpa penyimpanan percakapan (serverless): langkah berikutnya selalu dibawa di data tombol
// atau di teks pertanyaan yang dibalas admin.
import crypto from "node:crypto";
import { audit, getSupabase, limit, rpc, ApiError } from "./core.js";
import { api, ask, box, btn, code, cut, date, DAY, deviceName, field, head, html, notice, page, remaining, rows, show, status, who } from "./telegram.js";
import { offsetButton, offsetMessage } from "./bot-offsets.js";
import { securityAlert } from "./notify.js";

const PAGE = 8;
const DAY_CHOICES = [1, 3, 7, 30, 90, 365];
const LIMIT_CHOICES = [1, 2, 3, 5, 10];
const MIGRATION = notice("🛠", "DATABASE BELUM LENGKAP",
	"Kolom <b>telegram</b> belum ada. Jalankan ini di Supabase → SQL Editor, lalu coba lagi:",
	"",
	`<pre>alter table public.vip_users add column if not exists telegram text;
create index if not exists idx_vip_users_telegram on public.vip_users (telegram);</pre>`);

const HOME = btn("🏠 Menu", "home");

// =========================================================
// Data
// =========================================================
function db(result) {
	if (result.error) {
		const err = new Error(result.error.message);
		err.code = result.error.code;
		throw err;
	}
	return result;
}

const users = () => getSupabase().from("vip_users");
const shortId = (uuid) => uuid.replaceAll("-", "");
const longId = (s) => s.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
const byId = async (id) => db(await users().select("*").eq("id", longId(id))).data[0];
const byToken = async (token) => db(await users().select("*").eq("token", token)).data[0];
const byTelegram = async (tg) => db(await users().select("*").eq("telegram", tg).order("created_at", { ascending: false }).limit(10)).data;

async function patch(id, values) {
	const { data } = db(await users().update({ ...values, updated_at: new Date().toISOString() }).eq("id", longId(id)).select("*"));
	return data[0];
}

const log = (ctx, event, account = null, detail = {}) => audit(event, { account, detail: { ...detail, by: ctx.adminId } });

/** Menjalankan aksi sekali saja walau tombol ditekan dua kali atau Telegram mengirim ulang. */
async function once(key) {
	try {
		await limit("tg-once", key, 1, 86400);
		return true;
	} catch (err) {
		if (err instanceof ApiError && err.code === "RATE_LIMITED") return false;
		throw err;
	}
}

const newToken = () => crypto.randomBytes(18).toString("base64url");
const nonce = () => crypto.randomBytes(6).toString("base64url");

// =========================================================
// Format
// =========================================================
/** "@Nama", "nama", atau ID angka -> bentuk simpan; null bila bukan keduanya. */
export function parseTelegram(text) {
	const s = String(text).trim().replace(/^(https?:\/\/)?t\.me\//i, "").replace(/^@/, "");
	if (/^\d{5,15}$/.test(s)) return s;
	if (/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(s)) return s.toLowerCase();
	return null;
}

const label = (u) => (u.telegram ? (/^\d+$/.test(u.telegram) ? `ID ${u.telegram}` : `@${u.telegram}`) : `${u.token.slice(0, 6)}…`);

// =========================================================
// Layar
// =========================================================
const menu = (ctx) =>
	show(ctx, page(
		head("👑", "VIPNOTZ ADMIN", "Panel pengelolaan token VIP"),
		"Pilih menu di bawah, atau langsung kirim:\n• <b>@username</b> pembeli\n• <b>ID Telegram</b>\n• <b>token</b>",
	), [
		[btn("➕ Buat token", "new")],
		[btn("📋 Daftar token", "list:0"), btn("🔍 Cari", "find")],
		[btn("⏰ Hampir habis", "soon"), btn("📊 Statistik", "stats")],
		[btn("🕘 Log semua user", "h:all:0"), btn("🧩 Offset game", "of")],
		[btn("❓ Bantuan", "help")],
	]);

const HOOK_CODES = [
	["A1", "Token salah"], ["A2", "Token ditangguhkan"], ["A3", "Token diblokir"], ["A4", "Token kedaluwarsa"],
	["D1", "Slot device full"], ["D2", "Perangkat diblokir"], ["D3", "Perangkat/UserAgent tidak cocok"], ["D4", "UserAgent kosong"],
	["S1", "Sesi kedaluwarsa"], ["S2", "Sesi dibatalkan"], ["S3", "Token sesi dipakai ulang"], ["S4", "Data lisensi berubah"],
	["P1", "Data /main tidak valid"], ["P2", "x-user tidak cocok"], ["P3", "Package tidak diizinkan"], ["P4", "Jam perangkat salah"],
	["P5", "Signature salah"], ["P6", "Permintaan diulang"], ["P7", "Versi wajib update"], ["P8", "Belum lolos /main"],
	["C1-C3", "Challenge tidak berlaku"], ["R1", "Terlalu banyak percobaan"], ["M1", "Maintenance"], ["E1", "Server error"],
	["G1-G6", "Permintaan ditolak"], ["N1", "Koneksi gagal"], ["N2", "Respons server rusak"],
	["T1-T7", "Script dimanipulasi (T7 juga bila kunci publik tidak cocok)"],
	["V2", "Jawaban tidak cocok"], ["V3", "Data lisensi"], ["V4", "Data offset"], ["V5", "Data sesi"],
	["K1", "Konfigurasi script"], ["L1-L9", "Status sesi script"],
];

const help = (ctx) =>
	show(ctx, page(
		head("❓", "CARA PAKAI"),
		box("➕ BUAT TOKEN", [
			"1. Tekan <b>Buat token</b>",
			"2. Kirim @username atau ID pembeli (boleh teruskan pesan mereka)",
			"3. Pilih durasi dan jumlah perangkat",
			"",
		].filter(Boolean).concat("Cara cepat: <code>/baru @budi 30 1</code> (pemilik, hari, perangkat)")),
		box("🔍 CARI DAN KELOLA", [
			"Kirim @username, ID, atau token.",
			"Kartu token: perpanjang, atur perangkat, tangguhkan, blokir, atau ganti token.",
			"Pembeli ganti HP / update Android: kartu token → 📱 Perangkat → 🗑 Hapus.",
			"Lacak aktivitas: cari token persis → kartu token → 📚 Log user. Log menampilkan waktu WIB, event, perangkat, IP, lokasi, User-Agent, versi, package, dan ID sesi bila tersedia. Menu Log semua user menampilkan aktivitas lintas akun.",
		]),
		box("🧩 OFFSET", ["Menu 🧩 Offset game untuk melihat dan mengubah, atau kirim file <code>.json</code> ke chat ini."]),
		`<b>📟 ARTI HOOK Detected [kode]</b>\n<blockquote expandable>${HOOK_CODES.map(([c, t]) => `<b>${c}</b> · ${t}`).join("\n")}</blockquote>`,
	));

/** Token milik satu orang, plus tombol membuat yang baru. */
async function owner(ctx, tg, forNew = false) {
	let list;
	try {
		list = await byTelegram(tg);
	} catch (err) {
		if (err.code === "42703" || err.code === "PGRST204") return show(ctx, MIGRATION);
		throw err;
	}
	if (forNew && !list.length) return chooseDays(ctx, tg);
	const text = page(
		head("👤", "TOKEN PEMBELI"),
		box("📋 RINGKASAN", [field("🙍", "Pemilik", who(tg)), field("🔑", "Jumlah token", list.length)]),
		list.length ? "Pilih token untuk dikelola, atau buat yang baru." : "Belum punya token.",
	);
	return show(ctx, text, [
		...list.map((u) => [btn(`${status(u).icon} ${u.token.slice(0, 8)}… · ${remaining(u).replace("&gt;", ">")}`, `u:${shortId(u.id)}`)]),
		[btn("➕ Buat token baru", `nd:${tg}`)],
		[HOME],
	]);
}

const chooseDays = (ctx, tg) =>
	show(ctx, page(
		head("➕", "TOKEN BARU", "Langkah 1/2 · Masa aktif"),
		box("📋 DATA", [field("🙍", "Pemilik", who(tg))]),
		`Berapa lama masa aktifnya?\n<i>Durasi lain:</i> <code>/baru ${/^\d+$/.test(tg) ? tg : "@" + html(tg)} 45 1</code>`,
	), [
		...rows(DAY_CHOICES.map((d) => btn(d === 365 ? "1 tahun" : `${d} hari`, `nl:${d}:${tg}`)), 3),
		[HOME],
	]);

const chooseLimit = (ctx, days, tg) =>
	show(ctx, page(
		head("➕", "TOKEN BARU", "Langkah 2/2 · Perangkat"),
		box("📋 DATA", [field("🙍", "Pemilik", who(tg)), field("📅", "Masa aktif", `${days} hari`)]),
		"Boleh dipakai di berapa perangkat?",
	), [
		rows(LIMIT_CHOICES.map((n) => btn(String(n), `nc:${days}:${n}:${tg}`)), 5)[0],
		[btn("⬅️ Kembali", `nd:${tg}`), HOME],
	]);

const confirm = (ctx, days, devices, tg) =>
	show(ctx, page(
		head("📝", "PERIKSA DULU"),
		box("📋 DATA TOKEN", [
			field("🙍", "Pemilik", who(tg)),
			field("📅", "Masa aktif", `${days} hari`),
			field("📱", "Perangkat", devices),
		]),
	), [
		[btn("✅ Buat token", `ok:${days}:${devices}:${nonce()}:${tg}`)],
		[btn("⬅️ Kembali", `nl:${days}:${tg}`), btn("✖️ Batal", "home")],
	]);

async function create(ctx, days, devices, key, tg) {
	if (!(await once(`new:${key}`))) return;
	const token = newToken();
	let user;
	try {
		user = db(await users().insert({
			token,
			telegram: tg,
			expired: new Date(Date.now() + days * DAY).toISOString(),
			device_limit: devices,
			status: "active",
			created_by: `tg:${ctx.adminId}`,
		}).select("*")).data[0];
	} catch (err) {
		if (err.code === "42703" || err.code === "PGRST204") return show(ctx, MIGRATION);
		throw err;
	}
	await log(ctx, "admin_create", user.id, { days, devices });
	await show(ctx, page(
		head("✅", "TOKEN DIBUAT"),
		box("📋 DATA TOKEN", [
			field("🙍", "Pemilik", who(tg)),
			field("🔑", "Token", code(token)),
			field("📅", "Sampai", date(user.expired)),
			field("📱", "Perangkat", devices),
		]),
	), [
		[btn("📨 Pesan untuk pembeli", `msg:${shortId(user.id)}`)],
		[btn("⚙️ Kelola", `u:${shortId(user.id)}`), HOME],
	]);
}

async function card(ctx, user, note = "") {
	if (!user) return show(ctx, notice("🔍", "TIDAK DITEMUKAN", "Token tidak ditemukan (mungkin sudah diganti)."));
	const s = status(user);
	const active = user.device_enter;
	const last = db(await getSupabase().from("sessions").select("*").eq("account_id", user.id)
		.order("created_at", { ascending: false }).limit(1)).data[0];
	const id = shortId(user.id);
	const hold = user.status === "suspended" && !user.is_banned;
	const banned = s.code === "banned";
	const text = page(
		note,
		head(s.icon, `TOKEN ${s.text.toUpperCase()}`),
		box("👤 TOKEN", [
			field("🙍", "Pemilik", who(user.telegram)),
			field("🔑", "Token", code(user.token)),
			field("📅", "Sampai", date(user.expired)),
			field("⏳", "Sisa", remaining(user)),
		]),
		box("📱 PERANGKAT DAN LOGIN", [
			field("📱", "Slot device", `${active}/${user.device_limit}${active >= user.device_limit ? " 🔴 FULL" : ""}`),
			field("⭐", "Fitur khusus", user.access_level ? "ON" : "OFF"),
			field("🔐", "Login terakhir", last ? date(last.created_at) : "belum pernah"),
			field("✏️", "Diubah", date(user.updated_at)),
		]),
	);
	return show(ctx, text, [
		[btn("📅 Perpanjang", `x:${id}`), btn("📱 Perangkat", `dl:${id}`)],
		[btn("🔢 Batas perangkat", `lm:${id}`), btn(user.access_level ? "⭐ Matikan khusus" : "⭐ Nyalakan khusus", `al:${id}:${user.access_level ? 0 : 1}`)],
		banned
			? [btn("✅ Buka blokir", `st:${id}:active`)]
			: [hold ? btn("▶️ Aktifkan", `st:${id}:active`) : btn("⏸ Tangguhkan", `st:${id}:suspended`), btn("⛔ Blokir", `bq:${id}`)],
		[btn("📚 Log user", `h:${id}:0`), btn("👤 Ubah pemilik", `tg:${id}`)],
		[btn("📨 Pesan pembeli", `msg:${id}`)],
		[btn("🔄 Ganti token", `rq:${id}`), HOME],
	]);
}

/** Pilihan perpanjangan. Data tombol membawa tanggal lama agar tekan ganda tidak menambah dua kali. */
async function extendMenu(ctx, user) {
	if (!user) return card(ctx, user);
	const id = shortId(user.id);
	const stamp = Date.parse(user.expired).toString(36);
	return show(ctx, page(
		head("📅", "PERPANJANG TOKEN"),
		box("📋 SAAT INI", [
			field("🙍", "Pemilik", who(user.telegram)),
			field("📅", "Sampai", date(user.expired)),
			field("⏳", "Sisa", remaining(user)),
		]),
		"Pilihan di bawah ditambahkan ke sisa masa aktif.",
	), [
		...rows(DAY_CHOICES.map((d) => btn(d === 365 ? "+1 tahun" : `+${d} hari`, `xa:${id}:${d}:${stamp}`)), 3),
		[btn("⬅️ Kembali", `u:${id}`)],
	]);
}

async function extend(ctx, id, days, stamp) {
	const user = await byId(id);
	if (!user) return card(ctx, user);
	const old = Date.parse(user.expired);
	if (old.toString(36) !== stamp) return card(ctx, user, "ℹ️ Masa aktif sudah berubah, tidak ditambah lagi.");
	if (!(await once(`extend:${id}:${stamp}`))) return card(ctx, user);
	const expired = new Date(Math.max(old, Date.now()) + days * DAY).toISOString();
	const next = await patch(id, { expired, ...(user.status === "expired" ? { status: "active" } : {}) });
	await log(ctx, "admin_extend", user.id, { days });
	return card(ctx, next, `✅ Diperpanjang ${days} hari.`);
}

async function deviceList(ctx, user, note = "", page_ = 0) {
	if (!user) return card(ctx, user);
	const allDevices = Array.isArray(user.device_list) ? user.device_list : [];
	const perPage = 5;
	const pages = Math.max(1, Math.ceil(allDevices.length / perPage));
	const current = Math.max(0, Math.min(Number(page_) || 0, pages - 1));
	const list = allDevices.slice(current * perPage, current * perPage + perPage);
	const active = user.device_enter;
	const items = list.map((d, i) => {
		const absolute = current * perPage + i;
		return box(
			`${d.status === "active" ? "🟢" : "🚫"} ${absolute + 1}/${allDevices.length} · ${html(d.label || deviceName(d.user_agent))}`,
			[
				field("🧭", "User-Agent", code(cut(d.user_agent || "-", 180))),
				field("🆔", "Device ID", code(d.id || "-")),
				field("📌", "Terdaftar", date(d.created_at)),
				field("🕘", "Terakhir aktif", date(d.last_seen_at)),
				d.status !== "active" && d.revoked_at && field("⛔", "Dicabut", `${date(d.revoked_at)} oleh ${html(d.revoked_by || "-")}`),
			],
		);
	});
	const nav = [
		current > 0 && btn("⬅️ Sebelumnya", `dl:${shortId(user.id)}:${current - 1}`),
		current + 1 < pages && btn("Berikutnya ➡️", `dl:${shortId(user.id)}:${current + 1}`),
	].filter(Boolean);
	return show(ctx, page(
		note,
		head("📱", "DAFTAR PERANGKAT",
			`Pemilik: ${who(user.telegram)}`,
			`Halaman ${current + 1}/${pages} · Total ${allDevices.length} perangkat`),
		box("📊 RINGKASAN", [
			field("🟢", "Slot aktif", `${active}/${user.device_limit}`),
			field("📱", "Total tercatat", allDevices.length),
		]),
		...(items.length ? items : ["Belum ada perangkat."]),
		"<i>Blokir = perangkat tidak dapat login lagi. Hapus = menghapus perangkat dan membebaskan slot.</i>",
	), [
		...list.map((d, i) => {
			const absolute = current * perPage + i;
			return [
				d.status === "active" ? btn(`🚫 Blokir ${absolute + 1}`, `dr:${shortId(d.id)}`) : btn(`✅ Izinkan ${absolute + 1}`, `da:${shortId(d.id)}`),
				btn(`🗑 Hapus ${absolute + 1}`, `dx:${shortId(d.id)}`),
			];
		}),
		...(nav.length ? [nav] : []),
		[btn("⬅️ Kembali", `u:${shortId(user.id)}`)],
	]);
}
async function deviceAction(ctx, action, deviceId) {
	const found = db(await getSupabase().from("devices").select("*").eq("id", longId(deviceId))).data[0];
	if (!found) return show(ctx, notice("🔍", "TIDAK DITEMUKAN", "Perangkat tidak ditemukan (mungkin sudah dihapus)."));
	const user = await byId(shortId(found.account_id));
	let note;
	if (action === "dx") {
		await rpc("app_delete_device", { p_account: found.account_id, p_device: found.id });
		note = "✅ Perangkat dihapus, slot bebas.";
	} else {
		const r = await rpc("app_set_device_status", {
			p_account: found.account_id, p_device: found.id, p_action: action === "dr" ? "revoke" : "reauthorize", p_actor: "admin",
		});
		note = r.result === "ok"
			? (action === "dr" ? "✅ Perangkat diblokir." : "✅ Perangkat diizinkan.")
			: "⚠️ Gagal: batas perangkat sudah penuh.";
	}
	await log(ctx, `admin_device_${action}`, found.account_id, { device: found.id });
	return deviceList(ctx, await byId(shortId(found.account_id)), note);
}

const EVENTS = {
	login_ok: "✅ Login berhasil",
	main_ok: "🚀 Akses /main",
	login_rejected: "⛔ Login ditolak",
	login_failed: "❌ Token salah",
	device_registered: "🆕 Perangkat baru",
	device_reissued: "♻️ Daftar ulang perangkat",
	logout: "🚪 Logout",
	client_tamper: "🚨 Script dimanipulasi",
	device_revoke: "🚫 User mencabut perangkat",
	device_reauthorize: "🔓 User mengizinkan perangkat",
	session_refresh: "🔄 Sesi diperbarui",
	admin_create: "🛠 Token dibuat",
	admin_extend: "📅 Diperpanjang",
	admin_device_limit: "🔢 Batas slot diubah",
	admin_access_level: "⭐ Fitur khusus diubah",
	admin_status_active: "▶️ Diaktifkan",
	admin_status_suspended: "⏸ Ditangguhkan",
	admin_status_banned: "⛔ Diblokir",
	admin_rotate: "🔄 Token diganti",
	admin_set_owner: "👤 Pemilik diubah",
	admin_device_dr: "🚫 Admin memblokir perangkat",
	admin_device_da: "🔓 Admin mengizinkan perangkat",
	admin_device_dx: "🗑 Admin menghapus perangkat",
};
const HISTORY_PAGE = 5;

/** Riwayat satu akun, atau semua akun bila id = "all". */
async function history(ctx, id, page_) {
	const safePage = Math.max(0, Math.min(Number(page_) || 0, 999999));
	let query = getSupabase().from("audit_log").select("*", { count: "exact" });
	query = id === "all" ? query.neq("event", "admin_offsets") : query.eq("account_id", longId(id));

	const { data = [], count = 0 } = db(await query
		.order("created_at", { ascending: false })
		.range(safePage * HISTORY_PAGE, safePage * HISTORY_PAGE + HISTORY_PAGE - 1));

	const ids = [...new Set(data.map((r) => r.account_id).filter(Boolean))];
	const owners = new Map(ids.length
		? db(await users().select("id,token,telegram").in("id", ids)).data.map((u) => [u.id, u])
		: []);
	const deviceIds = [...new Set(data.map((r) => r.device_id).filter(Boolean))];
	let deviceMap = new Map();
	if (deviceIds.length) {
		const { data: devices = [], error } = await getSupabase()
			.from("devices").select("id,label,user_agent").in("id", deviceIds);
		if (error) throw Object.assign(new Error(error.message), { code: error.code });
		deviceMap = new Map(devices.map((d) => [d.id, d]));
	}

	const items = data.map((r) => {
		const u = owners.get(r.account_id);
		const d = r.detail ?? {};
		const device = deviceMap.get(r.device_id);
		const deviceLabel = d.device_label || device?.label || deviceName(d.ua || device?.user_agent || "");
		const lines = [
			field("🕒", "Waktu", `<b>${date(r.created_at)}</b>`),
			id === "all" && u && field("🙍", "Akun", `${who(u.telegram)} · ${code(`${u.token.slice(0, 8)}…`)}`),
			field("🏷", "Event", `<code>${html(r.event)}</code>`),
			field("📱", "Perangkat", html(cut(deviceLabel || "Tidak diketahui", 100))),
			r.device_id && field("🆔", "Device ID", code(r.device_id)),
			d.session_id && field("🎫", "Session ID", code(d.session_id)),
			r.ip && field("🌐", "IP", code(r.ip)),
			d.lokasi && field("📍", "Lokasi", html(d.lokasi)),
			d.versi && field("🔖", "Versi script", code(d.versi)),
			d.pkg && field("📦", "Package", code(d.pkg)),
			d.ua && field("🧭", "User-Agent", code(cut(d.ua, 180))),
			d.reason && field("📝", "Alasan", html(cut(d.reason, 240))),
			d.access_expires_at && field("⏱", "Access sampai", date(d.access_expires_at)),
			d.refresh_expires_at && field("🔁", "Refresh sampai", date(d.refresh_expires_at)),
			d.by && field("👮", "Admin", code(d.by)),
		].filter(Boolean);
		return box(EVENTS[r.event] ?? `📌 ${html(r.event)}`, lines);
	});

	const pages = Math.max(1, Math.ceil(count / HISTORY_PAGE));
	const nav = [
		safePage > 0 && btn("⬅️ Lebih baru", `h:${id}:${safePage - 1}`),
		safePage + 1 < pages && btn("Lebih lama ➡️", `h:${id}:${safePage + 1}`),
	].filter(Boolean);
	const user = id === "all" ? null : await byId(id);
	return show(ctx, page(
		head("📚", id === "all" ? "LOG SEMUA USER" : "LOG AKTIVITAS USER",
			`Halaman ${safePage + 1}/${pages} · ${count} catatan`,
			user ? `🔑 Token: <code>${html(user.token.slice(0, 8))}••••</code>` : null),
		...(items.length ? items : ["Belum ada log aktivitas untuk akun ini."]),
		"<i>Urutan terbaru terlebih dahulu · Zona waktu WIB · Token penuh tidak disimpan di log.</i>",
	), [
		...(nav.length ? [nav] : []),
		id === "all" ? [HOME] : [btn("⬅️ Kembali ke token", `u:${id}`), HOME],
	]);
}
async function list(ctx, page_) {
	const { data, count } = db(await users().select("*", { count: "exact" })
		.order("created_at", { ascending: false }).range(page_ * PAGE, page_ * PAGE + PAGE - 1));
	const pages = Math.max(1, Math.ceil(count / PAGE));
	const nav = [page_ > 0 && btn("⬅️", `list:${page_ - 1}`), page_ + 1 < pages && btn("➡️", `list:${page_ + 1}`)].filter(Boolean);
	return show(ctx, page(
		head("📋", "DAFTAR TOKEN"),
		box("📊 RINGKASAN", [field("🔑", "Total", count), field("📄", "Halaman", `${page_ + 1}/${pages}`)]),
		"<i>Tombol: status · pemilik · slot · sisa</i>",
	), [
		...data.map((u) => [btn(`${status(u).icon} ${label(u)} · 📱${u.device_enter}/${u.device_limit} · ${remaining(u).replace("&gt;", ">")}`, `u:${shortId(u.id)}`)]),
		...(nav.length ? [nav] : []),
		[HOME],
	]);
}

async function expiringSoon(ctx) {
	const { data } = db(await users().select("*").gt("expired", new Date().toISOString())
		.lte("expired", new Date(Date.now() + 3 * DAY).toISOString()).order("expired", { ascending: true }).limit(20));
	return show(ctx, notice("⏰", "HABIS DALAM 3 HARI", data.length ? `${data.length} token. Pilih untuk memperpanjang.` : "👍 Tidak ada token yang akan habis."), [
		...data.map((u) => [btn(`${status(u).icon} ${label(u)} · ${remaining(u)}`, `u:${shortId(u.id)}`)]),
		[HOME],
	]);
}

async function stats(ctx) {
	const count = async (table, filter = (q) => q) => db(await filter(getSupabase().from(table).select("id", { count: "exact", head: true }))).count;
	const now = new Date().toISOString();
	const [total, live, banned, suspended, devices] = await Promise.all([
		count("vip_users"),
		count("vip_users", (q) => q.gt("expired", now).eq("status", "active").eq("is_banned", false)),
		count("vip_users", (q) => q.eq("is_banned", true)),
		count("vip_users", (q) => q.eq("status", "suspended")),
		count("devices", (q) => q.eq("status", "active")),
	]);
	return show(ctx, page(
		head("📊", "STATISTIK", `🕒 ${date(Date.now())}`),
		box("🔑 TOKEN", [
			field("🔢", "Total", total),
			field("🟢", "Aktif", live),
			field("⏸", "Ditangguhkan", suspended),
			field("⛔", "Diblokir", banned),
		]),
		box("📱 PERANGKAT", [field("🟢", "Aktif", devices)]),
	));
}

/** Teks siap diteruskan ke pembeli (bot tidak mengirim apa pun ke pembeli sendiri). */
async function buyerMessage(ctx, user) {
	if (!user) return card(ctx, user);
	return api("sendMessage", {
		chat_id: ctx.chatId,
		parse_mode: "HTML",
		text: page(
			head("🎉", "TOKEN VIPNOTZ ANDA"),
			box("📋 DATA", [
				field("🔑", "Token", code(user.token)),
				field("📅", "Aktif sampai", date(user.expired)),
				field("📱", "Perangkat", user.device_limit),
			]),
			"<b>Cara pakai</b>\n1. Buka script\n2. Tempel token\n3. Tekan OK",
			"⚠️ Jangan bagikan token ini.",
		),
	});
}

// =========================================================
// Tombol
// =========================================================
// Data tombol diperiksa bentuknya sebelum dipakai
const HEX32 = /^[0-9a-f]{32}$/;
const STATUSES = ["active", "suspended", "banned"];
const inRange = (s, max) => /^\d{1,4}$/.test(s) && Number(s) >= 1 && Number(s) <= max;
const isOwner = (s) => parseTelegram(s) === s;
const isKey = (s) => /^[A-Za-z0-9_-]{8}$/.test(s);
const withId = (a) => HEX32.test(a);

const BUTTON_RULES = {
	h: (a, b) => (a === "all" || withId(a)) && /^\d{1,6}$/.test(b),
	nd: (a) => isOwner(a),
	nl: (a, b) => inRange(a, 3650) && isOwner(b),
	nc: (a, b, c) => inRange(a, 3650) && inRange(b, 100) && isOwner(c),
	ok: (a, b, c, d) => inRange(a, 3650) && inRange(b, 100) && isKey(c) && isOwner(d),
	list: (a) => /^\d{1,6}$/.test(a),
	u: withId, x: withId, dl: (a, b) => withId(a) && (b === "" || /^\d{1,5}$/.test(b)), dr: withId, da: withId, dx: withId, lm: withId, bq: withId, rq: withId, tg: withId, msg: withId,
	xa: (a, b, c) => withId(a) && inRange(b, 3650) && /^[0-9a-z]{1,12}$/.test(c),
	ls: (a, b) => withId(a) && inRange(b, 100),
	al: (a, b) => withId(a) && (b === "0" || b === "1"),
	st: (a, b) => withId(a) && STATUSES.includes(b),
	ro: (a, b) => withId(a) && isKey(b),
};

async function onButton(ctx, data) {
	const [cmd, a, b, c, d] = data.split(":");
	if (Object.hasOwn(BUTTON_RULES, cmd) && !BUTTON_RULES[cmd](a ?? "", b ?? "", c ?? "", d ?? "")) return menu(ctx);
	switch (cmd) {
		case "home": return menu(ctx);
		case "help": return help(ctx);
		case "h": return history(ctx, a, Number(b) || 0);
		case "new": return ask(ctx, notice("➕", "TOKEN BARU", "Kirim <b>@username</b> atau <b>ID Telegram</b> pembeli (atau teruskan pesan mereka).", "↩️ Balas pesan ini.") + "\n\n#new");
		case "find": return ask(ctx, notice("🔍", "CARI TOKEN", "Kirim <b>@username</b>, <b>ID</b>, atau <b>token</b>.", "↩️ Balas pesan ini.") + "\n\n#find");
		case "nd": return chooseDays(ctx, a);
		case "nl": return chooseLimit(ctx, Number(a), b);
		case "nc": return confirm(ctx, Number(a), Number(b), c);
		case "ok": return create(ctx, Number(a), Number(b), c, d);
		case "list": return list(ctx, Number(a) || 0);
		case "soon": return expiringSoon(ctx);
		case "stats": return stats(ctx);
		case "u": return card(ctx, await byId(a));
		case "x": return extendMenu(ctx, await byId(a));
		case "xa": return extend(ctx, a, Number(b), c);
		case "dl": return deviceList(ctx, await byId(a), "", Number(b) || 0);
		case "dr": case "da": case "dx": return deviceAction(ctx, cmd, a);
		case "lm": return show(ctx, notice("🔢", "BATAS PERANGKAT", "Pilih jumlah maksimal:"), [
			LIMIT_CHOICES.map((n) => btn(String(n), `ls:${a}:${n}`)), [btn("⬅️ Kembali", `u:${a}`)],
		]);
		case "ls": {
			const user = await patch(a, { device_limit: Number(b) });
			await log(ctx, "admin_device_limit", user?.id, { limit: Number(b) });
			return card(ctx, user, "✅ Batas perangkat diubah.");
		}
		case "al": {
			const user = await patch(a, { access_level: b === "1" });
			await log(ctx, "admin_access_level", user?.id, { value: b === "1" });
			return card(ctx, user, "✅ Fitur khusus diubah.");
		}
		case "st": {
			const user = await patch(a, { status: b, ...(b === "active" ? { is_banned: false } : {}) });
			await log(ctx, `admin_status_${b}`, user?.id);
			return card(ctx, user, "✅ Status diubah.");
		}
		case "bq": return show(ctx, notice("⛔", "BLOKIR TOKEN?", "Semua perangkatnya langsung keluar."), [
			[btn("Ya, blokir", `st:${a}:banned`), btn("✖️ Batal", `u:${a}`)],
		]);
		case "rq": return show(ctx, notice("🔄", "GANTI TOKEN?", "Token lama langsung tidak berlaku.", "Masa aktif dan perangkat tetap."), [
			[btn("Ya, ganti", `ro:${a}:${nonce()}`), btn("✖️ Batal", `u:${a}`)],
		]);
		case "ro": {
			if (!(await once(`rotate:${b}`))) return;
			const user = await patch(a, { token: newToken() });
			await log(ctx, "admin_rotate", user?.id);
			return card(ctx, user, "✅ Token diganti. Kirim token baru ke pembeli.");
		}
		case "tg": return ask(ctx, `${notice("👤", "UBAH PEMILIK", "Kirim <b>@username</b> atau <b>ID</b> pemilik baru.", "↩️ Balas pesan ini.")}\n\n#tg:${a}`);
		case "msg": return buyerMessage(ctx, await byId(a));
		default: return /^o[a-z]*(:|$)/.test(cmd) ? offsetButton(ctx, data) : menu(ctx);
	}
}

// =========================================================
// Pesan teks
// =========================================================
/** ID/username dari pesan yang diteruskan atau kontak yang dibagikan. */
function sharedUser(message) {
	const u = message.forward_origin?.sender_user;
	if (u) return u.username?.toLowerCase() ?? String(u.id);
	if (message.contact?.user_id) return String(message.contact.user_id);
	return null;
}

async function onMessage(ctx, message) {
	const text = (message.text || "").trim();
	const [command, ...args] = text.split(/\s+/);
	const marker = message.reply_to_message?.from?.is_bot ? /#(new|find|tg:[0-9a-f]{32})\s*$/.exec(message.reply_to_message.text || "")?.[1] : null;
	const shared = sharedUser(message);

	if (await offsetMessage(ctx, message)) return;

	if (/^\/(start|menu)(@\w+)?$/.test(command)) return menu(ctx);
	if (/^\/(help|bantuan)(@\w+)?$/.test(command)) return help(ctx);
	if (/^\/id(@\w+)?$/.test(command)) return show(ctx, notice("🆔", "ID TELEGRAM", field("👤", "ID Anda", code(ctx.adminId))));
	if (/^\/baru(@\w+)?$/.test(command)) {
		const tg = parseTelegram(args[0] ?? "");
		const days = Number(args[1]);
		const devices = Number(args[2] ?? 1);
		if (!tg || !Number.isInteger(days) || days < 1 || days > 3650 || !Number.isInteger(devices) || devices < 1 || devices > 100) {
			return show(ctx, notice("⚠️", "FORMAT SALAH", field("📌", "Format", "<code>/baru @username HARI PERANGKAT</code>"), field("💡", "Contoh", "<code>/baru @budi 30 1</code>")));
		}
		return confirm(ctx, days, devices, tg);
	}

	if (marker?.startsWith("tg:")) {
		const tg = shared ?? parseTelegram(text);
		if (!tg) return ask(ctx, `${notice("⚠️", "TIDAK VALID", "Itu bukan username atau ID yang valid. Coba lagi.")}\n\n#${marker}`);
		try {
			const user = await patch(marker.slice(3), { telegram: tg });
			await log(ctx, "admin_set_owner", user?.id);
			return card(ctx, user, "✅ Pemilik diubah.");
		} catch (err) {
			if (err.code === "42703" || err.code === "PGRST204") return show(ctx, MIGRATION);
			throw err;
		}
	}

	if (shared) return owner(ctx, shared, marker === "new");
	if (message.forward_origin) {
		return show(ctx, notice("🙈", "PENGIRIM TERSEMBUNYI", "Akun pengirim disembunyikan Telegram.", "Ketik @username atau ID-nya."));
	}
	// token dicek lebih dulu: token bisa tampak seperti username
	if (marker !== "new" && /^[!-~]{4,128}$/.test(text) && !text.startsWith("@")) {
		const user = await byToken(text);
		if (user) return card(ctx, user);
	}
	const tg = parseTelegram(text);
	if (tg) return owner(ctx, tg, marker === "new");
	if (marker) return ask(ctx, `${notice("⚠️", "TIDAK DIKENALI", "Kirim @username atau ID Telegram.")}\n\n#${marker}`);
	return show(ctx, notice("🔍", "TIDAK DITEMUKAN", "Kirim @username, ID Telegram, atau token yang benar."));
}

// =========================================================
// Pintu masuk
// =========================================================
const admins = () => (process.env.TELEGRAM_ADMIN_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);

export async function handleUpdate(update, req) {
	const query = update?.callback_query;
	const message = query ? query.message : update?.message;
	const from = query ? query.from : message?.from;
	if (!from || !message || message.chat?.type !== "private") return; // grup diabaikan

	const ctx = { chatId: message.chat.id, adminId: String(from.id), messageId: query ? message.message_id : null, query };
	if (query) await api("answerCallbackQuery", { callback_query_id: query.id });

	if (!admins().includes(ctx.adminId)) {
		// orang asing hanya diberi tahu ID-nya (dipakai admin saat pemasangan)
		if (/^\/(start|id)\b/.test(message.text || "")) {
			await show(ctx, notice("⛔", "BUKAN ADMIN", field("🆔", "ID Telegram Anda", code(ctx.adminId))), []);
		} else {
			await securityAlert("BOT_INTRUDER", {
				note: `ID ${ctx.adminId} ${from.username ? "@" + from.username : ""} mengirim: ${query ? query.data : message.text || "(file/media)"}`,
				source: ctx.adminId,
			});
		}
		return;
	}

	try {
		await (query ? onButton(ctx, String(query.data)) : onMessage(ctx, message));
	} catch (err) {
		console.error("bot:", err?.message);
		await show({ ...ctx, messageId: null }, notice("⚠️", "TERJADI KESALAHAN", "Coba lagi, atau cek log server."));
	}
}
