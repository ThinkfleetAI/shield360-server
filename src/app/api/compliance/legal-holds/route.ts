import { withAudit } from "@/lib/audit/route";
import { createHold, holdAdmin, listHolds, parseHoldInput } from "@/lib/platform/compliance/legal-holds";
import { consoleLog } from "@/utils/log";
import { withModuleAccess } from "@/lib/modules/enforcement";

export const dynamic = "force-dynamic";

// GET  /api/compliance/legal-holds — the holds in the caller's database config.
// POST /api/compliance/legal-holds — place a hold; its data is preserved at once.
// Owners and admins only.

const FORBIDDEN = { err: "Only organization owners and admins can manage legal holds." };

async function moduleGatedGET() {
	const admin = await holdAdmin("compliance.legalhold.view");
	if (!admin) return Response.json(FORBIDDEN, { status: 403 });
	const { entitled } = await import("@/lib/rbac/entitlements");
	const unentitled = await entitled("legal_hold");
	// SHIELD: product modules — existing holds are always listed, so they can
	// be seen and released whatever the organisation holds; `canCreate` says
	// whether a new one may be placed (POST still refuses without it).
	return Response.json({ data: await listHolds(admin.tenantId), canCreate: !unentitled });
}

async function POSTHandler(request: Request) {
	const admin = await holdAdmin("compliance.legalhold.create");
	if (!admin) return Response.json(FORBIDDEN, { status: 403 });
	const { entitled } = await import("@/lib/rbac/entitlements");
	const unentitled = await entitled("legal_hold", request);
	if (unentitled) return unentitled;
	let body: unknown = {};
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: "The request body is not valid JSON." }, { status: 400 });
	}
	const [err, input] = parseHoldInput(body);
	if (err || !input) return Response.json({ err }, { status: 400 });
	try {
		return Response.json({ data: await createHold(admin, input) }, { status: 201 });
	} catch (e) {
		consoleLog(`Legal hold not placed: ${e instanceof Error ? e.message : String(e)}`);
		return Response.json({ err: "The hold could not be placed." }, { status: 500 });
	}
}

export const POST = withAudit(POSTHandler);

// SHIELD: product modules — the module gate (lib/modules/enforcement.ts),
// which never closes viewing an existing hold (MODULE_EXEMPT_API_ROUTES).
export const GET = withModuleAccess(moduleGatedGET);
