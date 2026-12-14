import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { listRecords } from "@/lib/platform/governance/model-testing";
import { exportFileName, isExportFormat, registerCsv, registerJson } from "@/lib/platform/governance/model-testing/export";
import { failed, readContext } from "@/lib/platform/governance/model-testing/route";
import { isRegister } from "@/lib/platform/governance/model-testing/types";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: model testing and oversight — a register as a file.
//
// GET /api/governance/model-testing/<register>/export?format=csv|json&asset=<key>
//
// The environment's records (one system's with ?asset=) as CSV, one row per
// record, or JSON, every record in full. Reads only, in the caller's own
// database config; recorded as data access. Auditors may download it
// (lib/auditor/policy.ts).

type Context = { params?: { register?: string } | Promise<{ register?: string }> };

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const register = (await context?.params)?.register;
	if (!isRegister(register)) return Response.json({ err: m.MODEL_TESTING_INVALID_REGISTER }, { status: 404 });
	const params = new URL(request.url).searchParams;
	const format = (params.get("format") || "csv").toLowerCase();
	if (!isExportFormat(format)) return Response.json({ err: m.MODEL_TESTING_INVALID_FORMAT }, { status: 400 });
	const asset = params.get("asset");
	if (asset !== null && !isAssetKey(asset)) return Response.json({ err: m.INVENTORY_INVALID_KEY }, { status: 400 });
	const ctx = await readContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const records = await listRecords(ctx.tenantId, register, asset ?? undefined);
		const now = new Date();
		const body = format === "csv" ? registerCsv(register, records) : registerJson(register, records, now, asset);
		return new Response(body, {
			headers: {
				"Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
				"Content-Disposition": `attachment; filename="${exportFileName(register, format, now)}"`,
				"Cache-Control": "no-store",
				"X-Content-Type-Options": "nosniff",
			},
		});
	} catch (err) {
		return failed(`the ${register} could not be exported`, err);
	}
}

const describe = (_body: Record<string, unknown>, context: Context) => {
	const params = context?.params as { register?: string } | undefined;
	return { targetType: "model_testing_register", targetId: typeof params?.register === "string" ? params.register : undefined };
};

export const GET = withResolvedParams(withAccessLog("model_testing.export", withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true }), describe));
