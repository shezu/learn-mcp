import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller.ts";
import { deleteNote, getNote, type Note } from "../notes/store.ts";
import { storeError, toolError } from "./errors.ts";

const inputSchema = z.object({
	id: z.uuid().describe("The ID of the note to delete, as returned by list_notes or create_note."),
});

const outputSchema = z.object({
	deletedId: z.string().describe("The ID of the note that was deleted."),
	title: z.string().describe("The title of the note that was deleted."),
});

export function registerDeleteNote(server: McpServer, caller: Caller, kv: KVNamespace, notifyNotesChanged: () => void): void {
	server.registerTool(
		"delete_note",
		{
			title: "Delete a note",
			description:
				"Permanently delete one of the user's own notes by its ID. It can't be undone. Use this only when the user asks to delete or remove a specific note. If you don't have the ID, call list_notes first to find it.",
			inputSchema,
			outputSchema,
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
		},
		async ({ id }) => {
			let note: Note | null;
			try {
				note = await getNote(kv, caller, id);
				if (note) await deleteNote(kv, caller, id);
			} catch (error) {
				return storeError("delete_note", caller, error, "Call get_note to check whether the note still exists before trying again.");
			}
			if (!note) {
				return toolError(`No note has the ID ${id}, so nothing was deleted. Call list_notes to find the right ID.`);
			}
			notifyNotesChanged();
			return {
				content: [{ type: "text", text: `Deleted the note "${note.title}" (ID ${id}).` }],
				structuredContent: { deletedId: id, title: note.title },
			};
		},
	);
}
