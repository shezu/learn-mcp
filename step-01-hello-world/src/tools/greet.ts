import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// One Zod schema per input and output: it gives the TypeScript type, the
// runtime check and the JSON Schema the client sees.
const inputSchema = z.object({
	name: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.describe("The name of the person to greet, for example \"Ayesha\"."),
});

const outputSchema = z.object({
	greeting: z.string().describe("The greeting to show the user."),
});

export function registerGreet(server: McpServer): void {
	server.registerTool(
		"greet",
		{
			title: "Greet someone",
			description:
				"Greet a person by name with a short, friendly message. Use this when the user asks you to say hello to, welcome or greet someone. Not for telling the time: use get_time for that.",
			inputSchema,
			outputSchema,
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ name }) => {
			const output = { greeting: `Hello, ${name}! Welcome to Stockroom.` };
			// Text for the model and the user, plus the same data as structured content.
			return {
				content: [{ type: "text", text: output.greeting }],
				structuredContent: output,
			};
		},
	);
}
