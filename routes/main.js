// GET /main?v=VERSI&ts=UNIX&nonce=HEX&sig=HEX
// Header: Sign-Client, Authorization: Bearer <access_token>, x-user, x-package
// Router sudah memeriksa: bukan browser -> metode -> Sign-Client -> batas IP -> sesi.
import { ApiError, audit, getHeader, getSupabase, limit, requestInfo } from "../lib/core.js";
import { issueMainTicket, outdatedError, signResponse, validClientSignature } from "../lib/guard.js";
import { notifyMain } from "../lib/notify.js";
import { status } from "../lib/telegram.js";
import { ALLOWED_PACKAGES, ALLOWED_VERSIONS, MAX_CLOCK_SKEW_SEC, RESPONSE_SERVER } from "../lib/settings.js";

// [nama untuk laporan, bentuk yang diterima]
const FORMAT = {
	user: ["x-user", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/],
	pkg: ["x-package", /^(?=.{3,100}$)[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/],
	version: ["v", /^\d{1,4}(\.\d{1,4}){0,3}$/],
	ts: ["ts", /^\d{10}$/],
	nonce: ["nonce", /^[0-9a-f]{32,64}$/],
	sig: ["sig", /^[0-9a-f]{64}$/],
};
const QUERY = { v: "version", ts: "ts", nonce: "nonce", sig: "sig" };
// ditambahkan oleh rewrite Vercel, bukan dari client
const REWRITE_PARAMS = ["__path", "path"];

const STATUS_ERRORS = { banned: "ACCOUNT_BANNED", suspended: "ACCOUNT_SUSPENDED", expired: "LICENSE_EXPIRED" };

/** Mengambil input dan mengembalikan daftar bagian yang tidak sah. */
function readInput(req) {
	const params = new URL(req.url, "http://server").searchParams;
	const input = { user: getHeader(req.headers, "x-user"), pkg: getHeader(req.headers, "x-package") };
	for (const [key, name] of Object.entries(QUERY)) {
		const values = params.getAll(key);
		input[name] = values.length === 1 ? values[0] : ""; // parameter ganda ditolak
	}
	const bad = Object.entries(FORMAT).filter(([name, [, regex]]) => !regex.test(input[name])).map(([, [label]]) => label);
	if ([...params.keys()].some((k) => !Object.hasOwn(QUERY, k) && !REWRITE_PARAMS.includes(k))) bad.push("parameter tak dikenal");
	return { input, bad };
}

export default async function ({ req, ip, session }) {
	const accountId = session.account.id;
	const deviceId = session.device_id;
	const fail = (code, extra) => new ApiError(code, { accountId, deviceId, ...extra });

	await limit("main-account", accountId, 10, 60);

	// 1. bentuk data
	const { input, bad } = readInput(req);
	if (bad.length) throw fail("MAIN_BAD_REQUEST", { note: `Tidak valid: ${bad.join(", ")}` });

	// 2. kecocokan data
	if (input.user !== accountId) throw fail("MAIN_USER_MISMATCH", { note: "x-user berbeda dengan akun pemilik sesi" });
	if (!ALLOWED_PACKAGES.includes(input.pkg)) throw fail("MAIN_PACKAGE_REJECTED", { note: `Package: ${input.pkg}` });
	const now = Math.floor(Date.now() / 1000);
	if (Math.abs(now - Number(input.ts)) > MAX_CLOCK_SKEW_SEC) {
		throw fail("MAIN_TIMESTAMP_INVALID", { note: `Selisih jam ${now - Number(input.ts)} detik`, data: { server_time: now } });
	}

	// 3. akun dan perangkat diperiksa ulang langsung dari database
	const { data: user, error } = await getSupabase().from("vip_users").select("*").eq("id", accountId).maybeSingle();
	if (error) throw new Error(`vip_users: ${error.message}`);
	if (!user) throw fail("INVALID_CREDENTIALS");
	const state = status(user).code;
	if (state !== "active") throw fail(STATUS_ERRORS[state]);
	if (user.device_list?.find((d) => d.id === deviceId)?.status !== "active") throw fail("DEVICE_REVOKED");

	// 4. signature, lalu nonce sekali pakai (hanya dicatat bila signature sah)
	if (!validClientSignature(user.token, input)) throw fail("MAIN_SIGNATURE_INVALID");
	try {
		await limit("main-nonce", `${accountId}|${input.nonce}`, 1, 86400);
	} catch (err) {
		if (err.code === "RATE_LIMITED") throw fail("MAIN_REPLAY");
		throw err;
	}

	// 5. versi
	if (!ALLOWED_VERSIONS.includes(input.version)) throw outdatedError(input.version, { accountId, deviceId });

	const data = signResponse({
		nonce: input.nonce, // mengikat jawaban ke permintaan ini
		account: accountId,
		device_reference: deviceId,
		package: input.pkg,
		version: input.version,
		response: RESPONSE_SERVER,
		main_ticket: issueMainTicket(session.session_id, input.version),
		server_time: now,
	});

	// riwayat gagal dicatat tidak boleh menggagalkan pengguna yang sah
	await audit("main_ok", { account: accountId, device: deviceId, ip, detail: { ...requestInfo(req), versi: input.version, pkg: input.pkg } })
		.catch((err) => console.error("audit:", err?.message));
	await notifyMain({ req, accountId, deviceId, response: RESPONSE_SERVER });

	return { code: "MAIN_OK", message: RESPONSE_SERVER, data };
}
