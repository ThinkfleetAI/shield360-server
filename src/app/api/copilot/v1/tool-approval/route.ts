import getMessage from "@/constants/messages";
import { copilotRoute } from "@/lib/platform/copilot/route";
import { isDataType, toolApproval } from "@/lib/platform/copilot/tool-approval";

export const dynamic = "force-dynamic";

// GET /api/copilot/v1/tool-approval?tool=<name>&dataType=<kind> — SHIELD:
// "Is this AI tool approved for <data type>?" for the Shield360 Copilot agent.
// The environment is the calling agent's own (lib/platform/copilot/route.ts).

// eslint-disable-next-line no-control-regex
const TOOL = /^[^\u0000-\u001f\u007f]{1,120}$/;

export const GET = copilotRoute("copilot.tool_approval.read", "access", async ({ caller, request }) => {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const tool = (params.get("tool") || "").trim();
	if (!TOOL.test(tool)) return { status: 400, body: { err: m.COPILOT_TOOL_REQUIRED } };
	const rawType = params.get("dataType");
	if (rawType !== null && rawType !== "" && !isDataType(rawType)) return { status: 400, body: { err: m.COPILOT_INVALID_FIELD("dataType") } };
	const dataType = rawType && isDataType(rawType) ? rawType : null;
	const answer = await toolApproval(caller.tenantId, tool, dataType);
	return { status: 200, body: answer, audit: { verdict: answer.verdict, dataType: dataType || undefined, vendor: answer.vendor } };
});
