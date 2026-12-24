import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import type { Caller } from "./auth/caller.ts";
import { registerSummarizeNotes } from "./prompts/summarize-notes.ts";
import { registerNoteResources } from "./resources/notes.ts";
import { registerCreateNote } from "./tools/create-note.ts";
import { registerDeleteNote } from "./tools/delete-note.ts";
import { registerGetNote } from "./tools/get-note.ts";
import { registerListCompanyMembers } from "./tools/list-company-members.ts";
import { registerListNotes } from "./tools/list-notes.ts";

/**
 * The factory the MCP handler calls on every request. It must build a new
 * server each time: a server shared between requests would share their state.
 * The notes themselves live in the NOTES KV namespace, never in this process.
 *
 * caller is who this one request is from. The tools and resources get it here,
 * so no tool ever asks the model who the user is or which company they mean.
 *
 * notifyNotesChanged is passed in because change notices belong to the handler,
 * which owns the open subscription streams, and not to this short-lived server.
 */
export function createServer(caller: Caller, notifyNotesChanged: () => void): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-04", version: "1.0.0" });
	const kv = env.NOTES;
	registerListNotes(server, caller, kv);
	registerGetNote(server, caller, kv);
	registerCreateNote(server, caller, kv, notifyNotesChanged);
	registerDeleteNote(server, caller, kv, notifyNotesChanged);
	registerListCompanyMembers(server, caller, env.AUTH_DB);
	registerNoteResources(server, caller, kv);
	registerSummarizeNotes(server);
	return server;
}
