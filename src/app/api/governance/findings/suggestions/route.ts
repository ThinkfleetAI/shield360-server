import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { getFindingSuggestions } from "@/lib/platform/governance/findings";
import { packFor } from "@/lib/platform/governance/findings/suggestions";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/governance/findings/suggestions?framework=iso_42001
//
// What the platform suggests raising as findings for one framework of the
// caller's own environment: controls whose latest recorded day is a gap, and
// applicable controls whose attested review is overdue, except those a
// finding that is not closed already covers. Read-only: nothing is created
// until a person raises it. Not on the Auditor allowlist
// (lib/auditor/policy.ts): suggestions are not records.

async function GETHandler(request: Request) {
	const m = getMessage();
	const framework = new URL(request.url).searchParams.get("framework")?.trim() || "";
	if (!packFor(framework)) return Response.json({ err: m.FINDING_INVALID_FILTER("framework") }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		return Response.json({ data: { framework, suggestions: await getFindingSuggestions(tenantId, framework) } });
	} catch (err) {
		consoleLog(`Finding suggestions could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

// The same permission as the control status the suggestions are read from;
// the Controls page offers them only to those who may raise findings.
export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
