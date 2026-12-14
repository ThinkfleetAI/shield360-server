// SHIELD: AI intake — the stored requests.
//
// Every read and write names the database config (environment) the request
// resolved to; a request in another one is not found, and a config id in a
// request body is never used. Each step writes an event with who and when; a
// step is applied only if the request is still in the status it was read in
// (and unchanged since), so two people acting at once cannot both move it.
// The decision's effects run after the decision is stored (effects.ts) and are
// kept on the request as codes.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { applyDecisionEffects, type DecisionEffects, type EffectDeps, liveEffectDeps } from "./effects";
import type { IntakeCreate, RequesterChange } from "./input";
import { INTAKE_LIMITS, mayAnswerScreening, OPEN_STATUSES, screeningStateOf, type IntakeDetail, type IntakeStatus, type IntakeView, type ReviewAction } from "./types";
import { toIntakeEvent, toIntakeView, type IntakeEventRow, type IntakeRow } from "./view";
import { applyStep, actorRefusal, TRANSITIONS, type Actor, type StepInput, type StepRefusal } from "./workflow";

export const INTAKE_SELECT = {
	id: true,
	requesterUserId: true,
	assetType: true,
	assetKey: true,
	name: true,
	vendor: true,
	purpose: true,
	useCase: true,
	dataCategories: true,
	users: true,
	justification: true,
	requestedDays: true,
	status: true,
	infoQuestion: true,
	infoAnswer: true,
	riskRating: true,
	owner: true,
	conditions: true,
	decisionExpiresAt: true,
	rejectionReason: true,
	reviewerUserId: true,
	decidedAt: true,
	effects: true,
	riskId: true,
	// SHIELD: EU AI Act Art. 5 screening.
	prohibitedScreening: true,
	createdAt: true,
	updatedAt: true,
} as const;

export const INTAKE_EVENT_SELECT = { id: true, action: true, fromStatus: true, toStatus: true, changed: true, actorUserId: true, createdAt: true } as const;

export type Refusal = { err: string; status: 400 | 403 | 404 | 409 };

/** The environment's requests, newest first; only the caller's own when `requesterUserId` is given. */
export async function listIntake(tenantId: string, requesterUserId: string | null, now = new Date()): Promise<IntakeView[]> {
	const rows = (await prisma.aiIntakeRequest.findMany({
		where: { databaseConfigId: tenantId, ...(requesterUserId ? { requesterUserId } : {}) },
		select: INTAKE_SELECT,
		orderBy: { createdAt: "desc" },
		take: INTAKE_LIMITS.list,
	})) as IntakeRow[];
	return rows.map((r) => toIntakeView(r, now));
}

async function readRow(tenantId: string, id: string): Promise<IntakeRow | null> {
	return (await prisma.aiIntakeRequest.findFirst({ where: { id, databaseConfigId: tenantId }, select: INTAKE_SELECT })) as IntakeRow | null;
}

/** One request with its steps, oldest first; null when it is not in this environment. */
export async function getIntake(tenantId: string, id: string, now = new Date()): Promise<IntakeDetail | null> {
	const row = await readRow(tenantId, id);
	if (!row) return null;
	const events = (await prisma.aiIntakeEvent.findMany({
		where: { requestId: id, databaseConfigId: tenantId },
		select: INTAKE_EVENT_SELECT,
		orderBy: { createdAt: "asc" },
		take: 500,
	})) as IntakeEventRow[];
	return { ...toIntakeView(row, now), events: events.map(toIntakeEvent) };
}

/**
 * Submits a request on behalf of the signed-in user. One about an inventory
 * asset is refused while another request for that asset is still open, so a
 * reviewer never decides the same thing twice.
 */
export async function createIntake(tenantId: string, input: IntakeCreate, userId: string, now = new Date()): Promise<[Refusal | null, IntakeView | null]> {
	if (input.assetKey) {
		const open = await prisma.aiIntakeRequest.findFirst({
			where: { databaseConfigId: tenantId, assetKey: input.assetKey, status: { in: [...OPEN_STATUSES] } },
			select: { id: true },
		});
		if (open) return [{ err: getMessage().INTAKE_ALREADY_OPEN, status: 409 }, null];
	}
	const row = (await prisma.aiIntakeRequest.create({
		data: { databaseConfigId: tenantId, requesterUserId: userId, ...input, status: "submitted", updatedByUserId: userId },
		select: INTAKE_SELECT,
	})) as IntakeRow;
	await prisma.aiIntakeEvent.create({
		data: { requestId: row.id, databaseConfigId: tenantId, action: "submit", fromStatus: null, toStatus: "submitted", changed: [], actorUserId: userId },
	});
	return [null, toIntakeView(row, now)];
}

export type IntakeSaved = {
	before: IntakeView;
	after: IntakeView;
	action: string;
	changed: string[];
	/** Only for a decision: what it changed. */
	decision: DecisionEffects | null;
};

/** Stores a step, only if nobody moved the request since it was read, and records the event. */
async function store(tenantId: string, row: IntakeRow, action: string, toStatus: IntakeStatus, data: Record<string, unknown>, changed: string[], userId: string): Promise<boolean> {
	const { status: fromStatus, updatedAt } = row;
	const { count } = await prisma.aiIntakeRequest.updateMany({
		where: { id: row.id, databaseConfigId: tenantId, status: fromStatus, updatedAt },
		data: { ...data, updatedByUserId: userId },
	});
	if (count !== 1) return false;
	await prisma.aiIntakeEvent.create({
		data: { requestId: row.id, databaseConfigId: tenantId, action, fromStatus, toStatus, changed, actorUserId: userId },
	});
	return true;
}

/** The requester's change to their own request: its details, an answer, or withdrawing it. */
export async function changeAsRequester(tenantId: string, id: string, change: RequesterChange, actor: Actor, now = new Date()): Promise<[Refusal | StepRefusal | null, IntakeSaved | null]> {
	const m = getMessage();
	const row = await readRow(tenantId, id);
	if (!row) return [{ err: m.INTAKE_NOT_FOUND, status: 404 }, null];
	const before = toIntakeView(row, now);

	let data: Record<string, unknown>;
	let changed: string[];
	let toStatus: IntakeStatus = before.status;
	if (change.action === "update") {
		const who = actorRefusal("update", row.requesterUserId, actor);
		if (who) return [who, null];
		// SHIELD: EU AI Act Art. 5 — a held request's screening may be answered while it is in review too.
		const answeringHeld = Object.keys(change.patch).every((k) => k === "prohibitedScreening") && mayAnswerScreening(before, actor.userId);
		if (!TRANSITIONS.update.from.includes(before.status) && !answeringHeld) return [{ err: m.INTAKE_LOCKED, status: 409 }, null];
		data = {};
		changed = [];
		for (const [key, value] of Object.entries(change.patch)) {
			const current = (before as Record<string, unknown>)[key];
			const same =
				key === "prohibitedScreening"
					? JSON.stringify((value as { answers?: unknown })?.answers) === JSON.stringify((current as { answers?: unknown } | undefined)?.answers)
					: Array.isArray(value)
						? Array.isArray(current) && value.join("\u0000") === (current as string[]).join("\u0000")
						: value === current;
			if (same) continue;
			data[key] = value;
			changed.push(key);
		}
		if (!changed.length) return [null, { before, after: before, action: "update", changed: [], decision: null }];
	} else {
		const input: StepInput = change.action === "respond" ? { action: "respond", answer: change.answer } : { action: "withdraw" };
		const [refusal, step] = applyStep({ status: before.status, requesterUserId: row.requesterUserId }, input, actor, now);
		if (refusal || !step) return [refusal, null];
		data = step.patch;
		changed = step.changed.filter((f) => f !== "status");
		toStatus = step.to;
	}
	if (!(await store(tenantId, row, change.action, toStatus, data, changed, actor.userId))) return [{ err: m.INTAKE_CHANGED_MEANWHILE, status: 409 }, null];
	const saved = await readRow(tenantId, id);
	return [null, { before, after: saved ? toIntakeView(saved, now) : before, action: change.action, changed, decision: null }];
}

/**
 * A reviewer's step. Approving or rejecting stores the decision first, then
 * applies its effects and keeps what they did on the request.
 */
export async function reviewIntake(
	tenantId: string,
	id: string,
	input: StepInput & { action: ReviewAction },
	actor: Actor,
	now = new Date(),
	deps: EffectDeps = liveEffectDeps
): Promise<[Refusal | StepRefusal | null, IntakeSaved | null]> {
	const m = getMessage();
	const row = await readRow(tenantId, id);
	if (!row) return [{ err: m.INTAKE_NOT_FOUND, status: 404 }, null];
	const before = toIntakeView(row, now);
	// SHIELD: EU AI Act Art. 5 — a flagged screening blocks approval.
	const screening = screeningStateOf(before.prohibitedScreening);
	const [refusal, step] = applyStep({ status: before.status, requesterUserId: row.requesterUserId, screening }, input, actor, now);
	if (refusal || !step) return [refusal, null];
	const changed = step.changed.filter((f) => f !== "status");
	if (!(await store(tenantId, row, input.action, step.to, step.patch, changed, actor.userId))) return [{ err: m.INTAKE_CHANGED_MEANWHILE, status: 409 }, null];

	let decision: DecisionEffects | null = null;
	let saved = await readRow(tenantId, id);
	if (saved && (step.to === "approved" || step.to === "rejected")) {
		decision = await applyDecisionEffects(tenantId, toIntakeView(saved, now), actor.userId, { raiseRisk: input.raiseRisk }, now, deps);
		await prisma.aiIntakeRequest.update({
			where: { id },
			data: { effects: decision.effects, ...(decision.riskId ? { riskId: decision.riskId } : {}), ...(!row.assetKey && decision.assetKey ? { assetKey: decision.assetKey } : {}) },
		});
		saved = await readRow(tenantId, id);
	}
	return [null, { before, after: saved ? toIntakeView(saved, now) : before, action: input.action, changed, decision }];
}

/** Every request of the environment created before `until`, with its steps, for the evidence package. At most `limit` + 1, so the caller can tell it was cut. */
export async function intakeWithEvents(tenantId: string, until: Date, limit: number, now = new Date()): Promise<IntakeDetail[]> {
	const rows = (await prisma.aiIntakeRequest.findMany({
		where: { databaseConfigId: tenantId, createdAt: { lt: until } },
		select: INTAKE_SELECT,
		orderBy: { createdAt: "asc" },
		take: limit + 1,
	})) as IntakeRow[];
	if (!rows.length) return [];
	const events = (await prisma.aiIntakeEvent.findMany({
		where: { databaseConfigId: tenantId, requestId: { in: rows.map((r) => r.id) } },
		select: { ...INTAKE_EVENT_SELECT, requestId: true },
		orderBy: { createdAt: "asc" },
	})) as (IntakeEventRow & { requestId: string })[];
	const byRequest = new Map<string, IntakeEventRow[]>();
	for (const e of events) byRequest.set(e.requestId, [...(byRequest.get(e.requestId) ?? []), e]);
	return rows.map((r) => ({ ...toIntakeView(r, now), events: (byRequest.get(r.id) ?? []).map(toIntakeEvent) }));
}
