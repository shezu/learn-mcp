import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig(async () => ({
	plugins: [
		cloudflareTest({
			config: true,
			miniflare: {
				bindings: {
					// Applied to the tests' own empty D1 database by test/setup.ts.
					TEST_MIGRATIONS: await readD1Migrations("./migrations"),
					// Made-up values, so the tests need no .dev.vars and never reach Google.
					BETTER_AUTH_SECRET: "test-only-secret-that-is-long-enough",
					GOOGLE_CLIENT_ID: "test-google-client",
					GOOGLE_CLIENT_SECRET: "test-google-secret",
				},
			},
		}),
	],
	test: { setupFiles: ["./test/setup.ts"] },
}));
