import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

// Created once, when the Worker starts. The handler holds no request data:
// for every request it calls createServer to build a fresh McpServer, which
// answers that one request and is then thrown away. Nothing about a request
// may be kept here in module scope, because one Worker isolate serves many
// users' requests at the same time.
//
// It must also be this one handler for change notices: notify reaches only the
// subscriptions/listen streams this handler has open, in this isolate. The type is
// written out because the factory refers to the handler it is being passed to.
const mcpHandler: StatelessMcpHandler = createMcpHandler(
	() => createServer(() => mcpHandler.notify.resourcesChanged()),
	{ route: "/mcp" },
);

export default {
	fetch(request, env, ctx) {
		// The handler answers /mcp and returns 404 for any other path. Cloudflare's
		// docs say not to export the handler itself as the default export, so we
		// wrap it in an ordinary fetch handler.
		return mcpHandler(request, env, ctx);
	},
} satisfies ExportedHandler;
