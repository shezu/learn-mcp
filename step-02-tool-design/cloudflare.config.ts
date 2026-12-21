import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-02",
		// Today's date in UTC (a local date ahead of UTC is rejected). No nodejs_compat flag:
		// Node.js compatibility is on by default for dates from 2026-08-04.
		compatibilityDate: "2026-12-21",
		entrypoint,
		env: {
			// The notes, in this step's own KV namespace (learn-mcp-step-02-notes).
			// Replace the placeholder with the ID that `cf kv namespaces create` prints.
			NOTES: bindings.kv({ id: "a14cb13bf7804b318f5b55f14c8775b5" }),
		},
	},
});
