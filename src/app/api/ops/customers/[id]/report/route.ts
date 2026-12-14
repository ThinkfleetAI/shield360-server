import getMessage from "@/constants/messages";
import { opsAudit } from "@/lib/ops/audit";
import { opsFailure, opsRouteId } from "@/lib/ops/http";
import { buildOpsReport } from "@/lib/ops/report";
import { opsStaff } from "@/lib/ops/staff";

export const dynamic = "force-dynamic";

// SHIELD: operator console — GET /api/ops/customers/[id]/report?month=YYYY-MM
//
// The monthly managed service report for one customer, as a standalone HTML
// file, from the counts its relay sent for that month. Audited.

type Context = { params: Promise<Record<string, string>> };

export async function GET(request: Request, context: Context) {
	const m = getMessage();
	const [denied, staff] = await opsStaff(request);
	if (denied) return denied;
	const id = await opsRouteId(context);
	if (!id) return Response.json({ err: m.OPS_ERRORS.not_found }, { status: 404 });
	const month = new URL(request.url).searchParams.get("month") ?? "";
	try {
		const report = await buildOpsReport(id, month);
		await opsAudit(staff, "ops.report.generate", { customerId: id }, { month }, "success", request);
		return new Response(report.html, {
			status: 200,
			headers: { "Content-Type": "text/html; charset=utf-8", "Content-Disposition": `attachment; filename="${report.fileName}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
		});
	} catch (err) {
		return opsFailure(err, "Operator report could not be built");
	}
}
