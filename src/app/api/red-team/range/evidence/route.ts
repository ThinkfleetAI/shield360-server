import { withRouteAccess } from "@/lib/access/route-access";
import { readEvidence } from "@/lib/red-team/evidence";
import { NO_STORE, readBody } from "@/lib/red-team/http";
import { parseEvidenceQuery, rangeEvidence } from "@/lib/red-team/range";
import { rangeContext, rangeErrorResponse, rangeInvalid } from "@/lib/red-team/range-http";

export const dynamic = "force-dynamic";

// SHIELD: attack range — POST /api/red-team/range/evidence { traceIds, start,
// end }: what Edge, RASP and the Defend SDK recorded for these trace ids
// (the black-box attacker's and the benign users' requests), as the red team's
// own evidence reader reads it: layer, blocked, time, rule. Never a payload,
// header or body. At most 2000 ids and a six-hour window. Range environments only.

async function POSTHandler(request: Request) {
	const parsed = await readBody(request);
	if ("error" in parsed) return parsed.error;
	const query = parseEvidenceQuery(parsed.body);
	if (!query) return rangeInvalid();
	const r = await rangeContext(request);
	if ("denied" in r) return r.denied;
	try {
		return Response.json(await rangeEvidence(r.c, query.traceIds, query.window, readEvidence), { headers: NO_STORE });
	} catch (err) {
		return rangeErrorResponse(err);
	}
}

export const POST = withRouteAccess("red_team.read", POSTHandler);
