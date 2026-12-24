// The apps whose identity documents we fetch. A stranger chooses the address in
// client_id, so without this list anyone could make our server call any URL.
const allowedHosts = new Set(["claude.ai", "chatgpt.com"]);

/** Whether an address belongs to Claude or ChatGPT. */
export function isKnownAppUrl(url: string | URL): boolean {
	if (!URL.canParse(String(url))) return false;
	const { protocol, hostname, port } = new URL(url);
	return protocol === "https:" && port === "" && allowedHosts.has(hostname);
}

/**
 * Fetches a Client ID Metadata Document, or the public keys it names. Better
 * Auth ships this for Node.js only, because Node can pin the IP address it
 * connects to. A Worker can't, so the fixed host list above does that job.
 * Better Auth adds its own time limit, size limit and content checks.
 */
export async function fetchClientMetadata(input: string | URL | Request, init?: RequestInit): Promise<Response> {
	const url = input instanceof Request ? input.url : input;
	if (!isKnownAppUrl(url)) throw new TypeError("This client metadata host is not allowed.");
	// Never follow a redirect: it could lead to a host that is not on the list. Workers'
	// fetch has no redirect: "error", so ask for the redirect itself and refuse it here.
	const response = await fetch(input, { ...init, redirect: "manual" });
	// 304 Not Modified is in the same number range but is not a redirect. It answers
	// If-None-Match with "your saved copy is still good", so Better Auth must see it.
	const isRedirect = response.status >= 300 && response.status < 400 && response.status !== 304;
	if (isRedirect || response.redirected) {
		await response.body?.cancel();
		throw new TypeError("The client metadata address redirected, which is not allowed.");
	}
	return response;
}
