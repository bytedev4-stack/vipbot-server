import { rpc } from "../../lib/core.js";
import { publicLicense } from "../../lib/auth.js";

// GET /device/me
export default async function ({ session: s, req, ip }) {
	const devices = await rpc("app_list_devices", { p_account: s.account.id });
	return {
		code: "DEVICE_INFO",
		message: "Informasi perangkat",
		data: { current_device: s.device_id, devices, license: publicLicense(s.account) },
	};
}
