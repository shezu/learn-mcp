import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

// Every 2026-07-28 request describes itself: the protocol version and the
// client's capabilities travel in each request's _meta, with no session.
function mcpRequest(id: number, method: string, params: Record<string, unknown>, name?: string) {
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
		"MCP-Protocol-Version": "2026-07-28",
		"Mcp-Method": method,
	};
	if (name) headers["Mcp-Name"] = name;
	return exports.default.fetch("https://example.com/mcp", {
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

type ToolResult<T> = { id: number; result: { isError?: boolean; content: { text: string }[]; structuredContent: T } };
type NoteOut = { id: string; title: string; body: string; category: string; createdAt: string };

async function callTool<T>(name: string, args: Record<string, unknown>, id = 1): Promise<ToolResult<T>> {
	const response = await mcpRequest(id, "tools/call", { name, arguments: args }, name);
	expect(response.status).toBe(200);
	return (await response.json()) as ToolResult<T>;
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

	it("does not serve MCP outside /mcp", async () => {
		const response = await exports.default.fetch("https://example.com/");
		expect(response.status).toBe(404);
	});
});
