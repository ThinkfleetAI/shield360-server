import { withPlatformCollectorAccess } from "@/lib/access/platform-collectors";
import getMessage from "@/constants/messages";
import { INSTANCE_ID } from "@/lib/platform/fleet-hub/instance-id";
import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { SERVER_EVENTS } from "@/constants/events";
import { updateTlsConnection } from "@/lib/platform/fleet-hub";
import PostHogServer from "@/lib/posthog";
import { withResolvedParams } from "@/lib/next/route-params";

async function POSTHandler(request: Request, context: { params: { id: string } }) {
	const startTimestamp = Date.now();
	const id = context?.params?.id;
	if (typeof id !== "string" || !INSTANCE_ID.test(id)) {
		return Response.json({ err: getMessage().FLEET_HUB_AGENT_INVALID_ID }, { status: 400 });
	}
	let body: { tlsMin?: unknown };
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: getMessage().FLEET_HUB_INVALID_BODY }, { status: 400 });
	}
	const tlsMin = body?.tlsMin;
	if (typeof tlsMin !== "string") {
		return Response.json({ err: getMessage().FLEET_HUB_INVALID_BODY }, { status: 400 });
	}
	const res = await updateTlsConnection(id, tlsMin);
	PostHogServer.fireEvent({
		event: res.err ? SERVER_EVENTS.FLEET_HUB_TLS_CONNECTION_FAILURE : SERVER_EVENTS.FLEET_HUB_TLS_CONNECTION_SUCCESS,
		startTimestamp,
	});
	return Response.json(res);
}

export const POST = withResolvedParams(withAudit(withCurrentOrganisationPermission("fleet_hub:configure", withPlatformCollectorAccess(POSTHandler))));
