import getMessage from "@/constants/messages";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER, type AuthenticatedCollector } from "@/lib/platform/collector/enrollment";

// SHIELD: host agent — what the agent-facing routes share. The caller is a
// collector device enrolled as a host; its host and environment come from the
// token, never from the request.

export const NO_STORE = { "Cache-Control": "private, no-store" };
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { ...NO_STORE, ...headers } });

export async function hostCaller(request: Request, authenticate: (token: string | null) => Promise<AuthenticatedCollector | null> = authenticateCollector): Promise<AuthenticatedCollector | Response> {
	const m = getMessage();
	const collector = await authenticate(request.headers.get(COLLECTOR_TOKEN_HEADER));
	if (!collector) return json({ err: m.COLLECTOR_TOKEN_REJECTED }, 401);
	if (collector.kind !== "host") return json({ err: m.HA_NOT_HOST }, 403);
	return collector;
}

/** The JSON body, at most max characters: null when it is too large or not JSON. */
export async function readBody(request: Request, max: number): Promise<{ ok: true; body: unknown } | { ok: false; status: 400 | 413 }> {
	const declared = Number(request.headers.get("content-length") || 0);
	if (declared > max) return { ok: false, status: 413 };
	try {
		const text = await request.text();
		if (text.length > max) return { ok: false, status: 413 };
		return { ok: true, body: JSON.parse(text) };
	} catch {
		return { ok: false, status: 400 };
	}
}
