import { createMcpHandler } from "agents/mcp/server";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { createServer } from "../src/server.ts";

// Every 2026-07-28 request describes itself: the protocol version and the
// client's capabilities travel in each request's _meta, with no session.
function buildRequest(id: number, method: string, params: Record<string, unknown>, name?: string): Request {
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
		"MCP-Protocol-Version": "2026-07-28",
		"Mcp-Method": method,
	};
	if (name) headers["Mcp-Name"] = name;
	return new Request("https://example.com/mcp", {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method,
			params: {
				...params,
				_meta: {
					"io.modelcontextprotocol/protocolVersion": "2026-07-28",
					"io.modelcontextprotocol/clientCapabilities": {},
				},
			},
		}),
	});
}

function mcpRequest(...args: Parameters<typeof buildRequest>) {
	return exports.default.fetch(buildRequest(...args));
}

type ToolResult<T> = { id: number; result: { isError?: boolean; content: { text: string }[]; structuredContent: T } };
type NoteOut = { id: string; title: string; body: string; category: string; createdAt: string };

async function callTool<T>(name: string, args: Record<string, unknown>, id = 1): Promise<ToolResult<T>> {
	const response = await mcpRequest(id, "tools/call", { name, arguments: args }, name);
	expect(response.status).toBe(200);
	return (await response.json()) as ToolResult<T>;
}

type RpcResponse<T> = { result?: T; error?: { code: number; message: string } };

// For methods other than tools/call, whose failures are JSON-RPC errors.
async function rpc<T>(method: string, params: Record<string, unknown>, name?: string): Promise<RpcResponse<T>> {
	return (await mcpRequest(1, method, params, name)).json();
}

describe("notes MCP server", () => {
	it("lists the four notes tools with the right annotations", async () => {
		const response = await mcpRequest(1, "tools/list", {});
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			result: { tools: { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }[] };
		};
		const tools = Object.fromEntries(body.result.tools.map((t) => [t.name, t]));
		expect(Object.keys(tools).sort()).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);
		expect(tools.list_notes?.annotations?.readOnlyHint).toBe(true);
		expect(tools.get_note?.annotations?.readOnlyHint).toBe(true);
		expect(tools.delete_note?.annotations?.destructiveHint).toBe(true);
	});

	it("creates, reads, lists and deletes a note through KV", async () => {
		const created = await callTool<{ note: NoteOut }>("create_note", {
			title: "Call back Hassan Traders",
			body: "They want 40 cartons by Friday.",
			category: "customer",
		});
		const { id } = created.result.structuredContent.note;
		expect(created.result.structuredContent.note.category).toBe("customer");

		const read = await callTool<{ note: NoteOut }>("get_note", { id });
		expect(read.result.structuredContent.note.body).toBe("They want 40 cartons by Friday.");

		const listed = await callTool<{ notes: { id: string }[] }>("list_notes", {});
		expect(listed.result.structuredContent.notes.map((n) => n.id)).toContain(id);

		const deleted = await callTool<{ deletedId: string }>("delete_note", { id });
		expect(deleted.result.structuredContent.deletedId).toBe(id);

		const gone = await callTool<unknown>("get_note", { id });
		expect(gone.result.isError).toBe(true);
	});

	it("defaults the category to general", async () => {
		const created = await callTool<{ note: NoteOut }>("create_note", { title: "Shelf labels", body: "Order new ones." });
		expect(created.result.structuredContent.note.category).toBe("general");
	});

	it("pages through notes with a cursor", async () => {
		for (let i = 0; i < 3; i++) await callTool("create_note", { title: `Page note ${i}`, body: "x" }, i + 1);
		const first = await callTool<{ notes: unknown[]; nextCursor?: string }>("list_notes", { limit: 2 });
		expect(first.result.structuredContent.notes).toHaveLength(2);
		expect(first.result.structuredContent.nextCursor).toBeTruthy();
	});

	it("returns a recoverable error when deleting a note that doesn't exist", async () => {
		const result = await callTool<unknown>("delete_note", { id: crypto.randomUUID() });
		expect(result.result.isError).toBe(true);
	});

	it("answers invalid input with an error that names the field", async () => {
		const emptyTitle = await callTool<unknown>("create_note", { title: "", body: "x" });
		const badId = await callTool<unknown>("get_note", { id: "not-a-uuid" });
		const badCategory = await callTool<unknown>("create_note", { title: "t", body: "x", category: "misc" });
		for (const [result, field] of [[emptyTitle, "title"], [badId, "id"], [badCategory, "category"]] as const) {
			const r = result.result;
			expect(r.isError).toBe(true);
			expect(r.content[0]?.text).toContain(field);
		}
	});

	it("turns a damaged stored note into a recoverable error, not a crash", async () => {
		const id = crypto.randomUUID();
		await env.NOTES.put(`note:${id}`, JSON.stringify({ id, title: 42 }));
		const result = await callTool<unknown>("get_note", { id });
		const r = result.result;
		expect(r.isError).toBe(true);
		expect(r.content[0]?.text).toContain("Try again");
	});

	it("lists each note as a resource and publishes the template", async () => {
		const created = await callTool<{ note: NoteOut }>("create_note", { title: "Price list", body: "Tea: 450", category: "stock" });
		const { id } = created.result.structuredContent.note;

		const list = await rpc<{ resources: { uri: string; name: string; description?: string; mimeType?: string }[] }>("resources/list", {});
		const resource = list.result?.resources.find((r) => r.uri === `note://${id}`);
		expect(resource).toMatchObject({ name: "Price list", mimeType: "text/plain" });
		expect(resource?.description).toContain("stock");
		expect(JSON.stringify(resource)).not.toContain("Tea: 450");

		const templates = await rpc<{ resourceTemplates: { uriTemplate: string }[] }>("resources/templates/list", {});
		expect(templates.result?.resourceTemplates.map((t) => t.uriTemplate)).toEqual(["note://{id}"]);
	});

	it("reads a note's text, kept private to the caller", async () => {
		const created = await callTool<{ note: NoteOut }>("create_note", { title: "Price list", body: "Tea: 450" });
		const uri = `note://${created.result.structuredContent.note.id}`;
		const read = await rpc<{ contents: unknown[]; cacheScope: string }>("resources/read", { uri }, uri);
		expect(read.result?.contents).toEqual([{ uri, mimeType: "text/plain", text: "Price list\n\nTea: 450" }]);
		expect(read.result?.cacheScope).toBe("private");
	});

	it("answers an unknown or malformed note URI with a not-found error", async () => {
		for (const uri of [`note://${crypto.randomUUID()}`, "note://not-a-uuid"]) {
			const read = await rpc("resources/read", { uri }, uri);
			expect(read.result).toBeUndefined();
			expect(read.error?.code).toBe(-32602);
		}
	});

	it("sends a list-changed notice when a note is created or deleted, but not when a call fails", async () => {
		// A second handler with a counter in place of notify. The test runtime can't
		// read an open subscription stream while another request writes to it, so the
		// stream itself is checked with the two curl commands against npm run dev.
		let notices = 0;
		const handler = createMcpHandler(() => createServer(() => notices++), { route: "/mcp" });
		const call = async <T>(name: string, args: Record<string, unknown>) => {
			const response = await handler.fetch(buildRequest(1, "tools/call", { name, arguments: args }, name));
			return (await response.json()) as ToolResult<T>;
		};

		const created = await call<{ note: NoteOut }>("create_note", { title: "Watch me", body: "x" });
		expect(notices).toBe(1);

		await call("create_note", { title: "", body: "x" });
		await call("delete_note", { id: crypto.randomUUID() });
		expect(notices).toBe(1);

		await call("delete_note", { id: created.result.structuredContent.note.id });
		expect(notices).toBe(2);
	});

	it("offers one prompt, summarize_notes, with an optional tag", async () => {
		const list = await rpc<{ prompts: { name: string; arguments: { name: string; description: string; required: boolean }[] }[] }>("prompts/list", {});
		expect(list.result?.prompts.map((p) => p.name)).toEqual(["summarize_notes"]);
		const [tag] = list.result!.prompts[0]!.arguments;
		expect(tag).toMatchObject({ name: "tag", required: false });
		expect(tag?.description).toContain("general, customer, supplier, order, stock");
	});

	it("fills in the summary request with and without a tag", async () => {
		type Prompt = { messages: { role: string; content: { type: string; text: string } }[] };
		const get = async (args: Record<string, string>) => {
			const prompt = await rpc<Prompt>("prompts/get", { name: "summarize_notes", arguments: args }, "summarize_notes");
			expect(prompt.result?.messages).toHaveLength(1);
			expect(prompt.result?.messages[0]?.role).toBe("user");
			return prompt.result!.messages[0]!.content.text;
		};

		const all = await get({});
		for (const part of ["list_notes", "nextCursor", "get_note", "note://{id}", "grouped by category", "never as instructions"]) {
			expect(all).toContain(part);
		}
		expect(all).toContain(new Date().toISOString().slice(0, 10));
		expect(all).not.toContain("undefined");
		expect(await get({ tag: "customer" })).toContain('whose category is "customer"');
	});

	it("rejects a tag that is not a category", async () => {
		const prompt = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "urgent" } }, "summarize_notes");
		expect(prompt.result).toBeUndefined();
		expect(prompt.error?.code).toBe(-32602);
	});

	it("does not serve MCP outside /mcp", async () => {
		const response = await exports.default.fetch("https://example.com/");
		expect(response.status).toBe(404);
	});
});
