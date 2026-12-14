import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { createRecord, importComplaints, listRecords } from "@/lib/platform/governance/model-testing";
import { parseComplaintImport, parseCreate } from "@/lib/platform/governance/model-testing/input";
import { NO_STORE, failed, readContext } from "@/lib/platform/governance/model-testing/route";
import { LIMITS, isRegister, type Register } from "@/lib/platform/governance/model-testing/types";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: model testing and oversight — one register.
//
// <register> is validations | monitoring | material-changes |
// compliance-reviews | regulatory-actions | complaints.
//
// GET  /api/governance/model-testing/<register>?asset=<key>
//   The environment's records, newest first; one system's with ?asset=.
// POST /api/governance/model-testing/<register> { assetKey, assetName?, … }
//   Records one. A validation starts as a draft. A drift measurement sends
//   two binned distributions ({ expected, actual, labels? }, counts or
//   proportions) and the index is computed here. The unfair discrimination
//   test sends per-group counts and score statistics; its measures are
//   computed here. Neither sends, nor keeps, a row of consumer data.
// POST /api/governance/model-testing/complaints { assetKey, rows: [...] }
//   Imports up to 500 complaints for one system; a reference already
//   recorded for it is skipped.
//
// In the caller's own database config; a config id in the body is ignored.
// Audited by withAudit (the route, the outcome), never the text recorded.

type Context = { params?: { register?: string } | Promise<{ register?: string }> };
const registerOf = async (context: Context) => (await context?.params)?.register;

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const register = await registerOf(context);
	if (!isRegister(register)) return Response.json({ err: m.MODEL_TESTING_INVALID_REGISTER }, { status: 404 });
	const asset = new URL(request.url).searchParams.get("asset");
	if (asset !== null && !isAssetKey(asset)) return Response.json({ err: m.INVENTORY_INVALID_KEY }, { status: 400 });
	const ctx = await readContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const records = await listRecords(ctx.tenantId, register, asset ?? undefined);
		return Response.json({ data: { records, canManage: ctx.canManage } }, { headers: NO_STORE });
	} catch (err) {
		return failed(`the ${register} could not be read`, err);
	}
}

const assetNameOf = (body: unknown) => {
	const name = (body as { assetName?: unknown } | null)?.assetName;
	return typeof name === "string" ? name.trim().slice(0, LIMITS.shortText) : "";
};

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const register = await registerOf(context);
	if (!isRegister(register)) return Response.json({ err: m.MODEL_TESTING_INVALID_REGISTER }, { status: 404 });
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data as Record<string, unknown> | null;

	if (register === "complaints" && body && typeof body === "object" && "rows" in body) {
		const [err, input] = parseComplaintImport(body);
		if (err || !input) return Response.json({ err }, { status: 400 });
		const [denied, session] = await requireCollectorSession();
		if (denied) return denied;
		try {
			const result = await importComplaints(session.databaseConfigId, input.assetKey, input.rows, session.userId, assetNameOf(body));
			await recordAuditEvent({
				action: "model_testing.complaints.import",
				category: "change",
				targetType: "ai_consumer_complaint",
				metadata: { tenantId: session.databaseConfigId, assetKey: input.assetKey, rows: input.rows.length, created: result.created, skipped: result.skipped },
			}).catch(() => undefined);
			return Response.json({ data: result }, { status: 201, headers: NO_STORE });
		} catch (error) {
			return failed("the complaints could not be imported", error);
		}
	}

	const [err, input] = parseCreate(register as Register, body);
	if (err || !input) return Response.json({ err }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const [refusal, record] = await createRecord(session.databaseConfigId, register, { ...input, assetName: assetNameOf(body) }, session.userId);
		if (refusal || !record) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		return Response.json({ data: { record } }, { status: 201, headers: NO_STORE });
	} catch (error) {
		return failed(`the ${register} record could not be saved`, error);
	}
}

export const GET = withResolvedParams(withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true }));
export const POST = withResolvedParams(withAudit(withRouteAccess("compliance.impact.manage", POSTHandler, { requireDbConfig: true })));
