import { withPlatformCollectorAccess } from "@/lib/access/platform-collectors";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { getAgentByInstanceId } from "@/lib/platform/fleet-hub";
// SHIELD: the id is validated, and a failure answers with a status and a
// message the page can show. It used to answer 200 for every outcome, or throw
// on the OpAMP server's plain-text 404, and the detail page rendered blank.
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";

import { INSTANCE_ID } from "@/lib/platform/fleet-hub/instance-id";
import { withResolvedParams } from "@/lib/next/route-params";

async function GETHandler(_: Request, context: { params: { id: string } }) {
	const id = context?.params?.id;
	if (typeof id !== "string" || !INSTANCE_ID.test(id)) {
		return Response.json({ err: getMessage().FLEET_HUB_AGENT_INVALID_ID }, { status: 400 });
	}

	const res = await getAgentByInstanceId(id);
	if (res.err) {
		if (res.status === 404) {
			return Response.json({ err: getMessage().FLEET_HUB_AGENT_NOT_FOUND }, { status: 404 });
		}
		consoleLog(`Fleet Hub: loading collector ${id} failed (${res.status ?? "no status"}): ${res.err}`);
		return Response.json({ err: getMessage().FLEET_HUB_AGENT_LOAD_FAILED }, { status: 502 });
	}
	return Response.json({ data: res.data });
}

export const GET = withResolvedParams(withCurrentOrganisationPermission("fleet_hub:read", withPlatformCollectorAccess(GETHandler)));
