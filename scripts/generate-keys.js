// Membuat kunci RSA (tanda tangan jawaban lisensi) dan secret session. Ditulis ke file, bukan ke layar.
// Pakai: node scripts/generate-keys.js
// PERHATIAN: kunci baru berarti RESPONSE_PUBLIC_KEY di Login.lua juga harus diganti.
import crypto from "node:crypto";
import fs from "node:fs";

const file = `.env.keys.${new Date().toISOString().slice(0, 10)}`;
const response = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const modulus = Buffer.from(response.publicKey.export({ format: "jwk" }).n, "base64url").toString("hex");

fs.writeFileSync(
	file,
	[
		`SESSION_TOKEN_SECRET=${crypto.randomBytes(48).toString("base64url")}`,
		`RESPONSE_SIGNING_KEY=${response.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64")}`,
		"# Tempel nilai berikut ke RESPONSE_PUBLIC_KEY di Login.lua (public key, bukan rahasia):",
		`# ${modulus}`,
		"",
	].join("\n"),
	{ flag: "wx", mode: 0o600 },
);
console.log(`Kunci ditulis ke ${file}. Salin ke environment Vercel, simpan cadangan, lalu hapus file ini.`);
