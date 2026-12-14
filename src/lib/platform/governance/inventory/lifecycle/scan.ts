import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import type { emitAlertEvent } from "@/lib/alerts/emit";
import { toIso } from "../assemble";
import { describeKey } from "../keys";
import type { InventoryAsset, InventoryReport } from "../types";
import { computeSourceHealth, devicesFor, loadDevices, observedAt, type DeviceRow } from "./health";
import {
	classify,
	diffAttributes,
	fingerprint,
	materialAttributes,
	type LifecycleRecord,
	type Observation,
	type SnapshotEntry,
	type Transition,
} from "./model";
import { getLifecycleSettings, loadObservations, pruneHistory, recordData, writeSnapshot } from "./store";

// Inventory lifecycle — run by the hourly inventory scan (../scan.ts) on the
// report it has already read, for one database config:
//
// 1. Observe every asset: when it was last seen, its material attributes and
//    their fingerprint, and which sources and collector devices reported it.
// 2. Classify each against its stored lifecycle (model.ts classify) with the
//    organisation's grace period and this run's source health (health.ts).
// 3. Store what moved, raise `inventory.changed` and `inventory.vanished` for
//    the transitions — at most MAX_ALERTS_PER_RUN of each, the rest summed in
//    one more — and none at all on the config's first run, which only
//    baselines.
// 4. Write the day's snapshot and its delta, and prune history past the
//    organisation's retention.

export const MAX_ALERTS_PER_RUN = 25;
/** How far a newer sighting must move the stored last-observed time before it is written on its own. */
const OBSERVED_WRITE_MS = 6 * 3_600_000;

export type LifecycleTenant = { databaseConfigId: string; projectId: string; organisationId: string };

export type LifecycleDeps = {
	emit: typeof emitAlertEvent;
	devices?: (databaseConfigId: string) => Promise<DeviceRow[]>;
};

export type LifecycleResult = {
	baseline: boolean;
	tracked: number;
	written: number;
	changed: number;
	vanished: number;
	unknown: number;
	alerts: number;
	snapshot: { day: string; added: number; removed: number; changed: number; stateChanges: number } | null;
	pruned: number;
};

/** What this run saw of one asset. */
export function observe(asset: InventoryAsset, devices: DeviceRow[], now: Date): Observation {
	const attributes = materialAttributes(asset.type, asset.attributes);
	const first = toIso(asset.firstSeen);
	return {
		type: asset.type,
		observedAt: observedAt(asset, now),
		firstSeen: first ? new Date(first) : null,
		attributes,
		fingerprint: fingerprint(asset.type, attributes),
		sources: Array.from(new Set(asset.evidence.map((e) => e.source))).sort(),
		devices: devicesFor(asset.machines, devices),
	};
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Whether a classified record differs from the stored one enough to write. */
export function needsWrite(prev: LifecycleRecord, next: LifecycleRecord): boolean {
	const { lastObservedAt: a, ...restPrev } = prev;
	const { lastObservedAt: b, ...restNext } = next;
	if (!sameJson(restPrev, restNext)) return true;
	return b.getTime() - a.getTime() >= OBSERVED_WRITE_MS;
}

function alertFor(tenant: LifecycleTenant, kind: "changed" | "vanished", record: LifecycleRecord, asset: InventoryAsset | undefined, graceDays: number) {
	const m = getMessage();
	const described = describeKey(record.assetKey);
	const name = asset?.name || described.name;
	const type = m.INVENTORY_TYPE_LABELS[record.assetType] || record.assetType;
	const link = `/compliance/ai-inventory/asset?key=${encodeURIComponent(record.assetKey)}`;
	const base = { organisationId: tenant.organisationId, projectId: tenant.projectId, databaseConfigId: tenant.databaseConfigId, link };
	if (kind === "changed") {
		const fields = diffAttributes(record.assetType, record.baselineAttributes, record.currentAttributes).map((d) => m.INVENTORY_LIFECYCLE_FIELD_LABELS[d.field] || d.field);
		return {
			...base,
			kind: "inventory.changed",
			severity: "warning" as const,
			title: m.INVENTORY_ALERT_CHANGED_TITLE(type, name),
			// Field names only: alerts go to chat channels and email.
			body: m.INVENTORY_ALERT_CHANGED_BODY(fields.join(", ")),
			dedupeKey: `inventory:changed:${record.assetKey}:${record.currentFingerprint}`,
			attributes: { assetType: record.assetType, fields: fields.length } as Record<string, string | number>,
		};
	}
	return {
		...base,
		kind: "inventory.vanished",
		severity: "info" as const,
		title: m.INVENTORY_ALERT_VANISHED_TITLE(type, name),
		body: m.INVENTORY_ALERT_VANISHED_BODY(graceDays),
		dedupeKey: `inventory:vanished:${record.assetKey}:${record.vanishedAt?.toISOString() ?? ""}`,
		attributes: { assetType: record.assetType, graceDays } as Record<string, string | number>,
	};
}

export async function runLifecycle(tenant: LifecycleTenant, report: Pick<InventoryReport, "assets" | "unavailable">, now: Date, deps: LifecycleDeps): Promise<LifecycleResult> {
	const { databaseConfigId } = tenant;
	const [settings, devices, stored] = await Promise.all([
		getLifecycleSettings(tenant.organisationId),
		(deps.devices ?? loadDevices)(databaseConfigId),
		loadObservations(databaseConfigId),
	]);
	const health = computeSourceHealth(report, devices, now);
	const baseline = stored.size === 0;
	const assets = new Map(report.assets.map((a) => [a.key, a]));
	const keys = Array.from(new Set([...Array.from(assets.keys()), ...Array.from(stored.keys())])).sort();

	const creates: LifecycleRecord[] = [];
	const updates: LifecycleRecord[] = [];
	const transitions: { record: LifecycleRecord; transition: Exclude<Transition, null> }[] = [];
	const records: LifecycleRecord[] = [];
	for (const key of keys) {
		const asset = assets.get(key);
		const prev = stored.get(key) ?? null;
		const result = classify({
			key,
			prev,
			obs: asset ? observe(asset, devices, now) : null,
			reviewed: !!asset?.record?.reviewedAt,
			health,
			graceDays: settings.vanishGraceDays,
			now,
		});
		if (!result) continue;
		records.push(result.next);
		if (!prev) creates.push(result.next);
		else if (needsWrite(prev, result.next)) updates.push(result.next);
		if (result.transition) transitions.push({ record: result.next, transition: result.transition });
	}

	if (creates.length) {
		await prisma.aiInventoryObservation.createMany({
			data: creates.map((r) => ({ databaseConfigId, assetKey: r.assetKey, ...recordData(r) })),
			skipDuplicates: true,
		});
	}
	for (const record of updates) {
		await prisma.aiInventoryObservation.update({
			where: { databaseConfigId_assetKey: { databaseConfigId, assetKey: record.assetKey } },
			data: recordData(record),
		});
	}

	let alerts = 0;
	if (!baseline) {
		const m = getMessage();
		for (const kind of ["changed", "vanished"] as const) {
			const due = transitions.filter((t) => t.transition === kind);
			for (const { record } of due.slice(0, MAX_ALERTS_PER_RUN)) {
				await deps.emit(alertFor(tenant, kind, record, assets.get(record.assetKey), settings.vanishGraceDays));
				alerts += 1;
			}
			const rest = due.length - MAX_ALERTS_PER_RUN;
			if (rest > 0) {
				await deps.emit({
					organisationId: tenant.organisationId,
					projectId: tenant.projectId,
					databaseConfigId,
					kind: `inventory.${kind}`,
					severity: kind === "changed" ? "warning" : "info",
					title: kind === "changed" ? m.INVENTORY_ALERT_CHANGED_MORE_TITLE(rest) : m.INVENTORY_ALERT_VANISHED_MORE_TITLE(rest),
					link: `/compliance/ai-inventory?lifecycle=${kind}`,
					dedupeKey: `inventory:${kind}:more:${now.toISOString().slice(0, 13)}`,
					attributes: { count: rest },
				});
				alerts += 1;
			}
		}
	}

	const entries: SnapshotEntry[] = records.map((r) => {
		const asset = assets.get(r.assetKey);
		const described = describeKey(r.assetKey);
		return { k: r.assetKey, t: r.assetType, n: asset?.name || described.name, v: asset?.vendor ?? "", s: r.state, f: r.currentFingerprint };
	});
	const snapshot = await writeSnapshot(databaseConfigId, entries, now);
	const pruned = await pruneHistory(databaseConfigId, settings.historyRetentionDays, now);

	const count = (state: string) => records.filter((r) => r.state === state).length;
	return {
		baseline,
		tracked: records.length,
		written: creates.length + updates.length,
		changed: transitions.filter((t) => t.transition === "changed").length,
		vanished: transitions.filter((t) => t.transition === "vanished").length,
		unknown: count("unknown"),
		alerts,
		snapshot: { day: snapshot.day, added: snapshot.added, removed: snapshot.removed, changed: snapshot.changed, stateChanges: snapshot.stateChanges },
		pruned,
	};
}
