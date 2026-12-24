import type { Caller } from "../auth/caller.ts";

// Tool errors the model can act on. A tool never throws to the client: it
// returns isError with a message that says what went wrong and what to do next.
// Input that breaks a tool's Zod schema (an empty title, a bad UUID, a limit
// over 50) is already answered this way by the MCP SDK, naming the field.

export function toolError(text: string) {
	return { isError: true as const, content: [{ type: "text" as const, text }] };
}

/**
 * Turns an unexpected failure (KV unreachable, a damaged stored note) into a
 * recoverable error. The details, with whose call it was, go to the Worker's
 * logs, not to the model, so no internals leak into the chat.
 */
export function storeError(
	tool: string,
	caller: Caller,
	error: unknown,
	hint = "Try again in a moment. If it keeps failing, tell the user the notes store is unavailable.",
) {
	console.error(`${tool} failed`, caller, error);
	return toolError(`The notes store couldn't complete ${tool}. ${hint}`);
}
