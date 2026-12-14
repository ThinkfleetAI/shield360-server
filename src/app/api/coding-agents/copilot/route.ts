/**
 * POST /api/coding-agents/copilot { window: 7 | 28 | 90 }
 *
 * GitHub Copilot for the Copilot page: what GitHub reports (daily usage per
 * person, editor, feature, language and model; seat activity; Copilot audit
 * events), read from the GitHub Copilot connector's tables, and what
 * Shield360's hooks observed of Copilot's agent per surface. Read only; every
 * read is access-logged.
 */

import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { CodingAgentUnauthorizedError } from "@/lib/platform/coding-agents/auth";
import { requireCodingAgentQueryContext } from "@/lib/platform/coding-agents/source";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { copilotHookActivity } from "@/lib/platform/copilot/hooks";
import { copilotOverview, isCopilotWindow, type CopilotWindow } from "@/lib/platform/copilot/read";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

async function POSTHandler(request: Request) {
	const messages = getMessage();
	let body: Record<string, unknown> = {};
	const raw = await request.text();
	if (raw.trim()) {
		try {
			const parsed = JSON.parse(raw);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
			body = parsed as Record<string, unknown>;
		} catch {
			return Response.json({ err: messages.MALFORMED_INPUTS }, { status: 400 });
		}
	}
	if (body.window !== undefined && !isCopilotWindow(body.window)) {
		return Response.json({ err: messages.COPILOT_WINDOW_INVALID }, { status: 400 });
	}
	const window = (body.window === undefined ? 28 : Number(body.window)) as CopilotWindow;

	let auth;
	try {
		auth = await requireCodingAgentQueryContext(request);
	} catch (err) {
		if (err instanceof CodingAgentUnauthorizedError) return Response.json({ err: err.message }, { status: 401 });
		throw err;
	}
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || messages.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const [overview, hooks] = await Promise.all([
			copilotOverview(tenantId, window, { isAdmin: auth.role === "admin" }),
			copilotHookActivity(auth.dbConfigId, window),
		]);
		return Response.json({ data: { ...overview, hooks } });
	} catch (err) {
		consoleLog(`Copilot overview failed: ${(err as Error).message.slice(0, 200)}`);
		return Response.json({ err: messages.OPERATION_FAILED }, { status: 500 });
	}
}

export const POST = withAccessLog(
	"coding-agents.copilot.read",
	withRouteAccess("coding_agents.read", POSTHandler),
	() => ({ targetType: "coding-agents", targetId: "copilot" })
);
