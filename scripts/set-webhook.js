// Menghubungkan bot Telegram ke server Anda. Jalankan sekali setelah deploy.
// Pakai: npm run webhook -- https://project.vercel.app
// PERHATIAN: mengganti webhook lama bot tersebut.
const token = process.env.VIPBOT_TELEGRAM_TOKEN;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
const base = (process.argv[2] || "").replace(/\/+$/, "");

if (!token || !/^[A-Za-z0-9_-]{16,256}$/.test(secret || "") || !base.startsWith("https://")) {
	console.error("Butuh VIPBOT_TELEGRAM_TOKEN, TELEGRAM_WEBHOOK_SECRET (min. 16 huruf/angka), dan alamat https://");
	process.exit(1);
}

async function call(method, body) {
	const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	const json = await res.json();
	console.log(method, json.ok ? "OK" : `GAGAL: ${json.description}`);
	if (!json.ok) process.exitCode = 1;
}

await call("setWebhook", {
	url: `${base}/telegram`,
	secret_token: secret,
	allowed_updates: ["message", "callback_query"],
	drop_pending_updates: true,
});
await call("setMyCommands", {
	commands: [
		{ command: "menu", description: "Menu utama" },
		{ command: "baru", description: "Buat token: /baru @username hari perangkat" },
		{ command: "bantuan", description: "Cara pakai" },
		{ command: "id", description: "Lihat ID Telegram saya" },
	],
});
