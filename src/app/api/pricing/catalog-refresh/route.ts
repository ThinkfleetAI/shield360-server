import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { refreshAllTenants } from "@/lib/platform/providers/refresh";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// POST /api/pricing/catalog-refresh — the scheduled job: reads the price
// list once and brings every opted-in tenant's default prices up to date.
// Overridden prices are never touched. Cron-only; the middleware checks the
// header against CRON_JOB_ROUTES too, and this repeats it so the route is
// safe on its own.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const summary = await refreshAllTenants();
	return Response.json({
		ran: summary.ran,
		// SHIELD: true when SHIELD360_PRICE_CATALOG_REFRESH turned it off.
		disabled: summary.disabled ?? undefined,
		heldBy: summary.heldBy ?? undefined,
		url: summary.url,
		tenants: summary.tenants,
		refreshed: summary.refreshed.map((tenant) => ({
			databaseConfigId: tenant.databaseConfigId,
			imported: (tenant.list?.imported ?? 0) + (tenant.gateway?.imported ?? 0),
			updated: (tenant.list?.updated ?? 0) + (tenant.gateway?.updated ?? 0),
			protected: (tenant.list?.protected ?? 0) + (tenant.gateway?.protected ?? 0),
			held: (tenant.list?.held.length ?? 0) + (tenant.gateway?.held.length ?? 0),
			errors: tenant.errors,
		})),
		error: summary.error,
	});
}
