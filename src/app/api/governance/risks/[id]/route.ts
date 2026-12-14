import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { getRiskRow, isRiskId, parseRiskUpdate, toView, updateRisk } from "@/lib/platform/governance/risk/records";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET   /api/governance/risks/<id> — one risk, with its evidence.
// PATCH /api/governance/risks/<id> — change its ratings, status, treatment,
//   owner, review date, linked assets, or accept it (a rationale and an
//   expiry are required).
//
// Both act on the caller's own database config: a risk in another one is not
// found. A config id, or a different id, in the body is ignored.

type Context = { params?: { id?: string } };

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isRiskId(id)) return Response.json({ err: m.RISK_INVALID_ID }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const row = await getRiskRow(tenantId, id);
		if (!row) return Response.json({ err: m.RISK_NOT_FOUND }, { status: 404 });
		const principal = await currentPrincipal(request);
		const canManage = !!principal && allows(principal.permissions, "risk.manage");
		return Response.json({ data: { risk: toView(row), canManage } });
	} catch (err) {
		consoleLog(`AI risk could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isRiskId(id)) return Response.json({ err: m.RISK_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	// The id is the path's, whatever the body says.
	const body = parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) ? { ...parsed.data, id } : parsed.data;
	const [parseErr, update] = parseRiskUpdate(body);
	if (parseErr || !update) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	try {
		const [refusal, saved] = await updateRisk(session.databaseConfigId, id, update.patch, session.userId);
		if (refusal || !saved) return Response.json({ err: refusal?.err }, { status: refusal?.status ?? 400 });
		if (saved.changed.length) {
			// What changed and the new ratings, status, treatment and acceptance
			// dates. Not the title, description, owner, plan or rationale: they
			// may name a person, and the audit log outlives them.
			await recordAuditEvent({
				action: "risk.update",
				category: "change",
				targetType: "ai_risk",
				targetId: id,
				metadata: {
					tenantId: session.databaseConfigId,
					changed: saved.changed,
					category: saved.after.category,
					likelihood: saved.after.likelihood,
					impact: saved.after.impact,
					score: saved.after.score,
					status: saved.after.status,
					treatment: saved.after.treatment,
					acceptedAt: saved.after.acceptedAt,
					acceptanceExpiresAt: saved.after.acceptanceExpiresAt,
					reviewDate: saved.after.reviewDate,
					previousStatus: saved.before.status,
					previousScore: saved.before.score,
				},
			});
		}
		return Response.json({ data: { risk: saved.after, changed: saved.changed } });
	} catch (err) {
		consoleLog(`AI risk could not be saved: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({
			action: "risk.update",
			category: "change",
			targetType: "ai_risk",
			targetId: id,
			metadata: { tenantId: session.databaseConfigId, outcome: "error" },
		}).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withResolvedParams(withRouteAccess("risk.read", GETHandler, { requireDbConfig: true }));
export const PATCH = withResolvedParams(withRouteAccess("risk.manage", PATCHHandler, { requireDbConfig: true }));
