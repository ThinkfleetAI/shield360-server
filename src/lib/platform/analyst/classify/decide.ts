import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { allows } from "@/lib/rbac/permissions";
import { getFindingRow, parseEvidence, toFindingViewFor } from "../findings";
import { AnalystError, type AnalystScope } from "../scope";
import type { FindingView } from "../types";
import { decideCatalogEntry, type CatalogEntryRow, type ClassificationDecisionInput } from "./overrides";

// A reviewer's decision on an unknown-AI classification finding: into the
// environment's catalogue (approved, and the finding resolved), into it as an
// application with AI built in (SHIELD: built_in, resolved), or remembered
// as not to be suggested again (rejected, and the finding dismissed).
//
// Approving changes what shadow AI and the AI inventory report, so it needs
// inventory.manage as well as analyst.manage; rejecting changes nothing they
// report but is held to the same, so one person cannot undo another's
// approval with less. The finding must be in the caller's environment.

export const DECIDE_PERMISSIONS = ["analyst.manage", "inventory.manage"] as const;

export async function decideClassification(
	scope: AnalystScope,
	findingId: string,
	input: ClassificationDecisionInput,
	now = new Date()
): Promise<{ entry: CatalogEntryRow; view: { finding: FindingView } }> {
	const m = getMessage();
	if (!DECIDE_PERMISSIONS.every((key) => allows(scope.principal.permissions, key))) throw new AnalystError(m.ANALYST_CLASSIFY_FORBIDDEN, 403);
	const row = await getFindingRow(scope.databaseConfigId, findingId);
	const stored = row?.evidence && typeof row.evidence === "object" && !Array.isArray(row.evidence) ? (row.evidence as Record<string, unknown>) : null;
	const classification = row ? parseEvidence(row.evidence).classification : undefined;
	if (!row || row.kind !== "classification" || !classification || !stored) throw new AnalystError(m.ANALYST_FINDING_NOT_FOUND, 404);

	const decided = await decideCatalogEntry({
		organisationId: scope.organisationId,
		databaseConfigId: scope.databaseConfigId,
		kind: classification.subjectKind,
		name: classification.name,
		decision: input.decision,
		vendor: input.vendor ?? classification.vendor,
		category: input.category ?? classification.category,
		findingId,
		userId: scope.userId,
		now,
	});
	if (!decided.ok) throw new AnalystError(decided.reason === "shared_infrastructure" ? m.ANALYST_CLASSIFY_SHARED_INFRA : m.ANALYST_CLASSIFY_INVALID_NAME, 400);

	// SHIELD: "AI built in" is a decision that it is AI, of another class: resolved, as an approval is.
	const status = input.decision === "reject" ? "dismissed" : "resolved";
	const decision = input.decision === "approve" ? "approved" : input.decision === "built_in" ? "built_in" : "rejected";
	await prisma.analystFinding.updateMany({
		where: { id: findingId, databaseConfigId: scope.databaseConfigId },
		data: {
			status,
			statusChangedAt: now,
			statusByUserId: scope.userId,
			evidence: {
				...stored,
				classification: {
					...(stored.classification as object),
					decision,
					vendor: decided.entry.vendor,
					category: decided.entry.category,
				},
			} as object,
		},
	});
	const after = await getFindingRow(scope.databaseConfigId, findingId);
	if (!after) throw new AnalystError(m.ANALYST_FINDING_NOT_FOUND, 404);
	return { entry: decided.entry, view: { finding: toFindingViewFor(after, scope.canSeePeople) } };
}
