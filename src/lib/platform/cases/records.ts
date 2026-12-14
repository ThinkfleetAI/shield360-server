// SHIELD: security cases — the stored records.
//
// Every read and write names the database config (environment) the request
// resolved to; a case in another one is not found, and a config id in a
// request body is never used. Evidence a case links to is checked against the
// same environment: an analyst story or a detection alert from another one is
// refused. A step is applied only if the case is unchanged since it was read,
// so two people acting at once cannot both move it.
//
// Who a case is about is sealed (subjects.ts). The timeline keeps who did
// what and when, and a comment's text; the audit log keeps the same steps
// without any text (the routes write it).

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { organisationOfConfig } from "@/lib/audit/record";
import { AUDITOR_ROLE_KEY } from "@/lib/rbac/catalog";
import { createFinding } from "@/lib/platform/governance/findings/records";
import { readFeedRowsByIds, type FeedCategory, type FeedRow } from "@/lib/platform/compliance/violations-feed";
import type { FindingSeverity } from "@/lib/platform/governance/findings/types";
import { notifyAssigned, notifyEscalated, type CaseNotice, type Emit } from "./notify";
import type { CaseChange, CaseCreate, CaseFilters, EvidenceInput } from "./input";
import { sealSubject, unsealSubject, type SealedSubject } from "./subjects";
import {
	CASE_LIMITS,
	CASE_SEVERITIES,
	aliasOf,
	isCaseSeverity,
	isCaseStatus,
	isDismissReason,
	isEvidenceKind,
	isSubjectType,
	type CaseDetail,
	type CaseEventAction,
	type CaseEventView,
	type CaseEvidenceView,
	type CaseSeverity,
	type CaseSource,
	type CaseStatus,
	type CaseView,
	type CasesSummary,
	type EvidenceFacts,
	type EvidenceKind,
} from "./types";
import { applyCaseAction, caseRiskScore, isBreached, isClosed, severityFromLevel, slaDueAt } from "./workflow";

const SELECT = {
	id: true,
	databaseConfigId: true,
	title: true,
	description: true,
	severity: true,
	status: true,
	dismissReason: true,
	resolution: true,
	source: true,
	assigneeUserId: true,
	slaDueAt: true,
	subjectType: true,
	subjectHash: true,
	riskScore: true,
	detectionRuleId: true,
	templateKey: true,
	findingId: true,
	createdByUserId: true,
	createdAt: true,
	updatedAt: true,
	closedAt: true,
	_count: { select: { evidence: true } },
} as const;

export type CaseRow = {
	id: string;
	databaseConfigId: string;
	title: string;
	description: string;
	severity: string;
	status: string;
	dismissReason: string | null;
	resolution: string;
	source: string;
	assigneeUserId: string | null;
	slaDueAt: Date;
	subjectType: string | null;
	subjectHash: string | null;
	riskScore: number;
	detectionRuleId: string | null;
	templateKey: string | null;
	findingId: string | null;
	createdByUserId: string | null;
	createdAt: Date;
	updatedAt: Date;
	closedAt: Date | null;
	_count?: { evidence: number };
};

export function toCaseView(row: CaseRow, now: Date): CaseView {
	const status: CaseStatus = isCaseStatus(row.status) ? row.status : "new";
	return {
		id: row.id,
		title: row.title,
		description: row.description,
		severity: isCaseSeverity(row.severity) ? row.severity : "medium",
		status,
		dismissReason: isDismissReason(row.dismissReason) ? row.dismissReason : null,
		resolution: row.resolution,
		source: row.source as CaseSource,
		assigneeUserId: row.assigneeUserId,
		slaDueAt: row.slaDueAt.toISOString(),
		breached: isBreached(status, row.slaDueAt, now),
		subjectType: isSubjectType(row.subjectType) ? row.subjectType : null,
		subjectAlias: aliasOf(row.subjectHash),
		riskScore: row.riskScore,
		detectionRuleId: row.detectionRuleId,
		templateKey: row.templateKey,
		findingId: row.findingId,
		evidenceCount: row._count?.evidence ?? 0,
		createdByUserId: row.createdByUserId,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		closedAt: row.closedAt ? row.closedAt.toISOString() : null,
	};
}

export type Refusal = { err: string; status: 400 | 403 | 404 | 409 };

// ---------------------------------------------------------------- people

/** The organisation an environment belongs to. */
export async function organisationOf(tenantId: string): Promise<string | null> {
	return (await organisationOfConfig(tenantId).catch(() => undefined)) ?? null;
}

async function projectOf(tenantId: string): Promise<string | undefined> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { projectId: true } }).catch(() => null);
	return config?.projectId ?? undefined;
}

/** Whether a user may be given a case here: a member of the organisation, and not an Auditor. */
export async function isAssignable(organisationId: string, userId: string): Promise<boolean> {
	const member = await prisma.organisationUser.findFirst({ where: { organisationId, userId }, select: { role: true, accessExpiresAt: true } });
	return !!member && member.role !== AUDITOR_ROLE_KEY && !member.accessExpiresAt;
}

/** Who a case may be given to: the organisation's members, by name. Never Auditors. */
export async function listAssignees(tenantId: string): Promise<{ id: string; name: string }[]> {
	const organisationId = await organisationOf(tenantId);
	if (!organisationId) return [];
	const members = await prisma.organisationUser.findMany({
		where: { organisationId, NOT: { role: AUDITOR_ROLE_KEY }, accessExpiresAt: null },
		select: { user: { select: { id: true, name: true, email: true } } },
		take: 500,
	});
	return members
		.map((m) => ({ id: m.user.id, name: (m.user.name || m.user.email || "").slice(0, 120) }))
		.filter((m) => m.name)
		.sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- evidence

type ResolvedEvidence = { kind: EvidenceKind; ref: string; occurredAt: Date | null; facts: EvidenceFacts; subject: SealedSubject | null; level: string | null };

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/** "2026-10-14 10:00:00.123" (ClickHouse, UTC) or ISO → a Date; null when unreadable. */
function feedTime(value: string): Date | null {
	const at = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
	return Number.isFinite(at.getTime()) ? at : null;
}

/** What a feed row says, as case evidence: structured facts only, never its masked snippet or a reason someone typed. */
export function factsOfFeedRow(row: FeedRow): EvidenceFacts {
	const facts: EvidenceFacts = { category: row.category, outcome: row.outcome, channel: String(row.channel).slice(0, CASE_LIMITS.factString), severity: row.severity };
	if (row.tool) facts.tool = row.tool.slice(0, CASE_LIMITS.factString);
	if (row.policyName) facts.policyName = row.policyName.slice(0, CASE_LIMITS.factString);
	if (row.kinds.length) facts.kinds = row.kinds.slice(0, CASE_LIMITS.factKinds).map((k) => k.slice(0, 40));
	return facts;
}

/**
 * Evidence as it will be stored, read from each record's own store in this
 * environment: a violation or data-protection event from the feed's tables
 * (held to the tenant and to the categories the caller may see), a story from
 * the analyst's findings, a detection from its alert. What it says, when it
 * happened and who it is about come from the record, never from the request.
 * An id that does not resolve here is refused (404) — including one from
 * another environment or organisation.
 */
export async function resolveEvidence(tenantId: string, list: EvidenceInput[], allowed: readonly FeedCategory[] = []): Promise<[Refusal | null, ResolvedEvidence[]]> {
	const m = getMessage();
	const feedRefs = list.filter((e) => e.kind === "violation" || e.kind === "data_protection").map((e) => e.ref);
	const feed = feedRefs.length ? await readFeedRowsByIds(tenantId, feedRefs, allowed) : new Map<string, FeedRow>();
	const notFound: [Refusal, ResolvedEvidence[]] = [{ err: m.CASE_EVIDENCE_NOT_FOUND, status: 404 }, []];
	const out: ResolvedEvidence[] = [];
	for (const e of list) {
		if (e.kind === "violation" || e.kind === "data_protection") {
			const row = feed.get(e.ref);
			if (!row || (e.kind === "data_protection" && row.detailRef.kind !== "guard_event")) return notFound;
			out.push({
				kind: e.kind,
				ref: e.ref,
				occurredAt: feedTime(row.occurredAt),
				facts: factsOfFeedRow(row),
				subject: row.person ? sealSubject(tenantId, "person", row.person) : row.host ? sealSubject(tenantId, "machine", row.host) : null,
				level: row.severity,
			});
			continue;
		}
		if (e.kind === "story") {
			const story = await prisma.analystFinding.findFirst({
				where: { id: e.ref, databaseConfigId: tenantId },
				select: { severity: true, kind: true, subjects: true, createdAt: true },
			});
			if (!story) return notFound;
			const first = (Array.isArray(story.subjects) ? story.subjects : []).map(record).find((s) => isSubjectType(s.type) && str(s.key));
			out.push({
				kind: "story",
				ref: e.ref,
				occurredAt: story.createdAt,
				facts: { severity: story.severity, rule: story.kind },
				subject: first ? sealSubject(tenantId, first.type, str(first.key)) : null,
				level: story.severity,
			});
			continue;
		}
		const alert = await prisma.alertEvent.findFirst({
			where: { id: e.ref, databaseConfigId: tenantId, kind: "detection.match" },
			select: { severity: true, attributes: true, firedAt: true },
		});
		if (!alert) return notFound;
		const attrs = record(alert.attributes);
		const count = Number(attrs.count);
		out.push({
			kind: "detection",
			ref: e.ref,
			occurredAt: alert.firedAt,
			facts: { severity: alert.severity, rule: str(attrs.ruleId).slice(0, CASE_LIMITS.factString), ...(Number.isFinite(count) ? { count } : {}) },
			subject: sealSubject(tenantId, str(attrs.subjectType), str(attrs.subject)),
			level: alert.severity,
		});
	}
	return [null, out];
}

const RANK: Record<CaseSeverity, number> = { low: 0, medium: 1, high: 2, critical: 3 };

/** The worst severity the evidence stands for. */
export function severityOfEvidence(evidence: { level: string | null }[]): CaseSeverity {
	let worst: CaseSeverity = "low";
	for (const e of evidence) {
		const s = severityFromLevel(e.level);
		if (RANK[s] > RANK[worst]) worst = s;
	}
	return evidence.length ? worst : "medium";
}

/** A title made from what the evidence is, never from who it is about. */
export function titleFromEvidence(evidence: { kind: EvidenceKind; facts: EvidenceFacts }[]): string {
	const m = getMessage();
	const first = evidence[0];
	if (!first) return m.CASE_TITLE_MANUAL;
	const what = first.facts.policyName || (first.facts.category ? m.CASE_CATEGORY_LABELS[first.facts.category] || first.facts.category : m.CASE_EVIDENCE_KIND_LABELS[first.kind]);
	return m.CASE_TITLE_FROM_EVIDENCE(what, evidence.length).slice(0, CASE_LIMITS.title);
}

const SOURCE_OF: Record<EvidenceKind, CaseSource> = { violation: "violation", data_protection: "data_protection", detection: "detection", story: "story", review_item: "review" };

// ---------------------------------------------------------------- create

type CreateOptions = { emit?: Emit; source?: CaseSource; /** The violations-feed categories the caller may see. */ feedCategories?: readonly FeedCategory[]; detectionRuleId?: string | null; templateKey?: string | null; autoKey?: string | null; now?: Date };

async function writeCase(
	tenantId: string,
	data: { title: string; description: string; severity: CaseSeverity; assigneeUserId: string | null; slaDueAt: Date; source: CaseSource; subject: SealedSubject | null; evidence: ResolvedEvidence[]; detectionRuleId?: string | null; templateKey?: string | null; autoKey?: string | null; riskExtra?: number },
	userId: string | null,
	now: Date
): Promise<CaseView> {
	const row = (await prisma.securityCase.create({
		data: {
			databaseConfigId: tenantId,
			title: data.title,
			description: data.description,
			severity: data.severity,
			status: "new",
			source: data.source,
			assigneeUserId: data.assigneeUserId,
			slaDueAt: data.slaDueAt,
			subjectType: data.subject?.subjectType ?? null,
			subjectHash: data.subject?.subjectHash ?? null,
			subjectSealed: data.subject?.subjectSealed ?? null,
			riskScore: caseRiskScore(data.severity, data.evidence.length, data.riskExtra ?? 0),
			detectionRuleId: data.detectionRuleId ?? null,
			templateKey: data.templateKey ?? null,
			autoKey: data.autoKey ?? null,
			createdByUserId: userId,
			updatedByUserId: userId,
		},
		select: SELECT,
	})) as CaseRow;
	if (data.evidence.length) {
		await prisma.securityCaseEvidence.createMany({
			data: data.evidence.map((e) => ({ caseId: row.id, databaseConfigId: tenantId, kind: e.kind, ref: e.ref, occurredAt: e.occurredAt, facts: e.facts as object, addedByUserId: userId })),
			skipDuplicates: true,
		});
	}
	await prisma.securityCaseEvent.create({
		data: { caseId: row.id, databaseConfigId: tenantId, action: "create", fromStatus: null, toStatus: "new", changed: data.assigneeUserId ? ["assignee"] : [], actorUserId: userId },
	});
	// SHIELD: SOAR playbooks — a case opening may start one (never by a playbook's own step; never throws).
	await import("@/lib/security/playbooks/hook")
		.then(({ playbooksOnCase }) => playbooksOnCase(tenantId, { id: row.id, title: data.title, severity: data.severity }))
		.catch(() => undefined);
	// SHIELD: AI investigator — queue the new case. It never holds up or fails the case itself.
	await import("@/lib/platform/analyst/case-investigation/queue")
		.then(({ queueCaseInvestigation }) => queueCaseInvestigation({ id: row.id, databaseConfigId: tenantId, severity: data.severity }, now))
		.catch(() => undefined);
	return toCaseView({ ...row, _count: { evidence: data.evidence.length } }, now);
}

/**
 * Opens one case for all the evidence, or one per person (or machine) it is
 * about. An assignee must be a member of the organisation.
 */
export async function createCases(tenantId: string, input: CaseCreate, userId: string, options: CreateOptions = {}): Promise<[Refusal | null, CaseView[]]> {
	const m = getMessage();
	const now = options.now ?? new Date();
	const organisationId = await organisationOf(tenantId);
	if (input.assigneeUserId && (!organisationId || !(await isAssignable(organisationId, input.assigneeUserId)))) return [{ err: m.CASE_ASSIGNEE_NOT_MEMBER, status: 400 }, []];
	const [refusal, evidence] = await resolveEvidence(tenantId, input.evidence, options.feedCategories ?? []);
	if (refusal) return [refusal, []];

	const groups: ResolvedEvidence[][] = [];
	if (input.group === "per_subject" && evidence.length) {
		const bySubject = new Map<string, ResolvedEvidence[]>();
		for (const e of evidence) {
			const key = e.subject ? `${e.subject.subjectType}:${e.subject.subjectHash}` : "";
			bySubject.set(key, [...(bySubject.get(key) ?? []), e]);
		}
		groups.push(...Array.from(bySubject.values()));
	} else groups.push(evidence);
	if (groups.length > CASE_LIMITS.casesPerRequest) return [{ err: m.CASE_TOO_MANY_CASES(CASE_LIMITS.casesPerRequest), status: 400 }, []];

	const created: CaseView[] = [];
	for (const group of groups) {
		const severity = input.severity ?? severityOfEvidence(group);
		const view = await writeCase(
			tenantId,
			{
				title: input.title || titleFromEvidence(group),
				description: input.description,
				severity,
				assigneeUserId: input.assigneeUserId,
				slaDueAt: input.slaDueAt ?? slaDueAt(severity, now),
				source: options.source ?? (group[0] ? SOURCE_OF[group[0].kind] : "manual"),
				subject: group.find((e) => e.subject)?.subject ?? null,
				evidence: group,
			},
			userId,
			now
		);
		created.push(view);
		if (view.assigneeUserId && organisationId) await notifyAssigned(noticeOf(view, tenantId, organisationId, await projectOf(tenantId)), view.assigneeUserId, options.emit);
	}
	return [null, created];
}

const noticeOf = (view: CaseView, tenantId: string, organisationId: string, projectId?: string): CaseNotice => ({
	organisationId,
	projectId,
	databaseConfigId: tenantId,
	caseId: view.id,
	severity: view.severity,
	status: view.status,
	slaDueAt: new Date(view.slaDueAt),
});

// ---------------------------------------------------------------- read

export async function listCases(tenantId: string, filters: CaseFilters, userId: string | null, now = new Date()): Promise<CaseView[]> {
	const where: Record<string, unknown> = { databaseConfigId: tenantId };
	if (filters.status === "open") where.status = { in: ["new", "investigating", "escalated"] };
	else if (filters.status) where.status = filters.status;
	if (filters.severity) where.severity = filters.severity;
	if (filters.assignee === "me") where.assigneeUserId = userId ?? "__nobody__";
	else if (filters.assignee === "none") where.assigneeUserId = null;
	else if (filters.assignee) where.assigneeUserId = filters.assignee;
	if (filters.breached) {
		where.status = { in: ["new", "investigating", "escalated"] };
		where.slaDueAt = { lt: now };
	}
	const rows = (await prisma.securityCase.findMany({ where, select: SELECT, orderBy: { createdAt: "desc" }, take: CASE_LIMITS.list })) as CaseRow[];
	return rows.map((r) => toCaseView(r, now));
}

export function summariseCases(cases: CaseView[]): CasesSummary {
	const bySeverity: Record<CaseSeverity, number> = { low: 0, medium: 0, high: 0, critical: 0 };
	let open = 0;
	let unassigned = 0;
	let breached = 0;
	let escalated = 0;
	for (const c of cases) {
		if (isClosed(c.status)) continue;
		open += 1;
		bySeverity[c.severity] += 1;
		if (!c.assigneeUserId) unassigned += 1;
		if (c.breached) breached += 1;
		if (c.status === "escalated") escalated += 1;
	}
	return { total: cases.length, open, unassigned, breached, escalated, bySeverity };
}

async function readRow(tenantId: string, id: string): Promise<CaseRow | null> {
	return (await prisma.securityCase.findFirst({ where: { id, databaseConfigId: tenantId }, select: SELECT })) as CaseRow | null;
}

export async function getCase(tenantId: string, id: string, now = new Date()): Promise<CaseDetail | null> {
	const row = await readRow(tenantId, id);
	if (!row) return null;
	const [evidence, events] = await Promise.all([
		prisma.securityCaseEvidence.findMany({
			where: { caseId: id, databaseConfigId: tenantId },
			select: { id: true, kind: true, ref: true, occurredAt: true, facts: true, addedByUserId: true, createdAt: true },
			orderBy: { createdAt: "asc" },
			take: CASE_LIMITS.evidencePerCase,
		}),
		prisma.securityCaseEvent.findMany({
			where: { caseId: id, databaseConfigId: tenantId },
			select: { id: true, action: true, fromStatus: true, toStatus: true, changed: true, body: true, actorUserId: true, createdAt: true },
			orderBy: { createdAt: "asc" },
			take: 1000,
		}),
	]);
	return {
		...toCaseView(row, now),
		evidence: evidence
			.filter((e) => isEvidenceKind(e.kind))
			.map(
				(e): CaseEvidenceView => ({
					id: e.id,
					kind: e.kind as EvidenceKind,
					ref: e.ref,
					occurredAt: e.occurredAt ? e.occurredAt.toISOString() : null,
					facts: record(e.facts) as EvidenceFacts,
					addedByUserId: e.addedByUserId,
					createdAt: e.createdAt.toISOString(),
				})
			),
		events: events.map(
			(e): CaseEventView => ({
				id: e.id,
				action: e.action as CaseEventAction,
				fromStatus: isCaseStatus(e.fromStatus) ? e.fromStatus : null,
				toStatus: isCaseStatus(e.toStatus) ? e.toStatus : null,
				changed: e.changed,
				body: e.body,
				actorUserId: e.actorUserId,
				at: e.createdAt.toISOString(),
			})
		),
	};
}

// ---------------------------------------------------------------- change

export type CaseSaved = { before: CaseView; after: CaseView; changed: string[]; action: string; findingId: string | null };

type ChangeOptions = { emit?: Emit; now?: Date };

/** Applies a change, an assignment or a step of the workflow to one case of the environment. */
export async function changeCase(tenantId: string, id: string, change: CaseChange, userId: string, options: ChangeOptions = {}): Promise<[Refusal | null, CaseSaved | null]> {
	const m = getMessage();
	const now = options.now ?? new Date();
	const row = await readRow(tenantId, id);
	if (!row) return [{ err: m.CASE_NOT_FOUND, status: 404 }, null];
	const before = toCaseView(row, now);
	const organisationId = await organisationOf(tenantId);

	let data: Record<string, unknown> = {};
	let changed: string[] = [];
	let toStatus: CaseStatus = before.status;
	let eventAction: CaseEventAction;

	if (change.action === "update") {
		if (isClosed(before.status)) return [{ err: m.CASE_CLOSED_LOCKED, status: 409 }, null];
		eventAction = "update";
		if (change.title !== undefined && change.title !== before.title) data.title = change.title;
		if (change.description !== undefined && change.description !== before.description) data.description = change.description;
		if (change.severity !== undefined && change.severity !== before.severity) {
			data.severity = change.severity;
			data.riskScore = caseRiskScore(change.severity, before.evidenceCount);
		}
		if (change.slaDueAt !== undefined && change.slaDueAt.getTime() !== Date.parse(before.slaDueAt)) {
			data.slaDueAt = change.slaDueAt;
			// A new due date can breach again.
			data.slaBreachAlertedAt = null;
		}
		changed = Object.keys(data).filter((k) => k !== "riskScore" && k !== "slaBreachAlertedAt");
		if (!changed.length) return [null, { before, after: before, changed: [], action: "update", findingId: null }];
	} else if (change.action === "assign") {
		if (isClosed(before.status)) return [{ err: m.CASE_CLOSED_LOCKED, status: 409 }, null];
		eventAction = "assign";
		if (change.assigneeUserId === before.assigneeUserId) return [null, { before, after: before, changed: [], action: "assign", findingId: null }];
		if (change.assigneeUserId && (!organisationId || !(await isAssignable(organisationId, change.assigneeUserId)))) return [{ err: m.CASE_ASSIGNEE_NOT_MEMBER, status: 400 }, null];
		data = { assigneeUserId: change.assigneeUserId };
		changed = ["assignee"];
	} else {
		const [refusal, step] = applyCaseAction(before.status, change, now);
		if (refusal || !step) return [refusal, null];
		eventAction = change.action;
		data = { ...step.patch };
		changed = Object.keys(step.patch).filter((k) => k !== "status" && k !== "closedAt" && k !== "slaBreachAlertedAt");
		toStatus = step.to;
	}

	const { count } = await prisma.securityCase.updateMany({
		where: { id, databaseConfigId: tenantId, status: before.status, updatedAt: row.updatedAt },
		data: { ...data, updatedByUserId: userId },
	});
	if (count !== 1) return [{ err: m.CASE_CHANGED_MEANWHILE, status: 409 }, null];
	await prisma.securityCaseEvent.create({
		data: { caseId: id, databaseConfigId: tenantId, action: eventAction, fromStatus: before.status, toStatus, changed, actorUserId: userId },
	});

	// Escalated to a corrective-action finding: raised here, linked both ways.
	let findingId: string | null = null;
	if (change.action === "escalate" && "raiseFinding" in change && change.raiseFinding) {
		findingId = await raiseFinding(tenantId, { ...before, status: toStatus }, userId, now);
	}

	const saved = await readRow(tenantId, id);
	const after = saved ? toCaseView(saved, now) : before;
	if (organisationId) {
		const projectId = await projectOf(tenantId);
		if (change.action === "assign" && after.assigneeUserId) await notifyAssigned(noticeOf(after, tenantId, organisationId, projectId), `${after.assigneeUserId}:${now.getTime()}`, options.emit);
		if (change.action === "escalate") await notifyEscalated(noticeOf(after, tenantId, organisationId, projectId), !!findingId, options.emit);
	}
	return [null, { before, after, changed, action: change.action, findingId }];
}

const FINDING_SEVERITY: Record<CaseSeverity, FindingSeverity> = { low: "low", medium: "medium", high: "high", critical: "critical" };

async function raiseFinding(tenantId: string, view: CaseView, userId: string, now: Date): Promise<string | null> {
	const m = getMessage();
	const due = new Date(Math.max(Date.parse(view.slaDueAt), now.getTime() + 30 * 86_400_000)).toISOString().slice(0, 10);
	const [refusal, finding] = await createFinding(
		tenantId,
		{
			source: "security_case",
			title: view.title.slice(0, 160),
			description: m.CASE_FINDING_DESCRIPTION(view.id),
			severity: FINDING_SEVERITY[view.severity],
			owner: "",
			dueDate: due,
			framework: "",
			controlIds: [],
			riskId: null,
			suggestionKey: null,
			sourceRecordId: view.id,
		},
		userId,
		now
	);
	if (refusal || !finding) return null;
	await prisma.securityCase.updateMany({ where: { id: view.id, databaseConfigId: tenantId }, data: { findingId: finding.id } });
	await prisma.securityCaseEvent.create({
		data: { caseId: view.id, databaseConfigId: tenantId, action: "finding", fromStatus: view.status, toStatus: view.status, changed: ["finding"], actorUserId: userId },
	});
	return finding.id;
}

export async function addComment(tenantId: string, id: string, body: string, userId: string): Promise<[Refusal | null, CaseEventView | null]> {
	const m = getMessage();
	const row = await readRow(tenantId, id);
	if (!row) return [{ err: m.CASE_NOT_FOUND, status: 404 }, null];
	const event = await prisma.securityCaseEvent.create({
		data: { caseId: id, databaseConfigId: tenantId, action: "comment", fromStatus: row.status, toStatus: row.status, changed: [], body, actorUserId: userId },
		select: { id: true, createdAt: true },
	});
	await prisma.securityCase.updateMany({ where: { id, databaseConfigId: tenantId }, data: { updatedByUserId: userId } });
	const status = isCaseStatus(row.status) ? row.status : null;
	return [null, { id: event.id, action: "comment", fromStatus: status, toStatus: status, changed: [], body, actorUserId: userId, at: event.createdAt.toISOString() }];
}

/** Links more evidence to a case. A case that is about nobody yet takes its subject from it. */
export async function addEvidence(tenantId: string, id: string, list: EvidenceInput[], userId: string, feedCategories: readonly FeedCategory[] = []): Promise<[Refusal | null, number]> {
	const m = getMessage();
	const row = (await prisma.securityCase.findFirst({ where: { id, databaseConfigId: tenantId }, select: { ...SELECT, subjectSealed: true } })) as (CaseRow & { subjectSealed: string | null }) | null;
	if (!row) return [{ err: m.CASE_NOT_FOUND, status: 404 }, 0];
	if ((row._count?.evidence ?? 0) + list.length > CASE_LIMITS.evidencePerCase) return [{ err: m.CASE_TOO_MUCH_EVIDENCE(CASE_LIMITS.evidencePerCase), status: 400 }, 0];
	const [refusal, evidence] = await resolveEvidence(tenantId, list, feedCategories);
	if (refusal) return [refusal, 0];
	return [null, await linkEvidence(tenantId, row, evidence, userId)];
}

async function linkEvidence(tenantId: string, row: CaseRow, evidence: ResolvedEvidence[], userId: string | null): Promise<number> {
	const { count } = await prisma.securityCaseEvidence.createMany({
		data: evidence.map((e) => ({ caseId: row.id, databaseConfigId: tenantId, kind: e.kind, ref: e.ref, occurredAt: e.occurredAt, facts: e.facts as object, addedByUserId: userId })),
		skipDuplicates: true,
	});
	const subject = !row.subjectHash ? evidence.find((e) => e.subject)?.subject : undefined;
	const severity = isCaseSeverity(row.severity) ? row.severity : "medium";
	await prisma.securityCase.updateMany({
		where: { id: row.id, databaseConfigId: tenantId },
		data: {
			riskScore: caseRiskScore(severity, (row._count?.evidence ?? 0) + count),
			...(subject ? { subjectType: subject.subjectType, subjectHash: subject.subjectHash, subjectSealed: subject.subjectSealed } : {}),
			...(userId ? { updatedByUserId: userId } : {}),
		},
	});
	if (count) {
		await prisma.securityCaseEvent.create({
			data: { caseId: row.id, databaseConfigId: tenantId, action: "evidence", fromStatus: row.status, toStatus: row.status, changed: evidence.map((e) => e.kind).slice(0, 20), actorUserId: userId },
		});
	}
	return count;
}

/** The name behind a case's subject, recorded on its timeline. Null when there is none to reveal. */
export async function revealCaseSubject(tenantId: string, id: string, userId: string): Promise<[Refusal | null, { name: string; subjectType: string } | null]> {
	const m = getMessage();
	const row = await prisma.securityCase.findFirst({ where: { id, databaseConfigId: tenantId }, select: { status: true, subjectType: true, subjectSealed: true } });
	if (!row) return [{ err: m.CASE_NOT_FOUND, status: 404 }, null];
	const name = unsealSubject(row.subjectSealed);
	if (!name || !row.subjectType) return [{ err: m.CASE_NOTHING_TO_REVEAL, status: 409 }, null];
	await prisma.securityCaseEvent.create({
		data: { caseId: id, databaseConfigId: tenantId, action: "reveal", fromStatus: row.status, toStatus: row.status, changed: ["subject"], actorUserId: userId },
	});
	return [null, { name, subjectType: row.subjectType }];
}

// ---------------------------------------------------------------- automatic

export type DetectionCaseInput = {
	tenantId: string;
	ruleId: string;
	ruleName: string;
	templateKey: string | null;
	severity: string;
	/** The match's group hash: stable per rule and subject. */
	groupHash: string;
	subject: { type: string; value: string } | null;
	count: number;
	occurredAt: Date;
	windowEnd: string;
};

/**
 * Opens a case for a detection match, or adds the match to the case still
 * open for the same rule and subject. Called by the detection scan for rules
 * whose actions say so (the insider-risk templates).
 */
export async function openCaseForDetection(input: DetectionCaseInput, now = new Date()): Promise<string> {
	const autoKey = `detection:${input.ruleId}:${input.groupHash}`;
	const evidence: ResolvedEvidence = {
		kind: "detection",
		ref: `rule:${input.ruleId}:${input.groupHash}:${input.windowEnd}`.slice(0, CASE_LIMITS.ref),
		occurredAt: input.occurredAt,
		facts: { severity: input.severity, rule: input.ruleId, count: input.count },
		subject: input.subject ? sealSubject(input.tenantId, input.subject.type, input.subject.value) : null,
		level: input.severity,
	};
	const open = (await prisma.securityCase.findFirst({
		where: { databaseConfigId: input.tenantId, autoKey, status: { in: ["new", "investigating", "escalated"] } },
		select: SELECT,
	})) as CaseRow | null;
	if (open) {
		await linkEvidence(input.tenantId, open, [evidence], null);
		return open.id;
	}
	const severity = severityFromLevel(input.severity);
	const view = await writeCase(
		input.tenantId,
		{
			title: input.ruleName.slice(0, CASE_LIMITS.title),
			description: "",
			severity,
			assigneeUserId: null,
			slaDueAt: slaDueAt(severity, now),
			source: input.templateKey?.startsWith("insider-") ? "insider_template" : "detection",
			subject: evidence.subject,
			evidence: [evidence],
			detectionRuleId: input.ruleId,
			templateKey: input.templateKey,
			autoKey,
		},
		null,
		now
	);
	return view.id;
}

/**
 * SHIELD: Security command center — a case about one Edge client (its
 * address, or its network for someone who may not see addresses), or the
 * case still open for it. The client is the case's sealed "machine" subject,
 * so the AI attack story follows that client (attack-story/gather.ts
 * isSubject); it is never stored in the clear.
 */
export async function openCaseForEdgeClient(
	tenantId: string,
	input: { client: string; title: string; severity: CaseSeverity; facts: EvidenceFacts; occurredAt: Date },
	userId: string,
	now = new Date()
): Promise<{ id: string; existing: boolean } | null> {
	const subject = sealSubject(tenantId, "machine", input.client);
	if (!subject) return null;
	const autoKey = `edge-client:${subject.subjectHash}`;
	const open = await prisma.securityCase.findFirst({ where: { databaseConfigId: tenantId, autoKey, status: { in: ["new", "investigating", "escalated"] } }, select: { id: true } });
	if (open) return { id: open.id, existing: true };
	const evidence: ResolvedEvidence = {
		kind: "detection",
		ref: `edge-client:${subject.subjectHash}:${now.toISOString()}`.slice(0, CASE_LIMITS.ref),
		occurredAt: input.occurredAt,
		facts: input.facts,
		subject,
		level: input.severity,
	};
	const view = await writeCase(
		tenantId,
		{ title: input.title.slice(0, CASE_LIMITS.title), description: "", severity: input.severity, assigneeUserId: null, slaDueAt: slaDueAt(input.severity, now), source: "manual", subject, evidence: [evidence], autoKey },
		userId,
		now
	);
	return { id: view.id, existing: false };
}

/**
 * SHIELD: email safety — a case for an email campaign (lib/security/email-safety/raise.ts),
 * or the one still open for it: each kept email is evidence (its record id only,
 * never content), and a campaign that grows worse raises the case's severity.
 */
export async function openCaseForEmailCampaign(
	tenantId: string,
	input: { campaignKey: string; title: string; severity: CaseSeverity; threatId: string; facts: EvidenceFacts; occurredAt: Date },
	now = new Date()
): Promise<string> {
	const autoKey = `email-campaign:${input.campaignKey}`.slice(0, 200);
	const evidence: ResolvedEvidence = { kind: "detection", ref: `email-threat:${input.threatId}`.slice(0, CASE_LIMITS.ref), occurredAt: input.occurredAt, facts: input.facts, subject: null, level: input.severity };
	const open = (await prisma.securityCase.findFirst({
		where: { databaseConfigId: tenantId, autoKey, status: { in: ["new", "investigating", "escalated"] } },
		select: SELECT,
	})) as CaseRow | null;
	if (open) {
		await linkEvidence(tenantId, open, [evidence], null);
		const rank = (s: string) => (CASE_SEVERITIES as readonly string[]).indexOf(s);
		if (rank(input.severity) > rank(open.severity)) {
			await prisma.securityCase.updateMany({ where: { id: open.id, databaseConfigId: tenantId }, data: { severity: input.severity, title: input.title.slice(0, CASE_LIMITS.title), riskScore: caseRiskScore(input.severity, (open._count?.evidence ?? 0) + 1) } });
		}
		return open.id;
	}
	const view = await writeCase(
		tenantId,
		{ title: input.title.slice(0, CASE_LIMITS.title), description: "", severity: input.severity, assigneeUserId: null, slaDueAt: slaDueAt(input.severity, now), source: "detection", subject: null, evidence: [evidence], autoKey },
		null,
		now
	);
	return view.id;
}

/** A case opened from a review that found a violation, with the reviewed item as its evidence. */
export async function createCaseFromReview(
	tenantId: string,
	input: { itemId: string; occurredAt: Date; severity: CaseSeverity; facts: EvidenceFacts; subject: SealedSubject | null },
	userId: string,
	now = new Date()
): Promise<string> {
	const facts = Object.fromEntries(Object.entries(input.facts).filter(([, v]) => v !== undefined && v !== "")) as EvidenceFacts;
	const evidence: ResolvedEvidence = { kind: "review_item", ref: input.itemId, occurredAt: input.occurredAt, facts, subject: input.subject, level: input.severity };
	const view = await writeCase(
		tenantId,
		{
			title: titleFromEvidence([evidence]),
			description: "",
			severity: input.severity,
			assigneeUserId: null,
			slaDueAt: slaDueAt(input.severity, now),
			source: "review",
			subject: input.subject,
			evidence: [evidence],
		},
		userId,
		now
	);
	return view.id;
}
