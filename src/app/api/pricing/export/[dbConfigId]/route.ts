import { NextRequest, NextResponse } from "next/server";
import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { getPricingExport } from "@/lib/platform/pricing/export";
import { bearerToken, getVerifiedApiKey } from "@/helpers/server/api-key-binding";
import { getDBConfigById } from "@/lib/db-config";
import { withResolvedParams } from "@/lib/next/route-params";

/**
 * GET /api/pricing/export/[dbConfigId]
 *
 * Authenticated endpoint that returns model pricing in the Shield360 SDK
 * `pricing_json` format. Sessions use the normal pricing export permission;
 * SDKs use the same URL with their Shield360 API key as a Bearer token:
 *
 *   shield360.init(pricing_json="http://localhost:3000/api/pricing/export/<dbConfigId>")
 */

const NOT_FOUND = { error: "Database config not found", status: 404 } as const;

/**
 * SHIELD: the path names a database config, so it must be one the caller
 * may read: an API key only its own bound config, a session only a config
 * linked to them in their current project. The permission check alone is
 * about the caller's own organization and says nothing about the id.
 */
async function mayRead(request: NextRequest, dbConfigId: string): Promise<boolean> {
	if (bearerToken(request?.headers)) {
		const key = await getVerifiedApiKey(request);
		return !!key && key.databaseConfigId === dbConfigId;
	}
	const config = await getDBConfigById({ id: dbConfigId }).catch(() => null);
	return !!config;
}

async function GETHandler(
	request: NextRequest,
	{ params }: { params: { dbConfigId: string } }
) {
	const { dbConfigId } = params;
	if (!dbConfigId || !(await mayRead(request, dbConfigId))) {
		return NextResponse.json({ error: NOT_FOUND.error }, { status: NOT_FOUND.status });
	}
	const result = await getPricingExport(dbConfigId);

	if ("error" in result) {
		return NextResponse.json({ error: result.error }, { status: result.status });
	}

	return NextResponse.json(result.data, {
		headers: {
			// SHIELD: one tenant's prices; never kept by a shared cache.
			"Cache-Control": "private, max-age=300",
			Vary: "Authorization, Cookie",
		},
	});
}

export const GET = withResolvedParams(withAudit(
	withCurrentOrganisationPermission("pricing:export", GETHandler)
));
