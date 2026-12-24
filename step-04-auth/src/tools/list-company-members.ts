import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller.ts";
import { listMembers, type Member } from "../auth/companies.ts";
import { toolError } from "./errors.ts";

const inputSchema = z.object({
	limit: z.number().int().min(1).max(50).default(50).describe("How many members to return, from 1 to 50. Defaults to 50."),
	cursor: z
		.string()
		.min(1)
		.max(320)
		.optional()
		.describe("The nextCursor from a previous list_company_members call, to get the next page. Leave it out for the first page."),
});

const outputSchema = z.object({
	members: z
		.array(
			z.object({
				name: z.string().describe("The member's name."),
				email: z.string().describe("The member's email address."),
				role: z.string().describe("The member's role in the company: admin or member."),
			}),
		)
		.describe("The members on this page, in order of email address."),
	nextCursor: z.string().optional().describe("Pass this as cursor to get the next page. Missing when there are no more members."),
});

export function registerListCompanyMembers(server: McpServer, caller: Caller, db: D1Database): void {
	server.registerTool(
		"list_company_members",
		{
			title: "List company members",
			// No company input: the tool always means the company this connection is for.
			description:
				"List the people in the user's current company, with each person's name, email address and role. Only company admins can use it. Use this when an admin asks who is in their company or who its admins are.",
			inputSchema,
			outputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ limit, cursor }) => {
			// The check belongs here, in the handler. Hiding the tool from members would not
			// stop a script that calls it by name. The role was read from the database for
			// this request, so a demoted admin is refused on their very next call.
			if (caller.role !== "admin") {
				console.warn("list_company_members refused", caller);
				return toolError(
					"403 Forbidden: only company admins can list the company's members, and this user's role is member. Don't try again. Tell the user to ask an admin of their company.",
				);
			}

			let found: Member[];
			try {
				// One more than asked for, to learn whether there is another page.
				found = await listMembers(db, caller.companyId, limit + 1, cursor);
			} catch (error) {
				console.error("list_company_members failed", caller, error);
				return toolError("The member list couldn't be read. Try again in a moment.");
			}
			const members = found.slice(0, limit);
			const nextCursor = found.length > limit ? members.at(-1)?.email : undefined;
			const lines = members.map((m) => `- ${m.name} (${m.email}, ${m.role})`);
			const text = `${members.length} member(s):\n${lines.join("\n")}${nextCursor ? "\nMore members exist: call list_company_members again with the nextCursor." : ""}`;
			return { content: [{ type: "text", text }], structuredContent: { members, nextCursor } };
		},
	);
}
