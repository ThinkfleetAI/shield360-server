import { demoLeadOrigins } from "@/lib/demo/leads";

// SHIELD: gated demo — what the public demo endpoints share: CORS for the
// marketing site's origins (SHIELD360_DEMO_LEAD_ORIGINS) and JSON answers.

export function corsHeaders(request: Request): Record<string, string> {
	const origin = request.headers.get("origin");
	if (!origin || !demoLeadOrigins().includes(origin)) return {};
	return {
		"access-control-allow-origin": origin,
		"access-control-allow-methods": "POST, OPTIONS",
		"access-control-allow-headers": "content-type",
		"access-control-max-age": "600",
		vary: "Origin",
	};
}

export function reply(request: Request, body: unknown, status: number, extra: Record<string, string> = {}) {
	return Response.json(body, { status, headers: { ...corsHeaders(request), ...extra } });
}

export function preflight(request: Request) {
	return new Response(null, { status: 204, headers: corsHeaders(request) });
}

/** A browser on another site is refused; a request with no Origin (a server) is not a browser. */
export function foreignOrigin(request: Request): boolean {
	const origin = request.headers.get("origin");
	return Boolean(origin && !demoLeadOrigins().includes(origin));
}
