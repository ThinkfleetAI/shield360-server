import getMessage from "@/constants/messages";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { getGuardFingerprintKey } from "@/lib/platform/collector/policy";
import { isValidTenantId } from "@/lib/platform/collector/tenant";

export const dynamic = "force-dynamic";

// GET /api/guard/config
//
// What an app using the SDK needs to report guard decisions the way coding
// agents do: the organisation's key for fingerprinting what its guards find,
// so the same value is recognised whichever tool stopped it. API keys only.

export async function GET(request: Request) {
	const [authErr, auth] = await resolveRequestAuth(request);
	const tenantId = auth?.databaseConfigId;
	if (authErr || !auth || auth.via !== "apiKey" || !isValidTenantId(tenantId)) {
		return Response.json({ err: getMessage().UNAUTHORIZED_USER }, { status: 401 });
	}
	try {
		const fingerprintKey = await getGuardFingerprintKey(tenantId as string);
		return Response.json({ fingerprintKey }, { headers: { "Cache-Control": "no-store" } });
	} catch {
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	}
}
