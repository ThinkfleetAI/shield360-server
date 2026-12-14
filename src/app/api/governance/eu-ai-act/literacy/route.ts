import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { parseLiteracyCreate, parseLiteracyCsv } from "@/lib/platform/governance/eu-ai-act/input";
import { createLiteracy, importLiteracy, listLiteracy } from "@/lib/platform/governance/eu-ai-act/records";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: EU AI Act Art. 4 — AI literacy records.
//
// GET  /api/governance/eu-ai-act/literacy
//   Who completed which training or acknowledgement and when, and the share
//   of the organisation's members with a current record.
// POST /api/governance/eu-ai-act/literacy
//   { userId, course, completedAt, kind?, expiresAt?, evidenceRef? } — one
//   record for a member of the environment's organisation; or { csv } — a
//   CSV with email, course and completed_at columns (kind, expires_at and
//   evidence_ref optional). Rows whose email is not a member are listed by
//   line number and not stored.
//
// Both act on the caller's own database config. Recording needs a signed-in
// user with compliance.soa.manage.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const list = await listLiteracy(tenantId);
		const principal = await currentPrincipal(request);
		const canManage = !!principal && allows(principal.permissions, "compliance.soa.manage");
		// The member list feeds the form only; a role that cannot record gets none.
		return Response.json({ data: { records: list.records, coverage: list.coverage, members: canManage ? list.members : [], canManage } });
	} catch (err) {
		consoleLog(`AI literacy records could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data as Record<string, unknown> | null;
	const isCsv = !!body && typeof body === "object" && !Array.isArray(body) && "csv" in body;

	if (isCsv) {
		const [csvErr, csv] = parseLiteracyCsv(body);
		if (csvErr || !csv) return Response.json({ err: csvErr }, { status: 400 });
		const [denied, session] = await requireCollectorSession();
		if (denied) return denied;
		try {
			const { created, unmatched } = await importLiteracy(session.databaseConfigId, csv.rows, session.userId);
			await recordAuditEvent({
				action: "eu_ai_act.literacy.import",
				category: "change",
				targetType: "ai_literacy_record",
				metadata: { tenantId: session.databaseConfigId, created, unmatched: unmatched.length, rejected: csv.rejected.length },
			});
			return Response.json({ data: { created, unmatched, rejected: csv.rejected } }, { status: 201 });
		} catch (err) {
			consoleLog(`AI literacy import failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
			return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
		}
	}

	const [parseErr, input] = parseLiteracyCreate(body);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const [refusal, row] = await createLiteracy(session.databaseConfigId, input, session.userId);
		if (refusal || !row) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		await recordAuditEvent({
			action: "eu_ai_act.literacy.create",
			category: "change",
			targetType: "ai_literacy_record",
			targetId: row.id,
			metadata: { tenantId: session.databaseConfigId, memberUserId: input.userId, kind: input.kind },
		});
		return Response.json({ data: { id: row.id } }, { status: 201 });
	} catch (err) {
		consoleLog(`AI literacy record could not be saved: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("compliance.soa.manage", POSTHandler, { requireDbConfig: true });
