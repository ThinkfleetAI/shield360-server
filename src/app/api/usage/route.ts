import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { usageView } from "@/lib/usage/store";
import { USAGE_HISTORY_MONTHS } from "@/lib/usage/shared";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: usage metering.
//
// GET /api/usage[?months=1-12]
//   The current organisation's monitored people and production AI
//   applications this month and in up to the 12 months before (newest
//   first), what was bought (the self-hosted licence, or the hosted plan) and
//   each meter against it, with the 10% buffer. For Settings → Licence and
//   Billing.
//
// Usage against the subscription is `billing.read`, checked on the caller's
// organisation role alone (a project role neither widens nor narrows it).
// The organisation is the caller's current one; an id in the request is not
// read. Counts and application names only: never who the people are.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	const raw = new URL(request.url).searchParams.get("months");
	let months = USAGE_HISTORY_MONTHS;
	if (raw !== null) {
		const n = Number(raw);
		if (!/^\d{1,2}$/.test(raw) || !Number.isInteger(n) || n < 1 || n > USAGE_HISTORY_MONTHS) {
			return Response.json({ err: m.USAGE_INVALID_MONTHS }, { status: 400 });
		}
		months = n;
	}
	const principal = await currentPrincipal(request);
	if (!principal) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	if (!principal.organisationId) return Response.json({ err: m.NO_ORGANISATION_SELECTED }, { status: 403 });
	try {
		const view = await usageView(principal.organisationId);
		return Response.json({ data: { ...view, history: view.history.slice(0, months) } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Usage could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.USAGE_LOAD_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("billing.read", GETHandler, { organisationWide: true });
