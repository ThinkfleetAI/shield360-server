import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import type { FindingPlan, StoredFinding } from "@/lib/behavior/findings";
import {
	BEHAVIOR_SENSITIVITIES,
	DEFAULT_BEHAVIOR_SETTINGS,
	SETTINGS_LIMITS,
	isBehaviorSeverity,
	isBehaviorSignal,
	isBehaviorStatus,
	type BehaviorCategory,
	type BehaviorEvidence,
	type BehaviorFindingKind,
	type BehaviorFindingView,
	type BehaviorSensitivity,
	type BehaviorSettingsView,
	type BehaviorSeverity,
	type BehaviorStatus,
} from "@/lib/behavior/shared";

// SHIELD: behavior engine — the Postgres side: each organisation's settings
// and each environment's findings. Every finding query names the environment
// (databaseConfigId) in its where clause, so an id from another environment
// is simply not found.

// ------------------------------------------------------------------ settings

const isSensitivity = (v: unknown): v is BehaviorSensitivity => typeof v === "string" && (BEHAVIOR_SENSITIVITIES as readonly string[]).includes(v);

type SettingsRow = { enabled: boolean; alertMinSeverity: string; cooldownMinutes: number; sensitivity: string; predictionHorizonMinutes: number };

export function settingsView(row: SettingsRow | null): BehaviorSettingsView {
	if (!row) return { ...DEFAULT_BEHAVIOR_SETTINGS };
	const clamp = (value: number, limits: { min: number; max: number }, fallback: number) =>
		Number.isInteger(value) && value >= limits.min && value <= limits.max ? value : fallback;
	return {
		enabled: row.enabled,
		alertMinSeverity: row.alertMinSeverity === "off" || isBehaviorSeverity(row.alertMinSeverity) ? (row.alertMinSeverity as BehaviorSettingsView["alertMinSeverity"]) : DEFAULT_BEHAVIOR_SETTINGS.alertMinSeverity,
		cooldownMinutes: clamp(row.cooldownMinutes, SETTINGS_LIMITS.cooldownMinutes, DEFAULT_BEHAVIOR_SETTINGS.cooldownMinutes),
		sensitivity: isSensitivity(row.sensitivity) ? row.sensitivity : DEFAULT_BEHAVIOR_SETTINGS.sensitivity,
		predictionHorizonMinutes: clamp(row.predictionHorizonMinutes, SETTINGS_LIMITS.predictionHorizonMinutes, DEFAULT_BEHAVIOR_SETTINGS.predictionHorizonMinutes),
	};
}

export async function getBehaviorSettings(organisationId: string): Promise<BehaviorSettingsView> {
	const row = await prisma.behaviorSettings.findUnique({ where: { organisationId } });
	return settingsView(row);
}

/** Each organisation's settings for a run, read once; missing rows are the defaults. */
export async function settingsByOrganisation(organisationIds: string[]): Promise<Map<string, BehaviorSettingsView>> {
	const rows = organisationIds.length ? await prisma.behaviorSettings.findMany({ where: { organisationId: { in: organisationIds } } }) : [];
	const out = new Map<string, BehaviorSettingsView>(organisationIds.map((id) => [id, { ...DEFAULT_BEHAVIOR_SETTINGS }]));
	for (const row of rows) out.set(row.organisationId, settingsView(row));
	return out;
}

/** A settings change from a request body: only the fields given, each checked. */
export function parseSettingsInput(body: unknown): [string | null, Partial<BehaviorSettingsView> | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.BEHAVIOR_ERROR_INVALID_SETTINGS, null];
	const raw = body as Record<string, unknown>;
	const out: Partial<BehaviorSettingsView> = {};
	const known = new Set(["enabled", "alertMinSeverity", "cooldownMinutes", "sensitivity", "predictionHorizonMinutes"]);
	if (Object.keys(raw).some((k) => !known.has(k))) return [m.BEHAVIOR_ERROR_INVALID_SETTINGS, null];
	if (raw.enabled !== undefined) {
		if (typeof raw.enabled !== "boolean") return [m.BEHAVIOR_ERROR_INVALID_SETTINGS, null];
		out.enabled = raw.enabled;
	}
	if (raw.alertMinSeverity !== undefined) {
		if (raw.alertMinSeverity !== "off" && !isBehaviorSeverity(raw.alertMinSeverity)) return [m.BEHAVIOR_ERROR_INVALID_SETTINGS, null];
		out.alertMinSeverity = raw.alertMinSeverity as BehaviorSettingsView["alertMinSeverity"];
	}
	if (raw.sensitivity !== undefined) {
		if (!isSensitivity(raw.sensitivity)) return [m.BEHAVIOR_ERROR_INVALID_SETTINGS, null];
		out.sensitivity = raw.sensitivity;
	}
	for (const key of ["cooldownMinutes", "predictionHorizonMinutes"] as const) {
		const value = raw[key];
		if (value === undefined) continue;
		const limits = SETTINGS_LIMITS[key];
		if (typeof value !== "number" || !Number.isInteger(value) || value < limits.min || value > limits.max) return [m.BEHAVIOR_ERROR_INVALID_SETTINGS, null];
		out[key] = value;
	}
	return [null, out];
}

export async function saveBehaviorSettings(organisationId: string, change: Partial<BehaviorSettingsView>, userId: string | null): Promise<{ before: BehaviorSettingsView; after: BehaviorSettingsView }> {
	const before = await getBehaviorSettings(organisationId);
	const row = await prisma.behaviorSettings.upsert({
		where: { organisationId },
		create: { organisationId, ...before, ...change, updatedByUserId: userId },
		update: { ...change, updatedByUserId: userId },
	});
	return { before, after: settingsView(row) };
}

// ------------------------------------------------------------------ findings

type FindingRow = {
	id: string;
	databaseConfigId: string;
	kind: string;
	category: string;
	signal: string;
	entity: string;
	dimension: string;
	severity: string;
	status: string;
	value: number;
	evidence: unknown;
	occurrences: number;
	firstSeenAt: Date;
	lastSeenAt: Date;
	statusChangedAt: Date | null;
};

const KINDS = new Set<string>(["spike", "drop", "drift", "prediction", "new_pattern"]);

export function findingView(row: FindingRow): BehaviorFindingView | null {
	if (!KINDS.has(row.kind) || !isBehaviorSeverity(row.severity) || !isBehaviorStatus(row.status)) return null;
	if (row.signal !== "log_pattern" && !isBehaviorSignal(row.signal)) return null;
	const evidence = row.evidence && typeof row.evidence === "object" && !Array.isArray(row.evidence) ? (row.evidence as BehaviorEvidence) : {};
	return {
		id: row.id,
		databaseConfigId: row.databaseConfigId,
		kind: row.kind as BehaviorFindingKind,
		category: (row.category === "security" ? "security" : "observability") as BehaviorCategory,
		signal: row.signal as BehaviorFindingView["signal"],
		entity: row.entity,
		dimension: row.dimension,
		severity: row.severity as BehaviorSeverity,
		status: row.status as BehaviorStatus,
		value: row.value,
		evidence,
		occurrences: row.occurrences,
		firstSeenAt: row.firstSeenAt.toISOString(),
		lastSeenAt: row.lastSeenAt.toISOString(),
		statusChangedAt: row.statusChangedAt ? row.statusChangedAt.toISOString() : null,
	};
}

export const FINDING_LIST_LIMIT = 200;

/** One environment's findings, newest first. Security findings only when `includeSecurity`. */
export async function listFindings(databaseConfigId: string, filter: { status?: BehaviorStatus | "active"; includeSecurity: boolean }): Promise<BehaviorFindingView[]> {
	const rows = await prisma.behaviorFinding.findMany({
		where: {
			databaseConfigId,
			...(filter.status === "active" ? { status: { in: ["open", "acknowledged"] } } : filter.status ? { status: filter.status } : {}),
			...(filter.includeSecurity ? {} : { category: "observability" }),
		},
		orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }],
		take: FINDING_LIST_LIMIT,
	});
	return rows.map(findingView).filter((v): v is BehaviorFindingView => !!v);
}

/** Active findings across several environments, for the command view. */
export async function activeFindingsIn(databaseConfigIds: string[], includeSecurity: (databaseConfigId: string) => boolean, limit = 100): Promise<BehaviorFindingView[]> {
	if (!databaseConfigIds.length) return [];
	const rows = await prisma.behaviorFinding.findMany({
		where: { databaseConfigId: { in: databaseConfigIds }, status: { in: ["open", "acknowledged"] } },
		orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }],
		take: limit * 2,
	});
	return rows
		.map(findingView)
		.filter((v): v is BehaviorFindingView => !!v && (v.category !== "security" || includeSecurity(v.databaseConfigId)))
		.slice(0, limit);
}

/**
 * Acknowledge, resolve or reopen one finding of the environment. Null when it
 * is not there — and a security finding is not there for a caller who may not
 * see security findings: the category is part of every lookup and the update,
 * so nothing is changed before that is known.
 */
export async function changeFindingStatus(
	databaseConfigId: string,
	id: string,
	status: BehaviorStatus,
	userId: string,
	options: { includeSecurity: boolean },
	now = new Date()
): Promise<{ before: BehaviorFindingView; after: BehaviorFindingView } | null> {
	const visible = { id, databaseConfigId, ...(options.includeSecurity ? {} : { category: "observability" }) };
	const row = await prisma.behaviorFinding.findFirst({ where: visible });
	const before = row ? findingView(row) : null;
	if (!row || !before) return null;
	if (row.status === status) return { before, after: before };
	const updated = await prisma.behaviorFinding.updateMany({
		where: { ...visible, status: row.status },
		data: { status, statusChangedAt: now, statusByUserId: userId },
	});
	if (!updated.count) return null;
	const after = await prisma.behaviorFinding.findFirst({ where: visible });
	const view = after ? findingView(after) : null;
	return view ? { before, after: view } : null;
}

// ------------------------------------------------------------- the job's side

export async function storedFindings(databaseConfigId: string): Promise<StoredFinding[]> {
	return prisma.behaviorFinding.findMany({
		where: { databaseConfigId, OR: [{ status: { in: ["open", "acknowledged"] } }, { lastSeenAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60_000) } }] },
		select: { id: true, dedupeKey: true, kind: true, signal: true, entity: true, dimension: true, severity: true, status: true, lastSeenAt: true, alertedAt: true, alertedSeverity: true },
		take: 2000,
	});
}

export type TenantPlace = { organisationId: string; projectId: string; databaseConfigId: string };

/** Writes a plan; returns the ids of findings by key, for the alerts. */
export async function applyFindingPlan(place: TenantPlace, plan: FindingPlan, now: Date): Promise<Map<string, string>> {
	const ids = new Map<string, string>();
	const { databaseConfigId } = place;
	for (const d of plan.create) {
		const row = await prisma.behaviorFinding.upsert({
			where: { databaseConfigId_dedupeKey: { databaseConfigId, dedupeKey: d.key } },
			create: {
				...place,
				dedupeKey: d.key,
				kind: d.kind,
				category: d.category,
				signal: d.signal,
				entity: d.entity.slice(0, 256),
				dimension: d.dimension.slice(0, 128),
				severity: d.severity,
				value: d.value,
				evidence: d.evidence as object,
				firstSeenAt: new Date(d.at),
				lastSeenAt: now,
			},
			// Already there but not among the stored findings the plan saw: a
			// finding resolved more than a week ago that has come back. It is
			// reopened, as a recurrence would be.
			update: {
				status: "open",
				severity: d.severity,
				value: d.value,
				evidence: d.evidence as object,
				firstSeenAt: new Date(d.at),
				lastSeenAt: now,
				occurrences: { increment: 1 },
				statusChangedAt: now,
				statusByUserId: null,
			},
			select: { id: true },
		});
		ids.set(d.key, row.id);
	}
	for (const d of plan.refresh) {
		await prisma.behaviorFinding.updateMany({
			where: { id: d.id, databaseConfigId, status: { in: ["open", "acknowledged"] } },
			data: { severity: d.severity, value: d.value, evidence: d.evidence as object, lastSeenAt: now, occurrences: { increment: 1 } },
		});
		ids.set(d.key, d.id);
	}
	for (const d of plan.reopen) {
		await prisma.behaviorFinding.updateMany({
			where: { id: d.id, databaseConfigId, status: "resolved" },
			data: { status: "open", severity: d.severity, value: d.value, evidence: d.evidence as object, firstSeenAt: new Date(d.at), lastSeenAt: now, occurrences: { increment: 1 }, statusChangedAt: now, statusByUserId: null },
		});
		ids.set(d.key, d.id);
	}
	if (plan.resolve.length) {
		await prisma.behaviorFinding.updateMany({
			where: { id: { in: plan.resolve }, databaseConfigId, status: { in: ["open", "acknowledged"] } },
			data: { status: "resolved", statusChangedAt: now, statusByUserId: null },
		});
	}
	return ids;
}

export async function markAlerted(databaseConfigId: string, id: string, severity: BehaviorSeverity, now: Date): Promise<void> {
	await prisma.behaviorFinding.updateMany({ where: { id, databaseConfigId }, data: { alertedAt: now, alertedSeverity: severity } });
}
