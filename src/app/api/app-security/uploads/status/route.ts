import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { scannerSentence } from "@/lib/security/uploads/shared";
import { listScannerStatus } from "@/lib/security/uploads/store";

export const dynamic = "force-dynamic";

// SHIELD: uploads — the deep scan engines' status as apps last reported it,
// each with a sentence and the fix ("ClamAV unreachable for 10 min on
// payments-api — uploads are being allowed (fail-open)").
// GET /api/app-security/uploads/status. Needs the app-security read permission.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request) {
	try {
		const scope = await policyScope(request);
		const rows = await listScannerStatus(scope.databaseConfigId);
		const now = Date.now();
		return Response.json({ data: { statuses: rows.map((r) => ({ ...r, ...scannerSentence(r, now) })) } }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		return Response.json({ err: getMessage().UPLOADS_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
