import { admitPortal } from "@/lib/portal/access";
import { portalJson, readJsonObject } from "@/lib/portal/http";
import { receiveUsageStatement } from "@/lib/portal/usage";
import { auditUsage, usageRefusal } from "@/lib/portal/usage-http";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { MAX_USAGE_TOKEN_LENGTH } from "@/lib/usage/reporting-shared";

export const dynamic = "force-dynamic";

// SHIELD: usage reporting — POST /api/portal/usage/statements { statement }
//
// An offline usage statement, downloaded from Settings → Licence on an
// install that cannot connect out, uploaded by the customer. `statement` is
// the downloaded file's text (or the bare S360U1 token). It is verified as a
// daily report is (lib/portal/usage.ts) and must name one of the signed-in
// customer's registered installs. Owners and members alike; audited.

const HOUR_MS = 60 * 60 * 1000;
const PER_CUSTOMER_PER_HOUR = 30;
/** The file carries the token and a readable copy of its contents. */
const MAX_STATEMENT = MAX_USAGE_TOKEN_LENGTH * 3;

export async function POST(request: Request) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	if (typeof body.statement !== "string" || !body.statement.trim()) return usageRefusal("malformed");
	if (body.statement.length > MAX_STATEMENT) return usageRefusal("too_large");
	if (!(await getLimiter().consume(`portal:usage:statement:${principal.customer.id}`, PER_CUSTOMER_PER_HOUR, HOUR_MS)).allowed) return usageRefusal("rate_limited");

	const actor = { actorType: "portal_user" as const, actorId: principal.user.id, actorEmail: principal.user.email };
	const outcome = await receiveUsageStatement(principal.customer.id, body.statement).catch(() => null);
	if (!outcome) return usageRefusal("failed");
	if (!outcome.ok) {
		await auditUsage(request, { action: "portal.usage.statement.upload", outcome: "denied", customerId: principal.customer.id, deploymentRowId: outcome.deploymentRowId, metadata: { reason: outcome.reason } }, actor);
		return usageRefusal(outcome.reason);
	}
	await auditUsage(
		request,
		{
			action: "portal.usage.statement.upload",
			outcome: "success",
			customerId: principal.customer.id,
			deploymentRowId: outcome.deploymentRowId,
			metadata: { deploymentId: outcome.deploymentId, months: outcome.months.map((m) => m.month).join(","), keyPinned: outcome.pinned },
		},
		actor
	);
	return portalJson({ data: { deploymentId: outcome.deploymentId, months: outcome.months, keyPinned: outcome.pinned } });
}
