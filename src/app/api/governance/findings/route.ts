import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { createFinding, filterFindings, listFindings, ownersOf, parseFindingCreate, parseFindingFilters, summariseFindings } from "@/lib/platform/governance/findings";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: findings (nonconformities) and corrective actions.
//
// GET  /api/governance/findings?status=&severity=&owner=&control=&framework=&overdue=1
//   The environment's findings, newest first, narrowed by the filters, with
//   counts over all of them (open, overdue, awaiting review) and the owners
//   for the filter. Auditors may read it (lib/auditor/policy.ts).
// POST /api/governance/findings
//   { source?, title, description?, severity?, owner?, dueDate, framework?,
//     controlIds?, riskId?, suggestionKey? } — raise a finding. One raised
//   from a suggestion is refused while a finding covers its control.
//
// Both act on the caller's own database config; a config id in the request
// is ignored. Raising one needs a signed-in user, not an API key.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [filterErr, filters] = parseFindingFilters(new URL(request.url).searchParams);
	if (filterErr || !filters) return Response.json({ err: filterErr }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const all = await listFindings(tenantId);
		const principal = await currentPrincipal(request);
		// Whether to offer the forms. Every change checks the permission itself.
		const canManage = !!principal && allows(principal.permissions, "compliance.findings.manage");
		return Response.json({ data: { findings: filterFindings(all, filters), summary: summariseFindings(all), owners: ownersOf(all), canManage } });
	} catch (err) {
		consoleLog(`Findings could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, input] = parseFindingCreate(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	try {
		const [refusal, finding] = await createFinding(session.databaseConfigId, input, session.userId);
		if (refusal || !finding) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		// Ids, codes and dates. Not the title, description or owner: they are
		// free text that may name a person, and the audit log outlives them.
		await recordAuditEvent({
			action: "findings.create",
			category: "change",
			targetType: "compliance_finding",
			targetId: finding.id,
			metadata: {
				tenantId: session.databaseConfigId,
				source: finding.source,
				severity: finding.severity,
				status: finding.status,
				framework: finding.framework,
				controls: finding.controlIds.join(","),
				riskId: finding.riskId ?? "",
				dueDate: finding.dueDate,
				hasOwner: !!finding.owner,
				suggested: !!finding.suggestionKey,
			},
		});
		return Response.json({ data: { finding } }, { status: 201 });
	} catch (err) {
		consoleLog(`Finding could not be raised: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({
			action: "findings.create",
			category: "change",
			targetType: "compliance_finding",
			metadata: { tenantId: session.databaseConfigId, outcome: "error" },
		}).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("compliance.findings.manage", POSTHandler, { requireDbConfig: true });
