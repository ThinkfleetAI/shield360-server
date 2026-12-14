import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import {
	BEHAVIOR_BLOCKABLE,
	BEHAVIOR_LIMITS,
	behaviorKeyString,
	behaviorPhase,
	behaviorSettingsDigest,
	defaultBehaviorState,
	isBehaviorCategory,
	isBehaviorMode,
	knownBadReason,
	planBehaviorLearning,
	sameBehaviorDigest,
	signedBehavior,
	signedBehaviorMode,
	startsRelearn,
	type BehaviorCategory,
	type BehaviorDecisionInput,
	type BehaviorEntrySnapshot,
	type BehaviorEntrySource,
	type BehaviorEntryStatus,
	type BehaviorEntryView,
	type BehaviorHistoryItem,
	type BehaviorKey,
	type BehaviorNovelView,
	type BehaviorObservationRow,
	type BehaviorProfileResponse,
	type BehaviorSettingsDigest,
	type BehaviorState,
	type SignedBehavior,
} from "./behavior";
import type { BehaviorReport } from "./behavior-ingest";
import { type BehaviorQueueChange, type RaspQueueDecisionView } from "./queue";
import { cleanNote, readerNames, view as decisionView, type DecisionRow } from "./queue-store";

// SHIELD: behavior profiles — the store. Every read and write is one
// environment (the API key's for ingest and the signed config, the caller's
// current one for the admin routes, each config in turn for the scheduled
// job) and one app; nothing in a request names an environment.
//
// Storage is Postgres, not ClickHouse: what is kept is aggregated distinct
// shapes (one row per app, route, category and shape, with a count), not
// events, and it is bounded (20,000 shapes per app, 5,000 signed). The
// learning job, the admin's changes and their undo need transactions across
// the profile row, its entries and the decision queue, which Postgres gives.
// The novel_behavior events themselves go to the RASP events table in
// ClickHouse like every other attack (app/api/guard/events).
//
// Every admin change is a decision of the RASP decision queue (action
// `behavior`), written in the same serializable transaction as the change,
// so it is permission-checked by the route, audited, signed into the config
// (whose version hashes the profile) and undone by the queue's undo route.

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;
const DAY_MS = 86_400_000;
const ACTIVE_ENTRIES_READ = BEHAVIOR_LIMITS.signedShapes * 2;
const NOVEL_LIST = 500;
const HISTORY_READ = 50;

type ProfileRow = {
	id: string;
	databaseConfigId: string;
	app: string;
	mode: string;
	learningDays: number;
	relearnDays: number;
	blockCategories: string[];
	learningStartedAt: Date | null;
	learningUntil: Date | null;
	profileBuiltAt: Date | null;
	profileVersion: number;
	appVersion: string;
	relearnVersion: string;
	relearnStartedAt: Date | null;
	relearnUntil: Date | null;
	droppedShapes: number;
	lastReportAt: Date | null;
};

type EntryRow = {
	id: string;
	route: string;
	category: string;
	shape: string;
	status: string;
	source: string;
	sourceVersion: string;
	decisionId: string | null;
	removedAt: Date | null;
	removedByDecisionId: string | null;
	createdAt: Date;
};

export function stateOfRow(row: ProfileRow | null, app: string): BehaviorState {
	if (!row) return defaultBehaviorState(app);
	return {
		app: row.app,
		mode: isBehaviorMode(row.mode) ? row.mode : "off",
		learningDays: row.learningDays,
		relearnDays: row.relearnDays,
		blockCategories: BEHAVIOR_BLOCKABLE.filter((c) => (row.blockCategories || []).includes(c)),
		learningStartedAt: row.learningStartedAt,
		learningUntil: row.learningUntil,
		profileBuiltAt: row.profileBuiltAt,
		profileVersion: row.profileVersion,
		appVersion: row.appVersion,
		relearnVersion: row.relearnVersion,
		relearnStartedAt: row.relearnStartedAt,
		relearnUntil: row.relearnUntil,
		droppedShapes: row.droppedShapes,
	};
}

const profileWhere = (databaseConfigId: string, app: string) => ({ databaseConfigId_app: { databaseConfigId, app } });

async function readProfile(db: Db, databaseConfigId: string, app: string): Promise<ProfileRow | null> {
	return (await db.raspBehaviorProfile.findUnique({ where: profileWhere(databaseConfigId, app) })) as ProfileRow | null;
}

// ---- Ingest -----------------------------------------------------------------------

export type BehaviorIngestResult = { accepted: number; ignored: number; dropped: number; relearn: boolean; profileVersion: string | null };

/**
 * Adds a report's observations to the app's aggregated shapes. An app whose
 * behavior profile is off keeps nothing (data minimization: the SDK should
 * not be observing). Past 20,000 shapes per app new shapes are dropped and
 * counted; known shapes keep counting. A new app version (`app_version`, never
 * the SDK version) on an app with a profile starts its short relearn; a
 * report without one never does.
 */
export async function ingestBehaviorReport(databaseConfigId: string, report: BehaviorReport, now = new Date()): Promise<BehaviorIngestResult> {
	if (!isValidTenantId(databaseConfigId)) throw new Error("A behavior report arrived without a valid environment.");
	const row = await readProfile(prisma, databaseConfigId, report.app);
	const state = stateOfRow(row, report.app);
	if (!row || state.mode === "off") return { accepted: 0, ignored: report.observations.length, dropped: 0, relearn: false, profileVersion: null };

	// One row per key: a statement may not upsert the same row twice.
	const merged = new Map<string, BehaviorReport["observations"][number]>();
	for (const o of report.observations) {
		const k = behaviorKeyString(o);
		const prev = merged.get(k);
		if (!prev) merged.set(k, { ...o });
		else {
			prev.count = Math.min(BEHAVIOR_LIMITS.maxCount, prev.count + o.count);
			if (o.firstSeen < prev.firstSeen) prev.firstSeen = o.firstSeen;
		}
	}
	const batch = Array.from(merged.values());
	let dropped = 0;
	let kept = batch;
	if (batch.length) {
		const known = await prisma.raspBehaviorObservation.findMany({
			where: { databaseConfigId, app: report.app, shape: { in: Array.from(new Set(batch.map((o) => o.shape))) } },
			select: { route: true, category: true, shape: true },
		});
		const knownKeys = new Set(known.map((k) => behaviorKeyString(k)));
		const fresh = batch.filter((o) => !knownKeys.has(behaviorKeyString(o)));
		if (fresh.length) {
			const held = await prisma.raspBehaviorObservation.count({ where: { databaseConfigId, app: report.app } });
			const room = Math.max(0, BEHAVIOR_LIMITS.observationsPerApp - held);
			if (fresh.length > room) {
				const allowed = new Set(fresh.slice(0, room).map((o) => behaviorKeyString(o)));
				dropped = fresh.length - room;
				kept = batch.filter((o) => knownKeys.has(behaviorKeyString(o)) || allowed.has(behaviorKeyString(o)));
			}
		}
	}
	if (kept.length) {
		const values = kept.map(
			(o) =>
				Prisma.sql`(${randomUUID()}, ${databaseConfigId}, ${report.app}, ${o.route}, ${o.category}, ${o.shape}, ${o.count}, ${o.firstSeen}, ${now}, ${report.appVersion}, ${now}, ${now})`
		);
		await prisma.$executeRaw`INSERT INTO "rasp_behavior_observation" ("id", "database_config_id", "app", "route", "category", "shape", "count", "first_seen", "last_seen", "first_version", "created_at", "updated_at")
			VALUES ${Prisma.join(values)}
			ON CONFLICT ("database_config_id", "app", "route", "category", "shape") DO UPDATE SET
				"count" = LEAST("rasp_behavior_observation"."count"::bigint + EXCLUDED."count", ${BEHAVIOR_LIMITS.maxCount})::integer,
				"first_seen" = LEAST("rasp_behavior_observation"."first_seen", EXCLUDED."first_seen"),
				"last_seen" = GREATEST("rasp_behavior_observation"."last_seen", EXCLUDED."last_seen"),
				"updated_at" = EXCLUDED."updated_at"`;
	}

	const relearn = startsRelearn(state, report.appVersion);
	const reported = Math.min(BEHAVIOR_LIMITS.maxCount, state.droppedShapes + dropped + report.dropped);
	if (relearn) {
		// It starts when the report's window does (its earliest first_seen), so the
		// shapes this first report of the new version brought are relearned too
		// (a report covers 60 s; never more than 10 minutes back).
		const floor = new Date(now.getTime() - 10 * 60_000);
		const earliest = report.observations.reduce((min, o) => (o.firstSeen < min ? o.firstSeen : min), now);
		const startedAt = earliest < floor ? floor : earliest;
		// Only the first report of the new version starts it (the row still holds the old version).
		await prisma.raspBehaviorProfile.updateMany({
			where: { id: row.id, appVersion: state.appVersion },
			data: { appVersion: report.appVersion, relearnVersion: report.appVersion, relearnStartedAt: startedAt, relearnUntil: new Date(now.getTime() + state.relearnDays * DAY_MS), lastReportAt: now, droppedShapes: reported },
		});
	} else {
		await prisma.raspBehaviorProfile.update({
			where: { id: row.id },
			data: { lastReportAt: now, droppedShapes: reported, ...(report.appVersion && !state.appVersion ? { appVersion: report.appVersion } : {}) },
		});
	}
	return { accepted: kept.length, ignored: 0, dropped, relearn, profileVersion: String(state.profileVersion) };
}

// ---- The signed config ------------------------------------------------------------

/** The signed config's `behavior` field for one app, or null (off: the field is left out). */
export async function signedBehaviorFor(databaseConfigId: string, app: string, now = new Date()): Promise<SignedBehavior | null> {
	const row = await readProfile(prisma, databaseConfigId, app);
	const state = stateOfRow(row, app);
	if (!row || signedBehaviorMode(state, now) === "off") return null;
	const select = { route: true, category: true, shape: true, status: true } as const;
	const [denied, allowed] = await Promise.all([
		prisma.raspBehaviorEntry.findMany({ where: { databaseConfigId, app, removedAt: null, status: "denied" }, select, take: BEHAVIOR_LIMITS.signedShapes }),
		prisma.raspBehaviorEntry.findMany({ where: { databaseConfigId, app, removedAt: null, status: "allowed" }, select, take: BEHAVIOR_LIMITS.signedShapes }),
	]);
	return signedBehavior(state, [...denied, ...allowed], now);
}

// ---- The admin page ---------------------------------------------------------------

const snapOf = (e: Pick<EntryRow, "status" | "source" | "sourceVersion" | "removedAt">): BehaviorEntrySnapshot => ({
	status: e.status as BehaviorEntryStatus,
	source: e.source as BehaviorEntrySource,
	sourceVersion: e.sourceVersion,
	removed: !!e.removedAt,
});
const iso = (d: Date | null) => (d ? d.toISOString() : null);

function historyItem(d: RaspQueueDecisionView): BehaviorHistoryItem | null {
	const c = d.change;
	if (c.kind !== "behavior") return null;
	return {
		id: d.id,
		op: c.op,
		key: c.key ?? null,
		count: c.count ?? null,
		review: c.review ?? null,
		truncated: c.truncated ?? null,
		version: c.version ?? null,
		note: d.note,
		decidedAt: d.decidedAt,
		decidedBy: d.decidedBy,
	};
}

/** One app's profile as the admin page shows it. Never anything but masked shapes and counts. */
export async function getBehaviorProfile(databaseConfigId: string, app: string, canManage: boolean, now = new Date()): Promise<BehaviorProfileResponse> {
	const row = await readProfile(prisma, databaseConfigId, app);
	const state = stateOfRow(row, app);
	const [entries, observations, decisions] = await Promise.all([
		prisma.raspBehaviorEntry.findMany({ where: { databaseConfigId, app, removedAt: null }, orderBy: [{ category: "asc" }, { route: "asc" }, { shape: "asc" }], take: ACTIVE_ENTRIES_READ }) as Promise<EntryRow[]>,
		prisma.raspBehaviorObservation.findMany({
			where: { databaseConfigId, app },
			select: { route: true, category: true, shape: true, count: true, firstSeen: true, lastSeen: true, firstVersion: true },
			orderBy: { lastSeen: "desc" },
			take: BEHAVIOR_LIMITS.observationsPerApp,
		}),
		prisma.raspQueueDecision.findMany({ where: { databaseConfigId, app, action: "behavior", undoneAt: null }, orderBy: { createdAt: "desc" }, take: HISTORY_READ }) as Promise<DecisionRow[]>,
	]);
	const seen = new Map(observations.map((o) => [behaviorKeyString(o), o]));
	const entryKeys = new Set(entries.map((e) => behaviorKeyString(e)));
	const entryViews: BehaviorEntryView[] = entries
		.filter((e) => isBehaviorCategory(e.category))
		.map((e) => {
			const o = seen.get(behaviorKeyString(e));
			const category = e.category as BehaviorCategory;
			return {
				id: e.id,
				route: e.route,
				category,
				shape: e.shape,
				status: e.status as BehaviorEntryStatus,
				source: e.source as BehaviorEntrySource,
				sourceVersion: e.sourceVersion,
				count: o?.count ?? 0,
				firstSeen: iso(o?.firstSeen ?? null),
				lastSeen: iso(o?.lastSeen ?? null),
				createdAt: e.createdAt.toISOString(),
				knownBad: knownBadReason(category, e.shape),
			};
		});
	const novelAll = observations.filter((o) => isBehaviorCategory(o.category) && !entryKeys.has(behaviorKeyString(o)));
	const novel: BehaviorNovelView[] = novelAll.slice(0, NOVEL_LIST).map((o) => ({
		route: o.route,
		category: o.category as BehaviorCategory,
		shape: o.shape,
		count: o.count,
		firstSeen: o.firstSeen.toISOString(),
		lastSeen: o.lastSeen.toISOString(),
		firstVersion: o.firstVersion,
		knownBad: knownBadReason(o.category as BehaviorCategory, o.shape),
	}));
	const names = await readerNames(decisions.map((d) => d.decidedByUserId || ""));
	const history = decisions.map((d) => historyItem(decisionView(d, names))).filter((h): h is BehaviorHistoryItem => !!h);
	return {
		app,
		saved: !!row,
		state: {
			mode: state.mode,
			learningDays: state.learningDays,
			relearnDays: state.relearnDays,
			blockCategories: state.blockCategories,
			learningStartedAt: iso(state.learningStartedAt),
			learningUntil: iso(state.learningUntil),
			profileBuiltAt: iso(state.profileBuiltAt),
			profileVersion: state.profileVersion,
			appVersion: state.appVersion,
			relearnVersion: state.relearnVersion,
			relearnUntil: iso(state.relearnUntil),
			droppedShapes: state.droppedShapes,
			lastReportAt: iso(row?.lastReportAt ?? null),
		},
		phase: behaviorPhase(state, now),
		signedMode: signedBehaviorMode(state, now),
		entries: entryViews,
		novel,
		signedShapes: entryViews.filter((e) => e.status !== "review").length,
		novelTruncated: novelAll.length > NOVEL_LIST,
		history,
		canManage,
	};
}

// ---- Admin decisions --------------------------------------------------------------

export type BehaviorRefusal = "already_learning" | "exists" | "profile_full" | "not_found" | "conflict";
export type BehaviorDecideResult = { ok: true; decision: RaspQueueDecisionView; change: BehaviorQueueChange } | { ok: false; reason: BehaviorRefusal };

const settingsData = (d: BehaviorSettingsDigest) => ({
	mode: d.mode,
	learningDays: d.learningDays,
	relearnDays: d.relearnDays,
	blockCategories: d.blockCategories,
	learningStartedAt: d.learningStartedAt ? new Date(d.learningStartedAt) : null,
	learningUntil: d.learningUntil ? new Date(d.learningUntil) : null,
	profileBuiltAt: d.profileBuiltAt ? new Date(d.profileBuiltAt) : null,
});

/** Starts learning from now (the window is the app's), keeping a mode that is on, else monitor. */
function learningDigest(state: BehaviorState, now: Date, settings?: { mode: BehaviorState["mode"]; learningDays: number; relearnDays: number; blockCategories: BehaviorState["blockCategories"] } | null): BehaviorSettingsDigest {
	const s = settings ?? state;
	const days = s.learningDays;
	return {
		mode: s.mode === "off" ? (state.mode === "off" ? "monitor" : state.mode) : s.mode,
		learningDays: days,
		relearnDays: s.relearnDays,
		blockCategories: [...s.blockCategories],
		learningStartedAt: now.toISOString(),
		learningUntil: new Date(now.getTime() + days * DAY_MS).toISOString(),
		profileBuiltAt: null,
	};
}

async function signedCount(tx: Tx, databaseConfigId: string, app: string): Promise<number> {
	return tx.raspBehaviorEntry.count({ where: { databaseConfigId, app, removedAt: null, status: { in: ["allowed", "denied"] } } });
}

async function createDecision(tx: Tx, databaseConfigId: string, app: string, key: BehaviorKey | null, change: BehaviorQueueChange, note: string, userId: string | null): Promise<DecisionRow> {
	return (await tx.raspQueueDecision.create({
		data: {
			databaseConfigId,
			app,
			attack: "novel_behavior",
			rule: key ? `behavior.${key.category}` : "behavior.profile",
			route: key ? key.route : "",
			action: "behavior",
			change: change as unknown as Prisma.InputJsonValue,
			note: cleanNote(note),
			snoozeUntil: null,
			decidedByUserId: userId,
		},
	})) as DecisionRow;
}

/** Update operations (`{ increment: n }`) are only valid on update; a new row starts from the plain value. */
export function createDataOf(data: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(data)) {
		const inc = v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) && "increment" in v ? (v as { increment: unknown }).increment : undefined;
		out[k] = typeof inc === "number" ? inc : v;
	}
	return out;
}

async function upsertProfile(tx: Tx, databaseConfigId: string, app: string, data: Record<string, unknown>, userId: string | null) {
	await tx.raspBehaviorProfile.upsert({
		where: profileWhere(databaseConfigId, app),
		// SHIELD: behavior profiles — an app's first start creates its row; `increment` there was refused by Prisma (every first start failed).
		create: { databaseConfigId, app, ...createDataOf(data), updatedByUserId: userId } as Prisma.RaspBehaviorProfileUncheckedCreateInput,
		update: { ...data, updatedByUserId: userId },
	});
}

/** Records an admin's behavior decision and makes its change, in one serializable transaction. */
export async function decideBehavior(databaseConfigId: string, input: BehaviorDecisionInput, userId: string | null, now = new Date()): Promise<BehaviorDecideResult> {
	return prisma.$transaction(
		async (tx) => {
			const app = input.app;
			const row = await readProfile(tx, databaseConfigId, app);
			const state = stateOfRow(row, app);
			const bump = { profileVersion: { increment: 1 } };
			let change: BehaviorQueueChange;
			let decision: DecisionRow;

			if (input.op === "start" || input.op === "settings" || input.op === "reset") {
				const before = behaviorSettingsDigest(state);
				let after: BehaviorSettingsDigest;
				if (input.op === "start") {
					if (state.mode !== "off" && !state.profileBuiltAt) return { ok: false as const, reason: "already_learning" as const };
					after = learningDigest(state, now, input.settings);
				} else if (input.op === "reset") {
					after = learningDigest(state, now);
				} else {
					const s = input.settings;
					after = { ...before, mode: s.mode, learningDays: s.learningDays, relearnDays: s.relearnDays, blockCategories: [...s.blockCategories] };
					// Turning on an app that never learned starts learning; a changed window moves the end of the one under way.
					if (s.mode !== "off" && !state.profileBuiltAt && !state.learningStartedAt) after = learningDigest(state, now, s);
					else if (!state.profileBuiltAt && state.learningStartedAt) after.learningUntil = new Date(state.learningStartedAt.getTime() + s.learningDays * DAY_MS).toISOString();
				}
				change = { kind: "behavior", op: input.op, settingsBefore: before, settingsAfter: after };
				decision = await createDecision(tx, databaseConfigId, app, null, change, input.note, userId);
				if (input.op === "reset") {
					// Learned entries and items to review go (kept, so undo can bring them back); what an admin decided stays.
					const removed = await tx.raspBehaviorEntry.updateMany({
						where: { databaseConfigId, app, removedAt: null, source: { in: ["learned", "relearned", "known_bad"] } },
						data: { removedAt: now, removedByDecisionId: decision.id },
					});
					await tx.raspBehaviorObservation.deleteMany({ where: { databaseConfigId, app } });
					change = { ...change, count: removed.count };
					decision = (await tx.raspQueueDecision.update({ where: { id: decision.id }, data: { change: change as unknown as Prisma.InputJsonValue } })) as DecisionRow;
				}
				const relearnReset = input.op === "settings" ? {} : { relearnStartedAt: null, relearnUntil: null };
				await upsertProfile(tx, databaseConfigId, app, { ...settingsData(after), ...relearnReset, ...bump }, userId);
			} else if (input.op === "remove") {
				const entry = (await tx.raspBehaviorEntry.findFirst({ where: { id: input.entryId, databaseConfigId, app, removedAt: null } })) as EntryRow | null;
				if (!entry || !isBehaviorCategory(entry.category)) return { ok: false as const, reason: "not_found" as const };
				const key = { route: entry.route, category: entry.category, shape: entry.shape };
				change = { kind: "behavior", op: "remove", entryId: entry.id, key, before: snapOf(entry), after: { ...snapOf(entry), removed: true } };
				decision = await createDecision(tx, databaseConfigId, app, key, change, input.note, userId);
				await tx.raspBehaviorEntry.update({ where: { id: entry.id }, data: { removedAt: now, removedByDecisionId: decision.id } });
				await upsertProfile(tx, databaseConfigId, app, bump, userId);
			} else {
				const key = input.key;
				const status: BehaviorEntryStatus = input.op === "deny" || (input.op === "manual" && input.list === "deny") ? "denied" : "allowed";
				const source: BehaviorEntrySource = input.op === "manual" ? "manual" : input.op === "deny" ? "denied" : "approved";
				const existing = (await tx.raspBehaviorEntry.findUnique({
					where: { databaseConfigId_app_route_category_shape: { databaseConfigId, app, route: key.route, category: key.category, shape: key.shape } },
				})) as EntryRow | null;
				if (existing && !existing.removedAt && existing.status === status) return { ok: false as const, reason: "exists" as const };
				const counted = !!existing && !existing.removedAt && existing.status !== "review";
				if (!counted && (await signedCount(tx, databaseConfigId, app)) >= BEHAVIOR_LIMITS.signedShapes) return { ok: false as const, reason: "profile_full" as const };
				const after: BehaviorEntrySnapshot = { status, source, sourceVersion: "", removed: false };
				change = { kind: "behavior", op: input.op, key, before: existing ? snapOf(existing) : null, after };
				decision = await createDecision(tx, databaseConfigId, app, key, change, input.note, userId);
				const data = { status, source, sourceVersion: "", decisionId: decision.id, removedAt: null, removedByDecisionId: null };
				const entry = existing
					? await tx.raspBehaviorEntry.update({ where: { id: existing.id }, data })
					: await tx.raspBehaviorEntry.create({ data: { databaseConfigId, app, ...key, ...data, createdByUserId: userId } });
				change = { ...change, entryId: entry.id };
				decision = (await tx.raspQueueDecision.update({ where: { id: decision.id }, data: { change: change as unknown as Prisma.InputJsonValue } })) as DecisionRow;
				await upsertProfile(tx, databaseConfigId, app, bump, userId);
			}
			const names = await readerNames(userId ? [userId] : []);
			return { ok: true as const, decision: decisionView(decision, names), change };
		},
		{ isolationLevel: "Serializable" }
	);
}

/**
 * Undoes a behavior decision inside the queue's undo transaction. Checks
 * first, then writes: false (a conflict, nothing written) when a later
 * change touched what the decision changed.
 */
export async function undoBehaviorChange(tx: Tx, databaseConfigId: string, app: string, decisionId: string, change: BehaviorQueueChange, userId: string | null, now = new Date()): Promise<boolean> {
	const bump = { profileVersion: { increment: 1 }, updatedByUserId: userId };
	const profile = await readProfile(tx, databaseConfigId, app);
	const state = stateOfRow(profile, app);

	if (change.op === "start" || change.op === "settings" || change.op === "reset") {
		if (!change.settingsBefore || !change.settingsAfter || !profile) return false;
		if (!sameBehaviorDigest(behaviorSettingsDigest(state), change.settingsAfter)) return false;
		if (change.op === "reset") {
			await tx.raspBehaviorEntry.updateMany({ where: { databaseConfigId, app, removedByDecisionId: decisionId, removedAt: { not: null } }, data: { removedAt: null, removedByDecisionId: null } });
		}
		await tx.raspBehaviorProfile.update({ where: { id: profile.id }, data: { ...settingsData(change.settingsBefore), ...bump } });
		return true;
	}
	if (change.op === "learn" || change.op === "relearn") {
		await tx.raspBehaviorEntry.updateMany({
			where: { databaseConfigId, app, decisionId, removedAt: null, source: { in: ["learned", "relearned", "known_bad"] } },
			data: { removedAt: now, removedByDecisionId: decisionId },
		});
		if (profile) await tx.raspBehaviorProfile.update({ where: { id: profile.id }, data: bump });
		return true;
	}
	if (!change.entryId) return false;
	const entry = (await tx.raspBehaviorEntry.findFirst({ where: { id: change.entryId, databaseConfigId, app } })) as EntryRow | null;
	if (!entry) return false;
	if (change.op === "remove") {
		if (!entry.removedAt || entry.removedByDecisionId !== decisionId) return false;
		await tx.raspBehaviorEntry.update({ where: { id: entry.id }, data: { removedAt: null, removedByDecisionId: null } });
	} else {
		// approve, deny, manual: only while the entry is still what the decision made it.
		if (entry.decisionId !== decisionId || entry.removedAt || !change.after || entry.status !== change.after.status || entry.source !== change.after.source) return false;
		const prior = change.before;
		if (!prior) await tx.raspBehaviorEntry.delete({ where: { id: entry.id } });
		else
			await tx.raspBehaviorEntry.update({
				where: { id: entry.id },
				data: { status: prior.status, source: prior.source, sourceVersion: prior.sourceVersion, decisionId: null, removedAt: prior.removed ? now : null, removedByDecisionId: null },
			});
	}
	if (profile) await tx.raspBehaviorProfile.update({ where: { id: profile.id }, data: bump });
	return true;
}

// ---- The scheduled learning job ---------------------------------------------------

export type BehaviorLearningResult = { app: string; plan: "none" | "extend" | "learn" | "relearn"; added: number; review: number; truncated: number };

/** Learns for every app of one environment whose window or relearn has ended. Also forgets shapes not seen for 90 days. */
export async function runBehaviorLearning(databaseConfigId: string, now = new Date()): Promise<BehaviorLearningResult[]> {
	if (!isValidTenantId(databaseConfigId)) throw new Error("A behavior learning run was asked for without a valid environment.");
	const due = (await prisma.raspBehaviorProfile.findMany({
		where: { databaseConfigId, mode: { not: "off" }, OR: [{ profileBuiltAt: null, learningUntil: { lte: now } }, { profileBuiltAt: { not: null }, relearnUntil: { lte: now } }] },
	})) as ProfileRow[];
	const results: BehaviorLearningResult[] = [];
	for (const row of due) {
		const state = stateOfRow(row, row.app);
		const [observations, entries] = await Promise.all([
			prisma.raspBehaviorObservation.findMany({
				where: { databaseConfigId, app: row.app },
				select: { route: true, category: true, shape: true, count: true, firstSeen: true, lastSeen: true, firstVersion: true },
				take: BEHAVIOR_LIMITS.observationsPerApp,
			}),
			prisma.raspBehaviorEntry.findMany({ where: { databaseConfigId, app: row.app }, select: { id: true, route: true, category: true, shape: true, status: true, removedAt: true } }),
		]);
		const active = entries.filter((e) => !e.removedAt);
		const removed = new Map(entries.filter((e) => e.removedAt).map((e) => [behaviorKeyString(e), e.id]));
		const obs = observations.filter((o) => isBehaviorCategory(o.category)) as BehaviorObservationRow[];
		const plan = planBehaviorLearning(state, obs, new Set(active.map((e) => behaviorKeyString(e))), active.filter((e) => e.status !== "review").length, now);
		if (plan.kind === "none") continue;
		if (plan.kind === "extend") {
			await prisma.raspBehaviorProfile.update({ where: { id: row.id }, data: { learningUntil: plan.learningUntil } });
			results.push({ app: row.app, plan: "extend", added: 0, review: 0, truncated: 0 });
			continue;
		}
		const review = plan.entries.filter((e) => e.status === "review").length;
		const added = plan.entries.length - review;
		await prisma.$transaction(async (tx) => {
			const change: BehaviorQueueChange = { kind: "behavior", op: plan.kind, count: added, review, truncated: plan.truncated, ...(plan.kind === "relearn" ? { version: plan.version } : {}) };
			const decision = await createDecision(tx, databaseConfigId, row.app, null, change, "", null);
			const fresh = plan.entries.filter((e) => !removed.has(behaviorKeyString(e)));
			if (fresh.length) {
				await tx.raspBehaviorEntry.createMany({
					data: fresh.map((e) => ({ databaseConfigId, app: row.app, route: e.route, category: e.category, shape: e.shape, status: e.status, source: e.source, sourceVersion: e.sourceVersion, decisionId: decision.id })),
					skipDuplicates: true,
				});
			}
			for (const e of plan.entries) {
				const id = removed.get(behaviorKeyString(e));
				if (id) await tx.raspBehaviorEntry.update({ where: { id }, data: { status: e.status, source: e.source, sourceVersion: e.sourceVersion, decisionId: decision.id, removedAt: null, removedByDecisionId: null } });
			}
			await tx.raspBehaviorProfile.update({
				where: { id: row.id },
				data: plan.kind === "learn" ? { profileBuiltAt: now, profileVersion: { increment: 1 } } : { relearnUntil: null, profileVersion: { increment: 1 } },
			});
		});
		results.push({ app: row.app, plan: plan.kind, added, review, truncated: plan.truncated });
	}
	await prisma.raspBehaviorObservation.deleteMany({ where: { databaseConfigId, lastSeen: { lt: new Date(now.getTime() - BEHAVIOR_LIMITS.observationTtlDays * DAY_MS) } } });
	return results;
}

const LEASE_TTL_MS = 15 * 60_000;

/** The scheduled job: every environment with an app due, one at a time, under a lease (one worker at a time). */
export async function runBehaviorLearningForAll(now = new Date()) {
	const { withLease } = await import("@/lib/scheduler/lease");
	const leased = await withLease("rasp-behavior-learning", LEASE_TTL_MS, async () => {
		const rows = await prisma.raspBehaviorProfile.findMany({ where: { mode: { not: "off" } }, select: { databaseConfigId: true }, distinct: ["databaseConfigId"] });
		const { moduleJobGate } = await import("@/lib/modules/jobs");
		const gate = moduleJobGate("security");
		let environments = 0;
		let learned = 0;
		let relearned = 0;
		let failed = 0;
		for (const { databaseConfigId } of rows) {
			if (!isValidTenantId(databaseConfigId)) continue;
			const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { project: { select: { organisationId: true } } } });
			if (!config || !(await gate.allows(config.project?.organisationId))) continue;
			environments++;
			try {
				const results = await runBehaviorLearning(databaseConfigId, now);
				learned += results.filter((r) => r.plan === "learn").length;
				relearned += results.filter((r) => r.plan === "relearn").length;
			} catch (err) {
				failed++;
				consoleLog(`RASP behavior learning failed for ${databaseConfigId}: ${err instanceof Error ? err.name : "error"}`);
			}
		}
		return { environments, learned, relearned, failed, skippedOrganisations: gate.skipped() };
	});
	return leased.ran ? leased.result : { skipped: "running" };
}

// ---- Alerts -----------------------------------------------------------------------

/**
 * Novel behavior from an app that is learning or relearning raises no alert
 * (a new version's new behavior is expected); the events are still stored.
 * Never throws: on a failed read every row is kept.
 */
export async function behaviorRowsToAlert<T extends Record<string, string | number>>(databaseConfigId: string, rows: T[], now = new Date()): Promise<T[]> {
	const apps = Array.from(new Set(rows.filter((r) => r.attack === "novel_behavior").map((r) => String(r.app))));
	if (!apps.length) return rows;
	try {
		const profiles = (await prisma.raspBehaviorProfile.findMany({ where: { databaseConfigId, app: { in: apps } } })) as ProfileRow[];
		const quiet = new Set(profiles.filter((p) => behaviorPhase(stateOfRow(p, p.app), now).phase !== "enforcing").map((p) => p.app));
		return rows.filter((r) => r.attack !== "novel_behavior" || !quiet.has(String(r.app)));
	} catch {
		return rows;
	}
}
