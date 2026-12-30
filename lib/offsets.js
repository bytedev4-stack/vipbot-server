// Aturan isi game_offsets.offsets_json: validasi, gabung, ubah per baris, dan bandingkan.
export const SERVER_KEY = /^[A-Za-z0-9_.-]{1,24}$/;
export const MAX_BYTES = 100_000;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const HEX = /^-?0x[0-9a-f]{1,12}$/i;
const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);
const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

/** Melempar Error berisi penjelasan untuk admin bila ada isi yang tidak bisa dibaca Login.lua. */
export function validate(doc) {
	if (!isObject(doc)) throw new Error("Isi harus objek JSON { ... }");
	let count = 0;
	const walk = (value, path, depth) => {
		if (++count > 3000 || depth > 6) throw new Error("Data terlalu banyak atau terlalu dalam");
		if (Array.isArray(value)) return value.forEach((x, i) => walk(x, `${path}[${i}]`, depth + 1));
		if (isObject(value)) {
			for (const [key, x] of Object.entries(value)) {
				if (!NAME.test(key) || FORBIDDEN.has(key)) throw new Error(`Nama tidak valid: ${path}.${key}`);
				walk(x, path ? `${path}.${key}` : key, depth + 1);
			}
			return;
		}
		if (typeof value === "boolean" || Number.isSafeInteger(value)) return;
		if (typeof value !== "string" || value.length > 100 || /[\x00-\x1f\x7f]/.test(value)) {
			throw new Error(`Nilai tidak didukung: ${path}`);
		}
		if (/^-?0x/i.test(value) && !HEX.test(value)) throw new Error(`Hex salah tulis: ${path} = ${value}`);
	};
	walk(doc, "", 0);
	const native = doc.nativeRva;
	if (!isObject(native) || !Object.keys(native).length) {
		throw new Error("Tabel nativeRva wajib ada (tanpa itu semua pengguna ditolak)");
	}
	for (const [key, x] of Object.entries(native)) {
		if (!HEX.test(String(x)) && !Number.isSafeInteger(x)) throw new Error(`nativeRva.${key} harus angka atau hex (0x...)`);
	}
	if (Buffer.byteLength(JSON.stringify(doc)) > MAX_BYTES) throw new Error("Data terlalu besar");
	return doc;
}

/** Objek digabung bertingkat; nilai lain dan daftar diganti. */
export function merge(base, extra) {
	const out = { ...base };
	for (const [key, value] of Object.entries(extra)) {
		if (FORBIDDEN.has(key)) throw new Error(`Nama tidak valid: ${key}`);
		out[key] = isObject(value) && isObject(out[key]) ? merge(out[key], value) : value;
	}
	return out;
}

function parseValue(text) {
	if (text === "true" || text === "false") return text === "true";
	if (/^-?\d+$/.test(text)) return Number(text);
	if (/^[[{"]/.test(text)) {
		try {
			return JSON.parse(text);
		} catch {
			throw new Error(`JSON tidak valid: ${text}`);
		}
	}
	return text;
}

/** Baris "kategori.nama = nilai" atau "hapus kategori.nama". prefix dipasang di depan tiap nama. */
export function applyLines(base, text, prefix = "") {
	const doc = structuredClone(base);
	const lines = text.split("\n").map((s) => s.trim()).filter(Boolean);
	if (!lines.length) throw new Error("Tidak ada baris yang dikirim");
	for (const line of lines) {
		const remove = /^(?:hapus|delete)\s+([\w.]+)$/i.exec(line);
		const set = /^([\w.]+)\s*[=:]\s*(.+)$/.exec(line);
		if (!remove && !set) throw new Error(`Format salah: ${line}`);
		let name = (remove ?? set)[1];
		if (prefix && !name.startsWith(prefix)) name = prefix + name;
		const keys = name.split(".");
		if (keys.some((k) => !NAME.test(k) || FORBIDDEN.has(k))) throw new Error(`Nama tidak valid: ${name}`);
		const last = keys.pop();
		let node = doc;
		for (const key of keys) {
			if (!Object.hasOwn(node, key)) {
				if (remove) throw new Error(`Tidak ada: ${name}`);
				node[key] = {};
			}
			node = node[key];
			if (!isObject(node)) throw new Error(`${key} bukan kategori (${name})`);
		}
		if (remove) {
			if (!Object.hasOwn(node, last)) throw new Error(`Tidak ada: ${name}`);
			delete node[last];
		} else {
			node[last] = parseValue(set[2].trim());
		}
	}
	return doc;
}

export function flatten(doc, prefix = "", out = new Map()) {
	for (const [key, value] of Object.entries(doc)) {
		const path = prefix ? `${prefix}.${key}` : key;
		if (isObject(value)) flatten(value, path, out);
		else out.set(path, typeof value === "string" ? value : JSON.stringify(value));
	}
	return out;
}

export function diff(before, after) {
	const a = flatten(before);
	const b = flatten(after);
	return {
		added: [...b].filter(([k]) => !a.has(k)).map(([k, x]) => `${k} = ${x}`),
		changed: [...b].filter(([k, x]) => a.has(k) && a.get(k) !== x).map(([k, x]) => `${k}: ${a.get(k)} → ${x}`),
		removed: [...a.keys()].filter((k) => !b.has(k)),
	};
}
