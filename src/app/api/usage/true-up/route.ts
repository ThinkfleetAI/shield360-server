import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseUnlessLicenseAdmin } from "@/lib/licensing/admin-access";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { usageReportingStatus } from "@/lib/usage/reporting";
import { trueUpFor } from "@/lib/usage/true-up-store";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: usage true-up.
//
// GET /api/usage/true-up
//   The numbers behind the quarterly true-up for the caller's current
//   organisation: what was bought, the 10% buffer, this quarter's and last
//   quarter's peak months and what a true-up would add, 12 months of counts,
//   and (self-hosted) whether usage reports are reaching Shield360. For
//   Settings → True-up.
//
// `billing.read` on the organisation role alone, like GET /api/usage. The
// organisation is the caller's current one; an id in the request is not
// read. Counts and application names only.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	if (!principal.organisationId) return Response.json({ err: m.NO_ORGANISATION_SELECTED }, { status: 403 });
	try {
		const view = await trueUpFor(principal.organisationId);
		let reporting = null;
		let canDownloadStatement = false;
		if (view.channel === "self-hosted") {
			// Neither is worth failing the page over.
			reporting = await usageReportingStatus().catch(() => null);
			canDownloadStatement = (await refuseUnlessLicenseAdmin(request).catch(() => "refused")) === null;
		}
		return Response.json({ data: { ...view, reporting, canDownloadStatement } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`True-up could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.TRUE_UP_LOAD_FAILED }, { status: 500 });
	}
}

// SHIELD: Settings by subscription — on the hosted SaaS, Enterprise contracts only.
export const GET = withRouteAccess("billing.read", GETHandler, { organisationWide: true, feature: "usage_true_up" });
