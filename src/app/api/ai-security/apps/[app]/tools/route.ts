import { withRouteAccess } from "@/lib/access/route-access";
import { aiSecurityError, appName, withAiSecurityCaller } from "@/lib/platform/ai-security/route";
import { listToolPins } from "@/lib/platform/ai-security/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: AI app security — GET /api/ai-security/apps/[app]/tools
// The MCP servers and tools the app's SDK reported: pending, approved and
// rejected, with their hashes, description and poisoning score.

type Ctx = { params: Record<string, string> | Promise<Record<string, string>> };

async function GETHandler(request: Request, context: Ctx) {
	let app: string;
	try {
		app = appName((await context.params).app);
	} catch (err) {
		return aiSecurityError(err);
	}
	return withAiSecurityCaller(request, (caller) => listToolPins(caller.databaseConfigId, app));
}

export const GET = withResolvedParams(withRouteAccess("ai_security.read", GETHandler));
