import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { budgetError } from "@/lib/budgets/route";
import { budgetCaller } from "@/lib/budgets/scope";
import { parseWindow } from "@/lib/platform/collector/queries";
import { MAX_REPO_WINDOW_DAYS, readRepoCosts } from "@/lib/platform/finance/repo-cost/read";
import { allows, allowsOrganisationWide, currentPrincipal } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/costs/repositories — Costs → Repositories: spend per git
// repository (coding agents, the apps built from it and their compute, with
// AI code rework time beside it) and per Shield360 project and environment
// (lib/platform/finance/repo-cost). The tenant is the caller's own database
// config, never one named in the body; the window is the filter's. Rework
// needs ai_code.read and the per-project view costs.read across the
// organisation; without them those parts say so.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function POSTHandler(request: Request) {
	const m = getMessage();
	let body: unknown = {};
	const text = await request.text().catch(() => "");
	if (text.trim()) {
		try {
			body = JSON.parse(text);
		} catch {
			return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
		}
	}
	const [rangeErr, window] = parseWindow(body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	if (window.end.getTime() - window.start.getTime() > MAX_REPO_WINDOW_DAYS * 86_400_000) {
		return Response.json({ err: m.REPO_COSTS_WINDOW_TOO_LONG(MAX_REPO_WINDOW_DAYS) }, { status: 400 });
	}
	try {
		const caller = await budgetCaller(request);
		const principal = await currentPrincipal(request);
		const permissions = principal?.permissions ?? new Set<string>();
		const data = await readRepoCosts(caller, window, {
			canReadAiCode: allows(permissions, "ai_code.read"),
			organisationWide: !!principal && allowsOrganisationWide(principal, "costs.read"),
		});
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		return budgetError(err);
	}
}

export const POST = withRouteAccess("costs.read", POSTHandler, { requireDbConfig: true });
