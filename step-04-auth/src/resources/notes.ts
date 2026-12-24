import { type McpServer, ProtocolError, ProtocolErrorCode, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller.ts";
import { getNote, listNotes, type Note } from "../notes/store.ts";

// The most keys KV returns in one call. The SDK gives a template's list callback
// no cursor and drops any nextCursor it returns, so resources/list is one page.
// Notes past this limit can still be read by URI or found with list_notes.
const MAX_LISTED = 1000;

const noteIdSchema = z.uuid();

export const noteUri = (id: string) => `note://${id}`;

/** Resource errors are protocol errors, not tool results: log the cause, hide it from the client. */
function storeFailure(method: string, caller: Caller, error: unknown): ProtocolError {
	console.error(`${method} failed`, caller, error);
	return new ProtocolError(ProtocolErrorCode.InternalError, "The notes store is unavailable. Try again in a moment.");
}

/**
 * Publishes each note as read-only data at note://{id}. The app or the user
 * chooses which note to attach; the model reaches the same notes with the tools.
 */
export function registerNoteResources(server: McpServer, caller: Caller, kv: KVNamespace): void {
	server.registerResource(
		"note",
		new ResourceTemplate("note://{id}", {
			list: async () => {
				let page: Awaited<ReturnType<typeof listNotes>>;
				try {
					page = await listNotes(kv, caller, MAX_LISTED);
				} catch (error) {
					throw storeFailure("resources/list", caller, error);
				}
				return {
					resources: page.notes.map((note) => ({
						uri: noteUri(note.id),
						name: note.title,
						title: note.title,
						description: `A ${note.category} note, created ${note.createdAt.slice(0, 10)}.`,
					})),
				};
			},
		}),
		{
			title: "Note",
			description: "One saved Stockroom note: its title and full text.",
			mimeType: "text/plain",
		},
		async (uri, { id }) => {
			// The URI comes from the client, so check it before it becomes a KV key.
			const parsed = noteIdSchema.safeParse(id);
			if (!parsed.success) throw new ResourceNotFoundError(uri.href);

			let note: Note | null;
			try {
				note = await getNote(kv, caller, parsed.data);
			} catch (error) {
				throw storeFailure("resources/read", caller, error);
			}
			// An empty contents array would be ambiguous, so the spec asks for an error.
			if (!note) throw new ResourceNotFoundError(uri.href);

			return { contents: [{ uri: uri.href, mimeType: "text/plain", text: `${note.title}\n\n${note.body}` }] };
		},
	);
}
