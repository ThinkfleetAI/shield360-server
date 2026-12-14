import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseUnlessLicenseAdmin } from "@/lib/licensing/admin-access";
import { buildUsageStatement } from "@/lib/usage/reporting";

export const dynamic = "force-dynamic";

// SHIELD: usage reporting — GET /api/usage/statement: a signed usage
// statement to download (JSON): this install's counts for this month and the
// two before, its licence id and deployment id, signed with its own key. For
// installs that cannot connect out: the customer uploads it in the portal.
// Licence admins only (the same check as changing the licence); audited with
// the months, never the file.

export async function GET(request: Request) {
	const denied = await refuseUnlessLicenseAdmin(request);
	if (denied) return denied;
	const m = getMessage();
	const outcome = await buildUsageStatement().catch(() => null);
	if (!outcome) return Response.json({ err: m.USAGE_STATEMENT_FAILED("failed") }, { status: 500 });
	if (!outcome.ok) {
		const status = outcome.reason === "not_required" ? 404 : outcome.reason === "key_unavailable" ? 500 : 409;
		return Response.json({ err: m.USAGE_STATEMENT_FAILED(outcome.reason), reason: outcome.reason }, { status });
	}
	await recordAuditEvent({
		action: "usage.statement.download",
		targetType: "license",
		metadata: { licenseId: outcome.file.contents.licenseId, months: outcome.file.contents.months.map((month) => month.month).join(",") },
	}).catch(() => undefined);
	return new Response(`${JSON.stringify(outcome.file, null, 2)}\n`, {
		status: 200,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Content-Disposition": `attachment; filename="${outcome.fileName}"`,
			"Cache-Control": "private, no-store",
		},
	});
}
