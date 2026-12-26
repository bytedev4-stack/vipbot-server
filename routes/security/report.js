// POST /security/report  (dikirim Login.lua saat mendeteksi manipulasi)
import { audit, rpc } from "../../lib/core.js";
import { securityAlert } from "../../lib/notify.js";

export default async function ({ req, body, session }) {
	const reason = String(body.reason ?? "").replace(/[^\w .-]/g, "").slice(0, 80) || "tidak disebut";
	await rpc("app_revoke_session", { p_session: session.session_id });
	await audit("client_tamper", { account: session.account.id, device: session.device_id, detail: { reason } });
	await securityAlert("CLIENT_TAMPER", { req, accountId: session.account.id, deviceId: session.device_id, note: reason });
	return { code: "REPORTED", message: "Laporan diterima" };
}
