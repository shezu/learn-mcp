import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { COMPANY_CLAIM } from "../src/auth/auth.ts";
import { connect, decodePayload, mcpRequest, mockInternet, noteKey, signToken } from "./helpers.ts";

// Amina is an admin and Bilal a member of the same company, Acme. Amina also
// has her personal company, and Chen is in neither.
let amina: string;
let bilal: string;
let chen: string;
let aminaPersonal: string;

beforeAll(async () => {
	mockInternet();
	aminaPersonal = (await connect("Amina")).access_token;
	const bilalPersonal = (await connect("Bilal")).access_token;
	chen = (await connect("Chen")).access_token;
	vi.restoreAllMocks();

	const now = new Date().toISOString();
	const join = env.AUTH_DB.prepare("INSERT INTO member VALUES (?1, 'acme', ?2, ?3, ?4)");
	await env.AUTH_DB.batch([
		env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES ('acme', 'Acme', 'acme', ?)").bind(now),
		join.bind("amina-acme", decodePayload(aminaPersonal).sub, "admin", now),
		join.bind("bilal-acme", decodePayload(bilalPersonal).sub, "member", now),
	]);
	// The token each would get by choosing Acme (auth.test.ts covers the choosing).
	const inAcme = (token: string) => signToken({ ...decodePayload(token), [COMPANY_CLAIM]: "acme" });
	amina = await inAcme(aminaPersonal);
	bilal = await inAcme(bilalPersonal);
});

type Result<T> = { isError?: boolean; content: { text: string }[]; structuredContent: T };
async function call<T>(token: string, name: string, args: Record<string, unknown> = {}): Promise<Result<T>> {
	const response = await exports.default.fetch(mcpRequest("tools/call", { name, arguments: args }, name, token));
	expect(response.status).toBe(200);
	return ((await response.json()) as { result: Result<T> }).result;
}
async function rpc<T>(token: string, method: string, params: Record<string, unknown> = {}, name?: string) {
	const response = await exports.default.fetch(mcpRequest(method, params, name, token));
	return (await response.json()) as { result?: T; error?: { code: number } };
}
const save = async (token: string, title: string) =>
	(await call<{ note: { id: string } }>(token, "create_note", { title, body: "Private text" })).structuredContent.note.id;

type Page = { notes: { id: string }[]; nextCursor?: string };
const list = async (token: string, args = {}) => (await call<Page>(token, "list_notes", args)).structuredContent;

describe("notes belong to one user in one company", () => {
	it("stores a note under its company and user", async () => {
		const id = await save(amina, "Where am I kept?");
		expect(noteKey(amina, id)).toMatch(/^org:acme:user:[^:]+:note:/);
		expect(await env.NOTES.get(noteKey(amina, id))).toContain("Where am I kept?");
	});

	it("can't be read, listed or deleted by anyone else, even with the note's ID", async () => {
		const id = await save(amina, "Amina's note");
		const uri = `note://${id}`;
		const others = { "a colleague": bilal, "another company's user": chen, "the same person in another company": aminaPersonal };
		for (const [who, token] of Object.entries(others)) {
			const read = await call(token, "get_note", { id });
			expect(read.isError, who).toBe(true);
			expect(JSON.stringify(read), who).not.toContain("Private text");
			// The same answer as for a note that never existed, so it gives nothing away.
			const unknown = crypto.randomUUID();
			expect(read.content[0]!.text.replace(id, unknown)).toBe((await call(token, "get_note", { id: unknown })).content[0]!.text);

			expect((await call(token, "delete_note", { id })).isError, who).toBe(true);
			expect((await list(token)).notes.map((n) => n.id), who).not.toContain(id);
			expect((await rpc(token, "resources/read", { uri }, uri)).error?.code, who).toBe(-32602);
			expect(JSON.stringify(await rpc(token, "resources/list")), who).not.toContain(id);
		}
		expect((await call(amina, "get_note", { id })).isError).toBeFalsy();
		expect((await list(amina)).notes.map((n) => n.id)).toContain(id);
	});

	it("ignores a company or user sent as tool input", async () => {
		const id = await save(amina, "Still Amina's");
		const { sub } = decodePayload(amina);
		const read = await call(bilal, "get_note", { id, userId: sub, companyId: "acme" });
		expect(read.isError).toBe(true);
	});

	it("gives nothing away through someone else's page cursor", async () => {
		for (let i = 0; i < 3; i++) await save(amina, `Page ${i}`);
		const { nextCursor } = await list(amina, { limit: 1 });
		expect(nextCursor).toBeTruthy();
		const own = await save(bilal, "Bilal's note");
		const result = await call<Page>(bilal, "list_notes", { cursor: nextCursor });
		for (const note of result.structuredContent?.notes ?? []) expect(note.id).toBe(own);
	});

	it("marks lists as private, so no shared cache mixes people up", async () => {
		const listed = await rpc<{ cacheScope: string }>(amina, "resources/list");
		expect(listed.result?.cacheScope).toBe("private");
	});
});

describe("list_company_members", () => {
	type Members = { members: { name: string; email: string; role: string }[]; nextCursor?: string };

	it("shows an admin their own company's members only", async () => {
		const { structuredContent } = await call<Members>(amina, "list_company_members");
		expect(structuredContent.members).toEqual([
			{ name: "Amina", email: "amina@example.com", role: "admin" },
			{ name: "Bilal", email: "bilal@example.com", role: "member" },
		]);
		const personal = await call<Members>(aminaPersonal, "list_company_members", { companyId: "acme" });
		expect(personal.structuredContent.members.map((m) => m.name)).toEqual(["Amina"]);
	});

	it("goes page by page", async () => {
		const first = (await call<Members>(amina, "list_company_members", { limit: 1 })).structuredContent;
		expect(first.members.map((m) => m.name)).toEqual(["Amina"]);
		const second = (await call<Members>(amina, "list_company_members", { limit: 1, cursor: first.nextCursor })).structuredContent;
		expect(second.members.map((m) => m.name)).toEqual(["Bilal"]);
		expect(second.nextCursor).toBeUndefined();
	});

	it("refuses a member with a clear 403-style error and no names", async () => {
		const log = vi.spyOn(console, "warn").mockImplementation(() => {});
		const refused = await call(bilal, "list_company_members");
		log.mockRestore();
		expect(refused.isError).toBe(true);
		expect(refused.content[0]?.text).toMatch(/^403 Forbidden: only company admins/);
		expect(JSON.stringify(refused)).not.toContain("@example.com");
	});

	it("refuses an admin as soon as they are demoted, with the same token", async () => {
		const setRole = env.AUTH_DB.prepare("UPDATE member SET role = ? WHERE id = 'amina-acme'");
		await setRole.bind("member").run();
		const log = vi.spyOn(console, "warn").mockImplementation(() => {});
		const refused = await call(amina, "list_company_members");
		log.mockRestore();
		await setRole.bind("admin").run();
		expect(refused.content[0]?.text).toContain("403 Forbidden");
	});
});
