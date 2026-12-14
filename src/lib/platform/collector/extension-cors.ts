import { COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";

// CORS for the Shield360 browser extension.
//
// The extension enrols, reads its policy and reports guard events from its
// service worker, whose origin is chrome-extension://<id> (or extension://<id>
// in older Edge builds). The Shield360 URL comes from managed storage, so it is
// not in the extension's host permissions and the browser applies CORS.
//
// Only those device routes answer (SHIELD: and the budget decision,
// /api/budgets/decision), and only to an extension origin. The
// credential is the install key or the device token in a header, never a
// cookie, so credentials are not allowed: a page cannot ride a signed-in
// administrator's session through these routes. Any other origin gets no CORS
// headers, which is what it got before.

/** A Chromium extension id: 32 characters from a to p. */
const EXTENSION_ORIGIN = /^(?:chrome-extension|extension):\/\/[a-p]{32}$/;

export const EXTENSION_CORS_METHODS = "GET, POST, OPTIONS";
export const EXTENSION_CORS_HEADERS = `content-type, ${COLLECTOR_TOKEN_HEADER}`;
const MAX_AGE_SECONDS = "600";

export function isExtensionOrigin(origin: string | null | undefined): origin is string {
	return typeof origin === "string" && EXTENSION_ORIGIN.test(origin);
}

/** The CORS headers for a request, or null when its origin is not an extension. */
export function extensionCorsHeaders(request: Pick<Request, "headers">): Record<string, string> | null {
	const origin = request.headers?.get?.("origin");
	if (!isExtensionOrigin(origin)) return null;
	return {
		"Access-Control-Allow-Origin": origin,
		"Access-Control-Allow-Methods": EXTENSION_CORS_METHODS,
		"Access-Control-Allow-Headers": EXTENSION_CORS_HEADERS,
		"Access-Control-Max-Age": MAX_AGE_SECONDS,
		Vary: "Origin",
	};
}

/** `response` with the extension's CORS headers when the request came from one; otherwise unchanged. */
export function withExtensionCorsHeaders(request: Pick<Request, "headers">, response: Response): Response {
	const cors = extensionCorsHeaders(request);
	if (!cors) return response;
	try {
		for (const [name, value] of Object.entries(cors)) response.headers.set(name, value);
		return response;
	} catch {
		// A response whose headers cannot be changed: copy it.
		const headers = new Headers(response.headers);
		for (const [name, value] of Object.entries(cors)) headers.set(name, value);
		return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
	}
}

/** Wraps a route handler so its responses carry the extension's CORS headers. */
export function withExtensionCors<A extends unknown[]>(
	handler: (request: Request, ...rest: A) => Promise<Response>
): (request: Request, ...rest: A) => Promise<Response> {
	return async (request, ...rest) => withExtensionCorsHeaders(request, await handler(request, ...rest));
}

/** The preflight answer: 204, with CORS headers only for an extension origin. */
export function extensionPreflight(request: Request): Response {
	const cors = extensionCorsHeaders(request);
	return new Response(null, { status: 204, headers: { Allow: EXTENSION_CORS_METHODS, ...(cors || {}) } });
}
