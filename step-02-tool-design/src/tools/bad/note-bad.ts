// A DELIBERATELY BAD tool, kept only to compare with create_note.
// It is not registered in server.ts, so no client ever sees it. See
// tool-design-comparison.md in this step folder for what is wrong with it.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createNote } from "../../notes/store.ts";

export function registerBadNoteTool(server: McpServer, kv: KVNamespace): void {
	server.registerTool(
		// Vague name: "note" could mean list, read, create or delete.
		"note",
		{
			// No title, no description, no annotations, no outputSchema.
			// Loose schema: one free-text field with no limits or guidance.
			inputSchema: z.object({ data: z.string() }),
		},
		async ({ data }) => {
			// The model has to guess the format; we guess back.
			const [title = "Untitled", ...rest] = data.split("\n");
			await createNote(kv, { title, body: rest.join("\n") || data, category: "general" });
			// A bare "ok" with no ID: the model can't refer to what it made.
			return { content: [{ type: "text", text: "ok" }] };
		},
	);
}
