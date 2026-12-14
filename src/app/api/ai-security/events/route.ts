import getMessage from "@/constants/messages";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { contentPolicyFor } from "@/lib/platform/retention/store";
import { prepareAiSecurityEvents } from "@/lib/platform/ai-security/events";
import { aiSecurityRetentionDaysFor } from "@/lib/platform/retention/ai-security-retention-store";
import { expiresAt } from "@/lib/platform/retention/ai-security-retention";
import { AiSecurityRouteError, aiSecurityError, readBody, sdkTenant } from "@/lib/platform/ai-security/route";

export const dynamic = "force-dynamic";

// SHIELD: AI app security — POST /api/ai-security/events
//
// Where an app's SDK reports what its AI security checks found. API keys
// only; the key's environment is the tenant and every record is marked as
// coming from the SDK. Only AI security events are accepted; the end
// customer's ids are stored the way the organisation stores them (user ids
// only as a keyed hash). Findings are kinds, masked tokens and keyed
// fingerprints, re-masked under the tenant's data retention on the way in,
// and each row is stamped with its expiry (the tenant's retention period).

const MAX_EVENTS = 500;
const PER_MINUTE = Number(process.env.SHIELD360_INGEST_AI_SECURITY_PER_MINUTE) || 600;
const SDK_COLLECTOR_ID = "sdk";

export async function POST(request: Request) {
	const m = getMessage();
	try {
		const tenantId = await sdkTenant(request, "events", PER_MINUTE);
		const body = await readBody(request);
		if (!Array.isArray(body.events)) throw new AiSecurityRouteError(m.AI_SECURITY_INVALID_JSON, 400);
		if (body.events.length > MAX_EVENTS) throw new AiSecurityRouteError(m.AI_SECURITY_TOO_LARGE, 413);
		const { customerIdentity } = await contentPolicyFor(tenantId);
		// SHIELD: data retention — each row carries its expiry, from the period the tenant chose.
		const days = await aiSecurityRetentionDaysFor(tenantId);
		const events = prepareAiSecurityEvents(body.events, customerIdentity ?? { hashTenants: false, unknown: true }).map((e) => ({
			...e,
			attrs: { ...(e.attrs as Record<string, unknown>), "shield360.ai_security.expires_at": expiresAt(typeof e.time === "string" ? e.time : undefined, days) },
		}));
		const resource = body.resource && typeof body.resource === "object" && !Array.isArray(body.resource) ? (body.resource as Record<string, unknown>) : {};
		try {
			const outcome = await ingestCollectorEvents({ events, resource, tenantId, collectorId: SDK_COLLECTOR_ID });
			return Response.json({ ...outcome, unknown: outcome.unknown + body.events.length - events.length });
		} catch {
			return Response.json({ err: m.COLLECTOR_INGEST_UNAVAILABLE }, { status: 503 });
		}
	} catch (err) {
		return aiSecurityError(err);
	}
}
