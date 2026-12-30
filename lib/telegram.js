// Panggilan Telegram dan format teks, dipakai bot admin dan notifikasi.
const endpointUrl = (kind, path) => `https://api.telegram.org/${kind}bot${process.env.VIPBOT_TELEGRAM_TOKEN}/${path}`;

export async function api(method, body, retry = true) {
	const isForm = body instanceof FormData;
	const res = await fetch(endpointUrl("", method), {
		method: "POST",
		headers: isForm ? undefined : { "Content-Type": "application/json" },
		body: isForm ? body : JSON.stringify(body),
		signal: AbortSignal.timeout(5000),
	});
	let json;
	try {
		json = await res.json();
	} catch {
		throw new Error(`Telegram mengembalikan respons non-JSON (${res.status})`);
	}
	// Telegram dapat meminta jeda lebih dari 3 detik. Hormati retry_after agar antrean
	// notifikasi tidak langsung gagal ketika seluruh detail akun dikirim berurutan.
	const wait = Number(json.parameters?.retry_after ?? 0);
	if (retry && json.error_code === 429 && Number.isFinite(wait) && wait > 0 && wait <= 60) {
		await new Promise((done) => setTimeout(done, wait * 1000 + 150));
		return api(method, body, false);
	}
	// Menekan tombol yang sama dua kali menghasilkan "message is not modified": bukan masalah.
	if (!json.ok && !/not modified/.test(json.description || "")) {
		console.error("telegram api:", method, json.description || `HTTP ${res.status}`);
	}
	return json;
}

export async function sendFile(chatId, name, content, caption) {
	const form = new FormData();
	form.set("chat_id", String(chatId));
	form.set("caption", caption);
	form.set("document", new Blob([content], { type: "application/json" }), name);
	const res = await api("sendDocument", form);
	if (!res.ok) throw new Error("gagal mengirim file");
}

export async function downloadFile(fileId, maxBytes) {
	const info = await api("getFile", { file_id: fileId });
	if (!info.ok || (info.result.file_size ?? 0) > maxBytes) throw new Error("file tidak bisa diambil atau terlalu besar");
	const res = await fetch(endpointUrl("file/", info.result.file_path), { signal: AbortSignal.timeout(5000) });
	if (!res.ok) throw new Error("gagal mengunduh file");
	const text = await res.text();
	if (Buffer.byteLength(text) > maxBytes) throw new Error("file terlalu besar");
	return text;
}

// =========================================================
// Layar chat. ctx = { chatId, messageId } (messageId terisi bila berasal dari tombol)
// =========================================================
/** Mengganti isi pesan bila berasal dari tombol, selain itu mengirim pesan baru. */
export function show(ctx, text, keyboard = [[{ text: "🏠 Menu", callback_data: "home" }]]) {
	const body = {
		chat_id: ctx.chatId,
		text,
		parse_mode: "HTML",
		link_preview_options: { is_disabled: true },
		reply_markup: { inline_keyboard: keyboard },
	};
	return ctx.messageId ? api("editMessageText", { ...body, message_id: ctx.messageId }) : api("sendMessage", body);
}

/** Pertanyaan yang harus dibalas. Penanda "#..." di teks menyimpan konteksnya. */
export const ask = (ctx, text) =>
	api("sendMessage", { chat_id: ctx.chatId, text, parse_mode: "HTML", reply_markup: { force_reply: true } });

// =========================================================
// Format
// =========================================================
export const html = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export const btn = (text, data) => ({ text, callback_data: data });
export const rows = (list, perRow) => Array.from({ length: Math.ceil(list.length / perRow) }, (_, i) => list.slice(i * perRow, (i + 1) * perRow));

export const DAY = 86400_000;

export const who = (tg) => {
	if (!tg) return "<i>belum diisi</i>";
	return /^\d+$/.test(tg) ? `<a href="tg://user?id=${tg}">ID ${tg}</a>` : `@${html(tg)}`;
};

export const date = (value) =>
	new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
		.format(new Date(value)) + " WIB";

export function status(u) {
	if (u.is_banned || u.status === "banned") return { icon: "⛔", text: "Diblokir", code: "banned" };
	if (u.status === "suspended") return { icon: "⏸", text: "Ditangguhkan", code: "suspended" };
	if (u.status === "expired" || Date.parse(u.expired) <= Date.now()) return { icon: "⌛", text: "Kedaluwarsa", code: "expired" };
	return { icon: "🟢", text: "Aktif", code: "active" };
}

export function remaining(u) {
	const ms = Date.parse(u.expired) - Date.now();
	if (ms <= 0) return "habis";
	if (ms > 3650 * DAY) return "&gt;10 tahun";
	return ms < DAY ? `${Math.max(1, Math.floor(ms / 3600_000))} jam` : `${Math.floor(ms / DAY)} hari`;
}

export const cut = (s, n) => (String(s).length > n ? `${String(s).slice(0, n)}…` : String(s));
export const code = (s) => `<code>${html(s)}</code>`;
// Susunan semua pesan: judul + garis, lalu bagian-bagian berkotak yang dipisah baris kosong.
export const LINE = "━━━━━━━━━━━━━━━━";
export const head = (icon, title, ...notes) => [`${icon} <b>${title}</b>`, ...notes.filter(Boolean), LINE].join("\n");
export const page = (...parts) => parts.filter(Boolean).join("\n\n");
/** Satu baris data: ikon, nama tebal, nilai. value harus sudah aman untuk HTML. */
export const field = (icon, label, value) => `${icon} <b>${label}:</b> ${value}`;
/** Pesan pendek: judul lalu penjelasan. */
export const notice = (icon, title, ...lines) => page(head(icon, title), lines.filter(Boolean).join("\n"));

/** Kotak kutipan agar tiap bagian pesan terpisah jelas. */
export const box = (title, lines) => `<b>${title}</b>\n<blockquote>${lines.filter(Boolean).join("\n")}</blockquote>`;

/** "SM-A525F · Android 13" dari UserAgent Android; selain itu awal UserAgent. */
export function deviceName(ua) {
	const m = /Android ([\d.]+);(?: [a-z]{2}[-_][a-zA-Z]{2};)? ([^;)]+?)(?: Build\/|[;)])/.exec(ua || "");
	return m ? `${m[2]} · Android ${m[1]}` : cut(ua || "Tidak diketahui", 40);
}
