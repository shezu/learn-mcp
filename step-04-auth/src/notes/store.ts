import { z } from "zod";
import type { Caller } from "../auth/caller.ts";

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

/** Whose notes to use. It comes from the verified caller, never from a tool's input. */
type Owner = Pick<Caller, "companyId" | "userId">;

/**
 * Every key starts with its owner: org:<orgId>:user:<userId>:note:<noteId>.
 * All the functions below build their keys here, so none can reach a note that
 * belongs to someone else, or to the same person in another company.
 */
function prefixFor({ companyId, userId }: Owner): string {
	// A colon inside an ID could make one owner's keys look like another's.
	for (const id of [companyId, userId]) {
		if (!id || id.includes(":")) throw new Error("A company or user ID can't be used in a note key.");
	}
	return `org:${companyId}:user:${userId}:note:`;
}
const keyFor = (owner: Owner, id: string) => `${prefixFor(owner)}${id}`;

/**
 * Notes live in Workers KV, never in the Worker's memory: any copy of the
 * Worker, in any location, may answer the next call, and only a shared store
 * is visible to all of them.
 */
export async function createNote(
	kv: KVNamespace,
	owner: Owner,
	input: Pick<Note, "title" | "body" | "category">,
): Promise<Note> {
	const note: Note = { id: crypto.randomUUID(), createdAt: new Date().toISOString(), ...input };
	const metadata: NoteSummary = { id: note.id, title: note.title, category: note.category, createdAt: note.createdAt };
	await kv.put(keyFor(owner, note.id), JSON.stringify(note), { metadata });
	return note;
}

export async function getNote(kv: KVNamespace, owner: Owner, id: string): Promise<Note | null> {
	const raw = await kv.get(keyFor(owner, id), "json");
	if (raw === null) return null;
	// Check what comes back from storage too, rather than trusting its shape.
	return noteSchema.parse(raw);
}

export async function listNotes(
	kv: KVNamespace,
	owner: Owner,
	limit: number,
	cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
	const prefix = prefixFor(owner);
	const page = await kv.list<NoteSummary>({ prefix, limit, cursor });
	const notes = page.keys.flatMap((key) => {
		// The cursor comes from the client, so don't rely on it staying inside the prefix.
		if (!key.name.startsWith(prefix)) return [];
		const parsed = noteSummarySchema.safeParse(key.metadata);
		return parsed.success ? [parsed.data] : [];
	});
	return { notes, nextCursor: page.list_complete ? undefined : page.cursor };
}

export async function deleteNote(kv: KVNamespace, owner: Owner, id: string): Promise<void> {
	await kv.delete(keyFor(owner, id));
}
