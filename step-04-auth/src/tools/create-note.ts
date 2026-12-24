import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller.ts";
import { createNote, noteCategories, noteSchema, type Note } from "../notes/store.ts";
import { storeError } from "./errors.ts";

const inputSchema = z.object({
	title: z
		.string()
		.trim()
		.min(1)
		.max(120)
		.describe("A short title for the note, up to 120 characters, for example \"Call back Hassan Traders\"."),
	body: z.string().trim().min(1).max(5000).describe("The text of the note, up to 5,000 characters."),
	category: z
		.enum(noteCategories)
		.default("general")
		.describe("What the note is about. Use \"general\" if none of the others fits."),
});

const outputSchema = z.object({ note: noteSchema });

export function registerCreateNote(server: McpServer, caller: Caller, kv: KVNamespace, notifyNotesChanged: () => void): void {
	server.registerTool(
		"create_note",
		{
			title: "Create a note",
			description:
				"Save a new note with a title, text and category, and return it with its new ID. Use this when the user asks you to write down, save, remember or jot down something. Only this user can see it. Each call creates a separate note, so don't call it again to retry a note that was already saved.",
			inputSchema,
			outputSchema,
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		async ({ title, body, category }) => {
			let note: Note;
			try {
				note = await createNote(kv, caller, { title, body, category });
			} catch (error) {
				return storeError("create_note", caller, error, "The note was not saved. Try again in a moment.");
			}
			notifyNotesChanged();
			return {
				content: [{ type: "text", text: `Saved the note "${note.title}" with ID ${note.id}.` }],
				structuredContent: { note },
			};
		},
	);
}
