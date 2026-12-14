import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { NO_STORE, routeContext } from "@/lib/platform/data-gateway/route-context";
import { readDataProfile, readDataProfiles } from "@/lib/platform/datasets/naic-store";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";

export const dynamic = "force-dynamic";

// SHIELD: NAIC Exhibit D — what the dataset registry says about the data
// feeding an AI system.
//
// GET /api/data-gateway/datasets/profile?asset=<AI inventory key>
//     One system's profile: datasets, NAIC data elements, sources, vendors
//     and flags (external consumer data, protected class, medical, NPI…).
// GET /api/data-gateway/datasets/profile
//     Every system's profile, keyed by asset key.

async function GETHandler(request: Request) {
	const asset = new URL(request.url).searchParams.get("asset");
	if (asset !== null && !isAssetKey(asset)) return Response.json({ err: getMessage().NAIC_DATA_PROFILE_ASSET_INVALID }, { status: 400, headers: NO_STORE });
	const ctx = await routeContext(request);
	if (ctx.denied) return ctx.denied;
	const data = asset ? await readDataProfile(ctx.tenantId, asset) : await readDataProfiles(ctx.tenantId);
	return Response.json({ data }, { headers: NO_STORE });
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
