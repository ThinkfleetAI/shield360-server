// SHIELD: findings — the stored records.
//
// Every read and write names the database config (environment) the request
// resolved to; a finding in another one is not found, and a config id in a
// request body is never used. A linked AI risk must be in the same
// environment. Each step writes an event with who and when; a step is applied
// only if the finding is still in the status it was read in, so two people
// acting at once cannot both move it.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { textNames, type PersonIdentity } from "@/lib/platform/governance/inventory/records";
import { effectivenessCheck, historyRangeToRead } from "./effectiveness";
import type { FindingCreate, FindingDetails, FindingChange } from "./input";
import { DETAIL_FIELDS, FINDING_LIMITS, SUGGESTED_SOURCES, type EffectivenessCheck, type FindingDetail, type FindingStatus, type FindingView } from "./types";
import { toFindingEvent, toFindingView, type FindingEventRow, type FindingRow } from "./view";
import { applyAction, detailsEditable, type WorkflowRefusal } from "./workflow";
import type { FindingWithEvents } from "./period";

const SELECT = {
	id: true,
	source: true,
	framework: true,
	controlIds: true,
	riskId: true,
	title: true,
	description: true,
	severity: true,
	owner: true,
	dueDate: true,
	status: true,
	containment: true,
	rootCause: true,
	actionPlan: true,
	actionDoneAt: true,
	effectivenessReviewAt: true,
	effectivenessBasis: true,
	effectivenessReason: true,
	acceptanceJustification: true,
	acceptanceApprover: true,
	suggestionKey: true,
	sourceRecordId: true,
	createdByUserId: true,
	createdAt: true,
	updatedAt: true,
	closedAt: true,
} as const;

const EVENT_SELECT = { id: true, action: true, fromStatus: true, toStatus: true, changed: true, basis: true, actorUserId: true, createdAt: true } as const;

const dueDate = (day: string) => new Date(`${day}T00:00:00.000Z`);

/** The environment's findings, newest first (at most FINDING_LIMITS.list). The list's filters apply to these (view.ts). */
export async function listFindings(tenantId: string, now = new Date()): Promise<FindingView[]> {
	const rows = (await prisma.complianceFinding.findMany({
		where: { databaseConfigId: tenantId },
		select: SELECT,
		orderBy: { createdAt: "desc" },
		take: FINDING_LIMITS.list,
	})) as FindingRow[];
	return rows.map((r) => toFindingView(r, now));
}

async function readRow(tenantId: string, id: string): Promise<FindingRow | null> {
	return (await prisma.complianceFinding.findFirst({ where: { id, databaseConfigId: tenantId }, select: SELECT })) as FindingRow | null;
}

/** What the control history says about the action, while it awaits its review. */
export async function readEffectiveness(tenantId: string, row: FindingRow, now: Date): Promise<EffectivenessCheck | null> {
	if (row.status !== "action_done") return null;
	const input = { status: row.status as FindingStatus, controlIds: row.controlIds, actionDoneAt: row.actionDoneAt, effectivenessReviewAt: row.effectivenessReviewAt };
	const range = historyRangeToRead(input, now);
	// Loaded when needed: the history reader pulls in the whole evidence stack,
	// which the person export and erasure (that import this file) never need.
	const readHistory = async (from: string, to: string) => {
		const { readControlHistory } = await import("@/lib/platform/governance/controls/history");
		return (await readControlHistory(tenantId, [row.framework], from, to))[0]?.controls ?? [];
	};
	const histories = range && row.framework ? await readHistory(range.from, range.to) : [];
	return effectivenessCheck(input, histories, now);
}

/** One finding with its steps, oldest first; null when it is not in this environment. */
export async function getFinding(tenantId: string, id: string, now = new Date()): Promise<FindingDetail | null> {
	const row = await readRow(tenantId, id);
	if (!row) return null;
	const events = (await prisma.complianceFindingEvent.findMany({
		where: { findingId: id, databaseConfigId: tenantId },
		select: EVENT_SELECT,
		orderBy: { createdAt: "asc" },
		take: 500,
	})) as FindingEventRow[];
	return { ...toFindingView(row, now), events: events.map(toFindingEvent), effectiveness: await readEffectiveness(tenantId, row, now) };
}

/** Controls a finding that is not closed already covers, as "framework:controlId". Accepted findings cover theirs too. */
export async function coveredControls(tenantId: string): Promise<Set<string>> {
	const rows = await prisma.complianceFinding.findMany({
		where: { databaseConfigId: tenantId, status: { not: "closed" }, NOT: { framework: "" } },
		select: { framework: true, controlIds: true },
		take: 5000,
	});
	const out = new Set<string>();
	for (const r of rows) for (const c of r.controlIds) out.add(`${r.framework}:${c}`);
	return out;
}

async function riskInTenant(tenantId: string, riskId: string | null | undefined): Promise<boolean> {
	if (!riskId) return true;
	return !!(await prisma.aiRisk.findFirst({ where: { id: riskId, databaseConfigId: tenantId }, select: { id: true } }));
}

export type Refusal = { err: string; status: 400 | 404 | 409 };

/**
 * Raises a finding. One raised from a suggestion (a control gap or an overdue
 * attestation) is refused while a finding that is not closed covers any of
 * its controls, so a suggestion cannot be raised twice.
 */
export async function createFinding(tenantId: string, input: FindingCreate, userId: string, now = new Date()): Promise<[Refusal | null, FindingView | null]> {
	const m = getMessage();
	if (!(await riskInTenant(tenantId, input.riskId))) return [{ err: m.FINDING_RISK_NOT_FOUND, status: 400 }, null];
	if ((SUGGESTED_SOURCES as readonly string[]).includes(input.source)) {
		const covered = await coveredControls(tenantId);
		if (input.controlIds.some((c) => covered.has(`${input.framework}:${c}`))) return [{ err: m.FINDING_ALREADY_COVERED, status: 409 }, null];
	}
	const row = (await prisma.complianceFinding.create({
		data: {
			databaseConfigId: tenantId,
			source: input.source,
			framework: input.framework,
			controlIds: input.controlIds,
			riskId: input.riskId,
			title: input.title,
			description: input.description,
			severity: input.severity,
			owner: input.owner,
			dueDate: dueDate(input.dueDate),
			status: "open",
			suggestionKey: input.suggestionKey,
			sourceRecordId: input.sourceRecordId ?? null,
			createdByUserId: userId,
			updatedByUserId: userId,
		},
		select: SELECT,
	})) as FindingRow;
	await prisma.complianceFindingEvent.create({
		data: { findingId: row.id, databaseConfigId: tenantId, action: "create", fromStatus: null, toStatus: "open", changed: [], actorUserId: userId },
	});
	return [null, toFindingView(row, now)];
}

export type FindingSaved = { before: FindingView; after: FindingView; changed: string[]; action: string; basis: string | null };

/** Applies a change or a step of the workflow to one finding of the environment. */
export async function changeFinding(tenantId: string, id: string, change: FindingChange, userId: string, now = new Date()): Promise<[Refusal | WorkflowRefusal | null, FindingSaved | null]> {
	const m = getMessage();
	const row = await readRow(tenantId, id);
	if (!row) return [{ err: m.FINDING_NOT_FOUND, status: 404 }, null];
	const before = toFindingView(row, now);

	let data: Record<string, unknown>;
	let changed: string[];
	let toStatus: FindingStatus = before.status;
	let basis: string | null = null;
	if (change.action === "update") {
		if (!detailsEditable(before.status)) return [{ err: m.FINDING_CLOSED_LOCKED, status: 409 }, null];
		const patch: Partial<FindingDetails> = change.patch;
		if (patch.riskId !== undefined && !(await riskInTenant(tenantId, patch.riskId))) return [{ err: m.FINDING_RISK_NOT_FOUND, status: 400 }, null];
		data = {};
		changed = [];
		for (const key of DETAIL_FIELDS) {
			const value = patch[key];
			if (value === undefined) continue;
			const current = key === "dueDate" ? before.dueDate : key === "controlIds" ? before.controlIds.join("\u0000") : (before as Record<string, unknown>)[key];
			const next = key === "controlIds" ? (value as string[]).join("\u0000") : value;
			if (current === next) continue;
			data[key] = key === "dueDate" ? dueDate(value as string) : value;
			changed.push(key);
		}
		// A suggested finding must stay linked to a control.
		if ((SUGGESTED_SOURCES as readonly string[]).includes(before.source) && patch.controlIds && !patch.controlIds.length) {
			return [{ err: m.FINDING_CONTROLS_REQUIRED, status: 400 }, null];
		}
		if (!changed.length) return [null, { before, after: before, changed: [], action: "update", basis: null }];
	} else {
		const effectiveness = change.action === "verify_effectiveness" && change.basis === "history" ? await readEffectiveness(tenantId, row, now) : null;
		const [refusal, step] = applyAction(
			{ status: before.status, owner: row.owner, controlIds: row.controlIds, actionDoneAt: row.actionDoneAt, effectivenessReviewAt: row.effectivenessReviewAt },
			change,
			now,
			effectiveness
		);
		if (refusal || !step) return [refusal, null];
		data = { ...step.patch };
		changed = step.changed;
		toStatus = step.to;
		basis = step.basis;
	}

	// Only if nobody moved it since it was read.
	const { count } = await prisma.complianceFinding.updateMany({
		where: { id, databaseConfigId: tenantId, status: before.status, updatedAt: row.updatedAt },
		data: { ...data, updatedByUserId: userId },
	});
	if (count !== 1) return [{ err: m.FINDING_CHANGED_MEANWHILE, status: 409 }, null];
	await prisma.complianceFindingEvent.create({
		data: { findingId: id, databaseConfigId: tenantId, action: change.action, fromStatus: before.status, toStatus, changed, basis, actorUserId: userId },
	});
	const saved = await readRow(tenantId, id);
	return [null, { before, after: saved ? toFindingView(saved, now) : before, changed, action: change.action, basis }];
}

/** Every finding of the environment with its steps, for the evidence package. At most `limit` + 1 rows, so the caller can tell it was cut. */
export async function findingsWithEvents(tenantId: string, until: Date, limit: number, now = new Date()): Promise<FindingWithEvents[]> {
	const rows = (await prisma.complianceFinding.findMany({
		where: { databaseConfigId: tenantId, createdAt: { lt: until } },
		select: SELECT,
		orderBy: { createdAt: "asc" },
		take: limit + 1,
	})) as FindingRow[];
	if (!rows.length) return [];
	const events = (await prisma.complianceFindingEvent.findMany({
		where: { databaseConfigId: tenantId, findingId: { in: rows.map((r) => r.id) } },
		select: { ...EVENT_SELECT, findingId: true },
		orderBy: { createdAt: "asc" },
	})) as (FindingEventRow & { findingId: string })[];
	const byFinding = new Map<string, FindingEventRow[]>();
	for (const e of events) {
		const list = byFinding.get(e.findingId) ?? [];
		list.push(e);
		byFinding.set(e.findingId, list);
	}
	return rows.map((r) => ({ ...toFindingView(r, now), events: (byFinding.get(r.id) ?? []).map(toFindingEvent) }));
}

// ---------------------------------------------------------------- people

// The owner, approver and the text recorded at each step are typed by people
// and may name someone. A person export includes every finding that names
// them; erasure clears those fields and keeps the finding and its steps. A
// title that names them becomes a neutral one.

const PERSON_TEXT_FIELDS = ["title", "description", "owner", "containment", "rootCause", "actionPlan", "effectivenessReason", "acceptanceJustification", "acceptanceApprover"] as const;
type PersonTextField = (typeof PERSON_TEXT_FIELDS)[number];

export const PERSON_FINDING_FIELDS = { id: true, databaseConfigId: true, status: true, createdAt: true, updatedAt: true, ...Object.fromEntries(PERSON_TEXT_FIELDS.map((f) => [f, true])) } as Record<string, true>;

function searchable(identity: PersonIdentity): string[] {
	return Array.from(new Set([...identity.names, ...identity.emails].map((v) => v.trim()).filter((v) => v.length >= 3)));
}

type PersonRow = Record<PersonTextField, string> & { id: string };

/** The findings in these configs whose free text names the person. */
export async function complianceFindingsNamingPerson(configIds: string[], identity: PersonIdentity) {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return [];
	const candidates = (await prisma.complianceFinding.findMany({
		where: {
			databaseConfigId: { in: configIds },
			OR: identities.flatMap((value) => PERSON_TEXT_FIELDS.map((field) => ({ [field]: { contains: value, mode: "insensitive" as const } }))),
		},
		select: PERSON_FINDING_FIELDS,
	})) as unknown as PersonRow[];
	return candidates.filter((row) => PERSON_TEXT_FIELDS.some((field) => textNames(row[field], identities)));
}

/** Clears every free-text field that names the person. Returns the findings changed. */
export async function eraseComplianceFindingsNamingPerson(configIds: string[], identity: PersonIdentity): Promise<number> {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return 0;
	const rows = await complianceFindingsNamingPerson(configIds, identity);
	let changed = 0;
	for (const row of rows) {
		const data: Partial<Record<PersonTextField, string>> = {};
		for (const field of PERSON_TEXT_FIELDS) {
			if (textNames(row[field], identities)) data[field] = field === "title" ? getMessage().FINDING_TITLE_ERASED : "";
		}
		if (!Object.keys(data).length) continue;
		await prisma.complianceFinding.update({ where: { id: row.id }, data });
		changed += 1;
	}
	return changed;
}
