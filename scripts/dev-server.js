// Server lokal yang meniru Vercel: semua permintaan diteruskan ke router yang sama.
// Pakai: node --env-file=.env.local scripts/dev-server.js
import http from "node:http";
import { pathToFileURL } from "node:url";
import router from "../lib/router.js";

export async function createServer() {
	return http.createServer(async (req, res) => {
		res.status = (code) => ((res.statusCode = code), res);
		res.json = (obj) => {
			res.setHeader("Content-Type", "application/json; charset=utf-8");
			res.end(JSON.stringify(obj));
		};
		const chunks = [];
		let size = 0;
		for await (const c of req) {
			size += c.length;
			if (size > 300_000) return res.status(413).json({ success: false, code: "PAYLOAD_TOO_LARGE" });
			chunks.push(c);
		}
		const raw = Buffer.concat(chunks).toString("utf8");
		Object.defineProperty(req, "body", { get: () => (raw ? JSON.parse(raw) : undefined) });
		await router(req, res);
	});
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	const port = Number(process.env.PORT || 3000);
	// Default 127.0.0.1 (hanya PC ini). Set HOST=0.0.0.0 agar bisa diakses dari LAN.
	const host = process.env.HOST || "127.0.0.1";
	(await createServer()).listen(port, host, () => console.log(`Mendengarkan di http://${host}:${port}`));
}
