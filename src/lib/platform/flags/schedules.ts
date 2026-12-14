import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { checkChange } from "@/lib/platform/change-control/settings";
import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";
import { applyAutomaticFlagChange, describeAction, parseFlagAction, type AutomaticDeps } from "./automatic";
import { FlagError } from "./errors";
import { audit, fieldsOf, findRow } from "./store";
import { SCHEDULE_LIMITS, type ScheduleStep, type ScheduleView } from "./types";

// SHIELD: feature flags — scheduled rollouts. A schedule is a flag's list of
// steps (10% at 09:00, 50% at noon, 100% tomorrow), each applied by the flags
// job when its time comes, through change control as the schedule's author
// (automatic.ts): a freeze holds the step (and the ones after it) until it
// lifts; with approval required the step becomes a pending change. Steps run
// in order; a step that fails ends the schedule so later ones never run
// against a flag nobody expected.
//
// Making a schedule is itself a change: it is checked against a freeze and
// the comment rule, and needs flags.manage. Cancelling stops the steps not
// yet run.

type Row = {
	id: string;
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	flagId: string;
	name: string;
	steps: unknown;
	status: string;
	nextRunAt: Date | null;
	createdByUserId: string;
	createdAt: Date;
	flag?: { key: string } | null;
};

export type ScheduleScope = { organisationId: string; projectId: string; databaseConfigId: string; userId: string };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const LOCK_MS = 5 * 60_000;
/** A step this late is still applied; a schedule made now may start a minute in the past (clock skew). */
const SKEW_MS = 60_000;

function bad(message: string, path: string): never {
	throw new FlagError(message, 400, { code: "schedule_invalid", path });
}

const stepsOf = (row: Pick<Row, "steps">): ScheduleStep[] => (Array.isArray(row.steps) ? (row.steps as ScheduleStep[]) : []);
const nextDue = (steps: ScheduleStep[]) => steps.find((s) => s.status === "scheduled")?.at ?? null;

/** Steps from a request body, checked against the flag's variations, in time order, all in the future. */
export function parseSteps(raw: unknown, variations: string[], now = new Date()): ScheduleStep[] {
	const m = getMessage();
	if (!Array.isArray(raw) || !raw.length || raw.length > SCHEDULE_LIMITS.steps) bad(m.FLAG_SCHEDULE_STEPS_COUNT, "steps");
	const horizon = now.getTime() + SCHEDULE_LIMITS.horizonDays * 86_400_000;
	let last = -Infinity;
	return raw.map((s, i) => {
		if (!isRecord(s) || typeof s.at !== "string" || s.at.length > 40) bad(m.FLAG_SCHEDULE_STEP_TIME, `steps.${i}.at`);
		const at = Date.parse(s.at as string);
		if (!Number.isFinite(at) || at < now.getTime() - SKEW_MS || at > horizon) bad(m.FLAG_SCHEDULE_STEP_TIME, `steps.${i}.at`);
		if (at <= last) bad(m.FLAG_SCHEDULE_STEP_ORDER, `steps.${i}.at`);
		last = at;
		const action = parseFlagAction(s.action, variations);
		if (!action) bad(m.FLAG_AUTOMATIC_ACTION_INVALID, `steps.${i}.action`);
		return { at: new Date(at).toISOString(), action, status: "scheduled" as const };
	});
}

async function emails(ids: string[]): Promise<Map<string, string>> {
	const unique = Array.from(new Set(ids.filter(Boolean)));
	if (!unique.length) return new Map();
	const users = await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, email: true } });
	return new Map(users.map((u) => [u.id, u.email]));
}

function toView(row: Row, who: Map<string, string>): ScheduleView {
	return {
		id: row.id,
		flagId: row.flagId,
		flagKey: row.flag?.key ?? "",
		name: row.name,
		status: row.status === "completed" || row.status === "cancelled" ? row.status : "active",
		steps: stepsOf(row),
		nextRunAt: row.nextRunAt ? row.nextRunAt.toISOString() : null,
		createdBy: who.get(row.createdByUserId) ?? null,
		createdAt: row.createdAt.toISOString(),
	};
}

export async function listSchedules(databaseConfigId: string, flagId?: string): Promise<ScheduleView[]> {
	if (flagId !== undefined && !ID.test(flagId)) throw new FlagError(getMessage().FLAG_NOT_FOUND, 404);
	const rows = (await prisma.featureFlagSchedule.findMany({
		where: { databaseConfigId, ...(flagId ? { flagId } : {}) },
		orderBy: { createdAt: "desc" },
		take: 200,
		include: { flag: { select: { key: true } } },
	})) as Row[];
	const who = await emails(rows.map((r) => r.createdByUserId));
	return rows.map((r) => toView(r, who));
}

export async function createSchedule(scope: ScheduleScope, body: unknown, now = new Date()): Promise<ScheduleView | Response> {
	const m = getMessage();
	if (!isRecord(body)) throw new FlagError(m.MALFORMED_INPUTS, 400);
	const allowed = new Set(["flagId", "name", "steps", CHANGE_COMMENT_FIELD]);
	const unknown = Object.keys(body).find((k) => !allowed.has(k));
	if (unknown) throw new FlagError(m.FLAG_ERRORS.unknown_field, 400, { code: "unknown_field", path: unknown });
	const row = await findRow(scope.databaseConfigId, String(body.flagId ?? ""));
	if (row.archived) throw new FlagError(m.FLAG_ARCHIVED_READ_ONLY, 409);
	const name = body.name === undefined || body.name === null ? "" : body.name;
	if (typeof name !== "string" || name.trim().length > 120) bad(m.FLAG_ERRORS.too_long, "name");
	const steps = parseSteps(body.steps, fieldsOf(row).variations.map((v) => v.key), now);
	const active = await prisma.featureFlagSchedule.count({ where: { flagId: row.id, status: "active" } });
	if (active >= SCHEDULE_LIMITS.perFlag) throw new FlagError(m.FLAG_SCHEDULE_TOO_MANY, 400);
	const [stopped] = await checkChange(scope.organisationId, scope.userId, body[CHANGE_COMMENT_FIELD]);
	if (stopped) return stopped;
	const created = (await prisma.featureFlagSchedule.create({
		data: {
			organisationId: scope.organisationId,
			projectId: scope.projectId,
			databaseConfigId: scope.databaseConfigId,
			flagId: row.id,
			name: (name as string).trim(),
			steps: steps as unknown as Prisma.InputJsonValue,
			status: "active",
			nextRunAt: new Date(steps[0].at),
			createdByUserId: scope.userId,
		},
		include: { flag: { select: { key: true } } },
	})) as Row;
	await audit("feature-flag.schedule.create", scope, row.id, { key: row.key, schedule: created.id, steps: steps.length });
	return toView(created, await emails([scope.userId]));
}

export async function cancelSchedule(scope: ScheduleScope, id: string): Promise<ScheduleView> {
	const m = getMessage();
	if (!ID.test(id)) throw new FlagError(m.FLAG_SCHEDULE_NOT_FOUND, 404);
	const row = (await prisma.featureFlagSchedule.findFirst({ where: { id, databaseConfigId: scope.databaseConfigId }, include: { flag: { select: { key: true } } } })) as Row | null;
	if (!row) throw new FlagError(m.FLAG_SCHEDULE_NOT_FOUND, 404);
	if (row.status !== "active") throw new FlagError(m.FLAG_SCHEDULE_NOT_ACTIVE, 409);
	const steps = stepsOf(row).map((s) => (s.status === "scheduled" ? { ...s, status: "cancelled" as const } : s));
	const { count } = await prisma.featureFlagSchedule.updateMany({
		where: { id: row.id, databaseConfigId: scope.databaseConfigId, status: "active" },
		data: { status: "cancelled", steps: steps as unknown as Prisma.InputJsonValue, nextRunAt: null, cancelledByUserId: scope.userId },
	});
	if (count !== 1) throw new FlagError(m.FLAG_SCHEDULE_NOT_ACTIVE, 409);
	await audit("feature-flag.schedule.cancel", scope, row.flagId, { key: row.flag?.key ?? "", schedule: row.id });
	return toView({ ...row, status: "cancelled", steps, nextRunAt: null }, await emails([row.createdByUserId]));
}

export type ScheduleRunResult = { considered: number; applied: number; pending: number; held: number; failed: number };

/**
 * The flags job: every active schedule with a step due, claimed first (so two
 * workers never run one at once), its due steps applied in order.
 */
export async function runDueSchedules(now = new Date(), deps: AutomaticDeps = {}): Promise<ScheduleRunResult> {
	const m = getMessage();
	const result: ScheduleRunResult = { considered: 0, applied: 0, pending: 0, held: 0, failed: 0 };
	const due = (await prisma.featureFlagSchedule.findMany({
		where: { status: "active", nextRunAt: { lte: now }, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
		orderBy: { nextRunAt: "asc" },
		take: 200,
	})) as Row[];
	for (const candidate of due) {
		const { count } = await prisma.featureFlagSchedule.updateMany({
			where: { id: candidate.id, status: "active", OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
			data: { lockedUntil: new Date(now.getTime() + LOCK_MS) },
		});
		if (count !== 1) continue;
		result.considered += 1;
		const steps = stepsOf(candidate).map((s) => ({ ...s }));
		let ended = false;
		for (const step of steps) {
			if (step.status !== "scheduled") continue;
			if (Date.parse(step.at) > now.getTime()) break;
			const outcome = await applyAutomaticFlagChange(
				{
					organisationId: candidate.organisationId,
					projectId: candidate.projectId,
					databaseConfigId: candidate.databaseConfigId,
					flagId: candidate.flagId,
					authorUserId: candidate.createdByUserId,
					action: step.action,
					source: "schedule",
					sourceId: candidate.id,
					reason: m.FLAG_SCHEDULE_STEP_REASON(candidate.name || candidate.id, describeAction(step.action)),
					dedupeKey: `flag-schedule:${candidate.id}:${step.at}`,
				},
				{ ...deps, now }
			);
			if (outcome.outcome === "frozen") {
				// Held, with the steps after it, until the freeze lifts.
				step.note = outcome.note;
				result.held += 1;
				break;
			}
			step.appliedAt = now.toISOString();
			step.status = outcome.outcome === "applied" ? "applied" : outcome.outcome === "pending" ? "pending" : outcome.outcome === "unchanged" ? "unchanged" : "failed";
			if (outcome.version) step.version = outcome.version;
			if (outcome.pendingChangeId) step.pendingChangeId = outcome.pendingChangeId;
			if (outcome.note) step.note = outcome.note;
			if (outcome.outcome === "applied" || outcome.outcome === "unchanged") result.applied += 1;
			else if (outcome.outcome === "pending") result.pending += 1;
			else {
				result.failed += 1;
				ended = true;
				for (const later of steps) if (later.status === "scheduled") later.status = "cancelled";
				break;
			}
		}
		const next = nextDue(steps);
		await prisma.featureFlagSchedule.update({
			where: { id: candidate.id },
			data: {
				steps: steps as unknown as Prisma.InputJsonValue,
				status: ended ? "cancelled" : next ? "active" : "completed",
				nextRunAt: next ? new Date(next) : null,
				lockedUntil: null,
			},
		});
	}
	return result;
}
