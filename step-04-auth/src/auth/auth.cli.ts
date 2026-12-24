import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./auth.ts";

// Used only by `npm run auth:generate`, never by the Worker. Better Auth's CLI
// can't open a D1 binding, so it compares the plugins with an empty in-memory
// SQLite database and writes the SQL for every table they need.
export const auth = createAuth({
	db: new DatabaseSync(":memory:") as unknown as D1Database,
	baseURL: "https://example.com",
	secret: "only-for-generating-the-schema-0000",
	googleClientId: "unused",
	googleClientSecret: "unused",
});
