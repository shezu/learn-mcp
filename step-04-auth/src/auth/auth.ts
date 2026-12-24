import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { APIError, betterAuth } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { adminAc, memberAc } from "better-auth/plugins/organization/access";
import { isLocalUrl } from "../cors.ts";
import { fetchClientMetadata, isKnownAppUrl } from "./client-metadata.ts";
import { ensurePersonalCompany, findMembership, listCompanies } from "./companies.ts";

export type AuthConfig = {
	db: D1Database;
	/** This Worker's public address, for example https://learn-mcp-step-04.<account>.workers.dev */
	baseURL: string;
	secret: string;
	googleClientId: string;
	googleClientSecret: string;
};

/** The access-token claim that carries the company the user chose. A URL keeps it from clashing with standard claims. */
export const COMPANY_CLAIM = "https://stockroom.example/company_id";

/** The exact address tokens are issued for. A token for any other address is refused. */
export const mcpResource = (baseURL: string) => new URL("/mcp", baseURL).href;

function requireKnownRole(role: string): void {
	if (role !== "admin" && role !== "member") {
		throw new APIError("BAD_REQUEST", { message: "The role must be admin or member." });
	}
}

/**
 * Anyone can register an app under any name, "Claude" included. If they could also
 * choose any callback, one careless click on "Allow" would send them a way in. So a
 * registered app may only send people back to their own computer, Claude or ChatGPT.
 */
function requireKnownCallbacks(redirectUris: unknown): void {
	const known = (uri: unknown) => typeof uri === "string" && (isLocalUrl(uri) || isKnownAppUrl(uri));
	if (!Array.isArray(redirectUris) || !redirectUris.every(known)) {
		throw new APIError("BAD_REQUEST", {
			error: "invalid_redirect_uri",
			error_description: "Redirect URIs must be on localhost, claude.ai or chatgpt.com.",
		});
	}
}

/** Google's own tokens. Nothing here calls Google after sign-in, so don't keep them. */
const withoutGoogleTokens = { accessToken: null, refreshToken: null, idToken: null };

/**
 * Better Auth is both the sign-in system and the OAuth server that Claude and
 * ChatGPT talk to. Build it once per request, never at module level: Workers
 * do not let one request use I/O that another request started.
 */
export function createAuth(config: AuthConfig) {
	const { db, baseURL } = config;
	// Better Auth only warns about a weak secret. Every session and signing key depends on it, so stop instead.
	if (!config.secret || config.secret.length < 32) throw new Error("BETTER_AUTH_SECRET must be at least 32 characters.");

	return betterAuth({
		appName: "Stockroom",
		// Fixed, never read from the request's Host header, because it becomes the token issuer.
		baseURL,
		// Signs cookies and encrypts the token-signing private key stored in D1.
		secret: config.secret,
		database: db,

		// The only way to sign in. No passwords are stored, and Google has verified the email.
		socialProviders: {
			google: {
				clientId: config.googleClientId,
				clientSecret: config.googleClientSecret,
				// Always ask which Google account, so a tester can switch between two users.
				prompt: "select_account",
			},
		},

		// /token would hand out a second kind of token signed with the same key. Only OAuth may issue tokens.
		disabledPaths: ["/token"],

		// Counted in D1, because each Worker isolate has its own memory and would count separately.
		rateLimit: { enabled: true, storage: "database" },
		advanced: {
			// The header Cloudflare sets to the caller's address. Without it, all callers would share one limit.
			ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
		},

		hooks: {
			before: createAuthMiddleware(async (ctx) => {
				if (ctx.path === "/oauth2/register") requireKnownCallbacks(ctx.body?.redirect_uris);
			}),
		},

		databaseHooks: {
			account: {
				create: { before: async (account) => ({ data: { ...account, ...withoutGoogleTokens } }) },
				update: { before: async (account) => ({ data: { ...account, ...withoutGoogleTokens } }) },
			},
			session: {
				create: {
					// Runs at every sign-in, before the session is saved. It creates the personal
					// company on the first one, and repairs a first sign-in that stopped halfway.
					before: async (session) => {
						await ensurePersonalCompany(db, session.userId);
						const companies = await listCompanies(db, session.userId);
						// With one company there is nothing to choose. With several, the company page asks.
						const only = companies.length === 1 ? companies[0] : undefined;
						return { data: { ...session, activeOrganizationId: only?.id ?? null } };
					},
				},
			},
		},

		plugins: [
			// Signs access tokens and publishes the public keys at /api/auth/jwks.
			// The header option is off for the same reason as /token above.
			jwt({ disableSettingJwtHeader: true }),

			organization({
				// What each role may do to the company itself, such as inviting people.
				roles: { admin: adminAc, member: memberAc },
				creatorRole: "admin",
				// Better Auth always keeps a built-in "owner" role too. Stockroom has only two, so refuse others.
				organizationHooks: {
					beforeUpdateMemberRole: async ({ newRole }) => requireKnownRole(newRole),
					beforeCreateInvitation: async ({ invitation }) => requireKnownRole(invitation.role),
				},
				// Companies come from first sign-in here. Step 7 adds the rest of a company's life.
				allowUserToCreateOrganization: false,
			}),

			// The OAuth server. It also serves the discovery documents under /.well-known/.
			mcp({
				resource: mcpResource(baseURL),
				// Better Auth records that address in D1. Do it once per Worker, not on every request.
				resourceSeedScope: "process",
				loginPage: "/sign-in",
				consentPage: "/consent",
				// openid and profile say who signed in; offline_access gives the app a refresh
				// token. What a person may do is decided by their role, not by a scope.
				scopes: ["openid", "profile", "offline_access"],
				// People signing in through an app. No machine-to-machine tokens.
				grantTypes: ["authorization_code", "refresh_token"],
				accessTokenExpiresIn: 60 * 60,
				// A refresh token works once. Reusing an old one is treated as theft.
				refreshTokenReuseInterval: 0,

				// Dynamic Client Registration: the fallback for apps with no metadata document.
				// Anyone can call it, so it is rate limited and gives no scope beyond the ones above.
				allowDynamicClientRegistration: true,
				allowUnauthenticatedClientRegistration: true,
				clientRegistrationDefaultScopes: ["openid", "profile", "offline_access"],
				// Desktop tools often leave out their type. Work it out from their localhost callback.
				clientRegistrationDefaultApplicationType: "infer",
				rateLimit: { register: { window: 60, max: 5 } },
				// Signed-in users can't create or manage OAuth clients themselves.
				clientPrivileges: () => false,

				// The step between signing in and consent: which company is this connection for?
				postLogin: {
					page: "/select-company",
					shouldRedirect: async ({ user, session, isContinuation }) => {
						const companies = await listCompanies(db, user.id);
						// The saved choice may be a company this person has since been removed from.
						if (!companies.some((company) => company.id === session.activeOrganizationId)) return true;
						return !isContinuation && companies.length > 1;
					},
					// Stored with the consent and the refresh token, so a token keeps one company for life.
					consentReferenceId: async ({ user, session }) => {
						const companyId = session.activeOrganizationId;
						if (typeof companyId !== "string" || !(await findMembership(db, user.id, companyId))) {
							throw new APIError("FORBIDDEN", { message: "Choose a company you belong to." });
						}
						return companyId;
					},
				},

				// Runs whenever a token is issued, refreshes included, so a removed member can't renew.
				customAccessTokenClaims: async ({ user, referenceId }) => {
					if (!user || !referenceId || !(await findMembership(db, user.id, referenceId))) {
						throw new APIError("BAD_REQUEST", {
							error: "invalid_grant",
							error_description: "You are no longer a member of this company. Connect again.",
						});
					}
					return { [COMPANY_CLAIM]: referenceId };
				},
			}),

			// Client ID Metadata Documents: how Claude and ChatGPT say who they are.
			cimd({
				fetchClientMetadataResource: fetchClientMetadata,
				isMetadataDocumentUrlAllowed: isKnownAppUrl,
				// The checks the 2026-07-28 MCP spec asks for.
				metadataProfile: "mcp-2026-07-28",
			}),
		],
	});
}

export type Auth = ReturnType<typeof createAuth>;
