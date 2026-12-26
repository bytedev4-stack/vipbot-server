// Alat admin berbasis TOKEN. PERHATIAN: bekerja pada database yang ditunjuk
// environment (bisa produksi).
// Pakai: node --env-file=.env.local scripts/admin.js <perintah> ...
//   create-account <hari> <batas_perangkat> [token]   (token dibuat otomatis bila kosong)
//   set-token <token_lama> <token_baru>
//   set-status <token> <active|suspended|banned|expired>
//   set-access-level <token> <true|false>   (flag fitur khusus; BUKAN syarat login)
//   set-device-limit <token> <n>
//   extend <token> <hari>
//   devices <token>
//   revoke-device <token> <device_id>
//   reauthorize-device <token> <device_id>
//   set-offsets <server_key> <file.json>    (default server_key semua akun: OriginalServer)
import fs from "node:fs";
import crypto from "node:crypto";
import { getSupabase, rpc, v } from "../lib/core.js";

const positive = (s) => {
	const n = Number(s);
	if (!Number.isInteger(n) || n < 1) throw new Error("Angka harus bilangan bulat positif");
	return n;
};

const daysFromNow = (d) => new Date(Date.now() + positive(d) * 86400_000).toISOString();
const newToken = () => crypto.randomBytes(24).toString("base64url");

async function accountId(token) {
	const a = await rpc("app_get_account", { p_token: v.token(token) });
	if (!a) throw new Error("Token tidak ditemukan");
	return a.id;
}

async function update(token, patch) {
	const { data, error } = await getSupabase()
		.from("vip_users")
		.update({ ...patch, updated_at: new Date().toISOString() })
		.eq("token", v.token(token))
		.select("id");
	if (error) throw new Error(error.message);
	if (!data.length) throw new Error("Token tidak ditemukan");
}

async function setDevice(token, device, action) {
	const r = await rpc("app_set_device_status", {
		p_account: await accountId(token), p_device: v.uuid(device), p_action: action, p_actor: "admin",
	});
	if (r.result !== "ok") throw new Error(r.result);
}

const commands = {
	async "create-account"(days, limit, token) {
		const value = token ? v.token(token) : newToken();
		const { error } = await getSupabase().from("vip_users").insert({
			token: value,
			expired: daysFromNow(days),
			device_limit: positive(limit),
			status: "active",
		});
		if (error) throw new Error(error.message);
		console.log("Akun dibuat. TOKEN (berikan ke pengguna):");
		console.log(value);
	},
	async "set-token"(oldToken, newValue) {
		await update(oldToken, { token: v.token(newValue) });
	},
	async "set-status"(token, status) {
		v.oneOf(status, ["active", "suspended", "banned", "expired"]);
		await update(token, { status, ...(status === "active" ? { is_banned: false } : {}) });
	},
	async "set-access-level"(token, value) {
		// Flag fitur khusus di userSession.accessLevel (client). Tidak memengaruhi boleh/tidaknya login.
		await update(token, { access_level: v.oneOf(value, ["true", "false"]) === "true" });
	},
	async "set-device-limit"(token, n) {
		await update(token, { device_limit: positive(n) });
	},
	async extend(token, days) {
		await update(token, { expired: daysFromNow(days) });
	},
	async devices(token) {
		console.table(await rpc("app_list_devices", { p_account: await accountId(token) }));
	},
	async "revoke-device"(token, device) {
		await setDevice(token, device, "revoke");
	},
	async "reauthorize-device"(token, device) {
		await setDevice(token, device, "reauthorize");
	},
	async "set-offsets"(serverKey, jsonFile) {
		// Dibaca semua akun lewat vip_users.access_server (bawaan semua akun: "OriginalServer").
		// Login.lua menolak masuk kalau hasilnya tidak punya tabel "nativeRva".
		let offsets;
		try {
			offsets = JSON.parse(fs.readFileSync(jsonFile, "utf8"));
		} catch (err) {
			throw new Error(`Gagal membaca/parse ${jsonFile}: ${err.message}`);
		}
		if (!offsets || typeof offsets !== "object" || Array.isArray(offsets)) {
			throw new Error("Isi file harus berupa objek JSON, misal { \"nativeRva\": { \"init\": \"0x10\" } }");
		}
		const { error } = await getSupabase()
			.from("game_offsets")
			.upsert({ server_key: serverKey, offsets_json: offsets, updated_at: new Date().toISOString() });
		if (error) throw new Error(error.message);
	},
};

const [name, ...args] = process.argv.slice(2);
if (!Object.hasOwn(commands, name ?? "")) {
	console.error("Perintah:", Object.keys(commands).join(", "));
	process.exit(1);
}
try {
	if (!process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error("SUPABASE_SERVICE_ROLE_KEY belum diisi");
	await commands[name](...args);
	console.log("Selesai.");
} catch (err) {
	console.error("Gagal:", err.message);
	process.exitCode = 1;
}
