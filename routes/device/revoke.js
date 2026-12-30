import { ApiError, assertDbOk, audit, getSupabase, limit, requestInfo, rpc, v } from "../../lib/core.js";
import { notifyDeviceChange } from "../../lib/notify.js";

// POST /device/revoke
export default async function ({ session: s, req, body, ip }) {
	const deviceId = v.uuid(body.device_id);
	const action = v.oneOf(body.action ?? "revoke", ["revoke", "reauthorize"]);
	// membatasi rotasi perangkat untuk mengakali batas perangkat
	await limit("device-change", s.account.id, 6, 86400);
	// perangkat yang diblokir admin tidak boleh dibuka lagi oleh pengguna
	if (action === "reauthorize") {
		const { data, error } = await getSupabase().from("vip_users").select("device_list").eq("id", s.account.id).maybeSingle();
		if (error) throw new Error(`vip_users: ${error.message}`);
		if (data?.device_list?.find((d) => d.id === deviceId)?.revoked_by === "admin") {
			throw new ApiError("DEVICE_REVOKED", { accountId: s.account.id, deviceId, note: "Mencoba membuka perangkat yang diblokir admin" });
		}
	}
	// account diambil dari session, bukan dari body
	assertDbOk(await rpc("app_set_device_status", {
		p_account: s.account.id, p_device: deviceId, p_action: action, p_actor: "user",
	}));
	await audit(`device_${action}`, {
		account: s.account.id, device: deviceId, ip,
		detail: { ...requestInfo(req), actor: "user" },
	});
	await notifyDeviceChange({ req, accountId: s.account.id, deviceId, action });
	return {
		code: action === "revoke" ? "DEVICE_REVOKE_SUCCESS" : "DEVICE_REAUTHORIZED",
		message: action === "revoke" ? "Akses perangkat dicabut" : "Perangkat diizinkan kembali",
		data: { device_id: deviceId },
	};
}
