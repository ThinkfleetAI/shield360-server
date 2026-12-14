import getMessage from "@/constants/messages";

// SHIELD: Edge firewall rules — the Edge screen's old write routes, now that
// their rules and settings live in Security → Rules. A write there answers
// 410 Gone with where it moved, so a script or an old page finds the new
// route instead of changing something nothing reads. Reads keep working.

export const RULES_API = "/api/security/rules";
export const EDGE_LISTENERS_API = "/api/security/rules/edge-listeners";
export const IP_SETS_API = "/api/security/rules/ip-sets";
export const HONEYPOTS_API = "/api/security/rules/honeypots";

export function movedToRules(to: string): Response {
	return Response.json({ err: getMessage().SR_MOVED_TO_RULES(to), moved: to }, { status: 410, headers: { "Cache-Control": "no-store", Link: `<${to}>; rel="successor-version"` } });
}
