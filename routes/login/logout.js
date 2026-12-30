import { audit, requestInfo, rpc } from "../../lib/core.js";
import { requireSession } from "../../lib/auth.js";

// POST /login/logout
export default async function ({ session: s, req, ip }) {
	await rpc("app_revoke_session", { p_session: s.session_id });
	await audit("logout", {
		account: s.account.id, device: s.device_id, ip,
		detail: requestInfo(req),
	});
	return { code: "LOGOUT_SUCCESS", message: "Berhasil logout" };
}
