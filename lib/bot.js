// Bot admin Telegram: buat dan kelola token VIP.
// Tanpa penyimpanan percakapan (serverless): langkah berikutnya selalu dibawa di data tombol
// atau di teks pertanyaan yang dibalas admin.
import crypto from "node:crypto";
import { audit, getSupabase, limit, rpc, ApiError } from "./core.js";
import { api, ask, box, btn, code, cut, date, DAY, deviceName, html, remaining, rows, show, status, who } from "./telegram.js";
import { offsetButton, offsetMessage } from "./bot-offsets.js";
import { securityAlert } from "./notify.js";

const PAGE = 8;
const DAY_CHOICES = [1, 3, 7, 30, 90, 365];
const LIMIT_CHOICES = [1, 2, 3, 5, 10];
const MIGRATION = `Kolom <b>telegram</b> belum ada di database. Jalankan ini di Supabase → SQL Editor, lalu coba lagi:

<pre>alter table public.vip_users add column if not exists telegram text;
create index if not exists idx_vip_users_telegram on public.vip_users (telegram);</pre>`;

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
	show(ctx, "<b>👑 VipNotz Admin</b>\n\nPilih menu, atau langsung kirim <b>@username</b>, <b>ID Telegram</b>, atau <b>token</b>.", [
		[btn("➕ Buat token", "new")],
		[btn("📋 Daftar token", "list:0"), btn("🔍 Cari", "find")],
		[btn("⏰ Hampir habis", "soon"), btn("📊 Statistik", "stats")],
		[btn("🕘 Riwayat login", "h:all:0"), btn("🧩 Offset game", "of")],
		[btn("❓ Bantuan", "help")],
	]);

const help = (ctx) =>
	show(ctx, `<b>❓ Cara pakai</b>

<b>Buat token:</b> tekan ➕, kirim @username atau ID pembeli (bisa juga teruskan pesan mereka), lalu pilih durasi dan jumlah perangkat.

<b>Cepat:</b> <code>/baru @budi 30 1</code> (pemilik, hari, perangkat)

<b>Cari:</b> kirim @username, ID, atau token.

<b>Kelola:</b> buka kartu token untuk perpanjang, atur perangkat, tangguhkan, blokir, atau ganti token.

<b>Pembeli ganti HP atau update Android:</b> kartu token → 📱 Perangkat → 🗑 Hapus.

<b>Lacak login:</b> kartu token → 🕘 Riwayat, atau 🕘 Riwayat login di menu untuk semua akun.

<b>Arti HOOK Detected [kode] di script:</b>
<blockquote expandable>A1 token salah · A2 ditangguhkan · A3 diblokir · A4 kedaluwarsa
D1 slot device full · D2 perangkat diblokir · D3 perangkat/UserAgent tidak cocok · D4 UserAgent kosong
S1 sesi kedaluwarsa · S2 sesi dibatalkan · S3 token sesi dipakai ulang · S4 data lisensi berubah
C1-C3 challenge tidak berlaku · R1 terlalu banyak percobaan · M1 maintenance · E1 server error · G1-G6 permintaan ditolak
N1 koneksi gagal · N2 respons server rusak
T1-T7 script dimanipulasi (T7 juga bila kunci publik tidak cocok)
V2 jawaban tidak cocok · V3 data lisensi · V4 data offset · V5 data sesi
K1 konfigurasi script · L1-L9 status sesi script</blockquote>

<b>Offset:</b> 🧩 Offset game untuk melihat, mengubah, atau menambah. Bisa juga langsung kirim file <code>.json</code> ke chat ini.`);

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
	const text = list.length
		? `👤 ${who(tg)} punya <b>${list.length}</b> token. Pilih untuk dikelola, atau buat baru.`
		: `👤 ${who(tg)} belum punya token.`;
	return show(ctx, text, [
		...list.map((u) => [btn(`${status(u).icon} ${u.token.slice(0, 8)}… · ${remaining(u).replace("&gt;", ">")}`, `u:${shortId(u.id)}`)]),
		[btn("➕ Buat token baru", `nd:${tg}`)],
		[HOME],
	]);
}

const chooseDays = (ctx, tg) =>
	show(ctx, `<b>➕ Token baru</b> untuk ${who(tg)}\n\nLangkah 1/2: berapa lama masa aktifnya?\n<i>Durasi lain: </i><code>/baru ${/^\d+$/.test(tg) ? tg : "@" + html(tg)} 45 1</code>`, [
		...rows(DAY_CHOICES.map((d) => btn(d === 365 ? "1 tahun" : `${d} hari`, `nl:${d}:${tg}`)), 3),
		[HOME],
	]);

const chooseLimit = (ctx, days, tg) =>
	show(ctx, `<b>➕ Token baru</b> untuk ${who(tg)}\nMasa aktif: <b>${days} hari</b>\n\nLangkah 2/2: boleh dipakai di berapa perangkat?`, [
		rows(LIMIT_CHOICES.map((n) => btn(String(n), `nc:${days}:${n}:${tg}`)), 5)[0],
		[btn("⬅️ Kembali", `nd:${tg}`), HOME],
	]);

const confirm = (ctx, days, devices, tg) =>
	show(ctx, `<b>Periksa dulu</b>\n\n👤 Pemilik: ${who(tg)}\n📅 Masa aktif: <b>${days} hari</b>\n📱 Perangkat: <b>${devices}</b>`, [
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
	await show(ctx, `<b>✅ Token dibuat</b>\n\n👤 ${who(tg)}\n🔑 <code>${html(token)}</code>\n📅 Sampai ${date(user.expired)}\n📱 ${devices} perangkat`, [
		[btn("📨 Pesan untuk pembeli", `msg:${shortId(user.id)}`)],
		[btn("⚙️ Kelola", `u:${shortId(user.id)}`), HOME],
	]);
}

async function card(ctx, user, note = "") {
	if (!user) return show(ctx, "Token tidak ditemukan (mungkin sudah diganti).");
	const s = status(user);
	const active = user.device_enter;
	const last = db(await getSupabase().from("sessions").select("*").eq("account_id", user.id)
		.order("created_at", { ascending: false }).limit(1)).data[0];
	const id = shortId(user.id);
	const hold = user.status === "suspended" && !user.is_banned;
	const banned = s.code === "banned";
	const text = [
		note && `${note}\n`,
		`${s.icon} <b>${s.text.toUpperCase()}</b>`,
		box("👤 TOKEN", [
			`🙍 Pemilik: ${who(user.telegram)}`,
			`🔑 ${code(user.token)}`,
			`📅 Sampai: ${date(user.expired)}`,
			`⏳ Sisa: ${remaining(user)}`,
			`📱 Slot Device: <b>${active}/${user.device_limit}</b>${active >= user.device_limit ? " 🔴 FULL" : ""}`,
			`⭐ Fitur khusus: ${user.access_level ? "ON" : "OFF"}`,
			`🔐 Login terakhir: ${last ? date(last.created_at) : "belum pernah"}`,
			`✏️ Diubah: ${date(user.updated_at)}`,
		]),
	].filter(Boolean).join("\n");
	return show(ctx, text, [
		[btn("📅 Perpanjang", `x:${id}`), btn("📱 Perangkat", `dl:${id}`)],
		[btn("🔢 Batas perangkat", `lm:${id}`), btn(user.access_level ? "⭐ Matikan khusus" : "⭐ Nyalakan khusus", `al:${id}:${user.access_level ? 0 : 1}`)],
		banned
			? [btn("✅ Buka blokir", `st:${id}:active`)]
			: [hold ? btn("▶️ Aktifkan", `st:${id}:active`) : btn("⏸ Tangguhkan", `st:${id}:suspended`), btn("⛔ Blokir", `bq:${id}`)],
		[btn("🕘 Riwayat", `h:${id}:0`), btn("👤 Ubah pemilik", `tg:${id}`)],
		[btn("📨 Pesan pembeli", `msg:${id}`)],
		[btn("🔄 Ganti token", `rq:${id}`), HOME],
	]);
}

/** Pilihan perpanjangan. Data tombol membawa tanggal lama agar tekan ganda tidak menambah dua kali. */
async function extendMenu(ctx, user) {
	if (!user) return card(ctx, user);
	const id = shortId(user.id);
	const stamp = Date.parse(user.expired).toString(36);
	return show(ctx, `<b>📅 Perpanjang</b> ${who(user.telegram)}\nSekarang: ${date(user.expired)} (sisa ${remaining(user)})\n\nDitambahkan ke sisa masa aktif.`, [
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

async function deviceList(ctx, user, note = "") {
	if (!user) return card(ctx, user);
	const list = user.device_list;
	const active = user.device_enter;
	const items = list.slice(0, 10).map((d, i) => box(
		`${d.status === "active" ? "🟢" : "🚫"} ${i + 1}. ${html(d.label || deviceName(d.user_agent))}`,
		[
			`🧭 ${code(cut(d.user_agent, 150))}`,
			`📌 Daftar: ${date(d.created_at)}`,
			`🕘 Terakhir: ${date(d.last_seen_at)}`,
			d.status !== "active" && d.revoked_at && `⛔ Dicabut: ${date(d.revoked_at)} oleh ${d.revoked_by}`,
		],
	));
	const text = `${note ? note + "\n\n" : ""}📱 <b>PERANGKAT</b> ${who(user.telegram)}\nSlot: <b>${active}/${user.device_limit}</b>\n\n${items.join("\n") || "Belum ada perangkat."}\n\n<i>🗑 Hapus = slot bebas, UserAgent bisa daftar lagi.\n🚫 Blokir = perangkat itu tidak bisa masuk lagi.</i>`;
	return show(ctx, text, [
		...list.slice(0, 10).map((d, i) => [
			d.status === "active" ? btn(`🚫 Blokir ${i + 1}`, `dr:${shortId(d.id)}`) : btn(`✅ Izinkan ${i + 1}`, `da:${shortId(d.id)}`),
			btn(`🗑 Hapus ${i + 1}`, `dx:${shortId(d.id)}`),
		]),
		[btn("⬅️ Kembali", `u:${shortId(user.id)}`)],
	]);
}

async function deviceAction(ctx, action, deviceId) {
	const found = db(await getSupabase().from("devices").select("*").eq("id", longId(deviceId))).data[0];
	if (!found) return show(ctx, "Perangkat tidak ditemukan (mungkin sudah dihapus).");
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
	login_rejected: "⛔ Login ditolak",
	login_failed: "❌ Token salah",
	device_registered: "🆕 Perangkat baru",
	device_reissued: "♻️ Daftar ulang perangkat",
	logout: "🚪 Logout",
	client_tamper: "🚨 Script dimanipulasi",
	device_revoke: "🚫 User mencabut perangkat",
	device_reauthorize: "🔓 User mengizinkan perangkat",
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
async function history(ctx, id, page) {
	let query = getSupabase().from("audit_log").select("*", { count: "exact" });
	// perubahan offset tidak terikat akun, bukan bagian riwayat login
	query = id === "all" ? query.neq("event", "admin_offsets") : query.eq("account_id", longId(id));
	const { data, count } = db(await query.order("created_at", { ascending: false })
		.range(page * HISTORY_PAGE, page * HISTORY_PAGE + HISTORY_PAGE - 1));
	const ids = [...new Set(data.map((r) => r.account_id).filter(Boolean))];
	const owners = new Map(ids.length
		? db(await users().select("*").in("id", ids)).data.map((u) => [u.id, u])
		: []);

	const items = data.map((r) => {
		const u = owners.get(r.account_id);
		const d = r.detail ?? {};
		return box(EVENTS[r.event] ?? `• ${html(r.event)}`, [
			`🕒 ${date(r.created_at)}`,
			id === "all" && u && `🙍 ${who(u.telegram)} · ${code(`${u.token.slice(0, 8)}…`)}`,
			d.reason && `📝 ${html(d.reason)}`,
			d.ua && `📱 ${html(deviceName(d.ua))}`,
			d.ua && `🧭 ${code(cut(d.ua, 100))}`,
			r.ip && `📍 ${code(r.ip)}${d.lokasi ? ` · ${html(d.lokasi)}` : ""}`,
		]);
	});
	const pages = Math.max(1, Math.ceil(count / HISTORY_PAGE));
	const nav = [page > 0 && btn("⬅️ Lebih baru", `h:${id}:${page - 1}`), page + 1 < pages && btn("Lebih lama ➡️", `h:${id}:${page + 1}`)].filter(Boolean);
	return show(ctx, `🕘 <b>RIWAYAT ${id === "all" ? "SEMUA AKUN" : "AKUN"}</b> · halaman ${page + 1}/${pages}\n\n${items.join("\n") || "Belum ada riwayat."}`, [
		...(nav.length ? [nav] : []),
		id === "all" ? [HOME] : [btn("⬅️ Kembali", `u:${id}`), HOME],
	]);
}

async function list(ctx, page) {
	const { data, count } = db(await users().select("*", { count: "exact" })
		.order("created_at", { ascending: false }).range(page * PAGE, page * PAGE + PAGE - 1));
	const pages = Math.max(1, Math.ceil(count / PAGE));
	const nav = [page > 0 && btn("⬅️", `list:${page - 1}`), page + 1 < pages && btn("➡️", `list:${page + 1}`)].filter(Boolean);
	return show(ctx, `<b>📋 Daftar token</b> (${count}) · halaman ${page + 1}/${pages}`, [
		...data.map((u) => [btn(`${status(u).icon} ${label(u)} · 📱${u.device_enter}/${u.device_limit} · ${remaining(u).replace("&gt;", ">")}`, `u:${shortId(u.id)}`)]),
		...(nav.length ? [nav] : []),
		[HOME],
	]);
}

async function expiringSoon(ctx) {
	const { data } = db(await users().select("*").gt("expired", new Date().toISOString())
		.lte("expired", new Date(Date.now() + 3 * DAY).toISOString()).order("expired", { ascending: true }).limit(20));
	return show(ctx, data.length ? "<b>⏰ Habis dalam 3 hari</b>" : "👍 Tidak ada token yang habis dalam 3 hari.", [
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
	return show(ctx, `<b>📊 Statistik</b>\n\n🔑 Total token: <b>${total}</b>\n🟢 Aktif: <b>${live}</b>\n⏸ Ditangguhkan: <b>${suspended}</b>\n⛔ Diblokir: <b>${banned}</b>\n📱 Perangkat aktif: <b>${devices}</b>`);
}

/** Teks siap diteruskan ke pembeli (bot tidak mengirim apa pun ke pembeli sendiri). */
async function buyerMessage(ctx, user) {
	if (!user) return card(ctx, user);
	return api("sendMessage", {
		chat_id: ctx.chatId,
		parse_mode: "HTML",
		text: `<b>🎉 Token VipNotz Anda</b>\n\n🔑 <code>${html(user.token)}</code>\n📅 Aktif sampai ${date(user.expired)}\n📱 ${user.device_limit} perangkat\n\nBuka script, tempel token, lalu tekan OK. Jangan bagikan token ini.`,
	});
}

// =========================================================
// Tombol
// =========================================================
async function onButton(ctx, data) {
	const [cmd, a, b, c, d] = data.split(":");
	switch (cmd) {
		case "home": return menu(ctx);
		case "help": return help(ctx);
		case "h": return history(ctx, a, Number(b) || 0);
		case "new": return ask(ctx, "➕ Kirim <b>@username</b> atau <b>ID Telegram</b> pembeli (atau teruskan pesan mereka). Balas pesan ini.\n\n#new");
		case "find": return ask(ctx, "🔍 Kirim <b>@username</b>, <b>ID</b>, atau <b>token</b>. Balas pesan ini.\n\n#find");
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
		case "dl": return deviceList(ctx, await byId(a));
		case "dr": case "da": case "dx": return deviceAction(ctx, cmd, a);
		case "lm": return show(ctx, "<b>🔢 Batas perangkat</b>\n\nPilih jumlah maksimal:", [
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
		case "bq": return show(ctx, "⛔ <b>Blokir token ini?</b>\nSemua perangkatnya langsung keluar.", [
			[btn("Ya, blokir", `st:${a}:banned`), btn("✖️ Batal", `u:${a}`)],
		]);
		case "rq": return show(ctx, "🔄 <b>Ganti token?</b>\nToken lama langsung tidak berlaku. Masa aktif dan perangkat tetap.", [
			[btn("Ya, ganti", `ro:${a}:${nonce()}`), btn("✖️ Batal", `u:${a}`)],
		]);
		case "ro": {
			if (!(await once(`rotate:${b}`))) return;
			const user = await patch(a, { token: newToken() });
			await log(ctx, "admin_rotate", user?.id);
			return card(ctx, user, "✅ Token diganti. Kirim token baru ke pembeli.");
		}
		case "tg": return ask(ctx, `👤 Kirim <b>@username</b> atau <b>ID</b> pemilik baru. Balas pesan ini.\n\n#tg:${a}`);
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
	if (/^\/id(@\w+)?$/.test(command)) return show(ctx, `ID Telegram Anda: <code>${ctx.adminId}</code>`);
	if (/^\/baru(@\w+)?$/.test(command)) {
		const tg = parseTelegram(args[0] ?? "");
		const days = Number(args[1]);
		const devices = Number(args[2] ?? 1);
		if (!tg || !Number.isInteger(days) || days < 1 || days > 3650 || !Number.isInteger(devices) || devices < 1 || devices > 100) {
			return show(ctx, "Format: <code>/baru @username HARI PERANGKAT</code>\nContoh: <code>/baru @budi 30 1</code>");
		}
		return confirm(ctx, days, devices, tg);
	}

	if (marker?.startsWith("tg:")) {
		const tg = shared ?? parseTelegram(text);
		if (!tg) return ask(ctx, `Itu bukan username atau ID yang valid. Coba lagi.\n\n#${marker}`);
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
		return show(ctx, "Akun pengirim disembunyikan Telegram. Ketik @username atau ID-nya.");
	}
	// token dicek lebih dulu: token bisa tampak seperti username
	if (marker !== "new" && /^[!-~]{4,128}$/.test(text) && !text.startsWith("@")) {
		const user = await byToken(text);
		if (user) return card(ctx, user);
	}
	const tg = parseTelegram(text);
	if (tg) return owner(ctx, tg, marker === "new");
	if (marker) return ask(ctx, `Tidak dikenali. Kirim @username atau ID Telegram.\n\n#${marker}`);
	return show(ctx, "Tidak ditemukan. Kirim @username, ID Telegram, atau token yang benar.");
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
			await show(ctx, `⛔ Anda bukan admin.\nID Telegram Anda: <code>${ctx.adminId}</code>`, []);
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
		await show({ ...ctx, messageId: null }, "⚠️ Terjadi kesalahan. Coba lagi, atau cek log server.");
	}
}
