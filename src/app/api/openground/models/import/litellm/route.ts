import { NextRequest, NextResponse } from "next/server";
import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { getDBConfigByUser } from "@/lib/db-config";
import getMessage from "@/constants/messages";
import asaw from "@/utils/asaw";
import type { ImportScope } from "@/lib/platform/providers/litellm";
import { fetchPriceList, refreshTenantCatalog } from "@/lib/platform/providers/refresh";

export const dynamic = "force-dynamic";

// POST /api/openground/models/import/litellm
//
// Brings the price table up to date from LiteLLM's public list, at an
// administrator's request — the same work the daily refresh does, done now.
// Adds models that are missing and updates the prices it imported before;
// a price a person set is never changed. When the data source runs on a
// LiteLLM gateway, the gateway's own aliases are refreshed as well.
//
// Body: { scope?: "core" | "all" }. "core" (the default) imports the providers
// Shield360 already attributes spend to; "all" imports everything LiteLLM
// knows, which is over a hundred providers.

async function POSTHandler(request: NextRequest) {
	const m = getMessage();
	const [, dbConfig] = await asaw(getDBConfigByUser(true));
	if (!dbConfig?.id) {
		return NextResponse.json({ error: m.DATABASE_CONFIG_NOT_FOUND }, { status: 400 });
	}

	let scope: ImportScope = "core";
	try {
		const body = (await request.json().catch(() => ({}))) as { scope?: string };
		if (body.scope === "all") scope = "all";
	} catch {
		// No body is fine: the default scope applies.
	}

	const fetched = await fetchPriceList();
	if ("error" in fetched) {
		return NextResponse.json({ error: fetched.error }, { status: 502 });
	}

	const outcome = await refreshTenantCatalog(dbConfig.id, { scope, list: fetched.data });
	if (!outcome.list) {
		return NextResponse.json({ error: outcome.errors[0] || m.OPERATION_FAILED }, { status: 500 });
	}

	const gateway = outcome.gateway;
	return NextResponse.json({
		success: true,
		imported: outcome.list.imported + (gateway?.imported ?? 0),
		updated: outcome.list.updated + (gateway?.updated ?? 0),
		skipped: outcome.list.skipped + (gateway?.skipped ?? 0),
		protected: outcome.list.protected + (gateway?.protected ?? 0),
		held: [...outcome.list.held, ...(gateway?.held ?? [])],
		providersImported: outcome.list.providersImported + (gateway?.providersImported ?? 0),
		gateway: gateway ? "refreshed" : outcome.errors.length ? "failed" : "none",
		errors: outcome.errors,
	});
}

export const POST = withAudit(withCurrentOrganisationPermission("pricing:configure", POSTHandler));
