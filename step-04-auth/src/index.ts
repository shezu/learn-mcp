import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { createAuth } from "./auth/auth.ts";
import { callerFrom, requireCaller } from "./auth/caller.ts";
import { handleAuthPage } from "./auth/pages.ts";
import { answerPreflight, withCors } from "./cors.ts";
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
// A notice goes to every open stream, whoever owns the note. It carries no note
// data, only "your list may have changed", and each app then re-reads its own list.
const mcpHandler: StatelessMcpHandler = createMcpHandler(
	({ authInfo }) => createServer(callerFrom(authInfo), () => mcpHandler.notify.resourcesChanged()),
	// cors.ts decides which web pages get in, for this and the sign-in endpoints alike.
	{ route: "/mcp", corsOptions: false },
);

export default {
	async fetch(request, env, ctx) {
		return answerPreflight(request) ?? withCors(request, await route(request, env, ctx));
	},
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const { pathname } = new URL(request.url);

	// Better Auth is built for this one request, because Workers can't share its
	// database work between requests.
	const auth = createAuth({
		db: env.AUTH_DB,
		baseURL: env.BETTER_AUTH_URL,
		secret: env.BETTER_AUTH_SECRET,
		googleClientId: env.GOOGLE_CLIENT_ID,
		googleClientSecret: env.GOOGLE_CLIENT_SECRET,
	});

	// Finish starting up even if this request ends early. Startup that stops halfway
	// can leave later requests in the same Worker waiting forever.
	ctx.waitUntil(auth.$context);

	// The MCP endpoint: only with a valid token, and only for a current member.
	if (pathname === "/mcp") {
		const guarded = requireCaller(auth, env.AUTH_DB, env.BETTER_AUTH_URL, (verified, authInfo) =>
			mcpHandler.fetch(verified, { authInfo }),
		);
		return guarded(request);
	}

	// Better Auth's own endpoints, and the discovery documents Claude and ChatGPT look for.
	if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) return auth.handler(request);

	return (await handleAuthPage(request, auth, env.AUTH_DB)) ?? new Response("Not found", { status: 404 });
}
