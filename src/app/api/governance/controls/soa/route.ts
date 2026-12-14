import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { listSoa, saveSoaEntry } from "@/lib/platform/governance/controls/soa";
import { attestablePack, attestablePacks, parseSoaChange } from "@/lib/platform/governance/controls/soa-input";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import type { GovernancePolicyFramework } from "@/types/governance-report";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: Statement of Applicability.
//
// GET   /api/governance/controls/soa?framework=iso_42001 (or nist_ai_rmf)
//   Every control of the framework with its entry in the caller's own
//   database config (undecided where nothing is recorded).
// PATCH /api/governance/controls/soa
//   { framework, controlId, applicability?, justification?, owner?,
//     evidenceRef?, reviewCadenceDays?, lastReviewedAt? | markReviewed?,
//     reviewedBy? } — change one control's entry. The control id must be one
//   the framework's pack has; not applicable needs a justification.
//
// Both act on the caller's own database config; a config id in the request
// is ignored. Changes need a signed-in user, not an API key.

async function GETHandler(request: Request) {
	const m = getMessage();
	// SHIELD: with no framework named, ISO/IEC 42001 as before the NIST AI RMF became attestable.
	const packs = attestablePacks();
	const fallback = (packs.find((p) => p.framework === "iso_42001") ?? packs[0])?.framework || "";
	const requested = new URL(request.url).searchParams.get("framework")?.trim() || fallback;
	const pack = attestablePack(requested);
	if (!pack) return Response.json({ err: m.SOA_INVALID_FRAMEWORK }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const entries = await listSoa(tenantId, pack.framework as GovernancePolicyFramework);
		const principal = await currentPrincipal(request);
		// Whether to offer the edit form. The change checks the permission itself.
		const canManage = !!principal && allows(principal.permissions, "compliance.soa.manage");
		return Response.json({ data: { framework: pack.framework, entries, canManage } });
	} catch (err) {
		consoleLog(`Statement of Applicability could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function PATCHHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, change] = parseSoaChange(parsed.data);
	if (parseErr || !change) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	const targetId = `${change.framework}/${change.controlId}`;
	try {
		const [refusal, saved] = await saveSoaEntry(session.databaseConfigId, change, session.userId);
		if (refusal || !saved) return Response.json({ err: refusal || m.OPERATION_FAILED }, { status: 400 });
		if (saved.changed.length) {
			// Which fields changed, the applicability and the review dates. Not the
			// justification, owner, evidence reference or reviewer: they are free
			// text that may name a person or carry a link, and the audit log
			// outlives them.
			await recordAuditEvent({
				action: "controls.soa.update",
				category: "change",
				targetType: "control_applicability",
				targetId,
				metadata: {
					tenantId: session.databaseConfigId,
					framework: change.framework,
					controlId: change.controlId,
					changed: saved.changed.join(","),
					applicability: saved.after.applicability,
					previousApplicability: saved.before.applicability,
					hasOwner: !!saved.after.owner,
					hasEvidenceRef: !!saved.after.evidenceRef,
					reviewCadenceDays: saved.after.reviewCadenceDays,
					lastReviewedAt: saved.after.lastReviewedAt,
				},
			});
		}
		return Response.json({ data: { entry: saved.after, changed: saved.changed } });
	} catch (err) {
		consoleLog(`Statement of Applicability entry could not be saved: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({
			action: "controls.soa.update",
			category: "change",
			targetType: "control_applicability",
			targetId,
			metadata: { tenantId: session.databaseConfigId, outcome: "error" },
		}).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
export const PATCH = withRouteAccess("compliance.soa.manage", PATCHHandler, { requireDbConfig: true });
