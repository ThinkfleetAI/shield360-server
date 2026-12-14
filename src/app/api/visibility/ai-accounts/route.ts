import { reportScope, withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { listAccountIdentities, summariseAccounts } from "@/lib/platform/ai-accounts/read";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

// SHIELD: AI account identity.
//
// POST /api/visibility/ai-accounts
//
// Which account each AI tool is signed in to, per person and machine:
// company, personal, another organisation's, or unknown, with the plan tier,
// the email as the organisation keeps it (masked for personal accounts), first
// and last seen, and spend at list rates from those sessions. Optionally one
// person or machine, or only the personal and other-organisation accounts.

function optionsOf(body: unknown) {
	const raw = (body || {}) as { userName?: unknown; hostName?: unknown; riskOnly?: unknown };
	return {
		userName: typeof raw.userName === "string" && raw.userName ? raw.userName.slice(0, 256) : undefined,
		hostName: typeof raw.hostName === "string" && raw.hostName ? raw.hostName.slice(0, 256) : undefined,
		riskOnly: raw.riskOnly === true,
	};
}

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied || !context.tenantId) return context.denied as Response;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		const options = optionsOf(context.body);
		const rows = await listAccountIdentities(context.tenantId, { ...options, window });
		const principal = await currentPrincipal(request).catch(() => null);
		return Response.json({
			data: {
				rows,
				summary: summariseAccounts(rows),
				canReveal: Boolean(principal && allows(principal.permissions, "ai_accounts.reveal")),
			},
		});
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"visibility.ai-accounts.read",
	withRouteAccess("collector.read", POSTHandler, { requireDbConfig: true }),
	reportScope
);
