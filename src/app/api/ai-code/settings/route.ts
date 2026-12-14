import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { readAiCodeSettings, writeAiCodeSettings } from "@/lib/platform/ai-code/settings";
import { consoleLog } from "@/utils/log";
import { aiCodeRequestContext } from "../context";

export const dynamic = "force-dynamic";

// GET  /api/ai-code/settings — the project's cost assumptions.
// PUT  /api/ai-code/settings — change them. Out-of-range values fall back to
// the defaults rather than being refused, so a typo cannot lock the page.

async function GETHandler(request: Request) {
	const context = await aiCodeRequestContext(request);
	if (context.denied) return context.denied;
	try {
		return Response.json({ data: await readAiCodeSettings(context.tenantId!, context.projectId!) });
	} catch (err) {
		return collectorReadError(err);
	}
}

async function PUTHandler(request: Request) {
	const context = await aiCodeRequestContext(request);
	if (context.denied) return context.denied;
	if (!context.body || typeof context.body !== "object") {
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 400 });
	}
	try {
		return Response.json({ data: await writeAiCodeSettings(context.tenantId!, context.projectId!, context.body) });
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		consoleLog(`AI code settings write failed: ${message}`);
		return Response.json({ err: getMessage().AI_CODE_SETTINGS_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("ai_code.read", GETHandler, { requireDbConfig: true });
export const PUT = withAudit(withRouteAccess("ai_code.configure", PUTHandler, { requireDbConfig: true }));
