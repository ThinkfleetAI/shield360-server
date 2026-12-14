import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { investigationResponse } from "@/lib/investigation/server/load";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: investigation detail pages — GET
// /api/investigation/detection/<event id>?source=rasp|ai_security|waf[&app][&at]:
// one detection event in the caller's current environment, as its detail
// page shows it: the investigation template (with analysts' edits), the key
// facts, the timeline (what each layer did) and the evidence, plus the event
// replay itself, read once. Each source is read under the permission of its
// own route (/api/app-security/events/[id]): RASP and Edge events Data
// protection, AI security events AI security; Edge events, spans and logs
// are left out without their own permissions. Recorded as data access.

type Ctx = { params: Record<string, string> | Promise<Record<string, string>> };

async function handler(request: Request, context: Ctx) {
	const id = (await context.params)?.id;
	return investigationResponse("detection", request, String(id ?? ""));
}

const RASP = withRouteAccess("compliance.dataprotection.view", handler, { requireDbConfig: true });
const AI_SECURITY = withRouteAccess("ai_security.read", handler, { requireDbConfig: true });
const WAF = withRouteAccess("compliance.dataprotection.view", handler, { requireDbConfig: true });

async function GETHandler(request: Request, context: Ctx) {
	// Each source is answered under its own permission; an unknown one is checked as RASP, then refused as malformed.
	const source = new URL(request.url).searchParams.get("source");
	if (source === "ai_security") return AI_SECURITY(request, context);
	if (source === "waf") return WAF(request, context);
	return RASP(request, context);
}

const LOGGED = withAccessLog("security.event.read", GETHandler, (_body, context) => ({ targetType: "security_event", targetId: context?.params?.id }));

async function GETRoute(request: Request, context: Ctx) {
	return LOGGED(request, context);
}

export const GET = withResolvedParams(GETRoute);
