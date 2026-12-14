import prisma from "@/lib/prisma";
import { toFindingViewFor } from "../findings";
import { INVESTIGATION_REASONS, INVESTIGATION_STATUSES, type InvestigationReason, type InvestigationStatus } from "../types";
import { CASE_SUGGESTIONS_MAX, type CaseEvidenceSuggestion, type CaseInvestigationView } from "./types";

// SHIELD: AI investigator — what the case page reads. Only for a case of the
// caller's own environment. Names are never shown here, even to a viewer who
// may see people elsewhere: who a case is about is read only through the
// audited reveal.

const NONE: CaseInvestigationView = { status: "none", reason: null, trigger: null, question: "", queuedAt: null, finishedAt: null, finding: null, suggestions: [] };

const isStatus = (v: string): v is InvestigationStatus => (INVESTIGATION_STATUSES as readonly string[]).includes(v);
const isReason = (v: string | null): v is InvestigationReason => !!v && (INVESTIGATION_REASONS as readonly string[]).includes(v);

export function parseSuggestions(raw: unknown): CaseEvidenceSuggestion[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.filter((s): s is CaseEvidenceSuggestion => !!s && typeof s === "object" && (s.kind === "detection" || s.kind === "story") && typeof s.ref === "string" && typeof s.label === "string")
		.slice(0, CASE_SUGGESTIONS_MAX);
}

export async function caseInvestigationView(tenantId: string, caseId: string): Promise<CaseInvestigationView | null> {
	const found = await prisma.securityCase.findFirst({ where: { id: caseId, databaseConfigId: tenantId }, select: { id: true } });
	if (!found) return null;
	const inv = await prisma.analystCaseInvestigation.findFirst({ where: { caseId, databaseConfigId: tenantId } });
	if (!inv) return NONE;
	const finding = inv.findingId ? await prisma.analystFinding.findFirst({ where: { id: inv.findingId, databaseConfigId: tenantId } }) : null;
	const suggestions = parseSuggestions(inv.suggestions);
	const linked = suggestions.length
		? await prisma.securityCaseEvidence.findMany({ where: { caseId, databaseConfigId: tenantId, ref: { in: suggestions.map((s) => s.ref) } }, select: { ref: true } })
		: [];
	const refs = new Set(linked.map((e) => e.ref));
	return {
		status: isStatus(inv.status) ? inv.status : "pending",
		reason: isReason(inv.reason) ? inv.reason : null,
		trigger: inv.trigger === "manual" ? "manual" : "auto",
		question: inv.question,
		queuedAt: inv.queuedAt.toISOString(),
		finishedAt: inv.finishedAt ? inv.finishedAt.toISOString() : null,
		finding: finding ? toFindingViewFor(finding, false) : null,
		suggestions: suggestions.filter((s) => !refs.has(s.ref)),
	};
}
