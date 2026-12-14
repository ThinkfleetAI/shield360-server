import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import type { MetricParams } from "@/lib/platform/common";
import { getLogLevelSeries, getLogPatterns } from "@/lib/platform/logs/read";
import { logsExplorerHandler } from "@/lib/platform/logs/explorer-route";
import { analystError, analystScope } from "@/lib/platform/analyst/scope";
import { explainLogs } from "@/lib/platform/analyst/logs/explain";

export const dynamic = "force-dynamic";

// SHIELD: AI analyst — POST with the logs list's body (explorer-route.ts):
// the selection's patterns and level counts, explained by the analyst model
// (lib/platform/analyst/logs/explain.ts). Refusals (analyst off, no model,
// budget, hourly cap) answer 200 with the reason, so the page can say why.

async function explain(params: MetricParams, request: Request) {
	try {
		const scope = await analystScope(request);
		const [patterns, levels] = await Promise.all([getLogPatterns(params), getLogLevelSeries(params)]);
		if (patterns.unsupported && levels.unsupported) return { data: { status: "unsupported" } };
		if (patterns.err && levels.err) return Response.json({ err: patterns.err }, { status: 503 });
		return { data: await explainLogs(scope, { params, patterns: patterns.patterns, levels: levels.rows }) };
	} catch (err) {
		return analystError(err);
	}
}

export const POST = withRouteAccess("logs.read", withDemoReadOnly(logsExplorerHandler(explain), { ai: true }), { requireDbConfig: true });
