import { ApiError, assertDbOk, audit, getUserAgent, limit, requestInfo, rpc } from "../../lib/core.js";
import { issueToken, verifyToken } from "../../lib/auth.js";
import { date } from "../../lib/telegram.js";

// POST /login/refresh
export default async function ({ req, body, ip, cfg }) {
	const oldHash = verifyToken(body.refresh_token, "rt");
	await limit("refresh-token", oldHash, 5, 60);
	const access = issueToken("at");
	const refresh = issueToken("rt");
	const result = await rpc("app_refresh_session", {
		p_refresh_hash: oldHash, p_new_access_hash: access.hash,
		p_access_ttl: cfg.accessTtl, p_new_refresh_hash: refresh.hash,
		p_user_agent: getUserAgent(req),
	});
	if (result?.result === "reused") {
		throw new ApiError("REFRESH_REUSED", {
			accountId: result.account_id, deviceId: result.device_id,
			note: `Token lama ini sudah dipakai pada ${date(result.used_at)}; sesi dibatalkan`,
		});
	}
	const s = assertDbOk(result, { invalid: "TOKEN_INVALID", expired: "TOKEN_EXPIRED", revoked: "SESSION_REVOKED", ua_mismatch: "DEVICE_UNKNOWN" });
	await audit("session_refresh", {
		account: s.account_id ?? s.account?.id ?? null,
		device: s.device_id ?? null,
		ip,
		detail: { ...requestInfo(req), access_expires_at: s.access_expires_at, refresh_expires_at: s.refresh_expires_at },
	}).catch((err) => console.error("audit:", err?.message));
	return {
		code: "TOKEN_REFRESHED",
		message: "Token diperbarui",
		data: {
			access_token: access.token,
			refresh_token: refresh.token,
			token_type: "Bearer",
			access_expires_at: s.access_expires_at,
			refresh_expires_at: s.refresh_expires_at,
			expires_in: cfg.accessTtl,
		},
	};
}
