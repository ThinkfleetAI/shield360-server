import { withRouteAccess } from "@/lib/access/route-access";
import { aiSecuritySummary } from "@/lib/platform/ai-security/events";
import { aiSecurityError, appName, withAiSecurityCaller } from "@/lib/platform/ai-security/route";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: AI app security — GET /api/ai-security/apps/[app]/events?days=7
// Counts per check, kind and action, and the latest events, for one app in
// the caller's environment. No content: kinds, rules, masked details.

type Ctx = { params: Record<string, string> | Promise<Record<string, string>> };

async function GETHandler(request: Request, context: Ctx) {
	let app: string;
	try {
		app = appName((await context.params).app);
	} catch (err) {
		return aiSecurityError(err);
	}
	const days = Number(new URL(request.url).searchParams.get("days")) || 7;
	return withAiSecurityCaller(request, (caller) => aiSecuritySummary(caller.databaseConfigId, app, days));
}

export const GET = withResolvedParams(withRouteAccess("ai_security.read", GETHandler));
