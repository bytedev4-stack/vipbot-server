import { assertDbOk, limit, rpc } from "../../lib/core.js";
import { issueToken, verifyToken } from "../../lib/auth.js";

// POST /login/refresh
export default async function ({ body, ip, cfg }) {
	const oldHash = verifyToken(body.refresh_token, "rt");
	await limit("refresh-token", oldHash, 5, 60);
	const access = issueToken("at");
	const refresh = issueToken("rt");
	const s = assertDbOk(
		await rpc("app_refresh_session", {
			p_refresh_hash: oldHash, p_new_access_hash: access.hash,
			p_access_ttl: cfg.accessTtl, p_new_refresh_hash: refresh.hash,
		}),
		{ invalid: "TOKEN_INVALID", expired: "TOKEN_EXPIRED", revoked: "SESSION_REVOKED", reused: "REFRESH_REUSED" },
	);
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
