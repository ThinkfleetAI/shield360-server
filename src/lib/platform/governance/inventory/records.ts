import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { isAssetKey } from "./keys";
import {
	RISK_RATINGS,
	STATUS_OVERRIDES,
	type HumanFields,
	type RiskRating,
	type StatusOverride,
} from "./types";

// What people record about an inventory asset: its owner and business owner,
// purpose and use case, risk rating and its rationale, notes, when it was last
// reviewed, and a decision that stands in for the approved list's answer: the
// status, its conditions and when it lapses. Who decided, and when, is
// stamped by the server. One row per database config and asset key.

export const MAX_OWNER = 200;
export const MAX_USE_CASE = 200;
export const MAX_PURPOSE = 1000;
export const MAX_RATIONALE = 2000;
export const MAX_CONDITIONS = 2000;
export const MAX_NOTES = 4000;
/** How far ahead a decision may be set to lapse. */
export const MAX_DECISION_DAYS = 3 * 366;

export type HumanFieldsPatch = {
	owner?: string;
	/** SHIELD: agent identity coverage — set only by assigning a member (never from the inventory form). */
	ownerUserId?: string | null;
	businessOwner?: string;
	purpose?: string;
	useCase?: string;
	riskRating?: RiskRating | null;
	riskRationale?: string;
	notes?: string;
	reviewedAt?: Date | null;
	statusOverride?: StatusOverride | null;
	conditions?: string;
	decisionExpiresAt?: Date | null;
};

/** The fields that make up a decision: changing any of them is deciding again. */
const DECISION_FIELDS = ["statusOverride", "conditions", "decisionExpiresAt"] as const;

type RecordRow = {
	assetKey: string;
	owner: string;
	ownerUserId?: string | null;
	businessOwner: string;
	purpose: string;
	useCase: string;
	riskRating: string | null;
	riskRationale: string;
	notes: string;
	reviewedAt: Date | null;
	statusOverride: string | null;
	decidedByUserId: string | null;
	decidedAt: Date | null;
	conditions: string;
	decisionExpiresAt: Date | null;
	detectedAt: Date | null;
	updatedAt: Date;
	updatedByUserId: string | null;
};

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function toHumanFields(row: RecordRow): HumanFields {
	return {
		owner: row.owner,
		ownerUserId: row.ownerUserId ?? null,
		businessOwner: row.businessOwner,
		purpose: row.purpose,
		useCase: row.useCase,
		riskRating: (RISK_RATINGS as readonly string[]).includes(row.riskRating ?? "") ? (row.riskRating as RiskRating) : null,
		riskRationale: row.riskRationale,
		notes: row.notes,
		reviewedAt: iso(row.reviewedAt),
		statusOverride: (STATUS_OVERRIDES as readonly string[]).includes(row.statusOverride ?? "") ? (row.statusOverride as StatusOverride) : null,
		decidedByUserId: row.decidedByUserId,
		decidedAt: iso(row.decidedAt),
		conditions: row.conditions,
		decisionExpiresAt: iso(row.decisionExpiresAt),
		detectedAt: iso(row.detectedAt),
		updatedAt: iso(row.updatedAt),
		updatedByUserId: row.updatedByUserId,
	};
}

// ---------------------------------------------------------------- validation

const DAY_MS = 86_400_000;

function parseDay(value: unknown, now: Date): Date | null | undefined {
	if (value === null || value === "") return null;
	if (typeof value !== "string" || value.length > 40) return undefined;
	const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value);
	if (!Number.isFinite(date.getTime())) return undefined;
	// A review is recorded when it happened; a date well ahead of today is a mistake.
	if (date.getTime() > now.getTime() + DAY_MS) return undefined;
	return date;
}

/** A day a decision lapses: after today, and not years ahead. */
function parseExpiry(value: unknown, now: Date): Date | null | undefined {
	if (value === null || value === "") return null;
	if (typeof value !== "string" || value.length > 40) return undefined;
	const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value);
	if (!Number.isFinite(date.getTime())) return undefined;
	if (date.getTime() <= now.getTime() || date.getTime() > now.getTime() + MAX_DECISION_DAYS * DAY_MS) return undefined;
	return date;
}

/**
 * Checks an update to an asset's fields. Returns the key and the fields it
 * changes (a field left out keeps its value), or the reason it is refused.
 * Anything else in the body, a database config id included, is ignored: the
 * tenant is always the caller's own.
 */
export function parseHumanFieldsUpdate(input: unknown, now = new Date()): [string | null, { key: string; patch: HumanFieldsPatch } | null] {
	const m = getMessage();
	if (!input || typeof input !== "object" || Array.isArray(input)) return [m.INVENTORY_INVALID_BODY, null];
	const body = input as Record<string, unknown>;
	if (!isAssetKey(body.key)) return [m.INVENTORY_INVALID_KEY, null];
	const patch: HumanFieldsPatch = {};

	const textField = (name: "owner" | "businessOwner" | "purpose" | "useCase" | "riskRationale" | "notes" | "conditions", max: number): string | null => {
		const value = body[name];
		if (value === undefined) return null;
		if (typeof value !== "string") return m.INVENTORY_INVALID_TEXT(name);
		if (value.trim().length > max) return m.INVENTORY_TEXT_TOO_LONG(name, max);
		patch[name] = value.trim();
		return null;
	};
	const textErr =
		textField("owner", MAX_OWNER) ||
		textField("businessOwner", MAX_OWNER) ||
		textField("purpose", MAX_PURPOSE) ||
		textField("useCase", MAX_USE_CASE) ||
		textField("riskRationale", MAX_RATIONALE) ||
		textField("notes", MAX_NOTES) ||
		textField("conditions", MAX_CONDITIONS);
	if (textErr) return [textErr, null];

	if (body.riskRating !== undefined) {
		if (body.riskRating === null || body.riskRating === "") patch.riskRating = null;
		else if ((RISK_RATINGS as readonly unknown[]).includes(body.riskRating)) patch.riskRating = body.riskRating as RiskRating;
		else return [m.INVENTORY_INVALID_RISK, null];
	}
	if (body.statusOverride !== undefined) {
		if (body.statusOverride === null || body.statusOverride === "") patch.statusOverride = null;
		else if ((STATUS_OVERRIDES as readonly unknown[]).includes(body.statusOverride)) patch.statusOverride = body.statusOverride as StatusOverride;
		else return [m.INVENTORY_INVALID_STATUS, null];
	}
	if (body.reviewedAt !== undefined) {
		const day = parseDay(body.reviewedAt, now);
		if (day === undefined) return [m.INVENTORY_INVALID_REVIEWED_AT, null];
		patch.reviewedAt = day;
	}
	if (body.decisionExpiresAt !== undefined) {
		const day = parseExpiry(body.decisionExpiresAt, now);
		if (day === undefined) return [m.INVENTORY_INVALID_EXPIRY(MAX_DECISION_DAYS), null];
		patch.decisionExpiresAt = day;
	}
	if (!Object.keys(patch).length) return [m.INVENTORY_NOTHING_TO_CHANGE, null];
	return [null, { key: body.key, patch }];
}

// ---------------------------------------------------------------- storage

const SELECT = {
	assetKey: true,
	owner: true,
	ownerUserId: true,
	businessOwner: true,
	purpose: true,
	useCase: true,
	riskRating: true,
	riskRationale: true,
	notes: true,
	reviewedAt: true,
	statusOverride: true,
	decidedByUserId: true,
	decidedAt: true,
	conditions: true,
	decisionExpiresAt: true,
	detectedAt: true,
	updatedAt: true,
	updatedByUserId: true,
} as const;

/** Every register entry for one database config, by asset key. */
export async function loadRecords(databaseConfigId: string): Promise<Map<string, HumanFields>> {
	const rows = await prisma.aiInventoryRecord.findMany({ where: { databaseConfigId }, select: SELECT });
	return new Map(rows.map((row) => [row.assetKey, toHumanFields(row)]));
}

/** SHIELD: one register entry, or null when the asset has none. */
export async function loadRecord(databaseConfigId: string, key: string): Promise<HumanFields | null> {
	const row = await prisma.aiInventoryRecord.findUnique({ where: { databaseConfigId_assetKey: { databaseConfigId, assetKey: key } }, select: SELECT });
	return row ? toHumanFields(row) : null;
}

export type SavedRecord = { before: HumanFields | null; after: HumanFields; changed: (keyof HumanFieldsPatch)[] };

/**
 * Applies an update to one asset's fields in one database config. Refuses a
 * risk rating without a rationale, so every rating in the register says why,
 * and conditions or an expiry without a status for them to qualify. Changing
 * the decision stamps who made it and when; clearing the status clears its
 * conditions and expiry with it.
 */
export async function saveRecord(
	databaseConfigId: string,
	key: string,
	patch: HumanFieldsPatch,
	userId: string | null,
	now = new Date()
): Promise<[string | null, SavedRecord | null]> {
	const where = { databaseConfigId_assetKey: { databaseConfigId, assetKey: key } };
	const existing = await prisma.aiInventoryRecord.findUnique({ where, select: SELECT });
	const before = existing ? toHumanFields(existing) : null;

	const riskRating = patch.riskRating !== undefined ? patch.riskRating : (before?.riskRating ?? null);
	const riskRationale = patch.riskRationale !== undefined ? patch.riskRationale : (before?.riskRationale ?? "");
	if (riskRating && !riskRationale) return [getMessage().INVENTORY_RISK_NEEDS_RATIONALE, null];

	const status = patch.statusOverride !== undefined ? patch.statusOverride : (before?.statusOverride ?? null);
	const full: HumanFieldsPatch = { ...patch };
	// SHIELD: agent identity coverage — an owner retyped as text is no longer the member assigned.
	if (patch.owner !== undefined && patch.ownerUserId === undefined && before?.ownerUserId && patch.owner !== before.owner) full.ownerUserId = null;
	if (!status) {
		if ((patch.conditions ?? "") !== "" || (patch.decisionExpiresAt ?? null) !== null) return [getMessage().INVENTORY_DECISION_NEEDS_STATUS, null];
		// Back to the approved list: nothing is left for conditions or an expiry to qualify.
		if (before?.conditions) full.conditions = "";
		if (before?.decisionExpiresAt) full.decisionExpiresAt = null;
	}

	// Empty text and no value are the same thing to a reader.
	const plain = (value: unknown) => (value instanceof Date ? value.toISOString() : value === "" || value === undefined ? null : value);
	const changed = (Object.keys(full) as (keyof HumanFieldsPatch)[]).filter((field) => plain(full[field]) !== plain(before?.[field]));

	const decided = changed.some((field) => (DECISION_FIELDS as readonly string[]).includes(field));
	const stamp = !decided ? {} : status ? { decidedByUserId: userId, decidedAt: now } : { decidedByUserId: null, decidedAt: null };
	const data = { ...full, ...stamp, updatedByUserId: userId };
	const row = await prisma.aiInventoryRecord.upsert({
		where,
		create: { databaseConfigId, assetKey: key, ...data },
		update: data,
		select: SELECT,
	});
	return [null, { before, after: toHumanFields(row), changed }];
}

// ---------------------------------------------------------------- people

// The owner, the rationale and the notes are free text a person may be named
// in. A person export includes every entry that names them; erasure clears
// those fields and keeps the entry, so the asset stays in the register.

export type PersonIdentity = { names: string[]; emails: string[] };

/** Identities long enough to look for inside free text without matching everything. */
function searchable(identity: PersonIdentity): string[] {
	return Array.from(new Set([...identity.names, ...identity.emails].map((v) => v.trim()).filter((v) => v.length >= 3)));
}

/** The free-text fields a person may be named in. */
const PERSON_TEXT_FIELDS = ["owner", "businessOwner", "purpose", "useCase", "riskRationale", "notes", "conditions"] as const;
type PersonTextField = (typeof PERSON_TEXT_FIELDS)[number];

function namingWhere(identities: string[]) {
	return identities.flatMap((value) => PERSON_TEXT_FIELDS.map((field) => ({ [field]: { contains: value, mode: "insensitive" as const } })));
}

export const PERSON_RECORD_FIELDS = {
	databaseConfigId: true,
	assetKey: true,
	owner: true,
	businessOwner: true,
	purpose: true,
	useCase: true,
	riskRating: true,
	riskRationale: true,
	notes: true,
	reviewedAt: true,
	statusOverride: true,
	conditions: true,
	decisionExpiresAt: true,
	updatedAt: true,
} as const;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether free text names one of the identities as a whole word: "ana" is
 * named in "Ask Ana" and "ana@acme.test", not in "management". The database
 * finds candidates by substring; this decides.
 */
export function textNames(text: string, identities: string[]): boolean {
	if (!text) return false;
	return identities.some((id) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(id)}($|[^\\p{L}\\p{N}])`, "iu").test(text));
}

/** The register entries in these configs that name the person. */
export async function recordsNamingPerson(configIds: string[], identity: PersonIdentity) {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return [];
	const candidates = await prisma.aiInventoryRecord.findMany({
		where: { databaseConfigId: { in: configIds }, OR: namingWhere(identities) },
		select: PERSON_RECORD_FIELDS,
	});
	return candidates.filter((row) => PERSON_TEXT_FIELDS.some((field) => textNames(row[field], identities)));
}

/** Clears every free-text field that names the person. Returns the entries changed. */
export async function eraseRecordsNamingPerson(configIds: string[], identity: PersonIdentity): Promise<number> {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return 0;
	const names = (value: string) => textNames(value, identities);
	const rows = await recordsNamingPerson(configIds, identity);
	let changed = 0;
	for (const row of rows) {
		const data: Partial<Record<PersonTextField, string>> = {};
		for (const field of PERSON_TEXT_FIELDS) if (names(row[field])) data[field] = "";
		if (!Object.keys(data).length) continue;
		await prisma.aiInventoryRecord.update({
			where: { databaseConfigId_assetKey: { databaseConfigId: row.databaseConfigId, assetKey: row.assetKey } },
			data,
		});
		changed += 1;
	}
	return changed;
}
