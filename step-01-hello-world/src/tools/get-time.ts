import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const inputSchema = z.object({
	timezone: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.optional()
		.describe(
			"An IANA time zone name such as \"Asia/Karachi\", \"Europe/London\" or \"America/New_York\". Leave it out for UTC.",
		),
});

const outputSchema = z.object({
	timezone: z.string().describe("The IANA time zone the time is shown in."),
	localTime: z.string().describe("The current date and time in that zone, written for people."),
	iso: z.string().describe("The same instant in ISO 8601 UTC, for machines."),
});

export function registerGetTime(server: McpServer): void {
	server.registerTool(
		"get_time",
		{
			title: "Get the current time",
			description:
				"Get the current date and time, in UTC or in a given IANA time zone. Use this when the user asks what time or date it is, here or in a city or country: convert the place to its IANA zone first (Lahore is \"Asia/Karachi\").",
			inputSchema,
			outputSchema,
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ timezone }) => {
			const zone = timezone ?? "UTC";
			const now = new Date();
			let localTime: string;
			try {
				localTime = new Intl.DateTimeFormat("en-GB", {
					timeZone: zone,
					dateStyle: "full",
					timeStyle: "medium",
				}).format(now);
			} catch {
				// A recoverable error the model can fix by retrying with a valid zone.
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `"${zone}" is not a valid IANA time zone. Use a name such as "Asia/Karachi" or "Europe/London", or leave timezone out for UTC.`,
						},
					],
				};
			}
			const output = { timezone: zone, localTime, iso: now.toISOString() };
			return {
				content: [{ type: "text", text: `It is ${localTime} in ${zone}.` }],
				structuredContent: output,
			};
		},
	);
}
