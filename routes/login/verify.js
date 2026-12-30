import { assertDbOk, audit, getConfig, getUserAgent, requestInfo, rpc, v } from "../../lib/core.js";
import { authenticate, bindDevice, issueToken, publicLicense } from "../../lib/auth.js";
import { notifyLogin, notifyNewDevice } from "../../lib/notify.js";
import { deviceName } from "../../lib/telegram.js";

// POST /login/verify
// Client hanya mengirim token. Server yang memutuskan: UserAgent -> account-id -> slot.
export default async function ({ req, body, ip }) {
	const cfg = getConfig();
	const token = v.token(body.token);
	const account = await authenticate({
		req,
		token,
		challengeId: v.uuid(body.challenge_id),
		nonceValue: v.nonce(body.nonce),
		ip,
	});

	// UserAgent baru otomatis menempati satu slot; ditolak bila slot penuh
	const bound = await bindDevice({ req, ip, account, label: deviceName(getUserAgent(req)) });
	const deviceId = bound.device_id;

	const access = issueToken("at");
	const refresh = issueToken("rt");
	const s = assertDbOk(await rpc("app_create_session", {
		p_account: account.id, p_device: deviceId,
		p_access_hash: access.hash, p_access_ttl: cfg.accessTtl,
		p_refresh_hash: refresh.hash, p_refresh_ttl: cfg.refreshTtl,
	}));

	if (bound.new) {
		await audit("device_registered", { account: account.id, device: deviceId, ip, detail: requestInfo(req) });
		await notifyNewDevice({ req, accountId: account.id, deviceId });
	}
	await audit("login_ok", {
		account: account.id, device: deviceId, ip,
		detail: {
			...requestInfo(req),
			session_id: s.session_id,
			access_expires_at: s.access_expires_at,
			refresh_expires_at: s.refresh_expires_at,
			device_label: bound.label ?? deviceName(getUserAgent(req)),
		},
	});
	await notifyLogin({ req, accountId: account.id, token, deviceId, session: s });

	return {
		code: "AUTH_SUCCESS",
		message: bound.new ? "Perangkat terdaftar, login berhasil" : "Login berhasil",
		data: {
			access_token: access.token,
			refresh_token: refresh.token,
			token_type: "Bearer",
			access_expires_at: s.access_expires_at,
			refresh_expires_at: s.refresh_expires_at,
			expires_in: cfg.accessTtl,
			account: account.id,
			device_reference: deviceId,
			new_device: bound.new,
			license: publicLicense(s.account),
		},
	};
}
