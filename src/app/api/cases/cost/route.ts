import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { readCaseCosts } from "@/lib/platform/cost/case-cost";
import { SECURITY_COST_KINDS } from "@/lib/platform/cost/entity-cost-shared";
import { parseCostRequest } from "@/lib/platform/cost/request";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: cost behind everything — Security's cases list.
//
// GET /api/cases/cost?kind=case&id=<case id>&id=… (one page, at most 200)
//
// What the activity behind each case cost, from its attack story's totals
// (AI usage on the ledger and the apps' compute for the attacker's server
// time), for the caller's own environment's cases. A case with no story is
// left out. Security's (the /api/cases module) with cases.read.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	const parsed = parseCostRequest(request.url, SECURITY_COST_KINDS);
	if (!parsed) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		return Response.json({ data: await readCaseCosts(session.databaseConfigId, parsed.ids) }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Case cost failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.ENTITY_COST_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("cases.read", GETHandler, { requireDbConfig: true });
