import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller.ts";
import { listNotes, noteSummarySchema } from "../notes/store.ts";
import { storeError } from "./errors.ts";

const inputSchema = z.object({
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.default(20)
		.describe("How many notes to return, from 1 to 50. Defaults to 20."),
	cursor: z
		.string()
		.min(1)
		.max(1024)
		.optional()
		.describe("The nextCursor from a previous list_notes call, to get the next page. Leave it out for the first page."),
});

const outputSchema = z.object({
	notes: z.array(noteSummarySchema).describe("The notes on this page: ID, title, category and creation time, without the body."),
	nextCursor: z.string().optional().describe("Pass this as cursor to get the next page. Missing when there are no more notes."),
});

export function registerListNotes(server: McpServer, caller: Caller, kv: KVNamespace): void {
	server.registerTool(
		"list_notes",
		{
			title: "List notes",
			description:
				"List the signed-in user's own notes, a page at a time, with each note's ID, title, category and creation time but not its text. Use this when the user wants to see, browse or find their notes, or when you need a note's ID. To read one note in full, use get_note with its ID.",
			inputSchema,
			outputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ limit, cursor }) => {
			let output: Awaited<ReturnType<typeof listNotes>>;
			try {
				output = await listNotes(kv, caller, limit, cursor);
			} catch (error) {
				// KV rejects a cursor that is malformed or has expired, so point the
				// model back to the first page rather than leaving it stuck.
				return storeError(
					"list_notes",
					caller,
					error,
					cursor
						? "The cursor may be invalid or expired: call list_notes again without a cursor to start from the first page."
						: undefined,
				);
			}
			const lines = output.notes.map((n) => `- ${n.title} (${n.category}, id ${n.id})`);
			const text =
				output.notes.length === 0
					? "There are no notes yet."
					: `${output.notes.length} note(s):\n${lines.join("\n")}${output.nextCursor ? "\nMore notes exist: call list_notes again with the nextCursor." : ""}`;
			return { content: [{ type: "text", text }], structuredContent: output };
		},
	);
}
