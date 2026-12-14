import prisma from "@/lib/prisma";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { ASSET_TYPES, type AssetType, type InventoryAsset } from "../types";
import {
	CHANGE_KINDS,
	clampSettings,
	diffSnapshots,
	isFingerprint,
	isLifecycleState,
	readAttributes,
	readSnapshotEntries,
	toView,
	viewState,
	type ChangeKind,
	type ChangeView,
	type HistoryEntry,
	type LifecycleRecord,
	type LifecycleSettings,
	type LifecycleState,
	type LifecycleView,
	type SnapshotEntry,
} from "./model";

// Inventory lifecycle — reading and writing the observations, the settings and
// the daily history. Every read and write is limited to one database config
// (or, for the settings, one organisation); callers pass the caller's own.

const DAY_MS = 86_400_000;
const isAssetType = (value: unknown): value is AssetType => typeof value === "string" && (ASSET_TYPES as readonly string[]).includes(value);

export const dayKey = (date: Date) => date.toISOString().slice(0, 10);
export const startOfUtcDay = (date: Date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

/** Midnight UTC of a yyyy-mm-dd day, or null when it is not a real day. */
export function parseDay(value: unknown): Date | null {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
	const date = new Date(`${value}T00:00:00.000Z`);
	return Number.isFinite(date.getTime()) && dayKey(date) === value ? date : null;
}

function requireTenant(databaseConfigId: string) {
	if (!isValidTenantId(databaseConfigId)) throw new Error("invalid database config id");
}

// ---------------------------------------------------------------- settings

export async function organisationOfConfig(databaseConfigId: string): Promise<string | null> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { project: { select: { organisationId: true } } } });
	return config?.project?.organisationId ?? null;
}

export async function getLifecycleSettings(organisationId: string | null): Promise<LifecycleSettings> {
	if (!organisationId) return clampSettings(null);
	const row = await prisma.aiInventoryLifecycleSettings.findUnique({ where: { organisationId }, select: { vanishGraceDays: true, historyRetentionDays: true } });
	return clampSettings(row);
}

export async function saveLifecycleSettings(organisationId: string, patch: Partial<LifecycleSettings>, userId: string | null): Promise<{ before: LifecycleSettings; after: LifecycleSettings }> {
	const before = await getLifecycleSettings(organisationId);
	const after = clampSettings({ ...before, ...patch });
	await prisma.aiInventoryLifecycleSettings.upsert({
		where: { organisationId },
		create: { organisationId, ...after, updatedByUserId: userId },
		update: { ...after, updatedByUserId: userId },
	});
	return { before, after };
}

// ---------------------------------------------------------------- observations

type ObservationRow = {
	assetKey: string;
	assetType: string;
	state: string;
	baselineFingerprint: string;
	baselineAttributes: unknown;
	currentFingerprint: string;
	currentAttributes: unknown;
	sources: string[];
	devices: string[];
	firstObservedAt: Date;
	lastObservedAt: Date;
	changedAt: Date | null;
	vanishedAt: Date | null;
	acceptedAt: Date | null;
	acceptedByUserId: string | null;
	retiredAt: Date | null;
	retiredByUserId: string | null;
};

const OBSERVATION_SELECT = {
	assetKey: true,
	assetType: true,
	state: true,
	baselineFingerprint: true,
	baselineAttributes: true,
	currentFingerprint: true,
	currentAttributes: true,
	sources: true,
	devices: true,
	firstObservedAt: true,
	lastObservedAt: true,
	changedAt: true,
	vanishedAt: true,
	acceptedAt: true,
	acceptedByUserId: true,
	retiredAt: true,
	retiredByUserId: true,
} as const;

/** A stored row as a lifecycle record; null for a row this version cannot read. */
export function toRecord(row: ObservationRow): LifecycleRecord | null {
	if (!isAssetType(row.assetType) || !isLifecycleState(row.state)) return null;
	return {
		assetKey: row.assetKey,
		assetType: row.assetType,
		state: row.state,
		baselineFingerprint: row.baselineFingerprint,
		baselineAttributes: readAttributes(row.assetType, row.baselineAttributes),
		currentFingerprint: row.currentFingerprint,
		currentAttributes: readAttributes(row.assetType, row.currentAttributes),
		sources: Array.isArray(row.sources) ? row.sources : [],
		devices: Array.isArray(row.devices) ? row.devices : [],
		firstObservedAt: row.firstObservedAt,
		lastObservedAt: row.lastObservedAt,
		changedAt: row.changedAt ?? null,
		vanishedAt: row.vanishedAt ?? null,
		acceptedAt: row.acceptedAt ?? null,
		acceptedByUserId: row.acceptedByUserId ?? null,
		retiredAt: row.retiredAt ?? null,
		retiredByUserId: row.retiredByUserId ?? null,
	};
}

export async function loadObservations(databaseConfigId: string): Promise<Map<string, LifecycleRecord>> {
	requireTenant(databaseConfigId);
	const rows = (await prisma.aiInventoryObservation.findMany({ where: { databaseConfigId }, select: OBSERVATION_SELECT })) as ObservationRow[];
	const out = new Map<string, LifecycleRecord>();
	for (const row of rows) {
		const record = toRecord(row);
		if (record) out.set(record.assetKey, record);
	}
	return out;
}

/** The record's columns as Prisma writes them. */
export const recordData = (record: LifecycleRecord) => ({
	assetType: record.assetType,
	state: record.state,
	baselineFingerprint: record.baselineFingerprint,
	baselineAttributes: record.baselineAttributes,
	currentFingerprint: record.currentFingerprint,
	currentAttributes: record.currentAttributes,
	sources: record.sources,
	devices: record.devices,
	firstObservedAt: record.firstObservedAt,
	lastObservedAt: record.lastObservedAt,
	changedAt: record.changedAt,
	vanishedAt: record.vanishedAt,
	acceptedAt: record.acceptedAt,
	acceptedByUserId: record.acceptedByUserId,
	retiredAt: record.retiredAt,
	retiredByUserId: record.retiredByUserId,
});

/** Each asset's lifecycle state as a reader sees it, for the list. Assets the scan has not seen yet are absent. */
export async function lifecycleStates(databaseConfigId: string, assets: Pick<InventoryAsset, "key" | "record">[]): Promise<Map<string, LifecycleState>> {
	requireTenant(databaseConfigId);
	const rows = await prisma.aiInventoryObservation.findMany({
		where: { databaseConfigId },
		select: { assetKey: true, state: true, currentFingerprint: true, baselineFingerprint: true },
	});
	const reviewed = new Map(assets.map((a) => [a.key, !!a.record?.reviewedAt]));
	const out = new Map<string, LifecycleState>();
	for (const row of rows) {
		if (!isLifecycleState(row.state)) continue;
		out.set(row.assetKey, viewState({ state: row.state, currentFingerprint: row.currentFingerprint, baselineFingerprint: row.baselineFingerprint }, reviewed.get(row.assetKey) ?? false));
	}
	return out;
}

const changeView = (row: {
	day: Date;
	assetKey: string;
	assetType: string;
	name: string;
	kind: string;
	fromState: string | null;
	toState: string | null;
	fromFingerprint: string | null;
	toFingerprint: string | null;
}): ChangeView | null => {
	if (!isAssetType(row.assetType) || !(CHANGE_KINDS as readonly string[]).includes(row.kind)) return null;
	return {
		day: dayKey(row.day),
		assetKey: row.assetKey,
		assetType: row.assetType,
		name: row.name,
		kind: row.kind as ChangeKind,
		fromState: isLifecycleState(row.fromState) ? row.fromState : null,
		toState: isLifecycleState(row.toState) ? row.toState : null,
		fromFingerprint: row.fromFingerprint,
		toFingerprint: row.toFingerprint,
	};
};

const CHANGE_SELECT = { day: true, assetKey: true, assetType: true, name: true, kind: true, fromState: true, toState: true, fromFingerprint: true, toFingerprint: true } as const;
export const MAX_TIMELINE = 200;

/** One asset's lifecycle and its history, newest first. */
export async function getAssetLifecycle(databaseConfigId: string, key: string, reviewed: boolean): Promise<{ lifecycle: LifecycleView | null; timeline: ChangeView[] }> {
	requireTenant(databaseConfigId);
	const [row, changes] = await Promise.all([
		prisma.aiInventoryObservation.findUnique({ where: { databaseConfigId_assetKey: { databaseConfigId, assetKey: key } }, select: OBSERVATION_SELECT }),
		prisma.aiInventoryChange.findMany({ where: { databaseConfigId, assetKey: key }, select: CHANGE_SELECT, orderBy: [{ day: "desc" }], take: MAX_TIMELINE }),
	]);
	const record = row ? toRecord(row as ObservationRow) : null;
	return {
		lifecycle: record ? toView(record, reviewed) : null,
		timeline: changes.map(changeView).filter((c): c is ChangeView => !!c),
	};
}

export type ActionRefusal = "not_found" | "state" | "stale";

/**
 * Accepts what was last observed as the asset's baseline. Only a pending
 * (new) or changed asset, and only the fingerprint the reviewer saw: if it
 * changed again since, the reviewer must look again.
 */
export async function acceptChange(
	databaseConfigId: string,
	key: string,
	seen: string,
	userId: string,
	now = new Date()
): Promise<[ActionRefusal | null, { before: LifecycleRecord; after: LifecycleRecord } | null]> {
	requireTenant(databaseConfigId);
	const where = { databaseConfigId_assetKey: { databaseConfigId, assetKey: key } };
	const row = await prisma.aiInventoryObservation.findUnique({ where, select: OBSERVATION_SELECT });
	const before = row ? toRecord(row as ObservationRow) : null;
	if (!before) return ["not_found", null];
	if (before.state !== "new" && before.state !== "changed") return ["state", null];
	if (!isFingerprint(seen) || seen !== before.currentFingerprint) return ["stale", null];
	const after: LifecycleRecord = {
		...before,
		state: "unchanged",
		baselineFingerprint: before.currentFingerprint,
		baselineAttributes: before.currentAttributes,
		changedAt: null,
		acceptedAt: now,
		acceptedByUserId: userId,
	};
	// Only while the row still says what was read: a scan in between wins.
	const { count } = await prisma.aiInventoryObservation.updateMany({
		where: { databaseConfigId, assetKey: key, state: before.state, currentFingerprint: before.currentFingerprint },
		data: recordData(after),
	});
	if (!count) return ["stale", null];
	return [null, { before, after }];
}

/** Acknowledges a vanished (or unknown) asset as gone: it is retired until it is seen again. */
export async function retireAsset(
	databaseConfigId: string,
	key: string,
	userId: string,
	now = new Date()
): Promise<[ActionRefusal | null, { before: LifecycleRecord; after: LifecycleRecord } | null]> {
	requireTenant(databaseConfigId);
	const where = { databaseConfigId_assetKey: { databaseConfigId, assetKey: key } };
	const row = await prisma.aiInventoryObservation.findUnique({ where, select: OBSERVATION_SELECT });
	const before = row ? toRecord(row as ObservationRow) : null;
	if (!before) return ["not_found", null];
	if (before.state !== "vanished" && before.state !== "unknown") return ["state", null];
	const after: LifecycleRecord = { ...before, state: "retired", retiredAt: now, retiredByUserId: userId };
	const { count } = await prisma.aiInventoryObservation.updateMany({ where: { databaseConfigId, assetKey: key, state: before.state }, data: recordData(after) });
	if (!count) return ["stale", null];
	return [null, { before, after }];
}

// ---------------------------------------------------------------- history

/**
 * Writes the day's snapshot (replacing one already written that day) and its
 * delta against the newest snapshot of an earlier day. The first snapshot of
 * a config is a baseline: nothing to compare with.
 */
export async function writeSnapshot(databaseConfigId: string, entries: SnapshotEntry[], now: Date) {
	requireTenant(databaseConfigId);
	const day = startOfUtcDay(now);
	const previous = await prisma.aiInventorySnapshot.findFirst({
		where: { databaseConfigId, day: { lt: day } },
		select: { assets: true },
		orderBy: { day: "desc" },
	});
	const baseline = !previous;
	const delta = baseline ? { added: 0, removed: 0, changed: 0, stateChanges: 0, changes: [] } : diffSnapshots(readSnapshotEntries(previous.assets), entries);
	const counts = { assetCount: entries.length, baseline, added: delta.added, removed: delta.removed, changed: delta.changed, stateChanges: delta.stateChanges };
	await prisma.$transaction([
		prisma.aiInventorySnapshot.upsert({
			where: { databaseConfigId_day: { databaseConfigId, day } },
			create: { databaseConfigId, day, assets: entries, ...counts },
			update: { assets: entries, ...counts },
		}),
		prisma.aiInventoryChange.deleteMany({ where: { databaseConfigId, day } }),
		prisma.aiInventoryChange.createMany({ data: delta.changes.map((c) => ({ ...c, databaseConfigId, day })) }),
	]);
	return { day: dayKey(day), ...counts };
}

/** Deletes one config's history older than the retention. */
export async function pruneHistory(databaseConfigId: string, retentionDays: number, now: Date): Promise<number> {
	requireTenant(databaseConfigId);
	const cutoff = new Date(startOfUtcDay(now).getTime() - retentionDays * DAY_MS);
	const [snapshots] = await prisma.$transaction([
		prisma.aiInventorySnapshot.deleteMany({ where: { databaseConfigId, day: { lt: cutoff } } }),
		prisma.aiInventoryChange.deleteMany({ where: { databaseConfigId, day: { lt: cutoff } } }),
	]);
	return snapshots.count;
}

export const MAX_HISTORY_PAGE = 400;
export const DEFAULT_HISTORY_PAGE = 60;

/** The daily history, newest first, `before` a day when given. */
export async function listHistory(databaseConfigId: string, { limit = DEFAULT_HISTORY_PAGE, before }: { limit?: number; before?: Date | null } = {}): Promise<HistoryEntry[]> {
	requireTenant(databaseConfigId);
	const rows = await prisma.aiInventorySnapshot.findMany({
		where: { databaseConfigId, ...(before ? { day: { lt: before } } : {}) },
		select: { day: true, assetCount: true, baseline: true, added: true, changed: true, removed: true, stateChanges: true },
		orderBy: { day: "desc" },
		take: Math.min(Math.max(1, limit), MAX_HISTORY_PAGE),
	});
	return rows.map((r) => ({ ...r, day: dayKey(r.day) }));
}

export const MAX_DAY_CHANGES = 2000;

/** One day of the history: its counts and what changed. Null when nothing was recorded that day. */
export async function readHistoryDay(databaseConfigId: string, day: Date): Promise<{ entry: HistoryEntry; changes: ChangeView[]; truncated: boolean } | null> {
	requireTenant(databaseConfigId);
	const snapshot = await prisma.aiInventorySnapshot.findUnique({
		where: { databaseConfigId_day: { databaseConfigId, day } },
		select: { day: true, assetCount: true, baseline: true, added: true, changed: true, removed: true, stateChanges: true },
	});
	if (!snapshot) return null;
	const rows = await prisma.aiInventoryChange.findMany({
		where: { databaseConfigId, day },
		select: CHANGE_SELECT,
		orderBy: [{ kind: "asc" }, { assetKey: "asc" }],
		take: MAX_DAY_CHANGES + 1,
	});
	const changes = rows.slice(0, MAX_DAY_CHANGES).map(changeView).filter((c): c is ChangeView => !!c);
	return { entry: { ...snapshot, day: dayKey(snapshot.day) }, changes, truncated: rows.length > MAX_DAY_CHANGES };
}

/** The inventory as it stood on a day: the newest snapshot on or before it. */
export async function readSnapshotAsOf(databaseConfigId: string, day: Date): Promise<{ day: string; entries: SnapshotEntry[] } | null> {
	requireTenant(databaseConfigId);
	const snapshot = await prisma.aiInventorySnapshot.findFirst({
		where: { databaseConfigId, day: { lte: day } },
		select: { day: true, assets: true },
		orderBy: { day: "desc" },
	});
	return snapshot ? { day: dayKey(snapshot.day), entries: readSnapshotEntries(snapshot.assets) } : null;
}
