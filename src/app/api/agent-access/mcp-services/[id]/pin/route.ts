import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { toPublicResource } from "@/lib/platform/agent-gateway/resources";
import { approvePending, pinResource, unpinResource } from "@/lib/platform/agent-gateway/verified";
import { parseJsonBody } from "@/utils/request-json";
import { adminContext, gatewayError } from "../../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: verified MCP (lib/platform/agent-gateway/verified.ts).
// POST /api/agent-access/mcp-services/:id/pin { action: "pin" | "approve" | "unpin" }

const ID = /^[A-Za-z0-9_-]{1,64}$/;

async function POSTHandler(request: Request, { params }: { params: { id: string } }) {
	const m = getMessage();
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = await parseJsonBody<{ action?: unknown }>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const action = parsed.data?.action;
	if (action !== "pin" && action !== "approve" && action !== "unpin") return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const row = action === "pin" ? await pinResource(ctx.tenantId, params.id, ctx.userId) : action === "approve" ? await approvePending(ctx.tenantId, params.id, ctx.userId) : await unpinResource(ctx.tenantId, params.id);
		await recordAuditEvent({ action: `agent_access.mcp_${action === "approve" ? "pin_approve" : action}`, category: "change", targetType: "tool_resource", targetId: params.id, metadata: { tenantId: ctx.tenantId, hash: row.pinnedHash } });
		return Response.json({ data: toPublicResource(row) });
	} catch (error) {
		return gatewayError(error);
	}
}

export const POST = withResolvedParams(withCurrentOrganisationPermission("agent_access:write", POSTHandler));
