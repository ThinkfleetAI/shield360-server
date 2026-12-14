import getMessage from "@/constants/messages";
import { requireRouteAccess, withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { mayContain } from "@/lib/platform/detections/contain-access";
import { readBody, NO_STORE } from "@/lib/red-team/http";
import { applyRangeLayers, assertRangeOrganisation, parseRangeLayers } from "@/lib/red-team/range";
import { rangeContext, rangeErrorResponse, rangeInvalid } from "@/lib/red-team/range-http";
import { currentPrincipal } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

// SHIELD: attack range — PUT /api/red-team/range/layers { round: 1..4 } or
// { edge, app, host }: the protection layers for a round. Writes the RASP
// settings of the two range apps (Edge's route and the target app), Edge's
// honeypots and the Defend trap action (environment), and the host agent's
// mode, decoys and fan-out and AI Defense's automatic containment
// (organization; range.ts rangeExtras: all on in round 4, the full square). Range environments only (403 not_range);
// the host agent part also needs a range-only organization. Needs red_team.run,
// policies.manage and collector.manage (organization role), and turning on
// automatic host response needs the containment permission, as the host
// agent settings route asks.

async function PUTHandler(request: Request) {
	const parsed = await readBody(request);
	if ("error" in parsed) return parsed.error;
	const layers = parseRangeLayers(parsed.body);
	if (!layers) return rangeInvalid();
	const r = await rangeContext(request);
	if ("denied" in r) return r.denied;
	for (const [access, options] of [
		["policies.manage", {}],
		["collector.manage", { organisationWide: true }],
	] as const) {
		const denied = await requireRouteAccess(access, request, options);
		if (denied) return denied;
	}
	if (layers.host === "auto") {
		const principal = await currentPrincipal(request);
		if (!principal || !mayContain(principal)) return Response.json({ err: getMessage().RT_RANGE_NEEDS_CONTAIN, code: "needs_contain" }, { status: 403, headers: NO_STORE });
	}
	try {
		await assertRangeOrganisation(r.c);
		const applied = await applyRangeLayers(r.c, layers);
		await recordAuditEvent({
			action: "red_team.range.layers",
			targetType: "red_team_range",
			targetId: r.c.databaseConfigId,
			metadata: { tenantId: r.c.databaseConfigId, edge: layers.edge, app: layers.app, host: layers.host, containment: applied.containment, honeypots: applied.honeypots.mode, traps: applied.defendTraps, via: r.c.via },
		});
		return Response.json({ layers: applied }, { headers: NO_STORE });
	} catch (err) {
		return rangeErrorResponse(err);
	}
}

export const PUT = withAudit(withRouteAccess("red_team.run", PUTHandler));
