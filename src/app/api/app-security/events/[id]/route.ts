import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { canSeeClientIps } from "@/lib/platform/edge/block-address";
import { contentPolicyFor } from "@/lib/platform/retention/store";
// SHIELD: content capture — whether the environment captures request and response contents.
import { capturePolicyFor } from "@/lib/platform/capture/store";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { readSecurityEventReplay } from "@/lib/security/event-replay/read";
import { parseSecurityEventQuery, type SecurityEventSource } from "@/lib/security/event-replay/shared";
import { consoleLog } from "@/utils/log";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/app-security/events/[id]?source=rasp|ai_security|waf[&app][&at]
//
// SHIELD: security event replay — one runtime protection (RASP) or AI app
// security event in the caller's current environment (checked to belong to
// their organization; nothing in the request names one), with "How it
// happened": the request's layers in order and the client's other requests
// around it. Each source needs the permission of the page that reads it
// today: RASP events Data protection, AI security events AI security. Edge's
// events need Data protection and the app's spans Traces; without them those
// parts are left out and the answer says so. Full client addresses only for
// those who may change the firewall. `app` and `at` only narrow the lookup.
// Recorded as data access. SHIELD: content capture — where the environment
// captures request and response contents, Edge's steps carry them (with Data
// protection, as Edge's events); credentials only as tokens, revealed through
// POST /api/app-security/captured-credentials/reveal.

const NO_STORE = { "Cache-Control": "private, no-store" };
type Ctx = { params: Record<string, string> | Promise<Record<string, string>> };

const EDGE_READ = "compliance.dataprotection.view";
const SPANS_READ = "traces.read";
// SHIELD: security event page — the request's log lines need the Logs list's permission.
const LOGS_READ = "logs.read";

function handler(source: SecurityEventSource) {
	return async (request: Request, context: Ctx) => {
		const m = getMessage();
		const params = new URL(request.url).searchParams;
		const query = parseSecurityEventQuery((await context.params)?.id, params);
		if (!query || query.source !== source) return Response.json({ err: m.SECURITY_EVENT_INVALID }, { status: 400, headers: NO_STORE });
		try {
			const scope = await policyScope(request);
			const principal = await currentPrincipal(request);
			const permissions = principal?.permissions ?? new Set<string>();
			const [clientIps, policy, capture] = await Promise.all([canSeeClientIps(request), contentPolicyFor(scope.databaseConfigId), capturePolicyFor(scope.databaseConfigId)]);
			const data = await readSecurityEventReplay(scope.databaseConfigId, query, {
				edge: allows(permissions, EDGE_READ),
				spans: allows(permissions, SPANS_READ),
				clientIps,
				storesContent: policy.settings.storeContent === true,
				capturesContent: capture.settings.mode !== "off",
				logs: allows(permissions, LOGS_READ),
			});
			if (!data) return Response.json({ err: m.SECURITY_EVENT_NOT_FOUND }, { status: 404, headers: NO_STORE });
			return Response.json({ data }, { headers: NO_STORE });
		} catch (err) {
			if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
			consoleLog(`Security event read failed: ${err instanceof Error ? err.name : "error"}`);
			return Response.json({ err: m.SECURITY_EVENT_LOAD_FAILED }, { status: 500, headers: NO_STORE });
		}
	};
}

const RASP = withRouteAccess("compliance.dataprotection.view", handler("rasp"), { requireDbConfig: true });
const AI_SECURITY = withRouteAccess("ai_security.read", handler("ai_security"), { requireDbConfig: true });
// SHIELD: security event page — an Edge event needs Data protection, as the Edge events list.
const WAF = withRouteAccess("compliance.dataprotection.view", handler("waf"), { requireDbConfig: true });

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

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
