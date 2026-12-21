import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { registerCreateNote } from "./tools/create-note.ts";
import { registerDeleteNote } from "./tools/delete-note.ts";
import { registerGetNote } from "./tools/get-note.ts";
import { registerListNotes } from "./tools/list-notes.ts";

/**
 * The factory the MCP handler calls on every request. It must build a new
 * server each time: a server shared between requests would share their state.
 * The notes themselves live in the NOTES KV namespace, never in this process.
 */
export function createServer(): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });
	const kv = env.NOTES;
	registerListNotes(server, kv);
	registerGetNote(server, kv);
	registerCreateNote(server, kv);
	registerDeleteNote(server, kv);
	return server;
}
