import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { Auth } from "./auth.ts";
import { findMembership, listCompanies } from "./companies.ts";

/**
 * The three pages a person sees while connecting Claude or ChatGPT: sign in,
 * choose a company, approve. They are plain HTML forms with no JavaScript.
 *
 * Better Auth sends the browser to each page with the app's request in the
 * address, signed so nobody can change it. Every form sends that signed query
 * back, which is how Better Auth knows which connection to carry on with.
 */
export async function handleAuthPage(request: Request, auth: Auth, db: D1Database): Promise<Response | null> {
	const url = new URL(request.url);
	const page = pages[url.pathname];
	if (!page) return null;
	if (request.method !== "GET" && request.method !== "POST") {
		return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
	}

	// Only our own pages may submit these forms. Otherwise another website could press "Allow" for someone.
	if (request.method === "POST" && request.headers.get("Origin") !== url.origin) {
		return html("That didn't work", `<p>This form was sent from another website.</p>`, 403);
	}

	const query = await readSignedQuery(url, auth);
	if (!query) {
		return html("Start again", `<p>This link has expired or is incomplete. Go back to your AI app and connect again.</p>`, 400);
	}

	const session = await auth.api.getSession({ headers: request.headers });
	if (!session && url.pathname !== "/sign-in") return redirect(`/sign-in${url.search}`);

	const context: PageContext = { request, auth, db, query, session };
	return request.method === "GET" ? page.show(context) : page.submit(context, await request.formData());
}

type PageContext = {
	request: Request;
	auth: Auth;
	db: D1Database;
	query: URLSearchParams;
	session: Awaited<ReturnType<Auth["api"]["getSession"]>>;
};
type Page = {
	show(context: PageContext): Promise<Response> | Response;
	submit(context: PageContext, form: FormData): Promise<Response>;
};

const signInPage: Page = {
	show({ query }) {
		return html(
			"Sign in to Stockroom",
			`<p>Sign in to connect your AI app to your company's notes.</p>
			<form method="post"><button>Continue with Google</button></form>`,
			200,
			query,
		);
	},
	submit(context) {
		return callAuth(context, "/sign-in/social", { provider: "google", callbackURL: "/" });
	},
};

const selectCompanyPage: Page = {
	async show({ db, query, session }) {
		const companies = await listCompanies(db, session!.user.id);
		const choices = companies.map(
			({ id, name, role }) =>
				`<button name="company" value="${escapeHtml(id)}">${escapeHtml(name)} <small>${escapeHtml(role)}</small></button>`,
		);
		return html(
			"Choose a company",
			`<p>This connection will work with one company only. To use another later, connect again.</p>
			<form method="post">${choices.join("")}</form>`,
			200,
			query,
		);
	},
	async submit(context, form) {
		// Better Auth refuses a company this person doesn't belong to.
		const chosen = await callAuth(context, "/organization/set-active", { organizationId: String(form.get("company")) });
		if (chosen.status >= 400) return chosen;
		return callAuth(context, "/oauth2/continue", { postLogin: true });
	},
};

const consentPage: Page = {
	async show({ request, auth, db, query, session }) {
		const clientId = query.get("client_id") ?? "";
		const redirectUri = new URL(query.get("redirect_uri") ?? "");
		const companyId = session!.session.activeOrganizationId;
		const company = companyId ? await findMembership(db, session!.user.id, companyId) : null;
		if (!company) return redirect(`/select-company${new URL(request.url).search}`);
		const client = await auth.api.getOAuthClientPublic({ query: { client_id: clientId }, headers: request.headers });

		// An app picks its own name, so also show the two things it can't fake: the
		// site that vouches for it, and where the browser goes next.
		const identity = URL.canParse(clientId)
			? `Its identity comes from <strong>${escapeHtml(new URL(clientId).host)}</strong>.`
			: `It registered itself, so <strong>nobody has checked this name</strong>.`;
		const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(redirectUri.hostname);
		const destination = isLocal
			? `a program on <strong>this computer</strong>. Continue only if you just started connecting from it`
			: `<strong>${escapeHtml(redirectUri.host || redirectUri.href)}</strong>`;

		return html(
			"Allow access?",
			`<p><strong>${escapeHtml(client.client_name ?? "An app")}</strong> wants to use Stockroom as you. ${identity}</p>
			<ul>
				<li>Account: ${escapeHtml(session!.user.email)}</li>
				<li>Company: ${escapeHtml(company.name)} (${escapeHtml(company.role)})</li>
				<li>It can read, create and delete your notes in this company.</li>
			</ul>
			<p>Next, you will be sent to ${destination}.</p>
			<form method="post">
				<button name="decision" value="allow">Allow</button>
				<button name="decision" value="deny" class="quiet">Don't allow</button>
			</form>`,
			200,
			query,
		);
	},
	submit(context, form) {
		return callAuth(context, "/oauth2/consent", { accept: form.get("decision") === "allow" });
	},
};

const pages: Record<string, Page> = {
	"/sign-in": signInPage,
	"/select-company": selectCompanyPage,
	"/consent": consentPage,
};

/** The signed part of the page's query, or null if it was changed or has expired. */
async function readSignedQuery(url: URL, auth: Auth): Promise<URLSearchParams | null> {
	const signedNames = new Set(["sig", "ba_param", ...url.searchParams.getAll("ba_param")]);
	const query = new URLSearchParams([...url.searchParams].filter(([name]) => signedNames.has(name)));
	const { secret } = await auth.$context;
	return (await verifyOAuthQueryParams(query.toString(), secret)) ? query : null;
}

/**
 * Passes a form on to Better Auth's own endpoint, then sends the browser where
 * it says. Going through auth.handler keeps Better Auth's own checks, such as
 * the rate limits, which a direct auth.api call would skip.
 */
async function callAuth({ request, auth, query }: PageContext, path: string, body: object): Promise<Response> {
	const headers = new Headers({ "Content-Type": "application/json", Accept: "application/json" });
	for (const name of ["Cookie", "Origin", "User-Agent", "CF-Connecting-IP", "Sec-Fetch-Site", "Sec-Fetch-Mode"]) {
		const value = request.headers.get(name);
		if (value) headers.set(name, value);
	}
	const response = await auth.handler(
		new Request(new URL(`/api/auth${path}`, request.url), {
			method: "POST",
			headers,
			body: JSON.stringify({ ...body, oauth_query: query.toString() }),
		}),
	);
	if (!response.ok) {
		return html("That didn't work", `<p>Go back to your AI app and connect again.</p>`, response.status);
	}
	const { url } = (await response.json()) as { url?: string };
	const next = redirect(url ?? "/");
	for (const cookie of response.headers.getSetCookie()) next.headers.append("Set-Cookie", cookie);
	return next;
}

function redirect(location: string): Response {
	return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store" } });
}

function html(title: string, body: string, status = 200, query?: URLSearchParams): Response {
	// Browsers also apply form-action to the redirects after a form, so it must
	// allow Google and the app's own callback, which may be a local program.
	const callback = query?.get("redirect_uri");
	const { protocol, origin } = callback && URL.canParse(callback) ? new URL(callback) : { protocol: "https:", origin: "" };
	const appCallback = protocol === "https:" ? "" : protocol === "http:" ? origin : protocol;
	const policy = [
		"default-src 'none'",
		"style-src 'unsafe-inline'",
		`form-action 'self' https: ${appCallback}`.trim(),
		"frame-ancestors 'none'",
		"base-uri 'none'",
	].join("; ");
	return new Response(
		`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root { color-scheme: light dark; font: 16px/1.5 system-ui, sans-serif; }
body { max-width: 26rem; margin: 12vh auto; padding: 0 1.25rem; overflow-wrap: anywhere; }
h1 { font-size: 1.5rem; }
button { display: block; width: 100%; margin: .75rem 0; padding: .7rem 1rem; border: 1px solid #14532d; border-radius: .5rem; background: #14532d; color: #fff; font: inherit; cursor: pointer; }
button.quiet { background: transparent; color: inherit; border-color: #888; }
button:focus-visible { outline: 3px solid #4ade80; outline-offset: 2px; }
</style>
</head>
<body><main><h1>${escapeHtml(title)}</h1>${body}</main></body>
</html>`,
		{
			status,
			headers: {
				"Content-Type": "text/html; charset=utf-8",
				"Content-Security-Policy": policy,
				"Cache-Control": "no-store",
				// The address holds the signed request. Keep it from other sites.
				"Referrer-Policy": "same-origin",
				"X-Content-Type-Options": "nosniff",
			},
		},
	);
}

function escapeHtml(text: string): string {
	const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
	return text.replace(/[&<>"']/g, (character) => entities[character] ?? character);
}
