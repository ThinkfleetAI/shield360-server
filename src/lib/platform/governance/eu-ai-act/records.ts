// SHIELD: EU AI Act — the stored records.
//
// Every read and write names the database config (environment) the request
// resolved to; a record in another environment is not found, and a config id
// in a request body is never used. Literacy records name organisation members
// by user id, checked against the environment's own organisation.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { describeKey } from "@/lib/platform/governance/inventory/keys";
import { textNames, type PersonIdentity } from "@/lib/platform/governance/inventory/records";
import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";
import { scopeAssets } from "@/lib/platform/governance/impact/scope";
import { organisationOfTenant } from "@/lib/platform/governance/management-system/members";
import { isLate, isOverdue, reportingDeadline, deadlineRule } from "./deadlines";
import { incidentRefusal, systemRefusal, type IncidentCreate, type IncidentPatch, type LiteracyCreate, type LiteracyCsvRow, type ProfileInput, type SystemChange } from "./input";
import {
	ANNEX_IV_ITEMS,
	INCIDENT_LIMITS,
	LITERACY_LIMITS,
	LITERACY_TARGET_PERCENT,
	LITERACY_VALIDITY_DAYS,
	TRANSPARENCY_KEYS,
	emptyEuProfile,
	isAnnexIiiArea,
	isEuRole,
	isIncidentCategory,
	isIncidentStatus,
	isLiteracyKind,
	isReporterRole,
	isRiskClass,
	isSystemRole,
	type AnnexIvItem,
	type EuProfile,
	type EuSystem,
	type Incident,
	type LiteracyCoverage,
	type LiteracyRecord,
	type Transparency,
} from "./types";

const DAY_MS = 86_400_000;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export type Refusal = { err: string; status: 400 | 403 | 404 | 409 };

// ---------------------------------------------------------------- profile

type ProfileRow = { roles: string[]; publicBody: boolean; outsideEu: boolean; gpaiSystemicRisk: boolean; updatedAt: Date };
const PROFILE_SELECT = { roles: true, publicBody: true, outsideEu: true, gpaiSystemicRisk: true, updatedAt: true } as const;

export function toProfile(row: ProfileRow | null): EuProfile {
	if (!row) return emptyEuProfile();
	return {
		configured: true,
		roles: row.roles.filter(isEuRole),
		publicBody: row.publicBody,
		outsideEu: row.outsideEu,
		gpaiSystemicRisk: row.gpaiSystemicRisk,
		updatedAt: row.updatedAt.toISOString(),
	};
}

export async function readProfile(tenantId: string): Promise<EuProfile> {
	const row = (await prisma.euAiActProfile.findUnique({ where: { databaseConfigId: tenantId }, select: PROFILE_SELECT })) as ProfileRow | null;
	return toProfile(row);
}

export async function saveProfile(tenantId: string, input: ProfileInput, userId: string): Promise<{ before: EuProfile; after: EuProfile }> {
	const before = await readProfile(tenantId);
	const data = { ...input, updatedByUserId: userId };
	const row = (await prisma.euAiActProfile.upsert({
		where: { databaseConfigId: tenantId },
		create: { databaseConfigId: tenantId, ...data },
		update: data,
		select: PROFILE_SELECT,
	})) as ProfileRow;
	return { before, after: toProfile(row) };
}

// ---------------------------------------------------------------- systems

export type SystemRow = {
	assetKey: string;
	assetName: string;
	riskClass: string;
	systemRole: string;
	annexIiiArea: string | null;
	annexI: boolean;
	creditOrInsurance: boolean;
	rationale: string;
	transparency: unknown;
	euDatabaseId: string;
	docRefs: unknown;
	reviewedAt: Date | null;
	updatedAt: Date;
};
const SYSTEM_SELECT = {
	assetKey: true,
	assetName: true,
	riskClass: true,
	systemRole: true,
	annexIiiArea: true,
	annexI: true,
	creditOrInsurance: true,
	rationale: true,
	transparency: true,
	euDatabaseId: true,
	docRefs: true,
	reviewedAt: true,
	updatedAt: true,
} as const;

function storedTransparency(value: unknown): Transparency {
	const out: Transparency = {};
	if (!value || typeof value !== "object" || Array.isArray(value)) return out;
	for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
		if ((TRANSPARENCY_KEYS as readonly string[]).includes(k) && typeof v === "boolean") out[k as keyof Transparency] = v;
	}
	return out;
}

function storedDocRefs(value: unknown): Partial<Record<AnnexIvItem, string>> {
	const out: Partial<Record<AnnexIvItem, string>> = {};
	if (!value || typeof value !== "object" || Array.isArray(value)) return out;
	for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
		if ((ANNEX_IV_ITEMS as readonly string[]).includes(k) && typeof v === "string" && v.trim()) out[k as AnnexIvItem] = v;
	}
	return out;
}

export type AssetInfo = { name: string; type: string; inInventory: boolean; purpose?: string; riskRated?: boolean };

/** What a system takes from its inventory asset. */
export function assetInfo(a: Pick<InventoryAsset, "name" | "type" | "record">): AssetInfo {
	return { name: a.name, type: a.type, inInventory: true, purpose: (a.record?.purpose || a.record?.useCase || "").trim(), riskRated: !!a.record?.riskRating };
}

export function toSystem(assetKey: string, row: SystemRow | null, asset: AssetInfo): EuSystem {
	return {
		assetKey,
		assetName: asset.name || row?.assetName || describeKey(assetKey).name,
		assetType: asset.type,
		inInventory: asset.inInventory,
		purpose: asset.purpose ?? "",
		riskRated: !!asset.riskRated,
		riskClass: row && isRiskClass(row.riskClass) ? row.riskClass : "unclassified",
		systemRole: row && isSystemRole(row.systemRole) ? row.systemRole : "deployer",
		annexIiiArea: row && isAnnexIiiArea(row.annexIiiArea) ? row.annexIiiArea : null,
		annexI: !!row?.annexI,
		creditOrInsurance: !!row?.creditOrInsurance,
		rationale: row?.rationale ?? "",
		transparency: storedTransparency(row?.transparency),
		euDatabaseId: row?.euDatabaseId ?? "",
		docRefs: storedDocRefs(row?.docRefs),
		reviewedAt: iso(row?.reviewedAt),
		updatedAt: iso(row?.updatedAt),
	};
}

export async function readSystemRows(tenantId: string): Promise<SystemRow[]> {
	return (await prisma.euAiActSystem.findMany({ where: { databaseConfigId: tenantId }, select: SYSTEM_SELECT, orderBy: { assetKey: "asc" }, take: 5000 })) as SystemRow[];
}

/**
 * The AI systems to classify: every in-scope inventory asset (an application,
 * an agent, or a high-risk tool in use; impact/scope.ts), and every asset
 * someone classified, unless the inventory now says it is retired or
 * rejected. Without the inventory, what was classified.
 */
export function mergeSystems(rows: SystemRow[], assets: InventoryAsset[] | null): EuSystem[] {
	const byKey = new Map(rows.map((r) => [r.assetKey, r]));
	const out: EuSystem[] = [];
	const seen = new Set<string>();
	if (assets) {
		for (const a of scopeAssets(assets)) {
			seen.add(a.key);
			out.push(toSystem(a.key, byKey.get(a.key) ?? null, assetInfo(a)));
		}
	}
	const known = new Map((assets ?? []).map((a) => [a.key, a]));
	for (const row of rows) {
		if (seen.has(row.assetKey)) continue;
		const a = known.get(row.assetKey);
		if (a && (a.status === "retired" || a.status === "rejected")) continue;
		out.push(toSystem(row.assetKey, row, a ? assetInfo(a) : { name: "", type: describeKey(row.assetKey).type, inInventory: false }));
	}
	return out.sort((x, y) => x.assetName.localeCompare(y.assetName) || x.assetKey.localeCompare(y.assetKey));
}

export type SystemSaved = { before: EuSystem; after: EuSystem; changed: string[] };

export async function saveSystem(tenantId: string, change: SystemChange, asset: AssetInfo, userId: string): Promise<[Refusal | null, SystemSaved | null]> {
	const key = { databaseConfigId: tenantId, assetKey: change.assetKey };
	const existing = (await prisma.euAiActSystem.findUnique({ where: { databaseConfigId_assetKey: key }, select: SYSTEM_SELECT })) as SystemRow | null;
	const before = toSystem(change.assetKey, existing, asset);
	const after: EuSystem = { ...before };
	const changed: string[] = [];
	for (const [field, value] of Object.entries(change.patch)) {
		if (field === "reviewedAt") continue;
		const current = (before as Record<string, unknown>)[field];
		if (JSON.stringify(value) === JSON.stringify(current)) continue;
		(after as Record<string, unknown>)[field] = value;
		changed.push(field);
	}
	if (change.patch.reviewedAt) changed.push("reviewedAt");
	const refusal = systemRefusal(after);
	if (refusal) return [{ err: refusal, status: 400 }, null];
	if (!changed.length) return [null, { before, after: before, changed }];
	const data = {
		assetName: asset.name || before.assetName,
		riskClass: after.riskClass,
		systemRole: after.systemRole,
		annexIiiArea: after.annexIiiArea,
		annexI: after.annexI,
		creditOrInsurance: after.creditOrInsurance,
		rationale: after.rationale,
		transparency: after.transparency as object,
		euDatabaseId: after.euDatabaseId,
		docRefs: after.docRefs as object,
		...(change.patch.reviewedAt ? { reviewedAt: change.patch.reviewedAt } : {}),
		updatedByUserId: userId,
	};
	const row = (await prisma.euAiActSystem.upsert({ where: { databaseConfigId_assetKey: key }, create: { ...key, ...data }, update: data, select: SYSTEM_SELECT })) as SystemRow;
	return [null, { before, after: toSystem(change.assetKey, row, asset), changed }];
}

// ---------------------------------------------------------------- Art. 73 incidents

type IncidentRow = {
	id: string;
	assetKey: string;
	assetName: string;
	title: string;
	summary: string;
	category: string;
	widespread: boolean;
	reporterRole: string;
	awareAt: Date;
	deadlineAt: Date;
	status: string;
	providerInformedAt: Date | null;
	initialReportAt: Date | null;
	reportSentAt: Date | null;
	authority: string;
	reference: string;
	correctiveAction: string;
	createdByUserId: string | null;
	createdAt: Date;
	updatedAt: Date;
};
export const INCIDENT_SELECT = {
	id: true,
	assetKey: true,
	assetName: true,
	title: true,
	summary: true,
	category: true,
	widespread: true,
	reporterRole: true,
	awareAt: true,
	deadlineAt: true,
	status: true,
	providerInformedAt: true,
	initialReportAt: true,
	reportSentAt: true,
	authority: true,
	reference: true,
	correctiveAction: true,
	createdByUserId: true,
	createdAt: true,
	updatedAt: true,
} as const;

export function toIncident(row: IncidentRow, now: Date): Incident {
	const category = isIncidentCategory(row.category) ? row.category : "health";
	const status = isIncidentStatus(row.status) ? row.status : "open";
	const rule = deadlineRule(category, row.widespread);
	return {
		id: row.id,
		assetKey: row.assetKey,
		assetName: row.assetName || describeKey(row.assetKey).name,
		title: row.title,
		summary: row.summary,
		category,
		widespread: row.widespread,
		reporterRole: isReporterRole(row.reporterRole) ? row.reporterRole : "deployer",
		awareAt: row.awareAt.toISOString(),
		deadlineAt: row.deadlineAt.toISOString(),
		deadlineBasis: rule.basis,
		deadlineDays: rule.days,
		status,
		providerInformedAt: iso(row.providerInformedAt),
		initialReportAt: iso(row.initialReportAt),
		reportSentAt: iso(row.reportSentAt),
		authority: row.authority,
		reference: row.reference,
		correctiveAction: row.correctiveAction,
		overdue: isOverdue({ ...row, status }, now),
		late: isLate(row),
		createdByUserId: row.createdByUserId,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

export async function listIncidents(tenantId: string, now = new Date()): Promise<Incident[]> {
	const rows = (await prisma.aiSeriousIncident.findMany({
		where: { databaseConfigId: tenantId },
		select: INCIDENT_SELECT,
		orderBy: { awareAt: "desc" },
		take: INCIDENT_LIMITS.list,
	})) as IncidentRow[];
	return rows.map((r) => toIncident(r, now));
}

export async function getIncident(tenantId: string, id: string, now = new Date()): Promise<Incident | null> {
	const row = (await prisma.aiSeriousIncident.findFirst({ where: { id, databaseConfigId: tenantId }, select: INCIDENT_SELECT })) as IncidentRow | null;
	return row ? toIncident(row, now) : null;
}

export async function createIncident(tenantId: string, input: IncidentCreate, assetName: string, userId: string, now = new Date()): Promise<Incident> {
	const row = (await prisma.aiSeriousIncident.create({
		data: {
			databaseConfigId: tenantId,
			...input,
			assetName,
			deadlineAt: reportingDeadline(input.awareAt, input.category, input.widespread),
			status: "open",
			createdByUserId: userId,
			updatedByUserId: userId,
		},
		select: INCIDENT_SELECT,
	})) as IncidentRow;
	return toIncident(row, now);
}

export type IncidentSaved = { before: Incident; after: Incident; changed: string[] };

/**
 * Applies a change, only if nobody changed the incident since it was read.
 * A report date moves an open incident to reported (initial or complete)
 * unless the change names a status; the deadline is worked out again from
 * the category and awareness time.
 */
export async function updateIncident(tenantId: string, id: string, patch: IncidentPatch, userId: string, now = new Date()): Promise<[Refusal | null, IncidentSaved | null]> {
	const m = getMessage();
	const row = (await prisma.aiSeriousIncident.findFirst({ where: { id, databaseConfigId: tenantId }, select: INCIDENT_SELECT })) as IncidentRow | null;
	if (!row) return [{ err: m.EU_INCIDENT_NOT_FOUND, status: 404 }, null];
	const before = toIncident(row, now);
	const next: IncidentRow = { ...row };
	const changed: string[] = [];
	for (const [field, value] of Object.entries(patch)) {
		const current = (row as Record<string, unknown>)[field];
		const same = value instanceof Date || current instanceof Date ? (value as Date | null)?.getTime?.() === (current as Date | null)?.getTime?.() : value === current;
		if (same) continue;
		(next as Record<string, unknown>)[field] = value;
		changed.push(field);
	}
	if (!changed.length) return [null, { before, after: before, changed }];
	if (!patch.status && next.status === "open") {
		if (next.reportSentAt) next.status = "reported";
		else if (next.initialReportAt) next.status = "reported_initial";
		if (next.status !== "open") changed.push("status");
	}
	const status = isIncidentStatus(next.status) ? next.status : "open";
	const category = isIncidentCategory(next.category) ? next.category : "health";
	const refusal = incidentRefusal({ awareAt: next.awareAt, status, initialReportAt: next.initialReportAt, reportSentAt: next.reportSentAt, providerInformedAt: next.providerInformedAt });
	if (refusal) return [{ err: refusal, status: 400 }, null];
	const deadlineAt = reportingDeadline(next.awareAt, category, next.widespread);
	const { count } = await prisma.aiSeriousIncident.updateMany({
		where: { id, databaseConfigId: tenantId, updatedAt: row.updatedAt },
		data: {
			title: next.title,
			summary: next.summary,
			category,
			widespread: next.widespread,
			reporterRole: next.reporterRole,
			awareAt: next.awareAt,
			deadlineAt,
			status,
			providerInformedAt: next.providerInformedAt,
			initialReportAt: next.initialReportAt,
			reportSentAt: next.reportSentAt,
			authority: next.authority,
			reference: next.reference,
			correctiveAction: next.correctiveAction,
			updatedByUserId: userId,
		},
	});
	if (count !== 1) return [{ err: m.EU_CHANGED_MEANWHILE, status: 409 }, null];
	const saved = (await prisma.aiSeriousIncident.findFirst({ where: { id, databaseConfigId: tenantId }, select: INCIDENT_SELECT })) as IncidentRow | null;
	return [null, { before, after: saved ? toIncident(saved, now) : before, changed: Array.from(new Set(changed)) }];
}

// The title, summary, authority, reference and corrective action are free
// text that may name a person. A person export includes every incident whose
// text names them; erasure clears that text (the title becomes a neutral one)
// and keeps the incident, its dates and its deadline.
const INCIDENT_PERSON_FIELDS = ["title", "summary", "authority", "reference", "correctiveAction"] as const;

function searchable(identity: PersonIdentity): string[] {
	return Array.from(new Set([...identity.names, ...identity.emails].map((v) => v.trim()).filter((v) => v.length >= 3)));
}

export async function incidentsNamingPerson(configIds: string[], identity: PersonIdentity) {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return [];
	const rows = await prisma.aiSeriousIncident.findMany({
		where: {
			databaseConfigId: { in: configIds },
			OR: identities.flatMap((value) => INCIDENT_PERSON_FIELDS.map((field) => ({ [field]: { contains: value, mode: "insensitive" as const } }))),
		},
		select: { ...INCIDENT_SELECT, databaseConfigId: true },
	});
	return rows.filter((row) => INCIDENT_PERSON_FIELDS.some((field) => textNames(row[field], identities)));
}

export async function eraseIncidentsNamingPerson(configIds: string[], identity: PersonIdentity): Promise<number> {
	const identities = searchable(identity);
	const rows = await incidentsNamingPerson(configIds, identity);
	let changed = 0;
	for (const row of rows) {
		const data: Record<string, string> = {};
		for (const field of INCIDENT_PERSON_FIELDS) {
			if (textNames(row[field], identities)) data[field] = field === "title" ? getMessage().EU_INCIDENT_TITLE_ERASED : "";
		}
		if (!Object.keys(data).length) continue;
		await prisma.aiSeriousIncident.update({ where: { id: row.id }, data });
		changed += 1;
	}
	return changed;
}

// ---------------------------------------------------------------- Art. 4 literacy

type LiteracyRow = { id: string; userId: string; kind: string; course: string; completedAt: Date; expiresAt: Date | null; evidenceRef: string; createdAt: Date };
const LITERACY_SELECT = { id: true, userId: true, kind: true, course: true, completedAt: true, expiresAt: true, evidenceRef: true, createdAt: true } as const;

/** Current: not past its expiry, or, without one, completed within the default validity. */
export function literacyCurrent(r: { completedAt: Date | string; expiresAt: Date | string | null }, now: Date): boolean {
	const end = r.expiresAt ? new Date(r.expiresAt).getTime() : new Date(r.completedAt).getTime() + LITERACY_VALIDITY_DAYS * DAY_MS;
	return end > now.getTime();
}

/** Share of members with a current record, rounded down so a share below the target never reads as reaching it. */
export function literacyCoverage(memberIds: string[], records: { userId: string; completedAt: Date | string; expiresAt: Date | string | null }[], now: Date): LiteracyCoverage {
	const members = new Set(memberIds);
	const covered = new Set(records.filter((r) => members.has(r.userId) && literacyCurrent(r, now)).map((r) => r.userId));
	return { members: members.size, covered: covered.size, percent: members.size ? Math.floor((covered.size / members.size) * 100) : 0, targetPercent: LITERACY_TARGET_PERCENT };
}

type Member = { id: string; name: string; email: string };

async function members(tenantId: string): Promise<Member[]> {
	const organisationId = await organisationOfTenant(tenantId);
	if (!organisationId) return [];
	const rows = await prisma.organisationUser.findMany({ where: { organisationId }, select: { userId: true, user: { select: { name: true, email: true } } }, take: 10_000 });
	return rows.map((r) => ({ id: r.userId, name: r.user?.name || r.user?.email || "", email: (r.user?.email || "").toLowerCase() }));
}

export async function listLiteracy(tenantId: string, now = new Date()): Promise<{ records: LiteracyRecord[]; coverage: LiteracyCoverage; members: { id: string; name: string }[] }> {
	const [rows, people] = await Promise.all([
		prisma.aiLiteracyRecord.findMany({ where: { databaseConfigId: tenantId }, select: LITERACY_SELECT, orderBy: { completedAt: "desc" }, take: LITERACY_LIMITS.list }) as Promise<LiteracyRow[]>,
		members(tenantId),
	]);
	const names = new Map(people.map((p) => [p.id, p.name]));
	return {
		records: rows.map((r) => ({
			id: r.id,
			userId: r.userId,
			memberName: names.get(r.userId) ?? "",
			kind: isLiteracyKind(r.kind) ? r.kind : "training",
			course: r.course,
			completedAt: r.completedAt.toISOString(),
			expiresAt: iso(r.expiresAt),
			evidenceRef: r.evidenceRef,
			current: literacyCurrent(r, now),
			createdAt: r.createdAt.toISOString(),
		})),
		coverage: literacyCoverage(people.map((p) => p.id), rows, now),
		members: people.map((p) => ({ id: p.id, name: p.name || p.id })).sort((a, b) => a.name.localeCompare(b.name)),
	};
}

/** The environment's coverage only, for the controls check. */
export async function readLiteracyCoverage(tenantId: string, now = new Date()): Promise<LiteracyCoverage> {
	const [rows, people] = await Promise.all([
		prisma.aiLiteracyRecord.findMany({ where: { databaseConfigId: tenantId }, select: { userId: true, completedAt: true, expiresAt: true }, take: 50_000 }),
		members(tenantId),
	]);
	return literacyCoverage(people.map((p) => p.id), rows, now);
}

export async function createLiteracy(tenantId: string, input: LiteracyCreate, userId: string): Promise<[Refusal | null, { id: string } | null]> {
	const people = await members(tenantId);
	if (!people.some((p) => p.id === input.userId)) return [{ err: getMessage().EU_LITERACY_NOT_MEMBER, status: 400 }, null];
	const row = await prisma.aiLiteracyRecord.create({ data: { databaseConfigId: tenantId, ...input, recordedByUserId: userId }, select: { id: true } });
	return [null, row];
}

/** Rows whose email is an organisation member are stored; the rest are listed by line number. */
export async function importLiteracy(tenantId: string, rows: LiteracyCsvRow[], userId: string): Promise<{ created: number; unmatched: number[] }> {
	const byEmail = new Map((await members(tenantId)).filter((p) => p.email).map((p) => [p.email, p.id]));
	const matched = rows.filter((r) => byEmail.has(r.email));
	const unmatched = rows.filter((r) => !byEmail.has(r.email)).map((r) => r.line);
	if (matched.length) {
		await prisma.aiLiteracyRecord.createMany({
			data: matched.map((r) => ({ databaseConfigId: tenantId, userId: byEmail.get(r.email)!, ...r.row, recordedByUserId: userId })),
		});
	}
	return { created: matched.length, unmatched };
}

export async function deleteLiteracy(tenantId: string, id: string): Promise<boolean> {
	const { count } = await prisma.aiLiteracyRecord.deleteMany({ where: { id, databaseConfigId: tenantId } });
	return count === 1;
}

/** The person's own literacy records: theirs by user id, found from their email. */
async function literacyUserIds(configIds: string[], identity: PersonIdentity): Promise<string[]> {
	const emails = identity.emails.map((e) => e.trim().toLowerCase()).filter(Boolean);
	if (!emails.length || !configIds.length) return [];
	const users = await prisma.user.findMany({ where: { email: { in: emails, mode: "insensitive" } }, select: { id: true } });
	return users.map((u) => u.id);
}

export async function literacyRecordsOfPerson(configIds: string[], identity: PersonIdentity) {
	const userIds = await literacyUserIds(configIds, identity);
	if (!userIds.length) return [];
	return prisma.aiLiteracyRecord.findMany({ where: { databaseConfigId: { in: configIds }, userId: { in: userIds } }, select: { ...LITERACY_SELECT, databaseConfigId: true, recordedByUserId: true } });
}

export async function eraseLiteracyRecordsOfPerson(configIds: string[], identity: PersonIdentity): Promise<number> {
	const userIds = await literacyUserIds(configIds, identity);
	if (!userIds.length) return 0;
	const { count } = await prisma.aiLiteracyRecord.deleteMany({ where: { databaseConfigId: { in: configIds }, userId: { in: userIds } } });
	return count;
}
