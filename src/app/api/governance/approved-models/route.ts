import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import {
	getApprovedModelsPolicy,
	parseApprovedModelsPolicy,
	updateApprovedModelsPolicy,
} from "@/lib/platform/governance/approved-models";
import asaw from "@/utils/asaw";

export const dynamic = "force-dynamic";

// The approved AI providers and models for the signed-in user's current
// database config. Reading needs the fleet view; saving needs the right to
// change what is collected, and is audited.

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const [err, policy] = await asaw(getApprovedModelsPolicy(session.databaseConfigId));
	if (err || !policy) return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	return Response.json({ policy });
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const [parseErr, policy] = parseApprovedModelsPolicy(body);
	if (parseErr || !policy) return Response.json({ err: parseErr }, { status: 400 });

	const [err, saved] = await asaw(updateApprovedModelsPolicy(session.databaseConfigId, policy, session.userId));
	if (err || !saved) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	return Response.json({ policy: saved });
}

export const GET = withRouteAccess("collector.read", GETHandler);
export const PUT = withAudit(withRouteAccess("collector.policy", PUTHandler));
