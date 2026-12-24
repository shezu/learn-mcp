import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { COMPANY_CLAIM } from "../src/auth/auth.ts";
import { base, connect, decodePayload, mcpRequest, mockInternet, noteKey, resource, signToken } from "./helpers.ts";

beforeEach(mockInternet);
afterEach(() => vi.restoreAllMocks());

const listTools = (token?: string) => exports.default.fetch(mcpRequest("tools/list", {}, undefined, token));
const discovery = `resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`;

/**
 * Makes a tool fail, and returns the caller it logged: the caller a real tool
 * handler was given, all the way from the token and the database.
 */
async function callerSeenByTool(token: string, args: Record<string, unknown> = {}): Promise<unknown> {
	const id = crypto.randomUUID();
	await env.NOTES.put(noteKey(token, id), JSON.stringify({ id, title: 42 }));
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	const response = await exports.default.fetch(
		mcpRequest("tools/call", { name: "get_note", arguments: { id, ...args } }, "get_note", token),
	);
	expect(response.status).toBe(200);
	await response.text();
	return log.mock.calls.find(([message]) => message === "get_note failed")?.[1];
}

describe("the /mcp endpoint without a valid token", () => {
	it("answers 401 and says where to sign in", async () => {
		const response = await listTools();
		expect(response.status).toBe(401);
		const challenge = response.headers.get("WWW-Authenticate");
		expect(challenge).toMatch(/^Bearer /);
		expect(challenge).toContain(discovery);
		// No token was sent, so nothing was wrong with it.
		expect(challenge).not.toContain("error=");
		expect((await exports.default.fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).status).toBe(200);
	});

	it("refuses tokens that are made up, changed, expired, or meant for someone else", async () => {
		const { access_token } = await connect("Amina");
		const real = decodePayload(access_token);
		expect((await listTools(access_token)).status).toBe(200);
		// The same claims signed again still work, so each refusal below has one cause.
		expect((await listTools(await signToken(real))).status).toBe(200);

		const [header, , signature] = access_token.split(".");
		const changed = btoa(JSON.stringify({ ...real, sub: "someone-else" })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
		const past = Math.floor(Date.now() / 1000) - 3600;
		const bad = {
			"made up": "not-a-token",
			changed: `${header}.${changed}.${signature}`,
			expired: await signToken({ ...real, iat: past - 3600, exp: past }),
			"for another server": await signToken({ ...real, aud: "https://other.example/mcp" }),
			"from another issuer": await signToken({ ...real, iss: "https://other.example" }),
			"without a company": await signToken({ ...real, [COMPANY_CLAIM]: undefined }),
			"naming a company they are not in": await signToken({ ...real, [COMPANY_CLAIM]: "rival" }),
		};
		for (const [problem, token] of Object.entries(bad)) {
			const response = await listTools(token);
			expect(response.status, problem).toBe(401);
			const challenge = response.headers.get("WWW-Authenticate");
			expect(challenge, problem).toContain('error="invalid_token"');
			expect(challenge, problem).toContain(discovery);
		}
	});

	it("doesn't accept a token in the address", async () => {
		const { access_token } = await connect("Dina");
		const request = mcpRequest("tools/list", {});
		const response = await exports.default.fetch(new Request(`${resource}?access_token=${access_token}`, request));
		expect(response.status).toBe(401);
	});
});

describe("clients that still use the older initialize handshake", () => {
	const initialize = (token?: string) => {
		const headers = new Headers({ Host: new URL(base).host, "Content-Type": "application/json", Accept: "application/json, text/event-stream" });
		if (token) headers.set("Authorization", `Bearer ${token}`);
		const params = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "older-client", version: "1" } };
		const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params });
		return exports.default.fetch(new Request(resource, { method: "POST", headers, body }));
	};

	it("need a token too", async () => {
		const { access_token } = await connect("Jamal");
		expect((await initialize()).status).toBe(401);
		const response = await initialize(access_token);
		expect(response.status).toBe(200);
		expect(await response.text()).toContain("learn-mcp-step-04");
	});
});

describe("who a tool sees", () => {
	it("gets the user and company from the token, and the role from the database", async () => {
		const { access_token } = await connect("Farid");
		const claims = decodePayload(access_token);
		expect(await callerSeenByTool(access_token)).toEqual({
			userId: claims.sub,
			companyId: claims[COMPANY_CLAIM],
			role: "admin",
		});
	});

	it("ignores a company, user or role sent as tool input", async () => {
		const { access_token } = await connect("Hana");
		const seen = await callerSeenByTool(access_token, { companyId: "rival", userId: "x", role: "member" });
		expect(seen).toMatchObject({ companyId: decodePayload(access_token)[COMPANY_CLAIM], role: "admin" });
	});

	it("sees a demotion on the next call, and refuses a removed member, with the same token", async () => {
		const { access_token } = await connect("Bilal");
		const userId = decodePayload(access_token).sub as string;
		expect(await callerSeenByTool(access_token)).toMatchObject({ role: "admin" });
		vi.restoreAllMocks();

		const setRole = env.AUTH_DB.prepare("UPDATE member SET role = ? WHERE userId = ?");
		await setRole.bind("member", userId).run();
		expect(await callerSeenByTool(access_token)).toMatchObject({ role: "member" });

		// A role this server doesn't know gives no access.
		await setRole.bind("owner", userId).run();
		expect((await listTools(access_token)).status).toBe(401);

		await setRole.bind("member", userId).run();
		expect((await listTools(access_token)).status).toBe(200);
		await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?").bind(userId).run();
		const refused = await listTools(access_token);
		expect(refused.status).toBe(401);
		expect(refused.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
	});

	it("keeps two people calling at the same moment apart", async () => {
		const [iqra, chen] = [await connect("Iqra"), await connect("Chen")];
		const people = [iqra, chen, iqra, chen].map(({ access_token }) => access_token);
		const id = crypto.randomUUID();
		for (const token of people) await env.NOTES.put(noteKey(token, id), JSON.stringify({ id, title: 42 }));
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		await Promise.all(
			people.map(async (token) =>
				(await exports.default.fetch(mcpRequest("tools/call", { name: "get_note", arguments: { id } }, "get_note", token))).text(),
			),
		);
		const seen = log.mock.calls.filter(([message]) => message === "get_note failed").map(([, caller]) => caller.userId);
		expect(seen.sort()).toEqual(people.map((token) => decodePayload(token).sub).sort());
	});
});
