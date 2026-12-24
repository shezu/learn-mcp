import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-04",
		// Today's date in UTC (a local date ahead of UTC is rejected). No nodejs_compat flag:
		// Node.js compatibility is on by default for dates from 2026-08-04.
		compatibilityDate: "2026-12-24",
		entrypoint,
		env: {
			// The notes, in this step's own KV namespace (learn-mcp-step-04-notes).
			NOTES: bindings.kv({ id: "3bb9b6c3f3e845b5ac4d13ac00eda3bb" }),
			// Sign-in data only (users, sessions, companies, OAuth clients), in this step's own
			// D1 database (learn-mcp-step-04-auth). Notes never go here.
			AUTH_DB: bindings.d1({ id: "948f672a-884c-4f4a-95b3-3e40f0fae187" }),
			// This Worker's address. Tokens name it as their issuer, so it must match the real one exactly.
			BETTER_AUTH_URL: bindings.text(
				mode === "development"
					? "http://localhost:5173"
					: "https://learn-mcp-step-04.shahzaibahmed2009.workers.dev",
			),
			// Set with `cf workers secrets update <NAME>`, and in .dev.vars for local work.
			BETTER_AUTH_SECRET: bindings.secret(),
			GOOGLE_CLIENT_ID: bindings.secret(),
			GOOGLE_CLIENT_SECRET: bindings.secret(),
		},
	},
}));
