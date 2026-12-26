import { assertDbOk, audit, rpc, sha256, v } from "../../lib/core.js";
import { authenticate, issueDgm, publicLicense } from "../../lib/auth.js";
import { notifyNewDevice } from "../../lib/notify.js";

// POST /register/device
export default async function ({ req, body, ip }) {
	const account = await authenticate({
		token: v.token(body.token),
		challengeId: v.uuid(body.challenge_id),
		nonceValue: v.nonce(body.nonce),
		purpose: "register",
		ip,
	});
	const r = assertDbOk(await rpc("app_register_device", {
		p_account: account.id,
		p_install_key_hash: sha256(v.installKey(body.install_key)),
		p_label: v.label(body.device_label),
	}));
	await audit(r.new ? "device_registered" : "device_reissued", { account: account.id, device: r.device_id, ip });
	if (r.new) await notifyNewDevice({ req, accountId: account.id, deviceId: r.device_id });
	return {
		code: r.new ? "DEVICE_REGISTERED" : "DEVICE_REISSUED",
		message: r.new ? "Perangkat terdaftar" : "File perangkat diterbitkan ulang",
		data: {
			dgm: issueDgm({ accountId: account.id, deviceId: r.device_id }),
			account: account.id,
			device_reference: r.device_id,
			license: publicLicense(r.account),
		},
	};
}
