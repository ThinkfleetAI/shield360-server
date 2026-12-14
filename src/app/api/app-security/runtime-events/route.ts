import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { canSeeClientIps } from "@/lib/platform/edge/block-address";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { withoutClientIpFilter, withoutClientIps } from "@/lib/security/runtime-events/client-ip";
import { readRuntimeEvents } from "@/lib/security/runtime-events/read";
import { resolveAppAliases } from "@/lib/security/app-aliases-read";
import { isRuntimeEventSource, parseRuntimeFilters, parseRuntimeLimit, parseRuntimeParts, parseRuntimeWindow } from "@/lib/security/runtime-events/shared";
import { consoleLog } from "@/utils/log";
// SHIELD: free app protection — WAF events only on the free tool's narrower view.
import { moduleRequiredResponse, narrowedModuleFor } from "@/lib/modules/enforcement";

export const dynamic = "force-dynamic";

// GET /api/app-security/runtime-events?source=waf|tetragon&start&end&limit[&insights=1][&parts=list,series,summary,top]
//   WAF filters: decision (blocked, monitored, failed), attack, route, app (with its aliases)
//   Tetragon filters: policy, action, namespace, pod, binary, node
//
// SHIELD: runtime events — Detections' WAF (Shield360 Edge, OWASP Coraza) and
// Tetragon sources: the newest events, counts over time and the top attack
// categories or policies, in the caller's current environment (checked to
// belong to their organization; nothing in the request names one). The
// window is at most 30 days. Rule ids, decisions, binaries and workloads
// only: never a request value or a command line. Recorded as data access.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const source = params.get("source");
	if (!isRuntimeEventSource(source)) return Response.json({ err: m.RUNTIME_EVENTS_SOURCE_INVALID }, { status: 400, headers: NO_STORE });
	const window = parseRuntimeWindow(params);
	if (!window) return Response.json({ err: m.RUNTIME_EVENTS_WINDOW_INVALID }, { status: 400, headers: NO_STORE });
	// SHIELD: security overview perf — only the parts the caller shows.
	const parts = parseRuntimeParts(params.get("parts"));
	if (!parts) return Response.json({ err: m.RUNTIME_EVENTS_PARTS_INVALID }, { status: 400, headers: NO_STORE });
	try {
		const scope = await policyScope(request);
		// SHIELD: free app protection — Tetragon's events stay Security's.
		if (source !== "waf" && (await narrowedModuleFor(request, scope.organisationId))) return moduleRequiredResponse("security");
		// SHIELD: full client addresses only for those who may block them.
		const ips = await canSeeClientIps(request);
		const filters = ips ? parseRuntimeFilters(params) : withoutClientIpFilter(parseRuntimeFilters(params));
		// SHIELD: security drill-down — ?srule=<id>: the events of the requests one rule of this environment matches.
		if (source === "waf" && filters.securityRule) {
			const { getRuleSet } = await import("@/lib/security/rules/store");
			const { edgeCondition } = await import("@/lib/security/rules/traffic");
			const rule = (await getRuleSet(scope.databaseConfigId)).set.rules.find((r) => r.id === filters.securityRule);
			if (!rule) return Response.json({ err: m.RUNTIME_EVENTS_RULE_NOT_FOUND }, { status: 404, headers: NO_STORE });
			const ruleParams: Record<string, unknown> = {};
			const sql = edgeCondition(rule, "sr", ruleParams);
			if (sql === null) return Response.json({ err: m.RUNTIME_EVENTS_RULE_NOT_AT_EDGE }, { status: 400, headers: NO_STORE });
			filters.ruleSql = { sql, params: ruleParams };
		}
		// SHIELD: app identity — one app's events under every name and Edge route it goes by (lib/security/app-aliases.ts).
		if (source === "waf" && filters.app) {
			const aliases = await resolveAppAliases(scope.databaseConfigId, filters.app);
			if (aliases) filters.appAliases = { names: aliases.names, routes: aliases.routes };
		}
		// SHIELD: the Edge report only where it is shown (insights=1).
		const data = await readRuntimeEvents(scope.databaseConfigId, source, window, filters, parseRuntimeLimit(params.get("limit")), params.get("insights") === "1", parts);
		return Response.json({ data: ips ? data : withoutClientIps(data), clientIps: ips }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		consoleLog(`Runtime events read failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.RUNTIME_EVENTS_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withAccessLog("security.runtime_events.read", withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true }));
