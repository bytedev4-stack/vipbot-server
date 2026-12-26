import { ApiError, assertDbOk, audit, rpc, v } from "../../lib/core.js";
import { authenticate, issueDgm, issueToken, publicLicense, verifyDgm } from "../../lib/auth.js";
import { notifyLogin } from "../../lib/notify.js";

// POST /login/verify
export default async function ({ req, body, ip, cfg }) {
	const token = v.token(body.token);
	const account = await authenticate({
		token,
		challengeId: v.uuid(body.challenge_id),
		nonceValue: v.nonce(body.nonce),
		purpose: "login",
		ip,
	});

	const dgm = verifyDgm(body.dgm);
	if (dgm.account_reference !== account.id) {
		await audit("dgm_account_mismatch", { account: account.id, ip });
		throw new ApiError("DGM_ACCOUNT_MISMATCH");
	}

	const access = issueToken("at");
	const refresh = issueToken("rt");
	const s = assertDbOk(await rpc("app_create_session", {
		p_account: account.id, p_device: dgm.device_reference,
		p_access_hash: access.hash, p_access_ttl: cfg.accessTtl,
		p_refresh_hash: refresh.hash, p_refresh_ttl: cfg.refreshTtl,
	}));

	await audit("login_ok", { account: account.id, device: dgm.device_reference, ip });
	await notifyLogin({ req, accountId: account.id, token, deviceId: dgm.device_reference, session: s });

	const data = {
		access_token: access.token,
		refresh_token: refresh.token,
		token_type: "Bearer",
		access_expires_at: s.access_expires_at,
		refresh_expires_at: s.refresh_expires_at,
		expires_in: cfg.accessTtl,
		account: account.id,
		device_reference: dgm.device_reference,
		license: publicLicense(s.account),
	};
	// perpanjang file perangkat sebelum habis (juga memindahkannya ke signing key aktif)
	const nearExpiry = dgm.expires_at - Math.floor(Date.now() / 1000) < cfg.dgmRenewBefore;
	if (nearExpiry || dgm.key_id !== process.env.DGM_ACTIVE_KEY_ID) {
		data.renewed_dgm = issueDgm({ accountId: account.id, deviceId: dgm.device_reference });
	}
	return { code: "AUTH_SUCCESS", message: "Autentikasi berhasil", data };
}
