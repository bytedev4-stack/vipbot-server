// Membuat signing key Ed25519 (.dgm), RSA (jawaban lisensi), dan secret token. Menulis ke file, bukan ke layar.
// Pakai: node scripts/generate-keys.js [key_id]
import crypto from "node:crypto";
import fs from "node:fs";

const keyId = process.argv[2] || `k${new Date().toISOString().slice(0, 10).replaceAll("-", "")}`;
const file = `.env.keys.${keyId}`;
const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
const response = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const modulus = Buffer.from(response.publicKey.export({ format: "jwk" }).n, "base64url").toString("hex");
const b64 = (key, type) => key.export({ format: "der", type }).toString("base64");

fs.writeFileSync(
	file,
	[
		`DGM_ACTIVE_KEY_ID=${keyId}`,
		`DGM_PRIVATE_KEY=${b64(privateKey, "pkcs8")}`,
		`# Saat key ini kelak diganti, masukkan ke DGM_PUBLIC_KEYS: {"${keyId}":"${b64(publicKey, "spki")}"}`,
		`SESSION_TOKEN_SECRET=${crypto.randomBytes(48).toString("base64url")}`,
		`RESPONSE_SIGNING_KEY=${b64(response.privateKey, "pkcs8")}`,
		"# Tempel nilai berikut ke RESPONSE_PUBLIC_KEY di Login.lua (public key, bukan rahasia):",
		`# ${modulus}`,
		"",
	].join("\n"),
	{ flag: "wx", mode: 0o600 },
);
console.log(`Kunci ditulis ke ${file}. Salin ke environment Vercel, simpan cadangan, lalu hapus file ini.`);
