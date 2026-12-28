// Bagian bot untuk melihat, mengubah, dan mengunggah offset (tabel game_offsets).
// Sebelum disimpan selalu ada pratinjau, dan data lama dikirim dulu sebagai file cadangan.
import { audit, getSupabase } from "./core.js";
import { applyLines, diff, flatten, MAX_BYTES, merge, SERVER_KEY, validate } from "./offsets.js";
import { api, ask, btn, date, downloadFile, html, rows, sendFile, show } from "./telegram.js";

const DEFAULT_KEY = "OriginalServer";
const BACK = (key) => [btn("⬅️ Kembali", `og:${key}`), btn("🏠 Menu", "home")];
const table = () => getSupabase().from("game_offsets");

function db(result) {
	if (result.error) throw new Error(result.error.message);
	return result.data;
}
const load = async (key) => db(await table().select("*").eq("server_key", key))[0];
const stampOf = (row) => (row ? Date.parse(row.updated_at).toString(36) : "0");

/** Daftar baris yang dipotong agar muat dalam satu pesan Telegram. */
function block(lines, max = 3000) {
	let out = "";
	for (const [i, line] of lines.entries()) {
		if (out.length + line.length > max) return `${out}… dan ${lines.length - i} baris lagi\n`;
		out += `${line}\n`;
	}
	return out;
}

async function servers(ctx) {
	const list = db(await table().select("*").order("server_key", { ascending: true }));
	return show(ctx, "<b>🧩 Offset game</b>\n\nPilih server, atau kirim file <code>.json</code> ke chat ini.\n<i>Caption file = nama server (kosong = OriginalServer).</i>", [
		...list.filter((r) => SERVER_KEY.test(r.server_key)).map((r) => [btn(`🗂 ${r.server_key}`, `og:${r.server_key}`)]),
		[btn("🏠 Menu", "home")],
	]);
}

async function overview(ctx, key) {
	const row = await load(key);
	if (!row) return show(ctx, "Server tidak ditemukan.", [[btn("⬅️ Kembali", "of")]]);
	const doc = row.offsets_json;
	const native = Object.entries(doc.nativeRva ?? {}).map(([k, x]) => `${k} = ${x}`);
	const categories = Object.keys(doc).filter((k) => typeof doc[k] === "object" && `oc:${key}:${k}`.length <= 64);
	return show(ctx, `<b>🧩 ${html(key)}</b>\n🏷 Versi: <b>${html(row.version_label)}</b>\nDiubah: ${date(row.updated_at)}\nTotal: ${flatten(doc).size} nilai\n\n<b>nativeRva</b>\n<pre>${html(block(native, 2000) || "(kosong)")}</pre>\nKetuk kategori untuk melihat isinya.`, [
		[btn("✏️ Ubah/tambah nativeRva", `on:${key}`)],
		[btn("✏️ Ubah/tambah lainnya", `oe:${key}`), btn("📄 Unduh JSON", `od:${key}`)],
		...rows(categories.filter((k) => k !== "nativeRva").slice(0, 40).map((k) => btn(k, `oc:${key}:${k}`)), 2),
		[btn("⬅️ Kembali", "of"), btn("🏠 Menu", "home")],
	]);
}

async function category(ctx, key, name) {
	const row = await load(key);
	const value = row && Object.hasOwn(row.offsets_json, name) ? row.offsets_json[name] : null;
	if (!value) return overview(ctx, key);
	const lines = [...flatten({ [name]: value })].map(([k, x]) => `${k} = ${x}`);
	return show(ctx, `<b>${html(key)} · ${html(name)}</b>\n<pre>${html(block(lines))}</pre>`, [BACK(key)]);
}

/** Menghitung hasil perubahan dari pesan sumber (teks balasan atau file). */
async function build(source, kind, current, mode) {
	if (kind === "f") {
		let incoming;
		const text = await downloadFile(source.document.file_id, MAX_BYTES);
		try {
			incoming = JSON.parse(text.replace(/^\uFEFF/, ""));
		} catch (err) {
			throw new Error(`File bukan JSON yang valid: ${err.message}`);
		}
		if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) throw new Error("Isi file harus objek JSON { ... }");
		return validate(mode === "r" ? incoming : merge(current, incoming));
	}
	return validate(applyLines(current, source.text || "", kind === "n" ? "nativeRva." : ""));
}

const summary = (d) => [
	d.added.length && `➕ <b>Ditambah (${d.added.length})</b>\n<pre>${html(block(d.added, 900))}</pre>`,
	d.changed.length && `✏️ <b>Diubah (${d.changed.length})</b>\n<pre>${html(block(d.changed, 900))}</pre>`,
	d.removed.length && `🗑 <b>Dihapus (${d.removed.length})</b>\n<pre>${html(block(d.removed, 600))}</pre>`,
].filter(Boolean).join("\n") || "Tidak ada perbedaan.";

/** Pratinjau dikirim sebagai balasan ke pesan sumber, agar tombolnya tahu apa yang diterapkan. */
async function preview(ctx, message, kind, key) {
	const reply = (text, keyboard) => api("sendMessage", {
		chat_id: ctx.chatId, text, parse_mode: "HTML",
		reply_parameters: { message_id: message.message_id }, reply_markup: { inline_keyboard: keyboard },
	});
	try {
		const row = await load(key);
		const current = row?.offsets_json ?? {};
		const stamp = stampOf(row);
		const merged = diff(current, await build(message, kind, current, "m"));
		let text = `<b>👀 Pratinjau ${html(key)}</b>${row ? "" : " (server baru)"}\n\n${summary(merged)}`;
		const keyboard = [];
		if (merged.added.length + merged.changed.length + merged.removed.length) {
			keyboard.push([btn(kind === "f" ? "✅ Gabungkan" : "✅ Terapkan", `oa:m:${stamp}:${kind}:${key}`)]);
		}
		if (kind === "f" && row) {
			const replaced = await build(message, kind, current, "r").then((next) => diff(current, next), () => null);
			if (replaced) {
				keyboard.push([btn("♻️ Ganti semua", `oa:r:${stamp}:${kind}:${key}`)]);
				text += `\n\n♻️ <i>Ganti semua: ${replaced.removed.length} nilai lama akan dihapus.</i>`;
			}
		}
		keyboard.push([btn("✖️ Batal", `og:${key}`)]);
		text += "\n\n⚠️ Pengguna yang sedang aktif akan diminta login ulang (±1 menit).";
		return reply(text, keyboard);
	} catch (err) {
		return reply(`⚠️ ${html(err.message)}`, [BACK(key)]);
	}
}

async function apply(ctx, mode, stamp, kind, key) {
	const source = ctx.query.message.reply_to_message;
	if (!source || String(source.from?.id) !== ctx.adminId) return show(ctx, "Pesan sumber sudah tidak ada. Kirim ulang.", [BACK(key)]);
	const row = await load(key);
	const stale = () => show(ctx, "ℹ️ Data sudah berubah sejak pratinjau (atau sudah diterapkan). Kirim ulang bila perlu.", [BACK(key)]);
	if (stampOf(row) !== stamp) return stale();
	let next;
	try {
		next = await build(source, kind, row?.offsets_json ?? {}, mode);
	} catch (err) {
		return show(ctx, `⚠️ ${html(err.message)}`, [BACK(key)]);
	}
	const values = { offsets_json: next, updated_at: new Date().toISOString() };
	if (row) {
		await sendFile(ctx.chatId, `cadangan-${key}-${stamp}.json`, JSON.stringify(row.offsets_json, null, 2),
			`Cadangan ${key} sebelum diubah. Untuk membatalkan: kirim file ini lalu pilih "Ganti semua".`);
		const saved = db(await table().update(values).eq("server_key", key).eq("updated_at", row.updated_at).select("*"));
		if (!saved.length) return stale();
	} else {
		db(await table().insert({ server_key: key, ...values }).select("*"));
	}
	const d = diff(row?.offsets_json ?? {}, next);
	const version = (await load(key)).version_label;
	await audit("admin_offsets", { detail: { by: ctx.adminId, key, mode, added: d.added.length, changed: d.changed.length, removed: d.removed.length } });
	return show(ctx, `<b>✅ Offset ${html(key)} disimpan</b>\n🏷 Versi: <b>${html(version)}</b>\n➕ ${d.added.length} · ✏️ ${d.changed.length} · 🗑 ${d.removed.length}`, [BACK(key)]);
}

const HOWTO = "Satu baris satu nilai, lalu <b>balas pesan ini</b>.";

export async function offsetButton(ctx, data) {
	const [cmd, a, b, c, d] = data.split(":");
	switch (cmd) {
		case "of": return servers(ctx);
		case "og": return overview(ctx, a);
		case "oc": return category(ctx, a, b);
		case "on": return ask(ctx, `✏️ <b>nativeRva</b> (${html(a)})\n${HOWTO}\n\n<pre>systemData = 0x55cf738\nhapus namaLama</pre>\n#ofn:${html(a)}`);
		case "oe": return ask(ctx, `✏️ <b>Offset lain</b> (${html(a)})\n${HOWTO}\n\n<pre>playerData._gold = 0x60\nautoEnd.hero.hp = 0x138\nhapus kategori.nama</pre>\n#off:${html(a)}`);
		case "od": {
			const row = await load(a);
			if (row) await sendFile(ctx.chatId, `offsets-${a}.json`, JSON.stringify(row.offsets_json, null, 2), `Offset ${a}`);
			return;
		}
		case "oa": return apply(ctx, a, b, c, d);
		default: return servers(ctx);
	}
}

/** true bila pesan ini urusan offset. */
export async function offsetMessage(ctx, message) {
	if (message.document) {
		if (!/\.json$/i.test(message.document.file_name || "")) {
			await show(ctx, "Hanya file <code>.json</code> yang diterima.");
			return true;
		}
		const key = (message.caption || DEFAULT_KEY).trim();
		if (!SERVER_KEY.test(key)) await show(ctx, "Nama server di caption tidak valid (huruf, angka, _ . - maksimal 24).");
		else await preview(ctx, message, "f", key);
		return true;
	}
	const marker = message.reply_to_message?.from?.is_bot
		? /#of([fn]):([A-Za-z0-9_.-]{1,24})\s*$/.exec(message.reply_to_message.text || "")
		: null;
	if (!marker) return false;
	await preview(ctx, message, marker[1] === "n" ? "n" : "s", marker[2]);
	return true;
}
