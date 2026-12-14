import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { NO_STORE, readBody } from "@/lib/red-team/http";
import { parseRangeRun, startRangeRun } from "@/lib/red-team/range";
import { rangeContext, rangeErrorResponse, rangeInvalid } from "@/lib/red-team/range-http";

export const dynamic = "force-dynamic";

// SHIELD: attack range — POST /api/red-team/range/runs { kind, host, scheme?,
// port?, windowMinutes? }: a red team run against the range Edge, with the
// range's fixed scope and every scenario. `adaptive` waits for
// `shield360 redteam run`; `blackbox` is claimed at once and its signing key
// is in this answer only (the black-box harness signs its own requests with
// it), never logged or audited. The host must already report to the
// environment (verified as enrolled). Range environments only.

async function POSTHandler(request: Request) {
	const parsed = await readBody(request);
	if ("error" in parsed) return parsed.error;
	const input = parseRangeRun(parsed.body);
	if (!input) return rangeInvalid();
	const r = await rangeContext(request);
	if ("denied" in r) return r.denied;
	try {
		const run = await startRangeRun(r.c, input);
		await recordAuditEvent({
			action: "red_team.range.run",
			targetType: "red_team_run",
			targetId: run.runId,
			metadata: { tenantId: r.c.databaseConfigId, kind: run.kind, host: input.host, until: run.until, via: r.c.via },
		});
		return Response.json({ run }, { status: 201, headers: NO_STORE });
	} catch (err) {
		return rangeErrorResponse(err);
	}
}

export const POST = withAudit(withRouteAccess("red_team.run", POSTHandler));
