// SHIELD: investigation template — one security case. Filled from the case's
// source, severity, SLA, evidence facts and, once built, its attack story
// (steps, MITRE techniques, the path and the client), never from free text
// it does not already show. Who the case is about stays a pseudonym. The
// timeline is the case's own steps (status, assignment, comments, evidence,
// reveals, the AI investigator) and edits; the evidence is what is linked to
// it plus the attack story's records, each opening its own view.
// Pure and client-safe.

import getMessage from "@/constants/messages";
import { caseHref, reviewHref, type CaseDetail, type CaseEventView, type CaseSource } from "@/lib/platform/cases/types";
import type { AttackStoryView } from "@/lib/platform/analyst/case-investigation/attack-story/types";
import { responseActionHref } from "@/lib/security/drill/record-links";
import { emailThreatFromRef, emailThreatHref } from "@/lib/security/email-safety/types";
import { isSecurityEventId, securityEventHref } from "@/lib/security/event-replay/shared";
import { blockAddressSteps, dismissCaseStep, escalateCaseStep, investigateActorStep, investigateCaseStep, reviewTuningStep, revokeAgentStep, tuneDetectionRuleStep, detectionRuleHref } from "../actions";
import type { EvidenceRow, EvidenceSet } from "../evidence";
import { alertDetailHref, type KeyFact } from "../shared";
import { timeSpan, uniqueEntities, uniqueSteps, type DetectionLayer, type Entity, type InvestigationTemplate, type NextStep } from "../template";
import { mergeTimelines, type TimelineCategory, type TimelineEntry } from "../timeline";
import type { BuiltInvestigation } from "./alert";
import { firstOf, hardenFor, severityOf } from "./common";

export type CaseInvestigationInput = {
	case: CaseDetail;
	/** Display names of the people on it, by user id. */
	names: Record<string, string>;
	story: AttackStoryView | null;
	audit: TimelineEntry[];
};

const LAYER_OF_SOURCE: Record<CaseSource, DetectionLayer> = {
	manual: "manual",
	violation: "sdk",
	data_protection: "sdk",
	detection: "detection_rule",
	story: "analyst",
	review: "manual",
	insider_template: "detection_rule",
};

const CATEGORY: Record<string, TimelineCategory> = {
	create: "status",
	start: "status",
	escalate: "status",
	resolve: "status",
	dismiss: "status",
	reopen: "status",
	assign: "assignment",
	update: "action",
	comment: "note",
	evidence: "action",
	reveal: "action",
	finding: "action",
	sla_breach: "automation",
	ai_investigation: "automation",
	ai_attack_story: "automation",
};

export function caseStatus(c: CaseDetail) {
	const S = getMessage().INVT_CASE_STATUS;
	const label = S[c.status] ?? c.status;
	if (c.status === "resolved" || c.status === "dismissed") return { label, tone: "ok" as const };
	if (c.breached || c.status === "escalated") return { label, tone: "danger" as const };
	return { label, tone: "warn" as const };
}

/** Where a story record opens: its trace, security event or response action. */
export function storyRefHref(ref: string, at?: string): string | null {
	const [kind, ...rest] = ref.split(":");
	if ((kind === "request" || kind === "span") && rest.length >= 2) {
		const [trace, span] = rest;
		return `/telemetry/traces/${encodeURIComponent(span)}?${new URLSearchParams({ traceId: trace, from: "/cases" }).toString()}`;
	}
	if ((kind === "rasp" || kind === "ai_security") && isSecurityEventId(rest[0])) return securityEventHref(kind, rest[0], at ? { at } : {});
	if (kind === "response_action" && rest[0]) return responseActionHref(rest[0]);
	if (kind === "detection" && rest[0]) return alertDetailHref(rest[0]);
	return null;
}

/** Where a piece of linked evidence opens. */
export function caseEvidenceHref(kind: string, ref: string): string | null {
	const threat = emailThreatFromRef(ref);
	if (threat) return emailThreatHref(threat);
	if (kind === "story") return `/analyst/findings?finding=${encodeURIComponent(ref)}`;
	if (kind === "review_item") return reviewHref(ref);
	if (kind === "detection") return /^[A-Za-z0-9_-]{1,64}$/.test(ref) ? alertDetailHref(ref) : null;
	if (kind === "violation") return "/detections/violations";
	if (kind === "data_protection") return "/detections/data-protection";
	return null;
}

export function buildCaseTemplate(input: CaseInvestigationInput): InvestigationTemplate {
	const m = getMessage();
	const c = input.case;
	const story = input.story?.story ?? null;
	const layer = LAYER_OF_SOURCE[c.source] ?? "manual";
	const subjectLabel = c.subjectAlias ? m.CASE_SUBJECT_ALIAS(c.subjectType === "machine" ? m.INVT_ENTITY_LABELS.host : m.INVT_ENTITY_LABELS.user, c.subjectAlias) : null;
	const clientAddress = input.story?.clientAddress ?? null;
	const entities: Entity[] = uniqueEntities([
		subjectLabel ? { kind: c.subjectType === "machine" ? "host" : "user", value: subjectLabel } : null,
		...c.evidence.flatMap((e): Entity[] => [e.facts.tool ? { kind: "tool", value: e.facts.tool } : null, e.facts.channel ? { kind: "service", value: e.facts.channel } : null].filter((x): x is Entity => !!x)),
		clientAddress ? { kind: "ip", value: clientAddress } : story?.client ? { kind: "network", value: story.client.network } : null,
		...(story?.path.nodes ?? [])
			.filter((n) => n.kind === "service" || n.kind === "agent" || n.kind === "host" || n.kind === "tool")
			.map((n): Entity => ({ kind: n.kind === "service" ? "app" : n.kind === "agent" ? "agent" : n.kind === "host" ? "host" : "tool", value: n.label })),
	]);
	const span = timeSpan([...c.evidence.map((e) => e.occurredAt), story?.window.start, story?.window.end]);

	const why = [m.INVT_WHY_SEVERITY[severityOf(c.severity)], m.INVT_CASE_WHY_RISK(c.riskScore)];
	if (c.breached) why.push(m.INVT_CASE_WHY_BREACHED);
	if (c.evidenceCount > 1) why.push(m.INVT_CASE_WHY_EVIDENCE(c.evidenceCount));
	if (story?.steps.some((s) => s.stage === "data" || s.stage === "reached")) why.push(m.INVT_CASE_WHY_REACHED);

	const how = [m.INVT_HOW_LAYER(m.INVT_LAYER_LABELS[layer]), m.INVT_CASE_HOW_SOURCE(m.CASE_SOURCE_LABELS[c.source] || c.source)];
	const rules = Array.from(new Set(c.evidence.map((e) => e.facts.policyName || e.facts.rule).filter((r): r is string => !!r)));
	if (rules.length) how.push(m.INVT_CASE_HOW_RULES(rules.slice(0, 5).join(", ")));
	const techniques = Array.from(new Set((story?.steps ?? []).map((s) => `${s.technique.id} ${s.technique.name}`)));
	if (techniques.length) how.push(m.INVT_CASE_HOW_MITRE(techniques.slice(0, 5).join("; ")));

	const expected: (NextStep | null)[] = [];
	if (!c.closedAt) expected.push(dismissCaseStep(c.id));
	if (c.detectionRuleId) expected.push(tuneDetectionRuleStep(c.detectionRuleId));
	if (c.source === "review" || c.source === "violation" || c.source === "data_protection") expected.push(reviewTuningStep());

	const notExpected: (NextStep | null)[] = [];
	if (!c.closedAt && c.status !== "escalated") notExpected.push(escalateCaseStep(c.id));
	if (clientAddress) notExpected.push(...blockAddressSteps(clientAddress, firstOf(entities, "app")));
	else if (story?.client && !story.client.isSubject && story.client.network !== "client") notExpected.push(investigateActorStep("network", story.client.network));
	if (entities.some((e) => e.kind === "agent")) notExpected.push(revokeAgentStep(null));
	notExpected.push(investigateCaseStep(c.id));

	return {
		what: { text: (c.description || c.title).slice(0, 2000) },
		where: { entities },
		when: span.firstSeen ? span : { firstSeen: c.createdAt, lastSeen: c.updatedAt },
		why: { text: why.join(" "), severity: severityOf(c.severity) },
		how: { layer, ruleId: c.detectionRuleId, ruleName: rules[0] ?? null, ruleHref: c.detectionRuleId ? detectionRuleHref(c.detectionRuleId) : null, text: how.join(" ") },
		next: { expected: uniqueSteps(expected), notExpected: uniqueSteps(notExpected) },
		harden: { items: hardenFor(layer, { app: firstOf(entities, "app") }) },
	};
}

function eventEntry(e: CaseEventView, names: Record<string, string>): TimelineEntry {
	const m = getMessage();
	const ai = e.action === "ai_investigation" || e.action === "ai_attack_story";
	const detail = e.action === "comment" ? e.body : e.fromStatus && e.toStatus ? m.INVT_TIMELINE.statusChange(m.INVT_CASE_STATUS[e.fromStatus] ?? e.fromStatus, m.INVT_CASE_STATUS[e.toStatus] ?? e.toStatus) : e.changed.length ? e.changed.join(", ") : null;
	return {
		id: `case:${e.id}`,
		at: e.at,
		category: CATEGORY[e.action] ?? "action",
		actor: ai ? { type: "ai", name: null } : e.actorUserId ? { type: "person", name: names[e.actorUserId] ?? null } : { type: "system", name: null },
		title: m.CASE_EVENT_LABELS[e.action] || e.action,
		detail,
	};
}

export const caseTimeline = (input: CaseInvestigationInput): TimelineEntry[] => mergeTimelines(input.case.events.map((e) => eventEntry(e, input.names)), input.audit);

export function caseEvidence(input: CaseInvestigationInput): EvidenceSet {
	const m = getMessage();
	const C = m.INVT_EVIDENCE_COLUMNS;
	const linked: EvidenceRow[] = input.case.evidence.map((e) => {
		const href = caseEvidenceHref(e.kind, e.ref);
		return {
			id: `evidence:${e.id}`,
			values: {
				at: e.occurredAt,
				origin: m.INVT_EVIDENCE_ORIGIN.linked,
				kind: m.CASE_EVIDENCE_KIND_LABELS[e.kind] ?? e.kind,
				ref: e.ref,
				rule: e.facts.policyName || e.facts.rule || null,
				category: e.facts.category ?? null,
				outcome: e.facts.outcome ?? null,
				tool: e.facts.tool ?? null,
				severity: e.facts.severity ?? null,
				count: e.facts.count ?? null,
			},
			href,
			hrefLabel: href ? m.INVT_EVIDENCE_OPEN_SOURCE : null,
		};
	});
	const storyRows: EvidenceRow[] = (input.story?.story?.steps ?? []).flatMap((step) =>
		step.evidence.map((ev) => {
			const href = storyRefHref(ev.ref, ev.at);
			return {
				id: `story:${step.id}:${ev.ref}`,
				values: { at: ev.at, origin: m.INVT_EVIDENCE_ORIGIN.story, kind: ev.kind, ref: ev.ref, rule: ev.label, category: step.stage, outcome: null, tool: null, severity: null, count: null },
				href,
				hrefLabel: href ? m.INVT_EVIDENCE_OPEN_SOURCE : null,
			};
		})
	);
	return {
		columns: [
			{ key: "at", label: C.time, time: true },
			{ key: "origin", label: C.origin },
			{ key: "kind", label: C.kind },
			{ key: "rule", label: C.rule },
			{ key: "category", label: C.category },
			{ key: "outcome", label: C.outcome },
			{ key: "severity", label: C.severity, visible: false },
			{ key: "tool", label: C.tool, visible: false },
			{ key: "count", label: C.count, visible: false },
			{ key: "ref", label: C.ref, mono: true, visible: false },
		],
		rows: [...linked, ...storyRows],
		truncated: !!input.story?.story?.truncated,
		note: null,
	};
}

export function caseFacts(input: CaseInvestigationInput): KeyFact[] {
	const m = getMessage();
	const F = m.INVT_FACTS;
	const c = input.case;
	const facts: KeyFact[] = [
		{ key: "severity", label: F.severity, value: m.CASE_SEVERITY_LABELS[c.severity] ?? c.severity, tone: c.severity === "critical" || c.severity === "high" ? "danger" : "warn" },
		{ key: "source", label: F.source, value: m.CASE_SOURCE_LABELS[c.source] || c.source },
		{ key: "assignee", label: F.assignee, value: c.assigneeUserId ? (input.names[c.assigneeUserId] ?? m.INVT_SOMEONE) : m.CASE_UNASSIGNED },
		{ key: "due", label: F.due, value: c.slaDueAt, time: true, tone: c.breached ? "danger" : "neutral" },
		{ key: "risk", label: F.risk, value: String(c.riskScore) },
		{ key: "evidence", label: F.evidence, value: String(c.evidenceCount) },
		{ key: "opened", label: F.opened, value: c.createdAt, time: true },
	];
	if (c.subjectAlias) facts.push({ key: "subject", label: F.subject, value: m.CASE_SUBJECT_ALIAS(c.subjectType === "machine" ? m.INVT_ENTITY_LABELS.host : m.INVT_ENTITY_LABELS.user, c.subjectAlias), mono: true });
	return facts;
}

export function buildCaseInvestigation(input: CaseInvestigationInput): BuiltInvestigation {
	return {
		title: input.case.title,
		severity: severityOf(input.case.severity),
		status: caseStatus(input.case),
		facts: caseFacts(input),
		template: buildCaseTemplate(input),
		timeline: caseTimeline(input),
		evidence: caseEvidence(input),
		listHref: caseHref(input.case.id),
	};
}
