import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { refuseWithoutModule } from "@/lib/modules/enforcement";
import { NO_STORE, placeCaller, retentionError, updateOrganisationLogRetention } from "@/lib/platform/retention/routes";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: log retention — how long the organisation's trace and log tables
// keep rows: a preset ({ preset: "eu_ai_act_logs" | "default" }) or a number
// of days. Without `confirm: true` the answer is 409 with what the change
// would do. See lib/platform/retention/routes.ts. Checks the organisation
// role alone, like the rest of data retention.

async function PUTHandler(request: Request) {
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	try {
		const { principal, organisationId } = await placeCaller(request);
		// SHIELD: Settings by subscription — data retention is basic on every
		// plan; the EU AI Act logs preset is Compliance's.
		if ((parsed.data as { preset?: unknown } | null)?.preset === "eu_ai_act_logs") {
			const refusedModule = await refuseWithoutModule(organisationId, "compliance");
			if (refusedModule) return refusedModule;
		}
		return Response.json({ data: await updateOrganisationLogRetention(principal, organisationId, parsed.data) }, { headers: NO_STORE });
	} catch (err) {
		return retentionError(err);
	}
}

export const PUT = withRouteAccess("data_retention.manage", PUTHandler, { organisationWide: true });
