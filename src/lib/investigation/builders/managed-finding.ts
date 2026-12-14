// SHIELD: investigation template — one managed finding, as the customer
// reads it (Alerts → Provider findings). Filled from what the provider
// reported (severity, category, summary, recommendation, the alerts and cases
// it refers to) and the actions they asked for. The timeline is the
// finding's life: reported, first response, the actions (asked, decided,
// run, undone), status changes, and the audit log. Customer and SOC
// conversations join it as "message" entries. Pure and client-safe.

import getMessage from "@/constants/messages";
import type { FindingRow } from "@/lib/managed/findings";
import type { ActionRow } from "@/lib/managed/actions";
import { acknowledgeFindingStep, approveActionStep, openRelatedStep } from "../actions";
import type { EvidenceRow, EvidenceSet } from "../evidence";
import { alertDetailHref, caseDetailHref, MANAGED_FINDING_DETAIL_PATH, type KeyFact } from "../shared";
import { uniqueSteps, type InvestigationTemplate, type NextStep } from "../template";
import { mergeTimelines, type TimelineEntry } from "../timeline";
import type { BuiltInvestigation } from "./alert";
import { hardenFor, severityOf } from "./common";

export type ManagedFindingInvestigationInput = {
	finding: FindingRow;
	/** The actions the provider asked for or ran about it. */
	actions: ActionRow[];
	audit: TimelineEntry[];
};

/** The findings list with this finding highlighted, where it is acknowledged, resolved or dismissed. */
export const managedFindingListHref = (id: string) => `${MANAGED_FINDING_DETAIL_PATH}?finding=${encodeURIComponent(id)}`;

const CLOSED = ["resolved", "dismissed"];

export function managedFindingStatus(f: FindingRow) {
	const m = getMessage();
	const label = (m.MANAGED_FINDING_STATUS_LABEL as Record<string, string>)[f.status] ?? f.status;
	if (CLOSED.includes(f.status)) return { label, tone: "ok" as const };
	if (f.due.kind === "overdue") return { label, tone: "danger" as const };
	return { label, tone: f.status === "acknowledged" ? ("neutral" as const) : ("warn" as const) };
}

export function buildManagedFindingTemplate(input: ManagedFindingInvestigationInput): InvestigationTemplate {
	const m = getMessage();
	const f = input.finding;
	const category = (m.MANAGED_FINDING_CATEGORY_LABEL as Record<string, string>)[f.category] ?? f.category;
	const why = [m.INVT_WHY_SEVERITY[severityOf(f.severity)], m.INVT_FINDING_WHY_PROVIDER(f.providerName, category)];
	if (f.due.kind === "overdue") why.push(m.INVT_FINDING_WHY_OVERDUE);

	const expected: NextStep[] = CLOSED.includes(f.status) ? [] : [acknowledgeFindingStep(managedFindingListHref(f.id))];
	const notExpected: (NextStep | null)[] = [
		...input.actions.filter((a) => a.status === "pending").map((a) => approveActionStep(a.id, a.what)),
		...f.refs.cases.slice(0, 3).map((id) => openRelatedStep(m.INVT_STEP_OPEN_CASE, caseDetailHref(id))),
		...f.refs.alerts.slice(0, 3).map((id) => openRelatedStep(m.INVT_STEP_OPEN_ALERT, alertDetailHref(id))),
	];

	const harden = [...(f.recommendation ? [{ text: f.recommendation }] : []), ...hardenFor("provider")];
	return {
		what: { text: [f.title, f.summary].filter(Boolean).join(". ").slice(0, 2000) },
		where: { entities: [] },
		when: { firstSeen: f.createdAt, lastSeen: f.statusChangedAt ?? f.firstResponseAt ?? f.createdAt },
		why: { text: why.join(" "), severity: severityOf(f.severity) },
		how: { layer: "provider", ruleId: null, ruleName: null, ruleHref: null, text: m.INVT_FINDING_HOW(f.providerName, f.authorName, category) },
		next: { expected: uniqueSteps(expected), notExpected: uniqueSteps(notExpected) },
		harden: { items: harden },
	};
}

export function managedFindingTimeline(input: ManagedFindingInvestigationInput): TimelineEntry[] {
	const m = getMessage();
	const T = m.INVT_TIMELINE;
	const f = input.finding;
	const provider = (name: string | null) => ({ type: "provider" as const, name });
	const out: TimelineEntry[] = [{ id: "finding:created", at: f.createdAt, category: "action", actor: provider(f.authorName || f.providerName), title: T.findingReported(f.providerName) }];
	if (f.firstResponseAt) out.push({ id: "finding:response", at: f.firstResponseAt, category: "note", actor: provider(f.providerName), title: T.findingResponded, detail: f.responseNote });
	if (f.statusChangedAt) out.push({ id: "finding:status", at: f.statusChangedAt, category: "status", actor: { type: "person", name: null }, title: T.statusSet((m.MANAGED_FINDING_STATUS_LABEL as Record<string, string>)[f.status] ?? f.status), detail: f.statusNote });
	for (const a of input.actions) {
		const href = `${MANAGED_FINDING_DETAIL_PATH}?action=${encodeURIComponent(a.id)}`;
		out.push({ id: `action:${a.id}:asked`, at: a.createdAt, category: "action", actor: provider(a.requestedByName || a.providerName), title: a.source === "playbook" ? T.actionPlaybook(a.what) : T.actionAsked(a.what), detail: a.reason, href });
		if (a.decidedAt) out.push({ id: `action:${a.id}:decided`, at: a.decidedAt, category: "status", actor: { type: "person", name: null }, title: T.actionDecided(m.MANAGED_ACTION_STATUS_LABEL[a.status] ?? a.status), detail: a.decisionNote, href });
		if (a.executedAt) out.push({ id: `action:${a.id}:executed`, at: a.executedAt, category: "automation", actor: { type: "system", name: null }, title: T.actionExecuted(a.what), href });
		if (a.undoneAt) out.push({ id: `action:${a.id}:undone`, at: a.undoneAt, category: "action", actor: { type: "system", name: null }, title: T.actionUndone, href });
	}
	return mergeTimelines(out, input.audit);
}

export function managedFindingEvidence(input: ManagedFindingInvestigationInput): EvidenceSet {
	const m = getMessage();
	const C = m.INVT_EVIDENCE_COLUMNS;
	const K = m.INVT_EVIDENCE_REF_KINDS;
	const f = input.finding;
	const rows: EvidenceRow[] = [
		...f.refs.alerts.map((id) => ({ id: `alert:${id}`, values: { kind: K.alert, ref: id, at: null, status: null, detail: null }, href: alertDetailHref(id), hrefLabel: m.INVT_EVIDENCE_OPEN_ALERT })),
		...f.refs.cases.map((id) => ({ id: `case:${id}`, values: { kind: K.case, ref: id, at: null, status: null, detail: null }, href: caseDetailHref(id), hrefLabel: m.INVT_EVIDENCE_OPEN_CASE })),
		...f.refs.analystFindings.map((id) => ({ id: `analyst:${id}`, values: { kind: K.analyst, ref: id, at: null, status: null, detail: null }, href: `/analyst/findings?finding=${encodeURIComponent(id)}`, hrefLabel: m.INVT_EVIDENCE_OPEN_SOURCE })),
		...input.actions.map((a) => ({
			id: `action:${a.id}`,
			values: { kind: K.action, ref: a.id, at: a.createdAt, status: m.MANAGED_ACTION_STATUS_LABEL[a.status] ?? a.status, detail: a.what },
			href: `${MANAGED_FINDING_DETAIL_PATH}?action=${encodeURIComponent(a.id)}`,
			hrefLabel: m.INVT_EVIDENCE_OPEN_SOURCE,
		})),
	];
	return {
		columns: [
			{ key: "kind", label: C.kind },
			{ key: "detail", label: C.name },
			{ key: "status", label: C.status },
			{ key: "at", label: C.time, time: true },
			{ key: "ref", label: C.ref, mono: true },
		],
		rows,
		truncated: false,
		note: rows.length ? null : m.INVT_EVIDENCE_FINDING_NONE,
	};
}

export function managedFindingFacts(f: FindingRow): KeyFact[] {
	const m = getMessage();
	const F = m.INVT_FACTS;
	const facts: KeyFact[] = [
		{ key: "severity", label: F.severity, value: (m.MANAGED_FINDING_SEVERITY_LABEL as Record<string, string>)[f.severity] ?? f.severity, tone: f.severity === "critical" || f.severity === "high" ? "danger" : "warn" },
		{ key: "category", label: F.category, value: (m.MANAGED_FINDING_CATEGORY_LABEL as Record<string, string>)[f.category] ?? f.category },
		{ key: "provider", label: F.provider, value: f.providerName },
		{ key: "reported", label: F.firstSeen, value: f.createdAt, time: true },
	];
	if (f.dueAt) facts.push({ key: "due", label: F.responseDue, value: f.dueAt, time: true, tone: f.due.kind === "overdue" ? "danger" : "neutral" });
	if (f.firstResponseAt) facts.push({ key: "responded", label: F.responded, value: f.firstResponseAt, time: true });
	return facts;
}

export function buildManagedFindingInvestigation(input: ManagedFindingInvestigationInput): BuiltInvestigation {
	return {
		title: input.finding.title,
		severity: severityOf(input.finding.severity),
		status: managedFindingStatus(input.finding),
		facts: managedFindingFacts(input.finding),
		template: buildManagedFindingTemplate(input),
		timeline: managedFindingTimeline(input),
		evidence: managedFindingEvidence(input),
		listHref: managedFindingListHref(input.finding.id),
	};
}
