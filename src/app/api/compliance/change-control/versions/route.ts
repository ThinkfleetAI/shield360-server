import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { environmentOf } from "@/lib/platform/collector/enforcement-store";
import { canChangeEnforcement } from "@/lib/platform/collector/enforcement-routes";
import { listEnforcementVersions } from "@/lib/platform/change-control/enforcement";
import { answer, viewerOf } from "@/lib/platform/change-control/routes";

export const dynamic = "force-dynamic";

// SHIELD: change control — the version history of the enforcement policy.
//
//   GET ?scope=organisation  the organisation's policy
//   GET ?scope=environment   the current environment's overrides (project and
//                            environment from the session, never the request)
//
// { versions, canRevert } — each version with what changed from the one
// before (sensitive values masked) and whether it is what applies now.
// Reading needs View agent policies across the organisation.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	const scope = new URL(request.url).searchParams.get("scope") || "organisation";
	if (scope !== "organisation" && scope !== "environment") return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	let databaseConfigId: string | null = null;
	if (scope === "environment") {
		const [refused, session] = await requireCollectorSession();
		if (refused) return refused;
		const env = await environmentOf(session.databaseConfigId);
		if (!env?.project) return Response.json({ err: m.CENTRAL_POLICY_NO_ENVIRONMENT_ORGANISATION }, { status: 404 });
		if (env.project.organisationId !== viewer.organisationId) return Response.json({ err: m.CENTRAL_POLICY_WRONG_ORGANISATION }, { status: 403 });
		databaseConfigId = env.id;
	}
	return answer(async () => ({
		versions: await listEnforcementVersions(viewer.organisationId, databaseConfigId),
		canRevert: await canChangeEnforcement(request),
	}));
}

export const GET = withRouteAccess("policies.read", GETHandler, { organisationWide: true });
