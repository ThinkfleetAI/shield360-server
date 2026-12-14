import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { parseProfile } from "@/lib/platform/governance/eu-ai-act/input";
import { saveProfile } from "@/lib/platform/governance/eu-ai-act/records";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: EU AI Act — PUT /api/governance/eu-ai-act/profile
//   { roles: ["provider" | "deployer" | "importer" | "distributor" | "gpai_provider"],
//     publicBody?, outsideEu?, gpaiSystemicRisk? } — the organisation's roles
//   in the caller's own database config, from which the Articles that apply
//   are derived. Needs a signed-in user with compliance.soa.manage.

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, input] = parseProfile(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const { before, after } = await saveProfile(session.databaseConfigId, input, session.userId);
		await recordAuditEvent({
			action: "eu_ai_act.profile.update",
			category: "change",
			targetType: "eu_ai_act_profile",
			targetId: session.databaseConfigId,
			metadata: {
				tenantId: session.databaseConfigId,
				roles: after.roles.join(","),
				previousRoles: before.roles.join(","),
				publicBody: after.publicBody,
				outsideEu: after.outsideEu,
				gpaiSystemicRisk: after.gpaiSystemicRisk,
			},
		});
		return Response.json({ data: { profile: after } });
	} catch (err) {
		consoleLog(`EU AI Act profile could not be saved: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const PUT = withRouteAccess("compliance.soa.manage", PUTHandler, { requireDbConfig: true });
