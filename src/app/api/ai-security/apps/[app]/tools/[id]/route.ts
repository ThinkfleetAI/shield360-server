import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { AiSecurityRouteError, aiSecurityError, appName, readBody, withAiSecurityCaller } from "@/lib/platform/ai-security/route";
import { decideToolPin } from "@/lib/platform/ai-security/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: AI app security — POST /api/ai-security/apps/[app]/tools/[id]
// { decision: "approve" | "reject" } for one reported MCP tool. Approving pins
// its description and schema hashes; the SDK then lets it through (and
// refuses any later change until that is approved too). Audited.

type Ctx = { params: Record<string, string> | Promise<Record<string, string>> };
const ID = /^[a-z0-9]{10,40}$/;

async function POSTHandler(request: Request, context: Ctx) {
	let app: string;
	let id: string;
	let decision: "approved" | "rejected";
	try {
		const params = await context.params;
		app = appName(params.app);
		id = String(params.id || "");
		if (!ID.test(id)) throw new AiSecurityRouteError(getMessage().AI_SECURITY_INVALID_JSON, 400);
		const body = await readBody(request);
		if (body.decision !== "approve" && body.decision !== "reject") throw new AiSecurityRouteError(getMessage().AI_SECURITY_INVALID_SETTING("decision"), 400);
		decision = body.decision === "approve" ? "approved" : "rejected";
	} catch (err) {
		return aiSecurityError(err);
	}
	return withAiSecurityCaller(request, async (caller) => {
		const pin = await decideToolPin(caller.databaseConfigId, app, id, decision, caller.userId);
		if (!pin) throw new AiSecurityRouteError(getMessage().AI_SECURITY_TOOL_NOT_FOUND, 404);
		await recordAuditEvent({
			action: `ai_security.tool.${decision === "approved" ? "approve" : "reject"}`,
			targetType: "mcp_tool",
			targetId: pin.id,
			metadata: { app: app.slice(0, 200), server: pin.server.slice(0, 200), tool: pin.tool.slice(0, 200), descriptionHash: pin.descriptionHash.slice(0, 16) },
		}).catch(() => undefined);
		return { id: pin.id, status: pin.status };
	});
}

export const POST = withResolvedParams(withRouteAccess("ai_security.manage", withAudit(POSTHandler)));
