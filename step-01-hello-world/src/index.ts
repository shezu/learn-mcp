import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

// Created once, when the Worker starts. The handler holds no request data:
// for every request it calls createServer to build a fresh McpServer, which
// answers that one request and is then thrown away. Nothing about a request
// may be kept here in module scope, because one Worker isolate serves many
// users' requests at the same time.
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

export default {
	fetch(request, env, ctx) {
		// The handler answers /mcp and returns 404 for any other path. Cloudflare's
		// docs say not to export the handler itself as the default export, so we
		// wrap it in an ordinary fetch handler.
		return mcpHandler(request, env, ctx);
	},
} satisfies ExportedHandler;
