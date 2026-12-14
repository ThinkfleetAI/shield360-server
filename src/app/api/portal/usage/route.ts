import { onPortalHost, portalEnabled } from "@/lib/portal/access";
import { portalJson, portalNotFound } from "@/lib/portal/http";
import { receiveUsageReport } from "@/lib/portal/usage";
import { auditUsage, boundedText, usageRefusal } from "@/lib/portal/usage-http";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { decodeUsageToken } from "@/lib/usage/report-signing";
import { MAX_USAGE_TOKEN_LENGTH } from "@/lib/usage/reporting-shared";

export const dynamic = "force-dynamic";

// SHIELD: usage reporting — POST /api/portal/usage { report: "S360U1.…" }
//
// A self-hosted install's daily usage report (lib/usage/reporting.ts). No
// session: the report is signed by the install's own key, which the portal
// pins for the registered deployment the first time it sees it (trust on
// first use) and checks from then on (lib/portal/usage.ts). Unknown or
// archived deployments are refused. Rate-limited per caller address and per
// deployment. Safe to repeat: one row per deployment and month.
//
// Portal host only, cloud edition only. CSRF-exempt (constants/route.ts):
// it is called server to server, and the signature is the authentication.

const HOUR_MS = 60 * 60 * 1000;
const PER_ADDRESS_PER_HOUR = 240;
const PER_DEPLOYMENT_PER_HOUR = 12;
const MAX_BODY = MAX_USAGE_TOKEN_LENGTH + 1024;

export async function POST(request: Request) {
	if (!portalEnabled() || !onPortalHost(request)) return portalNotFound();
	const limiter = getLimiter();
	const address = clientAddress(request.headers) ?? "unknown";
	if (!(await limiter.consume(`portal:usage:address:${address}`, PER_ADDRESS_PER_HOUR, HOUR_MS)).allowed) return usageRefusal("rate_limited");

	const text = await boundedText(request, MAX_BODY);
	if (text === null) return usageRefusal("too_large");
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return usageRefusal("malformed");
	}
	const report = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).report : undefined;
	if (typeof report !== "string") return usageRefusal("malformed");

	// Limited per deployment before any database work; the id is not trusted yet.
	const named = decodeUsageToken(report)?.raw as { deploymentId?: unknown } | undefined;
	const deploymentKey = typeof named?.deploymentId === "string" ? named.deploymentId.slice(0, 128) : "unknown";
	if (!(await limiter.consume(`portal:usage:deployment:${deploymentKey}`, PER_DEPLOYMENT_PER_HOUR, HOUR_MS)).allowed) return usageRefusal("rate_limited");

	let outcome: Awaited<ReturnType<typeof receiveUsageReport>>;
	try {
		outcome = await receiveUsageReport(report);
	} catch {
		return usageRefusal("failed");
	}
	if (!outcome.ok) {
		// A key that does not match, or a signature that does not verify, is worth a record.
		if (outcome.reason === "key_mismatch" || outcome.reason === "bad_signature") {
			await auditUsage(request, { action: "portal.usage.report", outcome: "denied", customerId: outcome.customerId, deploymentRowId: outcome.deploymentRowId, metadata: { reason: outcome.reason } });
		}
		return usageRefusal(outcome.reason);
	}
	if (outcome.pinned) {
		await auditUsage(request, { action: "portal.usage.key.pin", outcome: "success", customerId: outcome.customerId, deploymentRowId: outcome.deploymentRowId, metadata: { deploymentId: outcome.deploymentId, via: "report" } });
	}
	return portalJson({ data: { keyPinned: true, months: outcome.months } });
}
