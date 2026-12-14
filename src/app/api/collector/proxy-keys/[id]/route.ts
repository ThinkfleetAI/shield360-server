import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { revokeProxyKey } from "@/lib/platform/collector/proxy-keys";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: revokes a hosted AI proxy key of the current environment. The proxy
// stops accepting it within its cache TTL (a minute). Revoking stays possible
// while a self-hosted licence is read-only (lib/licensing/enforcement.ts).

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

async function DELETEHandler(_request: Request, context: { params: { id: string } }) {
	const m = getMessage();
	const id = context?.params?.id;
	if (typeof id !== "string" || !ID_PATTERN.test(id)) {
		return Response.json({ err: m.HOSTED_PROXY_KEY_ID_INVALID }, { status: 400 });
	}
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	if (!(await revokeProxyKey(session.databaseConfigId, id))) {
		return Response.json({ err: m.HOSTED_PROXY_KEY_NOT_FOUND }, { status: 404 });
	}
	return Response.json({ revoked: true });
}

export const DELETE = withResolvedParams(withAudit(withCurrentOrganisationPermission("collector.manage", DELETEHandler)));
