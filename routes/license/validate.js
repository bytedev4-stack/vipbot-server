import crypto from "node:crypto";
import fs from "node:fs/promises";
import { ApiError, getHeader, limit, requireEnv, rpc } from "../../lib/core.js";
import { publicLicense } from "../../lib/auth.js";

// Offset bawaan. Baris di tabel game_offsets (server_key = access_server) menimpanya.
const OFFSETS_TABLE = {
	common: {
		classHeader: "0x10",
		dictEntries: "0x18",
		attrContainer: "0x38",
		skillContainer: "0x88",
		skillElementPtr: "0x50",
	},
	skillConfig: {
		field_0xe0: "0xe0",
		field_0xe4: "0xe4",
		field_0xf0: "0xf0",
	},
	staticFieldsOffset: "0xA8",
};

// File data untuk script. Hash-nya ikut ditandatangani, sehingga script menolak isi yang diubah.
const DATA_FILES = ["config.json", "lang.json", "hero.json", "preset.json"];

async function hashDataFiles() {
	const entries = await Promise.all(DATA_FILES.map(async (name) => {
		const data = await fs.readFile(new URL(`../../files/vip/${name}`, import.meta.url));
		return [name, crypto.createHash("sha256").update(data).digest("hex")];
	}));
	return Object.fromEntries(entries);
}

/**
 * Menandatangani jawaban lisensi (RSA-SHA256) agar client dapat menolak jawaban palsu.
 * RSA dipilih karena verifikasinya cukup ringan untuk Lua murni di GameGuardian.
 */
function signResponse(payload) {
	const key = crypto.createPrivateKey({
		key: Buffer.from(requireEnv("RESPONSE_SIGNING_KEY"), "base64"), format: "der", type: "pkcs8",
	});
	const signed = JSON.stringify(payload);
	return { signed, signature: crypto.sign("sha256", Buffer.from(signed, "utf8"), key).toString("hex") };
}

// GET /license/validate
export default async function ({ session: s, req, ip }) {
	const clientNonce = getHeader(req.headers, "x-nonce");
	if (!/^[0-9a-f]{64}$/.test(clientNonce)) throw new ApiError("INVALID_REQUEST");
	await limit("license-account", s.account.id, 120, 60);
	const custom = await rpc("app_get_offsets", { p_server: s.account.access_server });
	const files = await hashDataFiles();
	return {
		code: "LICENSE_VALID",
		message: "Lisensi aktif",
		data: signResponse({
			nonce: clientNonce, // membuat jawaban lama tidak bisa diputar ulang
			account: s.account.id,
			device_reference: s.device_id,
			license: publicLicense(s.account),
			offsets: custom?.offsets || OFFSETS_TABLE,
			offsets_version: custom?.version || "bawaan",
			files,
		}),
	};
}
