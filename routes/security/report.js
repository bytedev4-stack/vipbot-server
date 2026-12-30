// POST /security/report  (dikirim Login.lua saat mendeteksi manipulasi)
import { audit, rpc } from "../../lib/core.js";
import { securityAlert } from "../../lib/notify.js";

// kode yang dikirim Login.lua -> arti, untuk dibaca admin
const REASONS = {
	T1: "Integritas fungsi gagal",
	T2: "Data penting diubah",
	T3: "Flag login diubah paksa",
	T4: "Status login tidak valid",
	T5: "Status otorisasi diubah paksa",
	T6: "Status sudah terisi sebelum login (hook)",
	T7: "Verifikasi tanda tangan gagal",
};

export default async function ({ req, body, session }) {
	const sent = String(body.reason ?? "").replace(/[^\w .-]/g, "").slice(0, 80);
	const reason = Object.hasOwn(REASONS, sent) ? `${sent} - ${REASONS[sent]}` : sent || "tidak disebut";
	await rpc("app_revoke_session", { p_session: session.session_id });
	await audit("client_tamper", { account: session.account.id, device: session.device_id, detail: { reason } });
	await securityAlert("CLIENT_TAMPER", { req, accountId: session.account.id, deviceId: session.device_id, note: reason });
	return { code: "REPORTED", message: "Laporan diterima" };
}
