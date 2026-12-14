import { NO_STORE } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, securityCaller } from "@/lib/security/automation/http";
import { DRILL_READ_DAYS, entityBreakdown, entityFactors, entityTrend } from "@/lib/security/risk/breakdown";
import { maskAddresses } from "@/lib/security/risk/evidence";
import { isEntityType } from "@/lib/security/risk/score";

export const dynamic = "force-dynamic";

// SHIELD: risk drill-down (Security → Respond → Risk) — GET one entity's
// score taken apart: ?type=client_network|person|agent|app&key=… answers
// { breakdown, trend, partial }: every factor with its share and every item
// (alert, automatic response, case) with the points it adds, and the score at
// the end of each of the last seven days. Computed live from the same bounded
// PostgreSQL reads as a scoring pass; the stored score is not changed.
// Alert titles show client networks, not addresses, unless the viewer may
// see addresses.
// SHIELD: risk drill-down — also { factors }: every factor this entity type
// can have, with its points, count and arrivals per day (zero when none), and
// { stored }: the score the list shows ({ score, computedAt }, null when none),
// so a score that has since aged out is explained rather than left blank.

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const type = params.get("type");
	const key = params.get("key")?.trim() ?? "";
	if (!isEntityType(type)) return badField("type");
	if (!key || key.length > 200) return badField("key");
	const [denied, caller] = await securityCaller(request);
	if (denied) return denied;
	const now = new Date();
	const { entityRisk, readSignalsWithCap } = await import("@/lib/security/risk/store");
	const [{ signals, partial }, stored] = await Promise.all([readSignalsWithCap(caller.env, now, DRILL_READ_DAYS), entityRisk(caller.env.databaseConfigId, type, key)]);
	const breakdown = entityBreakdown(signals, type, key, now);
	if (breakdown && !caller.canSeeAddresses) for (const f of breakdown.factors) for (const i of f.items) i.title = maskAddresses(i.title);
	return Response.json(
		{ breakdown, trend: entityTrend(signals, type, key, now), factors: entityFactors(signals, type, key, now), stored: stored ? { score: stored.score, computedAt: stored.computedAt } : null, partial },
		{ headers: NO_STORE }
	);
}

export const GET = withCurrentOrganisationPermission("policies.read", GETHandler);
