import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { revokeKey } from "@/lib/platform/agent-signing/store";
import { NO_STORE, inboundRouteContext } from "@/lib/platform/inbound-agents/route-context";
import { consoleLog } from "@/utils/log";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent request signing — DELETE /api/agent-signing/keys/:id revokes
// one of the current environment's agent keys: it leaves the key directory at
// once (caches hold it at most 5 minutes) and can never be registered again
// in this environment. Needs agent_authorization.manage; audited.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
type Context = { params: { id: string } };

async function DELETEHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const ctx = await inboundRouteContext(request);
	if (ctx.denied) return ctx.denied;
	if (!ctx.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	try {
		const revoked = await revokeKey(ctx.tenantId, params.id, ctx.userId);
		if (!revoked) return Response.json({ err: m.AGENT_SIGNING_KEY_NOT_FOUND }, { status: 404, headers: NO_STORE });
		await recordAuditEvent({
			action: "agent_signing.key.revoke",
			category: "change",
			targetType: "agent_signing_key",
			targetId: params.id,
			metadata: { tenantId: ctx.tenantId, keyId: revoked.keyId, label: revoked.label },
		});
		return Response.json({ data: { revoked: true } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Agent signing key could not be revoked: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.AGENT_SIGNING_SAVE_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const DELETE = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.manage", DELETEHandler, { requireDbConfig: true })));
