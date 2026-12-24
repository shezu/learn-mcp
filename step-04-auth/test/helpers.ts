import { env, exports } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";
import { COMPANY_CLAIM, createAuth } from "../src/auth/auth.ts";

export const base = env.BETTER_AUTH_URL;
export const resource = `${base}/mcp`;

// Copies of the identity documents the real apps publish (read on 2026-12-24).
export const claude = {
	client_id: "https://claude.ai/oauth/mcp-oauth-client-metadata",
	client_name: "Claude",
	client_uri: "https://claude.ai",
	redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
	grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
	response_types: ["code"],
	token_endpoint_auth_method: "none",
};
export const chatgpt = {
	client_id: "https://chatgpt.com/oauth/client.json",
	client_uri: "https://chatgpt.com/",
	redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
	client_name: "ChatGPT",
	token_endpoint_auth_method: "private_key_jwt",
	token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
	grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
	response_types: ["code"],
	token_endpoint_auth_signing_alg: "RS256",
	jwks_uri: "https://chatgpt.com/oauth/jwks.json",
};

// Who "Google" says is signing in.
let googleUser = { sub: "", email: "", name: "" };
/** Makes the next Google sign-ins come from this person. */
export function useGoogleAccount(name: string): void {
	const id = name.toLowerCase().replace(/[^a-z]/g, "");
	googleUser = { sub: `g-${id}`, email: `${id}@example.com`, name };
}

const encode = (value: object) => btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const decodePayload = (token: string) =>
	JSON.parse(atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;

/** Replaces the internet with the two apps' documents and Google's token endpoint. */
export function mockInternet(): void {
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
		const url = input instanceof Request ? input.url : String(input);
		if (url === claude.client_id) return Response.json(claude);
		if (url === chatgpt.client_id) return Response.json(chatgpt);
		if (url === "https://oauth2.googleapis.com/token") {
			const now = Math.floor(Date.now() / 1000);
			const claims = { ...googleUser, email_verified: true, iss: "https://accounts.google.com", aud: "test-google-client", iat: now, exp: now + 600 };
			return Response.json({ access_token: "google", token_type: "Bearer", expires_in: 600, id_token: `${encode({ alg: "RS256" })}.${encode(claims)}.x` });
		}
		throw new Error(`Unexpected request to ${url}`);
	});
}

/** A browser: it keeps cookies and never follows redirects by itself. */
export class Browser {
	private cookies = new Map<string, string>();
	private address = Math.floor(Math.random() * 250) + 1;

	async open(url: string, form?: Record<string, string>, origin: string = base): Promise<Response> {
		const headers = new Headers({
			"CF-Connecting-IP": `203.0.113.${this.address}`,
			// Better Auth redirects only page visits. To anything else it answers with JSON.
			Accept: "text/html",
			"Sec-Fetch-Mode": "navigate",
		});
		if (this.cookies.size) headers.set("Cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "));
		if (form) headers.set("Origin", origin);
		const response = await exports.default.fetch(
			new Request(new URL(url, base), { method: form ? "POST" : "GET", headers, body: form && new URLSearchParams(form), redirect: "manual" }),
		);
		for (const cookie of response.headers.getSetCookie()) {
			const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!;
			this.cookies.set(name!, value!);
		}
		return response;
	}
}

export const location = (response: Response) => new URL(response.headers.get("Location") ?? "missing:", base);

export async function authorizeUrl(client: { client_id: string; redirect_uris: string[] }): Promise<{ url: string; verifier: string }> {
	const verifier = crypto.randomUUID() + crypto.randomUUID();
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
	const query = new URLSearchParams({
		client_id: client.client_id,
		redirect_uri: client.redirect_uris[0]!,
		response_type: "code",
		scope: "openid profile offline_access",
		state: "app-state",
		resource,
		code_challenge: challenge,
		code_challenge_method: "S256",
	});
	return { url: `/api/auth/oauth2/authorize?${query}`, verifier };
}

/** From the app's first redirect, through Google, to the page after sign-in. */
export async function signIn(browser: Browser, client: typeof claude | typeof chatgpt) {
	const { url, verifier } = await authorizeUrl(client);
	const signInPage = location(await browser.open(url));
	expect(signInPage.pathname).toBe("/sign-in");
	const google = location(await browser.open(signInPage.href, {}));
	expect(google.host).toBe("accounts.google.com");
	expect(google.searchParams.get("redirect_uri")).toBe(`${base}/api/auth/callback/google`);
	const next = location(await browser.open(`/api/auth/callback/google?code=ok&state=${google.searchParams.get("state")}`));
	return { next, verifier };
}

export function requestToken(client: { client_id: string }, fields: Record<string, string>) {
	return exports.default.fetch(
		new Request(`${base}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "CF-Connecting-IP": `198.51.100.${Math.floor(Math.random() * 250) + 1}` },
			body: new URLSearchParams({ client_id: client.client_id, resource, ...fields }),
		}),
	);
}

export async function allow(browser: Browser, consent: URL, client: typeof claude | typeof chatgpt, verifier: string) {
	expect(consent.pathname).toBe("/consent");
	const callback = location(await browser.open(consent.href, { decision: "allow" }));
	expect(callback.origin + callback.pathname).toBe(client.redirect_uris[0]);
	expect(callback.searchParams.get("iss")).toBe(`${base}/api/auth`);
	const response = await requestToken(client, {
		grant_type: "authorization_code",
		code: callback.searchParams.get("code")!,
		redirect_uri: client.redirect_uris[0]!,
		code_verifier: verifier,
	});
	expect(response.status).toBe(200);
	return (await response.json()) as { access_token: string; refresh_token: string };
}

/** Signs a person in through Claude, as in real use, and returns their tokens. */
export async function connect(name: string) {
	useGoogleAccount(name);
	const browser = new Browser();
	const { next, verifier } = await signIn(browser, claude);
	return allow(browser, next, claude, verifier);
}

/** Signs any claims with the server's real key, to make a token for a chosen case. */
export async function signToken(claims: Record<string, unknown>): Promise<string> {
	const auth = createAuth({
		db: env.AUTH_DB,
		baseURL: base,
		secret: env.BETTER_AUTH_SECRET,
		googleClientId: "",
		googleClientSecret: "",
	});
	return (await auth.api.signJWT({ body: { payload: claims } })).token;
}

/** The KV key a note must have for this token's owner, written out here to check the layout. */
export function noteKey(token: string, id: string): string {
	const claims = decodePayload(token);
	return `org:${claims[COMPANY_CLAIM]}:user:${claims.sub}:note:${id}`;
}

/** An MCP 2026-07-28 request. Each one describes itself in _meta, with no session. */
export function mcpRequest(method: string, params: Record<string, unknown>, name?: string, token?: string): Request {
	const headers = new Headers({
		// Real requests always have a Host. The MCP handler checks it, to stop DNS rebinding.
		Host: new URL(resource).host,
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
		"MCP-Protocol-Version": "2026-07-28",
		"Mcp-Method": method,
	});
	if (name) headers.set("Mcp-Name", name);
	if (token) headers.set("Authorization", `Bearer ${token}`);
	const _meta = {
		"io.modelcontextprotocol/protocolVersion": "2026-07-28",
		"io.modelcontextprotocol/clientCapabilities": {},
	};
	return new Request(resource, {
		method: "POST",
		headers,
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta } }),
	});
}
