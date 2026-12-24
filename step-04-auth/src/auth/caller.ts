import { requireMcpAuth } from "@better-auth/mcp";
import { type AuthInfo, bearerAuthChallengeResponse, OAuthError, OAuthErrorCode } from "@modelcontextprotocol/server";
import { type Auth, COMPANY_CLAIM, mcpResource } from "./auth.ts";
import { findMembership, type Role } from "./companies.ts";

/** Who is calling, for one request. Tools get this from the server, never from their input. */
export type Caller = {
	userId: string;
	/** The company chosen when the app was connected, from the verified token. */
	companyId: string;
	/** The caller's role in that company right now, from the membership table. */
	role: Role;
};

/**
 * Lets a request through to the MCP server only with a valid token from someone
 * who is still in the company the token names.
 *
 * requireMcpAuth checks the signature, issuer, audience and expiry. Without a
 * valid token it answers 401, with a WWW-Authenticate header pointing to the
 * discovery document. That header is what makes Claude and ChatGPT open sign-in.
 */
export function requireCaller(
	auth: Auth,
	db: D1Database,
	baseURL: string,
	serve: (request: Request, authInfo: AuthInfo) => Promise<Response>,
): (request: Request) => Promise<Response> {
	const resource = mcpResource(baseURL);
	return requireMcpAuth(
		auth,
		async (request, claims) => {
			const userId = claims.sub;
			const companyId = claims[COMPANY_CLAIM];
			// The token proves who connected and for which company. It can be an hour old, so
			// ask the database whether they still belong there, and as what, on every request.
			const membership =
				typeof userId === "string" && typeof companyId === "string" ? await findMembership(db, userId, companyId) : null;
			if (!userId || !membership) {
				// 401 rather than 403: this token will never work again, so the app should
				// stop using it and have the person connect again.
				return bearerAuthChallengeResponse(
					new OAuthError(OAuthErrorCode.InvalidToken, "You are no longer a member of this company. Connect again."),
					{ resourceMetadataUrl: new URL("/.well-known/oauth-protected-resource/mcp", baseURL).href },
				);
			}

			const caller: Caller = { userId, companyId: membership.id, role: membership.role };
			return serve(request, {
				token: "", // Already checked. Tools have no use for it, so it goes no further.
				clientId: String(claims.azp),
				scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
				expiresAt: claims.exp,
				resource: new URL(resource),
				extra: { caller },
			});
		},
		{ resource },
	);
}

/** The caller requireCaller verified. Without one, no MCP server is built at all. */
export function callerFrom(authInfo: AuthInfo | undefined): Caller {
	const caller = authInfo?.extra?.caller;
	if (!caller) throw new Error("The MCP server was called without a verified caller.");
	return caller as Caller;
}
