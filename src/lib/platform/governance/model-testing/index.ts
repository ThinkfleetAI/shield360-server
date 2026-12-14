// SHIELD: model testing and oversight — what the routes, and other features
// (the NAIC Exhibit C export), call.
//
// For one AI system or model, by its inventory key:
//   getSystemTestingRecord(tenantId, assetKey)  everything recorded about it:
//     when it was last validated and is next due, every validation (with its
//     unfair discrimination test and proxy analysis), drift measurements,
//     material changes, compliance reviews, regulatory actions and complaints
//     — Exhibit C items 10, 10a, 11, 13 and 14 and Exhibit B 3j.
//   listSystemTestingRecords(tenantId, assetKeys?)  the same for many at once.
//   listSystems(tenantId)  one row per system with its schedule and counts.

import { getInventory } from "@/lib/platform/governance/inventory";
import { assetDisplayName } from "@/lib/platform/governance/inventory/display";
import { scopeAssets } from "@/lib/platform/governance/impact/scope";
import { consoleLog } from "@/utils/log";
import { cadenceOf, listRecords, readCadences } from "./records";
import { scheduleFor } from "./schedule";
import type {
	Cadence,
	ComplianceReviewView,
	ComplaintView,
	MaterialChangeView,
	MonitoringView,
	RegulatoryActionView,
	SystemRow,
	SystemSchedule,
	TestingSummary,
	ValidationView,
} from "./types";

export { createRecord, deleteRecord, findingOptions, getRecord, importComplaints, listRecords, readCadences, setCadence, stepValidation, updateRecord } from "./records";

export type SystemTestingRecord = {
	assetKey: string;
	assetName: string;
	schedule: SystemSchedule;
	/** Every validation, newest first (drafts and those in review included; filter on status for signed-off ones). */
	validations: ValidationView[];
	/** Exhibit C 11: the latest signed-off validation, with its results and corrective actions (findingIds). */
	lastValidation: ValidationView | null;
	monitoring: MonitoringView[];
	materialChanges: MaterialChangeView[];
	/** Exhibit C 13. */
	complianceReviews: ComplianceReviewView[];
	/** Exhibit C 14. */
	regulatoryActions: RegulatoryActionView[];
	/** Exhibit B 3j. */
	complaints: ComplaintView[];
};

type Registers = {
	validations: ValidationView[];
	monitoring: MonitoringView[];
	changes: MaterialChangeView[];
	reviews: ComplianceReviewView[];
	actions: RegulatoryActionView[];
	complaints: ComplaintView[];
};

async function readAll(tenantId: string, assetKeys?: string[]): Promise<Registers> {
	const [validations, monitoring, changes, reviews, actions, complaints] = await Promise.all([
		listRecords(tenantId, "validations", assetKeys),
		listRecords(tenantId, "monitoring", assetKeys),
		listRecords(tenantId, "material-changes", assetKeys),
		listRecords(tenantId, "compliance-reviews", assetKeys),
		listRecords(tenantId, "regulatory-actions", assetKeys),
		listRecords(tenantId, "complaints", assetKeys),
	]);
	return { validations, monitoring, changes, reviews, actions, complaints };
}

const byAsset = <T extends { assetKey: string }>(rows: T[]) => {
	const map = new Map<string, T[]>();
	for (const r of rows) map.set(r.assetKey, [...(map.get(r.assetKey) ?? []), r]);
	return map;
};

function scheduleOf(validations: ValidationView[], changes: MaterialChangeView[], cadence: Cadence, now: Date): SystemSchedule {
	return scheduleFor(
		validations.map((v) => ({ id: v.id, validatedOn: v.validatedOn, kind: v.kind, status: v.status, decision: v.decision })),
		changes.map((c) => ({ id: c.id, changedOn: c.changedOn, revalidateBy: c.revalidateBy, resolvedAt: c.resolvedAt })),
		cadence,
		now
	);
}

function recordFor(assetKey: string, all: Registers, cadence: Cadence, now: Date, name?: string): SystemTestingRecord {
	const pick = <T extends { assetKey: string }>(rows: T[]) => rows.filter((r) => r.assetKey === assetKey);
	const validations = pick(all.validations);
	const materialChanges = pick(all.changes);
	const schedule = scheduleOf(validations, materialChanges, cadence, now);
	const any = [validations, materialChanges, pick(all.monitoring), pick(all.reviews), pick(all.actions), pick(all.complaints)].flat()[0] as { assetName?: string } | undefined;
	return {
		assetKey,
		assetName: name || any?.assetName || assetKey,
		schedule,
		validations,
		lastValidation: validations.find((v) => v.id === schedule.lastValidationId) ?? null,
		monitoring: pick(all.monitoring),
		materialChanges,
		complianceReviews: pick(all.reviews),
		regulatoryActions: pick(all.actions),
		complaints: pick(all.complaints),
	};
}

/** Everything recorded about several systems (all with records when assetKeys is omitted), one read per register. */
export async function listSystemTestingRecords(tenantId: string, assetKeys?: string[], now = new Date()): Promise<SystemTestingRecord[]> {
	const [all, cadences] = await Promise.all([readAll(tenantId, assetKeys), readCadences(tenantId)]);
	const keys = assetKeys ?? Array.from(new Set([all.validations, all.monitoring, all.changes, all.reviews, all.actions, all.complaints].flat().map((r) => r.assetKey))).sort();
	return keys.map((key) => recordFor(key, all, cadenceOf(cadences, key), now));
}

/** Everything recorded about one AI system or model, by its inventory key. */
export async function getSystemTestingRecord(tenantId: string, assetKey: string, now = new Date()): Promise<SystemTestingRecord> {
	const [record] = await listSystemTestingRecords(tenantId, [assetKey], now);
	return record;
}

export type SystemList = { systems: SystemRow[]; summary: TestingSummary; cadence: Cadence; inventoryUnavailable: boolean };

/**
 * One row per AI system: every asset with a record, and every in-scope AI
 * system of the inventory (as impact assessments count them) without one —
 * those are listed as never validated.
 */
export async function listSystems(tenantId: string, now = new Date()): Promise<SystemList> {
	const [all, cadences, inventory] = await Promise.all([
		readAll(tenantId),
		readCadences(tenantId),
		getInventory(tenantId, now).catch((err) => {
			consoleLog(`Model testing: the inventory could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
			return null;
		}),
	]);
	const assets = new Map((inventory?.assets ?? []).map((a) => [a.key, a]));
	const keys = new Set<string>([all.validations, all.monitoring, all.changes, all.reviews, all.actions, all.complaints].flat().map((r) => r.assetKey));
	for (const a of scopeAssets(inventory?.assets ?? [])) keys.add(a.key);
	const grouped = {
		validations: byAsset(all.validations),
		monitoring: byAsset(all.monitoring),
		changes: byAsset(all.changes),
		reviews: byAsset(all.reviews),
		actions: byAsset(all.actions),
		complaints: byAsset(all.complaints),
	};
	const systems: SystemRow[] = Array.from(keys).map((key) => {
		const asset = assets.get(key);
		const validations = grouped.validations.get(key) ?? [];
		const changes = grouped.changes.get(key) ?? [];
		const monitoring = grouped.monitoring.get(key) ?? [];
		const reviews = grouped.reviews.get(key) ?? [];
		const actions = grouped.actions.get(key) ?? [];
		const complaints = grouped.complaints.get(key) ?? [];
		const stored = [validations, changes, monitoring, reviews, actions, complaints].flat()[0];
		return {
			assetKey: key,
			assetName: asset ? assetDisplayName(asset) : stored?.assetName || key,
			assetType: asset?.type ?? "",
			found: !!asset,
			schedule: scheduleOf(validations, changes, cadenceOf(cadences, key), now),
			counts: {
				validations: validations.length,
				inReview: validations.filter((v) => v.status === "in_review").length,
				monitoring: monitoring.length,
				reviews: reviews.length,
				actionsOpen: actions.filter((a) => a.status === "open").length,
				complaints: complaints.length,
				complaintsOpen: complaints.filter((c) => c.outcome === "pending").length,
			},
			driftLevel: monitoring[0]?.level ?? null,
			lastReview: reviews[0] ? { reviewedOn: reviews[0].reviewedOn, conclusion: reviews[0].conclusion } : null,
		};
	});
	const rank = { overdue: 0, never: 1, due_soon: 2, current: 3 } as const;
	systems.sort((a, b) => rank[a.schedule.state] - rank[b.schedule.state] || a.assetName.localeCompare(b.assetName));
	const summary: TestingSummary = {
		systems: systems.length,
		never: systems.filter((s) => s.schedule.state === "never").length,
		overdue: systems.filter((s) => s.schedule.state === "overdue").length,
		dueSoon: systems.filter((s) => s.schedule.state === "due_soon").length,
		openChanges: systems.reduce((n, s) => n + s.schedule.openChanges, 0),
		inReview: systems.reduce((n, s) => n + s.counts.inReview, 0),
		driftAct: systems.filter((s) => s.driftLevel === "act").length,
		actionsOpen: systems.reduce((n, s) => n + s.counts.actionsOpen, 0),
		complaintsOpen: systems.reduce((n, s) => n + s.counts.complaintsOpen, 0),
	};
	return { systems, summary, cadence: cadences.fallback, inventoryUnavailable: !inventory };
}

/** The inventory's assets a record may be made for: name, key and type. */
export async function assetOptions(tenantId: string, now = new Date()): Promise<{ key: string; name: string; type: string }[]> {
	const inventory = await getInventory(tenantId, now).catch(() => null);
	const RECORDABLE = new Set(["application", "agent", "model", "tool"]);
	return (inventory?.assets ?? [])
		.filter((a) => RECORDABLE.has(a.type) && a.status !== "retired")
		.map((a) => ({ key: a.key, name: assetDisplayName(a), type: a.type }))
		.sort((a, b) => a.name.localeCompare(b.name))
		.slice(0, 500);
}
