// SHIELD: model testing and oversight — the stored records.
//
// Every read and write names the database config (environment) the request
// resolved to: a record in another one is not found, and a config id in a
// request body is never used. A sign-off step is applied only while the
// validation is still in the status it was read in, so two people acting at
// once cannot both move it. Findings linked as corrective actions must be the
// environment's own.

import { Prisma } from "@prisma/client";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { describeKey } from "@/lib/platform/governance/inventory/keys";
import type { DiscriminationRecord } from "./discrimination";
import type { DriftLevel } from "./drift";
import type { CreateInput } from "./input";
import { addDays, defaultCadence, resolves, toDay } from "./schedule";
import {
	DEFAULT_CADENCE_KEY,
	LIMITS,
	type Attachment,
	type Cadence,
	type ComplianceReviewView,
	type ComplaintView,
	type MaterialChangeView,
	type MonitoringView,
	type ProxyAnalysis,
	type Register,
	type RegisterView,
	type RegulatoryActionView,
	type ValidationAction,
	type ValidationFields,
	type ValidationStatus,
	type ValidationView,
} from "./types";
import { applyStep, editable } from "./workflow";

export type Refusal = { err: string; status: 400 | 403 | 404 | 409 };
type Row = Record<string, any>;

/** The Prisma delegate behind each register. */
type Delegate = {
	findMany(args: Row): Promise<Row[]>;
	findFirst(args: Row): Promise<Row | null>;
	create(args: Row): Promise<Row>;
	createMany(args: Row): Promise<{ count: number }>;
	updateMany(args: Row): Promise<{ count: number }>;
	deleteMany(args: Row): Promise<{ count: number }>;
};

export const MODELS: Record<Register, string> = {
	validations: "modelValidation",
	monitoring: "modelMonitoringEntry",
	"material-changes": "modelMaterialChange",
	"compliance-reviews": "modelComplianceReview",
	"regulatory-actions": "aiRegulatoryAction",
	complaints: "aiConsumerComplaint",
};

/** Each register's date, which orders it (newest first). */
export const DATE_FIELD: Record<Register, string> = {
	validations: "validatedOn",
	monitoring: "measuredOn",
	"material-changes": "changedOn",
	"compliance-reviews": "reviewedOn",
	"regulatory-actions": "openedOn",
	complaints: "receivedOn",
};

const DAY_FIELDS = new Set(["validatedOn", "measuredOn", "changedOn", "revalidateBy", "reviewedOn", "openedOn", "closedOn", "receivedOn", "resolvedOn"]);
/** Nullable JSON columns: Prisma clears one with DbNull, not null. */
const JSON_FIELDS = new Set(["discrimination", "proxy"]);

const delegate = (register: Register) => (prisma as unknown as Record<string, Delegate>)[MODELS[register]];

const day = (value: unknown): string | null => (value instanceof Date ? toDay(value) : typeof value === "string" ? value.slice(0, 10) : null);
const iso = (value: unknown): string | null => (value instanceof Date ? value.toISOString() : typeof value === "string" ? value : null);
const asDate = (value: string) => new Date(`${value}T00:00:00.000Z`);

/** Day strings to dates, and a cleared JSON column to DbNull, for the database. */
function toDb(fields: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(fields)) out[k] = DAY_FIELDS.has(k) && typeof v === "string" ? asDate(v) : JSON_FIELDS.has(k) && v === null ? Prisma.DbNull : v;
	return out;
}

const base = (r: Row) => ({
	id: r.id as string,
	assetKey: r.assetKey as string,
	assetName: (r.assetName as string) || describeKey(r.assetKey).name,
	createdByUserId: (r.createdByUserId as string | null) ?? null,
	createdAt: iso(r.createdAt) ?? "",
	updatedAt: iso(r.updatedAt) ?? "",
});

export function validationView(r: Row): ValidationView {
	return {
		...base(r),
		validatedOn: day(r.validatedOn) ?? "",
		kind: r.kind,
		method: r.method,
		performedBy: r.performedBy ?? "",
		independent: !!r.independent,
		scope: r.scope ?? [],
		scopeOther: r.scopeOther ?? "",
		methodology: r.methodology ?? "",
		results: r.results ?? "",
		materialDifferences: !!r.materialDifferences,
		materialDifferencesNotes: r.materialDifferencesNotes ?? "",
		decision: r.decision ?? null,
		decisionNotes: r.decisionNotes ?? "",
		findingIds: r.findingIds ?? [],
		attachments: (Array.isArray(r.attachments) ? r.attachments : []) as Attachment[],
		discrimination: (r.discrimination ?? null) as DiscriminationRecord | null,
		proxy: (r.proxy ?? null) as ProxyAnalysis | null,
		status: r.status as ValidationStatus,
		submittedByUserId: r.submittedByUserId ?? null,
		submittedAt: iso(r.submittedAt),
		signedOffByUserId: r.signedOffByUserId ?? null,
		signedOffAt: iso(r.signedOffAt),
		signOffNotes: r.signOffNotes ?? "",
	};
}

const VIEWS: { [K in Register]: (r: Row) => RegisterView[K] } = {
	validations: validationView,
	monitoring: (r): MonitoringView => ({
		...base(r),
		measuredOn: day(r.measuredOn) ?? "",
		metric: r.metric ?? "psi",
		variable: r.variable ?? "",
		value: r.value,
		warnAt: r.warnAt,
		actAt: r.actAt,
		level: r.level as DriftLevel,
		baselineLabel: r.baselineLabel ?? "",
		currentLabel: r.currentLabel ?? "",
		bins: Array.isArray(r.bins) ? r.bins : [],
		notes: r.notes ?? "",
	}),
	"material-changes": (r): MaterialChangeView => ({
		...base(r),
		changedOn: day(r.changedOn) ?? "",
		kinds: r.kinds ?? [],
		description: r.description ?? "",
		revalidateBy: day(r.revalidateBy) ?? "",
		resolvedByValidationId: r.resolvedByValidationId ?? null,
		resolvedAt: iso(r.resolvedAt),
	}),
	"compliance-reviews": (r): ComplianceReviewView => ({
		...base(r),
		reviewedOn: day(r.reviewedOn) ?? "",
		reviewer: r.reviewer ?? "",
		laws: r.laws ?? [],
		lawsOther: r.lawsOther ?? "",
		conclusion: r.conclusion,
		notes: r.notes ?? "",
		findingIds: r.findingIds ?? [],
	}),
	"regulatory-actions": (r): RegulatoryActionView => ({
		...base(r),
		actionType: r.actionType,
		jurisdiction: r.jurisdiction ?? "",
		openedOn: day(r.openedOn) ?? "",
		closedOn: day(r.closedOn),
		status: r.status,
		reference: r.reference ?? "",
		summary: r.summary ?? "",
	}),
	complaints: (r): ComplaintView => ({
		...base(r),
		externalRef: r.externalRef,
		receivedOn: day(r.receivedOn) ?? "",
		category: r.category,
		outcome: r.outcome,
		remediation: r.remediation ?? "",
		resolvedOn: day(r.resolvedOn),
	}),
};

export function viewOf<K extends Register>(register: K, row: Row): RegisterView[K] {
	return VIEWS[register](row);
}

// ---------------------------------------------------------------- reads

/** A register's records in the environment, newest first; one asset's with assetKey. */
export async function listRecords<K extends Register>(tenantId: string, register: K, assetKey?: string | string[]): Promise<RegisterView[K][]> {
	const where: Row = { databaseConfigId: tenantId };
	if (typeof assetKey === "string") where.assetKey = assetKey;
	else if (Array.isArray(assetKey)) where.assetKey = { in: assetKey };
	const rows = await delegate(register).findMany({ where, orderBy: [{ [DATE_FIELD[register]]: "desc" }, { createdAt: "desc" }], take: LIMITS.list });
	return rows.map((r) => viewOf(register, r));
}

export async function getRecord<K extends Register>(tenantId: string, register: K, id: string): Promise<RegisterView[K] | null> {
	const row = await delegate(register).findFirst({ where: { id, databaseConfigId: tenantId } });
	return row ? viewOf(register, row) : null;
}

// ---------------------------------------------------------------- cadence

export type Cadences = { fallback: Cadence; byAsset: Map<string, Cadence> };

export async function readCadences(tenantId: string): Promise<Cadences> {
	const rows = await prisma.modelValidationCadence.findMany({ where: { databaseConfigId: tenantId } });
	const fallbackRow = rows.find((r) => r.assetKey === DEFAULT_CADENCE_KEY);
	const fallback: Cadence = fallbackRow ? { months: fallbackRow.months, revalidateDays: fallbackRow.revalidateDays, custom: false } : defaultCadence();
	const byAsset = new Map<string, Cadence>();
	for (const r of rows) if (r.assetKey !== DEFAULT_CADENCE_KEY) byAsset.set(r.assetKey, { months: r.months, revalidateDays: r.revalidateDays, custom: true });
	return { fallback, byAsset };
}

export const cadenceOf = (cadences: Cadences, assetKey: string): Cadence => cadences.byAsset.get(assetKey) ?? cadences.fallback;

/** Sets the environment's default ("*") or one asset's cadence; clear removes an asset's own. */
export async function setCadence(tenantId: string, input: { assetKey: string; months: number | null; revalidateDays: number | null; clear: boolean }, userId: string): Promise<Cadences> {
	if (input.clear) {
		await prisma.modelValidationCadence.deleteMany({ where: { databaseConfigId: tenantId, assetKey: input.assetKey } });
	} else {
		const current = await readCadences(tenantId);
		const revalidateDays = input.revalidateDays ?? cadenceOf(current, input.assetKey).revalidateDays;
		await prisma.modelValidationCadence.upsert({
			where: { databaseConfigId_assetKey: { databaseConfigId: tenantId, assetKey: input.assetKey } },
			create: { databaseConfigId: tenantId, assetKey: input.assetKey, months: input.months ?? current.fallback.months, revalidateDays, updatedByUserId: userId },
			update: { months: input.months ?? undefined, revalidateDays, updatedByUserId: userId },
		});
	}
	return readCadences(tenantId);
}

// ---------------------------------------------------------------- findings

/** The environment's findings a record may link to as corrective actions: id, title and status. */
export async function findingOptions(tenantId: string): Promise<{ id: string; title: string; status: string }[]> {
	const rows = await prisma.complianceFinding.findMany({ where: { databaseConfigId: tenantId }, select: { id: true, title: true, status: true }, orderBy: { createdAt: "desc" }, take: 300 });
	return rows.map((r) => ({ id: r.id, title: r.title, status: r.status }));
}

/** The ids that are not findings of this environment. */
async function foreignFindings(tenantId: string, ids: unknown): Promise<string[]> {
	if (!Array.isArray(ids) || !ids.length) return [];
	const found = await prisma.complianceFinding.findMany({ where: { databaseConfigId: tenantId, id: { in: ids as string[] } }, select: { id: true } });
	const mine = new Set(found.map((f) => f.id));
	return (ids as string[]).filter((id) => !mine.has(id));
}

// ---------------------------------------------------------------- writes

const isUnique = (err: unknown) => (err as { code?: string } | null)?.code === "P2002";

export async function createRecord<K extends Register>(
	tenantId: string,
	register: K,
	input: CreateInput & { assetName?: string },
	userId: string
): Promise<[Refusal | null, RegisterView[K] | null]> {
	const m = getMessage();
	if ((await foreignFindings(tenantId, input.fields.findingIds)).length) return [{ err: m.MODEL_TESTING_UNKNOWN_FINDING, status: 400 }, null];
	const data: Row = {
		databaseConfigId: tenantId,
		assetKey: input.assetKey,
		assetName: (input.assetName || "").slice(0, LIMITS.shortText),
		createdByUserId: userId,
		updatedByUserId: userId,
		...toDb(input.fields),
	};
	if (register === "monitoring" && input.drift) {
		Object.assign(data, { metric: "psi", value: input.drift.value, warnAt: input.drift.warnAt, actAt: input.drift.actAt, level: input.drift.level, bins: input.drift.bins });
	}
	if (register === "material-changes" && !input.fields.revalidateBy) {
		const cadence = cadenceOf(await readCadences(tenantId), input.assetKey);
		data.revalidateBy = asDate(addDays(input.fields.changedOn as string, cadence.revalidateDays));
	}
	if (register === "regulatory-actions" && input.fields.closedOn && !input.fields.status) data.status = "closed";
	try {
		const row = await delegate(register).create({ data });
		return [null, viewOf(register, row)];
	} catch (err) {
		if (isUnique(err)) return [{ err: m.MODEL_TESTING_DUPLICATE_REF, status: 409 }, null];
		throw err;
	}
}

/** Imports complaints for one asset; a reference already recorded for it is skipped. */
export async function importComplaints(tenantId: string, assetKey: string, rows: Record<string, unknown>[], userId: string, assetName = ""): Promise<{ created: number; skipped: number }> {
	const seen = new Set<string>();
	const data = rows
		.filter((r) => {
			const ref = r.externalRef as string;
			if (seen.has(ref)) return false;
			seen.add(ref);
			return true;
		})
		.map((r) => ({ databaseConfigId: tenantId, assetKey, assetName: assetName.slice(0, LIMITS.shortText), createdByUserId: userId, updatedByUserId: userId, ...toDb(r) }));
	const { count } = await delegate("complaints").createMany({ data, skipDuplicates: true });
	return { created: count, skipped: rows.length - count };
}

export type Saved<K extends Register> = { before: RegisterView[K]; after: RegisterView[K]; changed: string[] };

export async function updateRecord<K extends Register>(tenantId: string, register: K, id: string, fields: Record<string, unknown>, userId: string): Promise<[Refusal | null, Saved<K> | null]> {
	const m = getMessage();
	const row = await delegate(register).findFirst({ where: { id, databaseConfigId: tenantId } });
	if (!row) return [{ err: m.MODEL_TESTING_NOT_FOUND, status: 404 }, null];
	const before = viewOf(register, row);
	if (register === "validations" && !editable(row.status)) return [{ err: m.MODEL_TESTING_NOT_EDITABLE, status: 409 }, null];
	if ((await foreignFindings(tenantId, fields.findingIds)).length) return [{ err: m.MODEL_TESTING_UNKNOWN_FINDING, status: 400 }, null];
	const data: Row = toDb(fields);
	if (register === "monitoring" && ("warnAt" in fields || "actAt" in fields)) {
		const warnAt = (fields.warnAt as number | undefined) ?? row.warnAt;
		const actAt = (fields.actAt as number | undefined) ?? row.actAt;
		if (actAt < warnAt) return [{ err: m.MODEL_TESTING_INVALID_FIELD(m.MODEL_TESTING_FIELD_LABELS.actAt), status: 400 }, null];
		const { driftLevel } = await import("./drift");
		data.level = driftLevel(row.value, warnAt, actAt);
	}
	// Dates that must stay in order, against what is stored.
	const merged = { ...before, ...fields } as Record<string, unknown>;
	const order: [string, string][] = [
		["openedOn", "closedOn"],
		["receivedOn", "resolvedOn"],
		["changedOn", "revalidateBy"],
	];
	for (const [from, to] of order) {
		if (typeof merged[from] === "string" && typeof merged[to] === "string" && (merged[to] as string) < (merged[from] as string)) {
			return [{ err: m.MODEL_TESTING_INVALID_FIELD(m.MODEL_TESTING_FIELD_LABELS[to] || to), status: 400 }, null];
		}
	}
	const changed = Object.keys(fields).filter((k) => JSON.stringify((before as Record<string, unknown>)[k] ?? null) !== JSON.stringify(fields[k] ?? null));
	if (!changed.length) return [null, { before, after: before, changed }];
	const where: Row = { id, databaseConfigId: tenantId };
	if (register === "validations") where.status = row.status;
	const { count } = await delegate(register).updateMany({ where, data: { ...data, updatedByUserId: userId } });
	if (!count) return [{ err: m.MODEL_TESTING_CHANGED_MEANWHILE, status: 409 }, null];
	const after = await getRecord(tenantId, register, id);
	return [null, { before, after: after ?? before, changed }];
}

export type StepResult = { before: ValidationView; after: ValidationView; resolvedChanges: string[] };

/** One step of a validation's sign-off. Signing off a validation after a material change resolves the changes it covers. */
export async function stepValidation(tenantId: string, id: string, action: ValidationAction, notes: string, userId: string, now = new Date()): Promise<[Refusal | null, StepResult | null]> {
	const m = getMessage();
	const row = await prisma.modelValidation.findFirst({ where: { id, databaseConfigId: tenantId } });
	if (!row) return [{ err: m.MODEL_TESTING_NOT_FOUND, status: 404 }, null];
	const before = validationView(row);
	const fields: ValidationFields = before;
	const [refusal, step] = applyStep({ status: before.status, createdByUserId: before.createdByUserId, submittedByUserId: before.submittedByUserId, fields }, action, userId, now, notes);
	if (refusal || !step) return [refusal, null];
	const { count } = await prisma.modelValidation.updateMany({ where: { id, databaseConfigId: tenantId, status: before.status }, data: { ...step.patch, updatedByUserId: userId } });
	if (!count) return [{ err: m.MODEL_TESTING_CHANGED_MEANWHILE, status: 409 }, null];
	const after = (await getRecord(tenantId, "validations", id)) ?? before;
	const resolvedChanges: string[] = [];
	if (step.to === "signed_off") {
		const open = await prisma.modelMaterialChange.findMany({ where: { databaseConfigId: tenantId, assetKey: after.assetKey, resolvedAt: null } });
		for (const change of open) if (resolves(after, { changedOn: day(change.changedOn) ?? "" })) resolvedChanges.push(change.id);
		if (resolvedChanges.length) {
			await prisma.modelMaterialChange.updateMany({ where: { databaseConfigId: tenantId, id: { in: resolvedChanges }, resolvedAt: null }, data: { resolvedByValidationId: id, resolvedAt: now } });
		}
	}
	return [null, { before, after, resolvedChanges }];
}

/**
 * Deletes a record made in error. A validation only while a draft; a material
 * change only while unresolved. Everything else may be deleted; the audit log
 * keeps that it was.
 */
export async function deleteRecord<K extends Register>(tenantId: string, register: K, id: string): Promise<[Refusal | null, RegisterView[K] | null]> {
	const m = getMessage();
	const row = await delegate(register).findFirst({ where: { id, databaseConfigId: tenantId } });
	if (!row) return [{ err: m.MODEL_TESTING_NOT_FOUND, status: 404 }, null];
	if (register === "validations" && row.status !== "draft") return [{ err: m.MODEL_TESTING_DELETE_REFUSED, status: 409 }, null];
	if (register === "material-changes" && row.resolvedAt) return [{ err: m.MODEL_TESTING_DELETE_REFUSED, status: 409 }, null];
	const where: Row = { id, databaseConfigId: tenantId };
	if (register === "validations") where.status = "draft";
	const { count } = await delegate(register).deleteMany({ where });
	if (!count) return [{ err: m.MODEL_TESTING_CHANGED_MEANWHILE, status: 409 }, null];
	return [null, viewOf(register, row)];
}
