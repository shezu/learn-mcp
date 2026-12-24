import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { COMPANY_CLAIM } from "../src/auth/auth.ts";
import { fetchClientMetadata } from "../src/auth/client-metadata.ts";
import { allow, authorizeUrl, base, Browser, chatgpt, claude, decodePayload, location, mockInternet, requestToken, resource, signIn, useGoogleAccount } from "./helpers.ts";

beforeEach(mockInternet);
afterEach(() => vi.restoreAllMocks());

const memberships = async (email: string) =>
	(
		await env.AUTH_DB.prepare(
			`SELECT o.id, o.name, m.role, m.userId FROM member m JOIN organization o ON o.id = m.organizationId
			 JOIN user u ON u.id = m.userId WHERE u.email = ? ORDER BY o.name`,
		)
			.bind(email)
			.all<{ id: string; name: string; role: string; userId: string }>()
	).results;

describe("discovery", () => {
	it("tells an app which auth server protects /mcp, and what that server supports", async () => {
		const browser = new Browser();
		const protectedResource = await (await browser.open("/.well-known/oauth-protected-resource/mcp")).json();
		expect(protectedResource).toMatchObject({ resource, authorization_servers: [`${base}/api/auth`] });

		const server = (await (await browser.open("/.well-known/oauth-authorization-server/api/auth")).json()) as Record<string, unknown>;
		expect(server).toMatchObject({
			issuer: `${base}/api/auth`,
			client_id_metadata_document_supported: true,
			authorization_response_iss_parameter_supported: true,
			code_challenge_methods_supported: ["S256"],
			registration_endpoint: `${base}/api/auth/oauth2/register`,
		});
		// Claude picks its metadata document only if "none" is listed too.
		expect(server.token_endpoint_auth_methods_supported).toContain("none");
	});

	it("publishes only the public half of the signing key", async () => {
		const { keys } = (await (await new Browser().open("/api/auth/jwks")).json()) as { keys: Record<string, unknown>[] };
		expect(keys.length).toBeGreaterThan(0);
		for (const key of keys) expect(key).not.toHaveProperty("d");
	});
});

describe("signing in", () => {
	it("creates a personal company on the first sign-in only, and puts it in the token", async () => {
		useGoogleAccount("Amina");
		const first = new Browser();
		const { next, verifier } = await signIn(first, claude);
		const page = await (await first.open(next.href)).text();
		expect(page).toContain("claude.ai");
		expect(page).toContain("Amina&#39;s company");

		const tokens = await allow(first, next, claude, verifier);
		const [company, ...others] = await memberships("amina@example.com");
		expect(others).toEqual([]);
		expect(company).toMatchObject({ name: "Amina's company", role: "admin" });

		const claims = decodePayload(tokens.access_token);
		expect(claims).toMatchObject({ iss: `${base}/api/auth`, sub: company!.userId, [COMPANY_CLAIM]: company!.id });
		expect([claims.aud].flat()).toContain(resource);

		await signIn(new Browser(), claude);
		expect(await memberships("amina@example.com")).toHaveLength(1);
	});

	it("works with ChatGPT's identity document", async () => {
		useGoogleAccount("Bilal <b>");
		const browser = new Browser();
		const { next } = await signIn(browser, chatgpt);
		const page = await (await browser.open(next.href)).text();
		expect(page).toContain("ChatGPT");
		// Names come from outside, so they must never become HTML.
		expect(page).not.toContain("<b>");
		const callback = location(await browser.open(next.href, { decision: "allow" }));
		expect(callback.searchParams.get("code")).toBeTruthy();
	});

	it("sends the person back with an error when they don't allow access", async () => {
		useGoogleAccount("Dina");
		const browser = new Browser();
		const { next } = await signIn(browser, claude);
		const callback = location(await browser.open(next.href, { decision: "deny" }));
		expect(callback.searchParams.get("error")).toBe("access_denied");
		expect(callback.searchParams.has("code")).toBe(false);
	});

	it("ignores a form sent from another website", async () => {
		const browser = new Browser();
		const page = location(await browser.open((await authorizeUrl(claude)).url));
		expect((await browser.open(page.href, {}, "https://evil.example")).status).toBe(403);
	});

	it("refuses a page address that was changed", async () => {
		const browser = new Browser();
		const page = location(await browser.open((await authorizeUrl(claude)).url));
		page.searchParams.set("scope", "openid");
		expect((await browser.open(page.href)).status).toBe(400);
	});
});

describe("more than one company", () => {
	it("asks which one, refuses someone else's, and stops refreshing after removal", async () => {
		useGoogleAccount("Chen");
		await signIn(new Browser(), claude);
		const userId = (await memberships("chen@example.com"))[0]!.userId;
		const now = new Date().toISOString();
		const addCompany = env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?1, ?1, ?1, ?2)");
		await env.AUTH_DB.batch([
			addCompany.bind("acme", now),
			addCompany.bind("rival", now),
			env.AUTH_DB.prepare("INSERT INTO member VALUES ('chen-acme', 'acme', ?, 'member', ?)").bind(userId, now),
		]);

		const browser = new Browser();
		const { next, verifier } = await signIn(browser, claude);
		expect(next.pathname).toBe("/select-company");
		const page = await (await browser.open(next.href)).text();
		expect(page).toContain("acme");
		expect(page).not.toContain("rival");
		expect((await browser.open(next.href, { company: "rival" })).status).toBe(403);

		const consent = location(await browser.open(next.href, { company: "acme" }));
		const tokens = await allow(browser, consent, claude, verifier);
		expect(decodePayload(tokens.access_token)[COMPANY_CLAIM]).toBe("acme");

		const refresh = (token: string) => requestToken(claude, { grant_type: "refresh_token", refresh_token: token });
		const renewed = await refresh(tokens.refresh_token);
		expect(renewed.status).toBe(200);
		const { access_token, refresh_token } = (await renewed.json()) as { access_token: string; refresh_token: string };
		expect(decodePayload(access_token)[COMPANY_CLAIM]).toBe("acme");

		await env.AUTH_DB.prepare("DELETE FROM member WHERE id = 'chen-acme'").run();
		const refused = await refresh(refresh_token);
		expect(refused.status).toBe(400);
		expect(await refused.json()).toMatchObject({ error: "invalid_grant" });
	});
});

describe("a request that ends while Better Auth is still starting", () => {
	// Without ctx.waitUntil in src/index.ts, the second request here never gets an answer.
	it("doesn't leave the next request waiting", async () => {
		const browser = new Browser();
		const missing = await browser.open("/no-such-page");
		expect(missing.status).toBe(404);
		await missing.text(); // reading to the end is what finishes the request
		expect((await browser.open((await authorizeUrl(claude)).url)).status).toBe(302);
	});
});

describe("which apps can connect", () => {
	it("refuses an identity document from a host that is not on the list", async () => {
		const { url } = await authorizeUrl({ client_id: "https://evil.example/client.json", redirect_uris: ["https://evil.example/cb"] });
		expect((await new Browser().open(url)).status).toBe(400);
		expect(fetch).not.toHaveBeenCalled();
		await expect(fetchClientMetadata("https://claude.ai.evil.example/x")).rejects.toThrow("not allowed");
		await expect(fetchClientMetadata("http://claude.ai/x")).rejects.toThrow("not allowed");
	});

	it("lets an older app register itself, but only five times a minute", async () => {
		const register = () =>
			exports.default.fetch(
				new Request(`${base}/api/auth/oauth2/register`, {
					method: "POST",
					headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.9" },
					body: JSON.stringify({ client_name: "Old app", redirect_uris: ["http://localhost:9999/cb"], token_endpoint_auth_method: "none" }),
				}),
			);
		const first = await register();
		expect(first.status).toBe(201);
		expect(await first.json()).toMatchObject({ scope: "openid profile offline_access", application_type: "native" });
		for (let i = 0; i < 4; i++) await register();
		expect((await register()).status).toBe(429);
	});
});
