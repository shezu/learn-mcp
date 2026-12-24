import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller.ts";
import { getNote, noteSchema, type Note } from "../notes/store.ts";
import { storeError, toolError } from "./errors.ts";

const inputSchema = z.object({
	id: z.uuid().describe("The ID of the note to read, as returned by list_notes or create_note."),
});

const outputSchema = z.object({ note: noteSchema });

export function registerGetNote(server: McpServer, caller: Caller, kv: KVNamespace): void {
	server.registerTool(
		"get_note",
		{
			title: "Read a note",
			description:
				"Read one of the user's own notes in full, including its text, by its ID. Use this when the user wants to open, read or quote a specific note. If you don't have the ID, call list_notes first to find it.",
			inputSchema,
			outputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ id }) => {
			let note: Note | null;
			try {
				note = await getNote(kv, caller, id);
			} catch (error) {
				return storeError("get_note", caller, error);
			}
			if (!note) {
				// A recoverable error: the model can look the ID up and try again.
				return toolError(`No note has the ID ${id}. It may have been deleted. Call list_notes to find the right ID.`);
			}
			return {
				content: [{ type: "text", text: `${note.title} (${note.category})\n\n${note.body}` }],
				structuredContent: { note },
			};
		},
	);
}
