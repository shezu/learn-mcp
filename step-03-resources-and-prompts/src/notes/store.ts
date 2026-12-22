import { z } from "zod";

// The categories a Stockroom note can have. An enum gives the model a fixed
// list to choose from instead of inventing labels.
export const noteCategories = ["general", "customer", "supplier", "order", "stock"] as const;

// One schema for a stored note: the TypeScript type, the runtime check when a
// note is read back from KV, and the outputSchema the client sees.
export const noteSchema = z.object({
	id: z.string().describe("The note's ID. Pass it to get_note or delete_note."),
	title: z.string().describe("The note's short title."),
	body: z.string().describe("The full text of the note."),
	category: z.enum(noteCategories).describe("What the note is about."),
	createdAt: z.string().describe("When the note was created, in ISO 8601 UTC."),
});
export type Note = z.infer<typeof noteSchema>;

// What list_notes shows for each note, read from KV metadata, so listing never
// has to fetch every note's body.
export const noteSummarySchema = noteSchema.pick({ id: true, title: true, category: true, createdAt: true });
export type NoteSummary = z.infer<typeof noteSummarySchema>;

// Every key starts with "note:", so listing by that prefix finds only notes.
// From step 4 the key will also carry the user, and from step 7 the company.
const PREFIX = "note:";
const keyFor = (id: string) => `${PREFIX}${id}`;

/**
 * Notes live in Workers KV, never in the Worker's memory: any copy of the
 * Worker, in any location, may answer the next call, and only a shared store
 * is visible to all of them.
 */
export async function createNote(kv: KVNamespace, input: Pick<Note, "title" | "body" | "category">): Promise<Note> {
	const note: Note = { id: crypto.randomUUID(), createdAt: new Date().toISOString(), ...input };
	const metadata: NoteSummary = { id: note.id, title: note.title, category: note.category, createdAt: note.createdAt };
	await kv.put(keyFor(note.id), JSON.stringify(note), { metadata });
	return note;
}

export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
	const raw = await kv.get(keyFor(id), "json");
	if (raw === null) return null;
	// Check what comes back from storage too, rather than trusting its shape.
	return noteSchema.parse(raw);
}

export async function listNotes(
	kv: KVNamespace,
	limit: number,
	cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
	const page = await kv.list<NoteSummary>({ prefix: PREFIX, limit, cursor });
	const notes = page.keys.flatMap((key) => {
		const parsed = noteSummarySchema.safeParse(key.metadata);
		return parsed.success ? [parsed.data] : [];
	});
	return { notes, nextCursor: page.list_complete ? undefined : page.cursor };
}

export async function deleteNote(kv: KVNamespace, id: string): Promise<void> {
	await kv.delete(keyFor(id));
}
