// SHIELD: internal audits — the stored records.
//
// Every read and write names the database config (environment) the request
// resolved to; an audit in another one is not found, and a config id in a
// request body is never used. A step or change is applied only if the audit
// is still as it was read (its status and when it was last saved), so two
// people acting at once cannot both move it.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { packOf } from "@/lib/platform/governance/findings/input";
import { createFinding } from "@/lib/platform/governance/findings/records";
import type { FindingView } from "@/lib/platform/governance/findings/types";
import type { AuditChange, AuditCreate, AuditDetails } from "./input";
import {
	applyAuditStep,
	auditDetailsEditable,
	canRaiseFinding,
	conclusionsEditable,
	controlsInScope,
	countConclusions,
	independenceConflicts,
	independenceRefusal,
	severityFor,
	type AuditRefusal,
} from "./audit-workflow";
import { allMembers, leadAuditorMatcher } from "./members";
import { MS_LIMITS, addDays, dayEnded, dayKey, isAuditStatus, isConclusion, startOfUtcDay, type AuditStatus, type Conclusion, type ConclusionView, type InternalAuditDetail, type InternalAuditView } from "./types";
import type { ProgrammeAudit } from "./schedule";

const SELECT = {
	id: true,
	title: true,
	framework: true,
	controlIds: true,
	scope: true,
	criteria: true,
	plannedDate: true,
	leadAuditorUserId: true,
	leadAuditorName: true,
	independenceConflicts: true,
	independenceOverrideReason: true,
	status: true,
	summary: true,
	startedAt: true,
	startedByUserId: true,
	reportedAt: true,
	reportedByUserId: true,
	createdByUserId: true,
	createdAt: true,
	updatedAt: true,
} as const;

export type AuditRow = {
	id: string;
	title: string;
	framework: string;
	controlIds: string[];
	scope: string;
	criteria: string;
	plannedDate: Date;
	leadAuditorUserId: string | null;
	leadAuditorName: string;
	independenceConflicts: string[];
	independenceOverrideReason: string;
	status: string;
	summary: string;
	startedAt: Date | null;
	startedByUserId: string | null;
	reportedAt: Date | null;
	reportedByUserId: string | null;
	createdByUserId: string | null;
	createdAt: Date;
	updatedAt: Date;
};

type ConclusionRow = { id?: string; auditId?: string; controlId: string; conclusion: string; note: string; findingId: string | null; updatedAt: Date };

const CONCLUSION_SELECT = { id: true, auditId: true, controlId: true, conclusion: true, note: true, findingId: true, updatedAt: true } as const;

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

export function toConclusionView(row: ConclusionRow): ConclusionView {
	return { controlId: row.controlId, conclusion: isConclusion(row.conclusion) ? row.conclusion : "not_audited", note: row.note, findingId: row.findingId, updatedAt: row.updatedAt.toISOString() };
}

export function toAuditView(row: AuditRow, conclusions: ConclusionRow[], now: Date): InternalAuditView {
	const status: AuditStatus = isAuditStatus(row.status) ? row.status : "planned";
	const inScope = new Set(controlsInScope(packOf(row.framework), row.controlIds).map((c) => c.controlId));
	return {
		id: row.id,
		title: row.title,
		framework: row.framework,
		controlIds: row.controlIds ?? [],
		scope: row.scope,
		criteria: row.criteria,
		plannedDate: dayKey(row.plannedDate),
		leadAuditorUserId: row.leadAuditorUserId,
		leadAuditorName: row.leadAuditorName,
		independenceConflicts: row.independenceConflicts ?? [],
		independenceOverrideReason: row.independenceOverrideReason,
		status,
		summary: row.summary,
		startedAt: iso(row.startedAt),
		startedByUserId: row.startedByUserId,
		reportedAt: iso(row.reportedAt),
		reportedByUserId: row.reportedByUserId,
		createdByUserId: row.createdByUserId,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		overdue: status === "planned" && dayEnded(row.plannedDate, now),
		controlsInScope: inScope.size,
		conclusionCounts: countConclusions(conclusions.filter((c) => inScope.has(c.controlId)).map(toConclusionView)),
	};
}

async function conclusionsOf(tenantId: string, auditIds: string[]): Promise<Map<string, ConclusionRow[]>> {
	const out = new Map<string, ConclusionRow[]>();
	if (!auditIds.length) return out;
	const rows = (await prisma.internalAuditConclusion.findMany({
		where: { databaseConfigId: tenantId, auditId: { in: auditIds } },
		select: CONCLUSION_SELECT,
		orderBy: { controlId: "asc" },
	})) as ConclusionRow[];
	for (const r of rows) {
		const list = out.get(r.auditId!) ?? [];
		list.push(r);
		out.set(r.auditId!, list);
	}
	return out;
}

/** The environment's audits, latest planned first, and what the programme is built from. */
export async function listAudits(tenantId: string, now = new Date()): Promise<{ audits: InternalAuditView[]; programme: ProgrammeAudit[] }> {
	const rows = (await prisma.internalAudit.findMany({
		where: { databaseConfigId: tenantId },
		select: SELECT,
		orderBy: [{ plannedDate: "desc" }, { createdAt: "desc" }],
		take: MS_LIMITS.list,
	})) as AuditRow[];
	const conclusions = await conclusionsOf(tenantId, rows.map((r) => r.id));
	return {
		audits: rows.map((r) => toAuditView(r, conclusions.get(r.id) ?? [], now)),
		programme: rows.map((r) => ({
			framework: r.framework,
			plannedDate: dayKey(r.plannedDate),
			status: isAuditStatus(r.status) ? r.status : "planned",
			reportedAt: iso(r.reportedAt),
			conclusions: (conclusions.get(r.id) ?? []).map((c) => ({ controlId: c.controlId, conclusion: toConclusionView(c).conclusion })),
		})),
	};
}

async function readRow(tenantId: string, id: string): Promise<AuditRow | null> {
	return (await prisma.internalAudit.findFirst({ where: { id, databaseConfigId: tenantId }, select: SELECT })) as AuditRow | null;
}

function detailOf(row: AuditRow, conclusions: ConclusionRow[], now: Date): InternalAuditDetail {
	const controls = controlsInScope(packOf(row.framework), row.controlIds);
	const inScope = new Set(controls.map((c) => c.controlId));
	return { ...toAuditView(row, conclusions, now), controls, conclusions: conclusions.filter((c) => inScope.has(c.controlId)).map(toConclusionView) };
}

/** One audit with every control in scope and its conclusions; null when it is not in this environment. */
export async function getAudit(tenantId: string, id: string, now = new Date()): Promise<InternalAuditDetail | null> {
	const row = await readRow(tenantId, id);
	if (!row) return null;
	const conclusions = (await conclusionsOf(tenantId, [id])).get(id) ?? [];
	return detailOf(row, conclusions, now);
}

/** What the lead auditor owns in the audit's scope (audit-workflow.ts). */
export async function conflictsFor(tenantId: string, details: Pick<AuditDetails, "framework" | "controlIds" | "leadAuditorUserId" | "leadAuditorName">): Promise<string[]> {
	if (!details.leadAuditorUserId && !details.leadAuditorName.trim()) return [];
	const inScope = controlsInScope(packOf(details.framework), details.controlIds).map((c) => c.controlId);
	if (!inScope.length) return [];
	const [names, soa, findings] = await Promise.all([
		leadAuditorMatcher(details.leadAuditorUserId, details.leadAuditorName),
		prisma.controlApplicability.findMany({
			where: { databaseConfigId: tenantId, framework: details.framework, controlId: { in: inScope } },
			select: { controlId: true, owner: true },
		}),
		prisma.complianceFinding.findMany({
			where: { databaseConfigId: tenantId, framework: details.framework, status: { not: "closed" } },
			select: { id: true, owner: true, controlIds: true },
			take: 5000,
		}),
	]);
	return independenceConflicts(names, inScope, soa, findings);
}

export type Refusal = AuditRefusal | { err: string; status: 404 };

/** Plans an audit. A lead auditor who owns something in scope needs a recorded reason (409 with the conflicts otherwise). */
export async function createAudit(tenantId: string, input: AuditCreate, userId: string, now = new Date()): Promise<[Refusal | null, InternalAuditView | null]> {
	const m = getMessage();
	if (input.leadAuditorUserId && !(await allMembers(tenantId, [input.leadAuditorUserId]))) return [{ err: m.MS_NOT_A_MEMBER, status: 400 }, null];
	const conflicts = await conflictsFor(tenantId, input);
	const refusal = independenceRefusal(conflicts, input.overrideReason);
	if (refusal) return [refusal, null];
	const row = (await prisma.internalAudit.create({
		data: {
			databaseConfigId: tenantId,
			title: input.title,
			framework: input.framework,
			controlIds: input.controlIds,
			scope: input.scope,
			criteria: input.criteria,
			plannedDate: day(input.plannedDate),
			leadAuditorUserId: input.leadAuditorUserId,
			leadAuditorName: input.leadAuditorName,
			independenceConflicts: conflicts,
			independenceOverrideReason: conflicts.length ? input.overrideReason : "",
			status: "planned",
			createdByUserId: userId,
			updatedByUserId: userId,
		},
		select: SELECT,
	})) as AuditRow;
	return [null, toAuditView(row, [], now)];
}

export type AuditSaved = { before: InternalAuditView; after: InternalAuditView; changed: string[]; action: AuditChange["action"] };

const DETAIL_KEYS: (keyof AuditDetails)[] = ["title", "framework", "controlIds", "scope", "criteria", "plannedDate", "leadAuditorUserId", "leadAuditorName"];

/** Applies a change, a step, or conclusions to one audit of the environment. Raising a finding is raiseAuditFinding. */
export async function changeAudit(
	tenantId: string,
	id: string,
	change: Exclude<AuditChange, { action: "raise_finding" }>,
	userId: string,
	now = new Date()
): Promise<[Refusal | null, AuditSaved | null]> {
	const m = getMessage();
	const row = await readRow(tenantId, id);
	if (!row) return [{ err: m.AUDIT_NOT_FOUND, status: 404 }, null];
	const conclusions = (await conclusionsOf(tenantId, [id])).get(id) ?? [];
	const before = toAuditView(row, conclusions, now);
	const inScope = controlsInScope(packOf(row.framework), row.controlIds).map((c) => c.controlId);

	let data: Record<string, unknown> = {};
	let changed: string[] = [];
	let upserts: { controlId: string; conclusion: Conclusion; note: string }[] = [];

	if (change.action === "update") {
		if (!auditDetailsEditable(before.status)) return [{ err: m.AUDIT_LOCKED, status: 409 }, null];
		const current: AuditDetails = {
			title: row.title,
			framework: row.framework,
			controlIds: row.controlIds,
			scope: row.scope,
			criteria: row.criteria,
			plannedDate: before.plannedDate,
			leadAuditorUserId: row.leadAuditorUserId,
			leadAuditorName: row.leadAuditorName,
		};
		const next: AuditDetails = { ...current, ...change.patch };
		for (const key of DETAIL_KEYS) {
			const a = current[key];
			const b = next[key];
			if ((Array.isArray(a) ? a.join("\u0000") : a) === (Array.isArray(b) ? (b as string[]).join("\u0000") : b)) continue;
			data[key] = key === "plannedDate" ? day(b as string) : b;
			changed.push(key);
		}
		if (change.patch.leadAuditorUserId && !(await allMembers(tenantId, [change.patch.leadAuditorUserId]))) return [{ err: m.MS_NOT_A_MEMBER, status: 400 }, null];
		const conflicts = await conflictsFor(tenantId, next);
		const reason = change.overrideReason ?? row.independenceOverrideReason;
		const refusal = independenceRefusal(conflicts, reason);
		if (refusal) return [refusal, null];
		const keptReason = conflicts.length ? reason : "";
		if (conflicts.join(",") !== row.independenceConflicts.join(",")) {
			data.independenceConflicts = conflicts;
			changed.push("independenceConflicts");
		}
		if (keptReason !== row.independenceOverrideReason) {
			data.independenceOverrideReason = keptReason;
			changed.push("independenceOverrideReason");
		}
		if (!changed.length) return [null, { before, after: before, changed: [], action: "update" }];
	} else if (change.action === "start" || change.action === "report") {
		const conflicts = change.action === "start" ? await conflictsFor(tenantId, { ...row, leadAuditorName: row.leadAuditorName }) : before.independenceConflicts;
		const [refusal, patch] = applyAuditStep(
			{
				status: before.status,
				leadAuditorUserId: row.leadAuditorUserId,
				leadAuditorName: row.leadAuditorName,
				conflicts,
				overrideReason: row.independenceOverrideReason,
				inScope,
				concluded: new Map(conclusions.map((c) => [c.controlId, toConclusionView(c).conclusion])),
				summary: row.summary,
			},
			change.action,
			change.action === "start" ? { overrideReason: change.overrideReason } : { summary: change.summary },
			now,
			userId
		);
		if (refusal || !patch) return [refusal, null];
		data = patch;
		changed = Object.keys(patch).filter((k) => k !== "status");
	} else {
		// conclude
		if (!conclusionsEditable(before.status)) return [{ err: m.AUDIT_CONCLUSIONS_LOCKED(m.AUDIT_STATUS_LABELS[before.status]), status: 409 }, null];
		const scope = new Set(inScope);
		if (change.conclusions.some((c) => !scope.has(c.controlId))) return [{ err: m.AUDIT_CONTROL_NOT_IN_SCOPE, status: 400 }, null];
		upserts = change.conclusions;
		if (change.summary !== undefined && change.summary !== row.summary) {
			data.summary = change.summary;
			changed.push("summary");
		}
		if (upserts.length) changed.push("conclusions");
		if (!changed.length) return [null, { before, after: before, changed: [], action: "conclude" }];
	}

	// Only if nobody changed it since it was read.
	const { count } = await prisma.internalAudit.updateMany({
		where: { id, databaseConfigId: tenantId, status: before.status, updatedAt: row.updatedAt },
		data: { ...data, updatedByUserId: userId },
	});
	if (count !== 1) return [{ err: m.MS_CHANGED_MEANWHILE, status: 409 }, null];
	for (const c of upserts) {
		await prisma.internalAuditConclusion.upsert({
			where: { auditId_controlId: { auditId: id, controlId: c.controlId } },
			create: { auditId: id, databaseConfigId: tenantId, controlId: c.controlId, conclusion: c.conclusion, note: c.note, updatedByUserId: userId },
			update: { conclusion: c.conclusion, note: c.note, updatedByUserId: userId },
		});
	}
	const saved = await getAudit(tenantId, id, now);
	return [null, { before, after: saved ?? before, changed, action: change.action }];
}

/**
 * Raises a finding (source internal_audit) from one nonconformity of an audit
 * in progress or reported, linked both ways: the finding names the audit and
 * the conclusion names the finding. Once only per conclusion.
 */
export async function raiseAuditFinding(
	tenantId: string,
	id: string,
	change: Extract<AuditChange, { action: "raise_finding" }>,
	userId: string,
	now = new Date()
): Promise<[Refusal | null, { audit: InternalAuditView; finding: FindingView; conclusion: Conclusion } | null]> {
	const m = getMessage();
	const row = await readRow(tenantId, id);
	if (!row) return [{ err: m.AUDIT_NOT_FOUND, status: 404 }, null];
	const conclusion = (await prisma.internalAuditConclusion.findFirst({
		where: { auditId: id, databaseConfigId: tenantId, controlId: change.controlId },
		select: CONCLUSION_SELECT,
	})) as ConclusionRow | null;
	const status: AuditStatus = isAuditStatus(row.status) ? row.status : "planned";
	const view = conclusion ? toConclusionView(conclusion) : undefined;
	if (!canRaiseFinding(status, view)) return [{ err: view?.findingId ? m.AUDIT_FINDING_ALREADY_RAISED : m.AUDIT_FINDING_NOT_ALLOWED, status: 409 }, null];
	const kind = view!.conclusion;
	const due = change.dueDate ?? dayKey(addDays(startOfUtcDay(now), kind === "major_nc" ? 30 : 60));
	const [refusal, finding] = await createFinding(
		tenantId,
		{
			source: "internal_audit",
			title: m.AUDIT_FINDING_TITLE(m.CONCLUSION_LABELS[kind], change.controlId),
			description: view!.note,
			severity: change.severity ?? severityFor(kind),
			owner: change.owner ?? "",
			dueDate: due,
			framework: row.framework,
			controlIds: [change.controlId],
			riskId: null,
			suggestionKey: null,
			sourceRecordId: id,
		},
		userId,
		now
	);
	if (refusal || !finding) return [refusal ? { err: refusal.err, status: refusal.status === 404 ? 409 : refusal.status } : { err: m.OPERATION_FAILED, status: 409 }, null];
	const { count } = await prisma.internalAuditConclusion.updateMany({ where: { id: conclusion!.id, databaseConfigId: tenantId, findingId: null }, data: { findingId: finding.id, updatedByUserId: userId } });
	if (count !== 1) {
		// Someone raised it first: the finding just made is not kept.
		await prisma.complianceFinding.deleteMany({ where: { id: finding.id, databaseConfigId: tenantId } });
		return [{ err: m.AUDIT_FINDING_ALREADY_RAISED, status: 409 }, null];
	}
	const conclusions = (await conclusionsOf(tenantId, [id])).get(id) ?? [];
	return [null, { audit: toAuditView(row, conclusions, now), finding, conclusion: kind }];
}

/** Audits planned or reported in a period, with every conclusion, for the evidence package. At most `limit` + 1, so the caller can tell it was cut. */
export async function auditsForEvidence(tenantId: string, from: string, to: string, limit: number, now = new Date()): Promise<InternalAuditDetail[]> {
	const start = day(from);
	const end = addDays(day(to), 1);
	const rows = (await prisma.internalAudit.findMany({
		where: { databaseConfigId: tenantId, OR: [{ plannedDate: { gte: start, lt: end } }, { reportedAt: { gte: start, lt: end } }] },
		select: SELECT,
		orderBy: [{ plannedDate: "asc" }, { createdAt: "asc" }],
		take: limit + 1,
	})) as AuditRow[];
	const conclusions = await conclusionsOf(tenantId, rows.map((r) => r.id));
	return rows.map((r) => detailOf(r, conclusions.get(r.id) ?? [], now));
}
