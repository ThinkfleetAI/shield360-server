import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { buildOverview } from "@/lib/platform/rogue/overview";
import { currentPrincipal } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

// SHIELD: AI Defense — GET the AI Defense tab: settings, rogue scores,
// containments and attack chains of the caller's current environment, the
// signals that are not reporting and the time to contain. Reading needs
// collector.read; scores and containments also need agent authorization's
// read permission (left out, and said so, without it).

async function GETHandler(request: Request) {
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const principal = await currentPrincipal(request);
	if (!principal) return Response.json({ err: getMessage().UNAUTHORIZED_USER }, { status: 401, headers: NO_STORE });
	return Response.json(await buildOverview(caller.env, principal), { headers: NO_STORE });
}

export const GET = withRouteAccess("collector.read", GETHandler);
