import { exports } from "cloudflare:workers";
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

type GreetResponse = { id: number; result: { structuredContent: { greeting: string } } };

describe("stateless MCP server", () => {
	it("lists both tools", async () => {
		const response = await mcpRequest(1, "tools/list", {});
		expect(response.status).toBe(200);
		const body = (await response.json()) as { result: { tools: { name: string }[] } };
		expect(body.result.tools.map((tool) => tool.name).sort()).toEqual(["get_time", "greet"]);
	});

	it("answers 20 concurrent greet calls, each with its own name", async () => {
		const names = Array.from({ length: 20 }, (_, i) => `User ${i + 1}`);
		// All 20 requests are in flight at once, in the same isolate. If any state
		// were shared between requests (for example one module-level McpServer),
		// a reply could carry another request's name or id.
		const responses = await Promise.all(
			names.map((name, i) => mcpRequest(i + 1, "tools/call", { name: "greet", arguments: { name } }, "greet")),
		);
		const bodies = (await Promise.all(responses.map((r) => r.json()))) as GreetResponse[];
		bodies.forEach((body, i) => {
			expect(body.id).toBe(i + 1);
			expect(body.result.structuredContent.greeting).toBe(`Hello, ${names[i]}! Welcome to Stockroom.`);
		});
	});

	it("returns a recoverable error for an unknown time zone", async () => {
		const response = await mcpRequest(1, "tools/call", { name: "get_time", arguments: { timezone: "Mars/Olympus" } }, "get_time");
		const body = (await response.json()) as { result: { isError?: boolean } };
		expect(body.result.isError).toBe(true);
	});

	it("does not serve MCP outside /mcp", async () => {
		const response = await exports.default.fetch("https://example.com/");
		expect(response.status).toBe(404);
	});
});
