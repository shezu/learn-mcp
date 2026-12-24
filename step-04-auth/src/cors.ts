/**
 * Which web pages may call this server from a browser (CORS).
 *
 * Claude and ChatGPT connect from their own servers, so they need nothing here.
 * Only tools running on the user's own computer do, such as the MCP Inspector,
 * so only pages on localhost are let in. The paths are those an MCP app needs.
 * Everything that uses the sign-in cookie, such as the consent page, is left out.
 */
const appPaths = new Set(["/mcp", "/api/auth/oauth2/token", "/api/auth/oauth2/register", "/api/auth/jwks"]);
const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const isLocalUrl = (url: string): boolean => URL.canParse(url) && localHosts.has(new URL(url).hostname);

/** The page's origin if it may read answers from this path, otherwise null. */
function allowedOrigin(request: Request): string | null {
	const { pathname } = new URL(request.url);
	const origin = request.headers.get("Origin");
	const isAppPath = appPaths.has(pathname) || pathname.startsWith("/.well-known/");
	return origin && isAppPath && isLocalUrl(origin) ? origin : null;
}

/**
 * Answers a browser's preflight: the OPTIONS request it sends first to ask
 * permission. It never carries a token, so it must be answered before the token
 * check. It gives nothing away: the real request still needs the token.
 */
export function answerPreflight(request: Request): Response | null {
	if (request.method !== "OPTIONS" || !request.headers.has("Access-Control-Request-Method")) return null;
	const origin = allowedOrigin(request);
	if (!origin) return new Response(null, { status: 403 });
	return new Response(null, {
		status: 204,
		headers: {
			"Access-Control-Allow-Origin": origin,
			"Access-Control-Allow-Methods": "GET, POST, DELETE",
			"Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
			"Access-Control-Max-Age": "86400",
			Vary: "Origin",
		},
	});
}

/** Lets an allowed page read the answer, including the 401 header that says where to sign in. */
export function withCors(request: Request, response: Response): Response {
	const origin = allowedOrigin(request);
	if (!origin) return response;
	const headers = new Headers(response.headers);
	headers.set("Access-Control-Allow-Origin", origin);
	headers.set("Access-Control-Expose-Headers", "WWW-Authenticate");
	headers.append("Vary", "Origin");
	// Never Access-Control-Allow-Credentials: no web page may use the sign-in cookie.
	return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
