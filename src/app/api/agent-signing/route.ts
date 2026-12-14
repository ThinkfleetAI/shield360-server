import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { getSigner, listKeys, setSignerName } from "@/lib/platform/agent-signing/store";
import { SIGNING_LIMITS, signerAddress, signerDomain } from "@/lib/platform/agent-signing/types";
import { NO_STORE, inboundRouteContext } from "@/lib/platform/inbound-agents/route-context";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: agent request signing — the console (Agent authorization → Request signing).
//
// GET /api/agent-signing — whether request signing is available on this
//   server, the current environment's signer (name, directory URL) and its
//   agents' keys, and what the caller may do.
// PUT /api/agent-signing { name } — sets or renames the signer. A rename moves
//   the key directory to a new address. Needs agent_authorization.manage;
//   audited with the name before and after.
//
// The environment is always the caller's current one.

async function GETHandler(request: Request) {
	const ctx = await inboundRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const domain = signerDomain();
		const [signer, keys] = await Promise.all([getSigner(ctx.tenantId), listKeys(ctx.tenantId)]);
		return Response.json(
			{
				data: {
					available: !!domain,
					domain,
					signer: signer && domain ? { ...signerAddress(signer.name, domain), updatedAt: signer.updatedAt } : signer ? { name: signer.name, updatedAt: signer.updatedAt } : null,
					keys,
					limits: { directoryKeys: SIGNING_LIMITS.directoryKeys, activeKeys: SIGNING_LIMITS.activeKeys },
					canManage: ctx.canManage,
				},
			},
			{ headers: NO_STORE }
		);
	} catch (err) {
		consoleLog(`Agent request signing could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: getMessage().AGENT_SIGNING_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data;
	if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((k) => k !== "name")) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	}
	const ctx = await inboundRouteContext(request);
	if (ctx.denied) return ctx.denied;
	if (!ctx.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	try {
		const result = await setSignerName(ctx.tenantId, body.name, ctx.userId);
		if (!result.ok) {
			const err = { invalid: m.AGENT_SIGNING_NAME_INVALID, reserved: m.AGENT_SIGNING_NAME_RESERVED, taken: m.AGENT_SIGNING_NAME_TAKEN }[result.error];
			return Response.json({ err }, { status: result.error === "taken" ? 409 : 400, headers: NO_STORE });
		}
		if (result.before !== result.name) {
			await recordAuditEvent({
				action: "agent_signing.signer.update",
				category: "change",
				targetType: "database_config",
				targetId: ctx.tenantId,
				metadata: { tenantId: ctx.tenantId, before: result.before, after: result.name },
			});
		}
		return Response.json({ data: { name: result.name } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Agent signer could not be saved: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.AGENT_SIGNING_SAVE_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("agent_authorization.read", GETHandler, { requireDbConfig: true });
export const PUT = withLicensedChange(withRouteAccess("agent_authorization.manage", PUTHandler, { requireDbConfig: true }));
