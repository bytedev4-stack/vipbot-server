import { assertDbOk, audit, limit, rpc, v } from "../../lib/core.js";
import { requireSession } from "../../lib/auth.js";

// POST /device/revoke
export default async function ({ session: s, req, body, ip }) {
	const deviceId = v.uuid(body.device_id);
	const action = v.oneOf(body.action ?? "revoke", ["revoke", "reauthorize"]);
	// membatasi rotasi perangkat untuk mengakali batas perangkat
	await limit("device-change", s.account.id, 6, 86400);
	// account diambil dari session, bukan dari body
	assertDbOk(await rpc("app_set_device_status", {
		p_account: s.account.id, p_device: deviceId, p_action: action, p_actor: "user",
	}));
	await audit(`device_${action}`, { account: s.account.id, device: deviceId, ip });
	return {
		code: action === "revoke" ? "DEVICE_REVOKE_SUCCESS" : "DEVICE_REAUTHORIZED",
		message: action === "revoke" ? "Akses perangkat dicabut" : "Perangkat diizinkan kembali",
		data: { device_id: deviceId },
	};
}
