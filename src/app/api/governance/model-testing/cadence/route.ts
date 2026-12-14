import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { setCadence } from "@/lib/platform/governance/model-testing";
import { parseCadence } from "@/lib/platform/governance/model-testing/input";
import { NO_STORE, failed } from "@/lib/platform/governance/model-testing/route";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: model testing — how often AI systems are revalidated.
//
// PUT /api/governance/model-testing/cadence
//   { months, revalidateDays? }            the environment's default
//   { assetKey, months, revalidateDays? }  one system's own cadence
//   { assetKey, clear: true }              back to the default
//
// months (1–60) after the last signed-off validation the next falls due;
// revalidateDays (1–365) after a material change. In the caller's own
// database config; audited by withAudit.

async function PUTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [err, input] = parseCadence(parsed.data);
	if (err || !input) return Response.json({ err }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const cadences = await setCadence(session.databaseConfigId, input, session.userId);
		const own = input.assetKey === "*" ? null : cadences.byAsset.get(input.assetKey) ?? null;
		return Response.json({ data: { fallback: cadences.fallback, cadence: own } }, { headers: NO_STORE });
	} catch (error) {
		return failed("the cadence could not be saved", error);
	}
}

export const PUT = withAudit(withRouteAccess("compliance.impact.manage", PUTHandler, { requireDbConfig: true }));
