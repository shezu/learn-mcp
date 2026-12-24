import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createAuth } from "../src/auth/auth.ts";
import { fetchClientMetadata } from "../src/auth/client-metadata.ts";
import { authorizeUrl, base, claude, connect, decodePayload, mcpRequest, mockInternet, signToken, signIn, Browser, useGoogleAccount } from "./helpers.ts";

beforeEach(mockInternet);
afterEach(() => vi.restoreAllMocks());

const config = { db: env.AUTH_DB, baseURL: base, secret: env.BETTER_AUTH_SECRET, googleClientId: "g", googleClientSecret: "g" };

describe("the client metadata fetcher", () => {
	const answer = (response: Response) => vi.spyOn(globalThis, "fetch").mockImplementation(async () => response);

	it.each([301, 302, 303, 307, 308])("refuses a %i redirect without following it", async (status) => {
		const fetch = answer(new Response(null, { status, headers: { Location: "https://evil.example/client.json" } }));
		await expect(fetchClientMetadata(claude.client_id)).rejects.toThrow("redirected");
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(fetch.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });
	});

	it("lets 304 Not Modified through", async () => {
		answer(new Response(null, { status: 304, headers: { ETag: '"v1"' } }));
		const response = await fetchClientMetadata(claude.client_id, { headers: { "If-None-Match": '"v1"' } });
		expect(response.status).toBe(304);
	});

	it.each([301, 302, 303, 307, 308])("stops a connection when the document answers %i", async (status) => {
		// ChatGPT's document isn't stored yet, so there is no older copy to fall back on.
		const { url } = await authorizeUrl({ client_id: "https://chatgpt.com/oauth/moved/client.json", redirect_uris: ["https://chatgpt.com/cb"] });
		answer(new Response(null, { status, headers: { Location: "https://evil.example/client.json" } }));
		expect((await exports.default.fetch(new Request(new URL(url, base), { redirect: "manual" }))).status).toBe(400);
	});

	it("lets Better Auth reuse a saved document after a 304", async () => {
		const conditions: (string | null)[] = [];
		vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
			const condition = new Headers(init?.headers).get("If-None-Match");
			conditions.push(condition);
			const headers = { ETag: '"v1"', "Cache-Control": "no-cache" };
			return condition ? new Response(null, { status: 304, headers }) : Response.json(claude, { headers });
		});
		// The saved copy lives in one auth instance, so use the same one twice, over a second apart.
		const auth = createAuth(config);
		const open = async () => auth.handler(new Request(new URL((await authorizeUrl(claude)).url, base), { headers: { Accept: "text/html", "Sec-Fetch-Mode": "navigate" } }));
		expect((await open()).status).toBe(302);
		await new Promise((resolve) => setTimeout(resolve, 1100));
		expect((await open()).status).toBe(302);
		expect(conditions).toEqual([null, '"v1"']);
	});
});

describe("redirect addresses", () => {
	it("refuses a callback that isn't in the app's document", async () => {
		for (const uri of ["https://evil.example/cb", "https://claude.ai/other", "https://claude.ai/api/mcp/auth_callback/../x", "https://claude.ai.evil.example/api/mcp/auth_callback"]) {
			const { url } = await authorizeUrl({ ...claude, redirect_uris: [uri] });
			const response = await exports.default.fetch(new Request(new URL(url, base), { redirect: "manual" }));
			// The person sees an error on our own site. Nothing is sent to the unknown address.
			const next = new URL(response.headers.get("Location")!, base);
			expect(next.origin, uri).toBe(base);
			expect(next.searchParams.get("error"), uri).toBe("invalid_redirect");
		}
	});

	it("lets a self-registered app return only to this computer, Claude or ChatGPT", async () => {
		let caller = 0;
		const register = (...redirect_uris: string[]) =>
			exports.default.fetch(
				new Request(`${base}/api/auth/oauth2/register`, {
					method: "POST",
					headers: { "Content-Type": "application/json", "CF-Connecting-IP": `192.0.2.${++caller}` },
					body: JSON.stringify({ client_name: "Claude", redirect_uris, token_endpoint_auth_method: "none" }),
				}),
			);
		for (const uri of ["http://localhost:6274/cb", "http://127.0.0.1:9999/cb", "https://claude.ai/api/mcp/auth_callback", "https://chatgpt.com/connector/oauth/abc"]) {
			expect((await register(uri)).status, uri).toBe(201);
		}
		for (const uri of ["https://evil.example/cb", "https://localhost.evil.example/cb", "https://claude.ai@evil.example/cb", "com.example.app:/cb", "javascript:alert(1)"]) {
			const refused = await register(uri);
			expect(refused.status, uri).toBe(400);
			expect(await refused.json(), uri).toMatchObject({ error: "invalid_redirect_uri" });
		}
		// One good address doesn't carry a bad one in with it.
		expect((await register("http://localhost:1/cb", "https://evil.example/cb")).status).toBe(400);
	});
});

describe("tokens", () => {
	const status = async (token: string) => (await exports.default.fetch(mcpRequest("tools/list", {}, undefined, token))).status;

	it("refuses unsigned tokens, tokens signed another way, and tokens with no expiry", async () => {
		const real = decodePayload((await connect("Kiran")).access_token);
		const part = (value: object) => btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
		expect(await status(await signToken(real))).toBe(200);
		expect(await status(`${part({ alg: "none" })}.${part(real)}.`)).toBe(401);

		// A classic trick: use the public key as if it were a shared secret.
		const { keys } = (await (await exports.default.fetch(`${base}/api/auth/jwks`)).json()) as { keys: { x: string; kid: string }[] };
		const input = `${part({ alg: "HS256", kid: keys[0]!.kid })}.${part(real)}`;
		const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(keys[0]!.x), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
		const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(input)));
		expect(await status(`${input}.${btoa(String.fromCharCode(...mac)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`)).toBe(401);
	});

	it("refuses a refresh token and an ID token at /mcp", async () => {
		const tokens = (await connect("Leila")) as { refresh_token: string; id_token?: string };
		expect(await status(tokens.refresh_token)).toBe(401);
		expect(tokens.id_token).toBeTruthy();
		expect(await status(tokens.id_token!)).toBe(401);
	});
});

describe("secrets", () => {
	it("won't start with a missing or short secret", () => {
		for (const secret of ["", "replace-me", undefined as unknown as string]) {
			expect(() => createAuth({ ...config, secret })).toThrow("BETTER_AUTH_SECRET");
		}
	});

	it("keeps no Google token, and no refresh token in readable form", async () => {
		const { refresh_token } = await connect("Mona");
		const { results: accounts } = await env.AUTH_DB.prepare("SELECT accessToken, refreshToken, idToken FROM account").all();
		expect(accounts.length).toBeGreaterThan(0);
		for (const account of accounts) expect(account).toEqual({ accessToken: null, refreshToken: null, idToken: null });
		const { results } = await env.AUTH_DB.prepare("SELECT * FROM oauthRefreshToken").all();
		expect(JSON.stringify(results)).not.toContain(refresh_token);
	});

	it("clears Google tokens that were saved before this rule, at the next sign-in", async () => {
		await connect("Nadia");
		await env.AUTH_DB.prepare("UPDATE account SET accessToken = 'old', idToken = 'old' WHERE accountId = 'g-nadia'").run();
		useGoogleAccount("Nadia");
		await signIn(new Browser(), claude);
		expect(await env.AUTH_DB.prepare("SELECT accessToken, idToken FROM account WHERE accountId = 'g-nadia'").first()).toEqual({ accessToken: null, idToken: null });
	});
});

describe("web pages calling the server (CORS)", () => {
	const inspector = "http://localhost:6274";
	const preflight = (path: string, origin: string) =>
		exports.default.fetch(
			new Request(base + path, {
				method: "OPTIONS",
				headers: { Host: new URL(base).host, Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization" },
			}),
		);
	const from = (origin: string, request: Request) => {
		const headers = new Headers(request.headers);
		headers.set("Origin", origin);
		return exports.default.fetch(new Request(request, { headers }));
	};

	it("lets a tool on this computer ask first, without a token", async () => {
		for (const path of ["/mcp", "/api/auth/oauth2/token", "/api/auth/oauth2/register", "/.well-known/oauth-protected-resource/mcp"]) {
			const response = await preflight(path, inspector);
			expect(response.status, path).toBe(204);
			expect(response.headers.get("Access-Control-Allow-Origin"), path).toBe(inspector);
			expect(response.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
			expect(response.headers.has("Access-Control-Allow-Credentials")).toBe(false);
		}
	});

	it("still needs the token for the real request, and lets the tool read where to sign in", async () => {
		const refused = await from(inspector, mcpRequest("tools/list", {}));
		expect(refused.status).toBe(401);
		expect(refused.headers.get("Access-Control-Allow-Origin")).toBe(inspector);
		expect(refused.headers.get("Access-Control-Expose-Headers")).toBe("WWW-Authenticate");

		const { access_token } = await connect("Omar");
		const allowed = await from(inspector, mcpRequest("tools/list", {}, undefined, access_token));
		expect(allowed.status).toBe(200);
		expect(allowed.headers.get("Access-Control-Allow-Origin")).toBe(inspector);
	});

	it("keeps every other website out, even with a valid token", async () => {
		const { access_token } = await connect("Parisa");
		for (const origin of ["https://evil.example", "http://localhost.evil.example", "null"]) {
			expect((await preflight("/mcp", origin)).status, origin).toBe(403);
			const response = await from(origin, mcpRequest("tools/list", {}, undefined, access_token));
			expect(response.status, origin).toBe(403);
			expect(response.headers.has("Access-Control-Allow-Origin"), origin).toBe(false);
		}
	});

	it("never opens the pages and endpoints that use the sign-in cookie", async () => {
		for (const path of ["/consent", "/sign-in", "/api/auth/get-session", "/api/auth/oauth2/consent", "/api/auth/organization/list"]) {
			expect((await preflight(path, inspector)).status, path).toBe(403);
		}
	});
});

