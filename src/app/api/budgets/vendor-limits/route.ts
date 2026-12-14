import { withRouteAccess } from "@/lib/access/route-access";
import { withBudgetCaller } from "@/lib/budgets/route";
import { listVendorLimits } from "@/lib/platform/spend/limits/read";

export const dynamic = "force-dynamic";

// GET /api/budgets/vendor-limits — the spend limits set in vendors' consoles
//     (Claude Enterprise, Cursor, GitHub, LiteLLM, OpenRouter, cloud budgets)
//     for the caller's project and environment, as their connectors last read
//     them, and the changes noticed in the last 90 days. Read-only: a vendor's
//     limit is changed in the vendor.

async function GETHandler(request: Request) {
	return withBudgetCaller(request, (caller) => listVendorLimits(caller));
}

export const GET = withRouteAccess("budgets.read", GETHandler);
