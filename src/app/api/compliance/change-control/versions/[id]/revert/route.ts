import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import {
	ensureOrganisationPolicy,
	getEnvironmentOverrides,
	saveEnvironmentOverrides,
	saveOrganisationPolicy,
} from "@/lib/platform/collector/enforcement-store";
import { auditEnforcementChange } from "@/lib/platform/collector/enforcement-routes";
import { settingsHashOf } from "@/lib/platform/collector/enforcement-versions";
import { gateEnforcementChange, revertSource } from "@/lib/platform/change-control/enforcement";
import { answer, readObjectBody, routeId, viewerOf } from "@/lib/platform/change-control/routes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: change control — restore an earlier version of the organisation's
// enforcement policy or of one of its environments' overrides.
//
// POST { changeComment? } — the version's settings, validated as a save would
// be, applied as a new version ("reverted"). Like any change: a freeze
// answers 423, a required comment must be sent, and with approval required
// it answers 202 with the pending change. 409 when the version is what
// already applies, or no longer validates. Needs what changing the policy
// needs, across the organisation.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	const [bad, body] = await readObjectBody(request);
	if (bad) return bad;
	const id = await routeId(context);
	return answer(async () => {
		const source = await revertSource(viewer.organisationId, id);
		const { target, settings, row } = source;
		const live =
			target.type === "enforcement_policy"
				? (await ensureOrganisationPolicy(viewer.organisationId)).settings
				: (await getEnvironmentOverrides(target.databaseConfigId)).overrides;
		if (settingsHashOf(live) === settingsHashOf(settings)) return Response.json({ err: m.POLICY_VERSION_ALREADY_APPLIES, code: "already_applies" }, { status: 409 });
		const gate = await gateEnforcementChange({ principal: viewer, organisationId: viewer.organisationId, body, target, next: settings, operation: "revert", revertOfVersion: row.version });
		if ("response" in gate) return gate.response;
		const meta = { comment: gate.comment, change: "reverted" as const, revertedFromVersion: row.version };
		if (target.type === "enforcement_policy") {
			await saveOrganisationPolicy(viewer.organisationId, settings, viewer.userId, meta);
			await auditEnforcementChange("compliance.enforcement_policy.revert", { type: "enforcement_policy", id: viewer.organisationId }, live, settings, {
				organisationId: viewer.organisationId,
				revertedFromVersion: row.version,
			});
		} else {
			await saveEnvironmentOverrides(viewer.organisationId, target.databaseConfigId, settings, viewer.userId, meta);
			await auditEnforcementChange("compliance.enforcement_policy.override.revert", { type: "enforcement_policy_override", id: target.databaseConfigId }, live, settings, {
				organisationId: viewer.organisationId,
				tenantId: target.databaseConfigId,
				projectId: target.projectId ?? undefined,
				revertedFromVersion: row.version,
			});
		}
		return { reverted: true, version: row.version };
	});
}

export const POST = withResolvedParams(withRouteAccess(
	"policies.manage",
	withRouteAccess("collector.policy", withAudit(POSTHandler), { organisationWide: true }),
	{ organisationWide: true }
));
