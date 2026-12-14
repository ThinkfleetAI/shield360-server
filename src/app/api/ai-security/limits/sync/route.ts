import getMessage from "@/constants/messages";
import { getGuardFingerprintKey } from "@/lib/platform/collector/policy";
import { parseSyncEntries, syncCounters } from "@/lib/platform/ai-security/counters";
import { AiSecurityRouteError, aiSecurityError, appName, NO_STORE, readBody, sdkTenant } from "@/lib/platform/ai-security/route";

export const dynamic = "force-dynamic";

// SHIELD: AI app security — POST /api/ai-security/limits/sync
//
// An app's SDK sends what it counted since its last sync (requests, tokens,
// cost per end user and tenant) every few seconds, in the background; the
// answer is the totals across every process of the app, for the current
// minute and day. Never on a request's path: the SDK enforces on its local
// counts plus the last totals. API keys only.

const PER_MINUTE = Number(process.env.SHIELD360_AI_SECURITY_SYNC_PER_MINUTE) || 1200;

export async function POST(request: Request) {
	try {
		const tenantId = await sdkTenant(request, "limits", PER_MINUTE);
		const body = await readBody(request);
		const app = appName(body.app);
		const entries = parseSyncEntries(body.entries);
		if (!entries) throw new AiSecurityRouteError(getMessage().AI_SECURITY_INVALID_JSON, 400);
		const secret = await getGuardFingerprintKey(tenantId).catch(() => "");
		const totals = await syncCounters(tenantId, app, entries, secret);
		return Response.json({ entries: totals, ttlSeconds: 10 }, { headers: NO_STORE });
	} catch (err) {
		return aiSecurityError(err);
	}
}
