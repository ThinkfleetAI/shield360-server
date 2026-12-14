import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { textNames, type PersonIdentity } from "@/lib/platform/governance/inventory/records";
import { DEFAULT_SCORE_THRESHOLD } from "./score";
import {
	RISK_CATEGORIES,
	RISK_RULES,
	RISK_STATUSES,
	RISK_TREATMENTS,
	riskLevel,
	riskScore,
	type AiRiskView,
	type RiskCategory,
	type RiskEvidence,
	type RiskSource,
	type RiskStatus,
	type RiskTreatment,
} from "./types";

// The risk register's rows: reading them, checking what a person sends, and
// storing it. Every read and write names the database config; the routes pass
// the caller's own, never one from the request.

export const MAX_TITLE = 200;
export const MAX_OWNER = 200;
export const MAX_DESCRIPTION = 4000;
export const MAX_PLAN = 4000;
export const MAX_RATIONALE = 2000;
export const MAX_ASSET_KEYS = 20;
/** How far ahead an acceptance may run, and a review be planned. */
export const MAX_ACCEPTANCE_DAYS = 3 * 366;
/** Rows one register read returns; a register this size is a backlog, not a list. */
export const MAX_RISKS = 5000;

const DAY_MS = 86_400_000;
const ID = /^[A-Za-z0-9_-]{8,64}$/;

export const isRiskId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

export type RiskRow = {
	id: string;
	databaseConfigId: string;
	title: string;
	description: string;
	category: string;
	likelihood: number;
	impact: number;
	status: string;
	treatment: string | null;
	treatmentPlan: string;
	owner: string;
	reviewDate: Date | null;
	assetKeys: string[];
	source: string;
	autoKey: string | null;
	evidence: unknown;
	evidenceLastAt: Date | null;
	acceptedByUserId: string | null;
	acceptedAt: Date | null;
	acceptanceExpiresAt: Date | null;
	acceptanceRationale: string;
	createdByUserId: string | null;
	updatedByUserId: string | null;
	createdAt: Date;
	updatedAt: Date;
	closedAt: Date | null;
};

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const oneOf = <T extends string>(list: readonly T[], value: unknown, fallback: T): T => ((list as readonly unknown[]).includes(value) ? (value as T) : fallback);
const scale = (n: number) => Math.max(1, Math.min(5, Math.round(Number(n) || 1)));

function evidenceOf(value: unknown): RiskEvidence | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const e = value as Partial<RiskEvidence>;
	if (typeof e.link !== "string") return null;
	return {
		count: Number(e.count) || 0,
		unit: e.unit ?? "events",
		first: typeof e.first === "string" ? e.first : null,
		last: typeof e.last === "string" ? e.last : null,
		people: typeof e.people === "number" ? e.people : undefined,
		machines: typeof e.machines === "number" ? e.machines : undefined,
		windowDays: typeof e.windowDays === "number" ? e.windowDays : undefined,
		// Only a path in Shield360: evidence links never leave the app.
		link: e.link.startsWith("/") && !e.link.startsWith("//") ? e.link : "",
		facts: e.facts && typeof e.facts === "object" ? e.facts : {},
	};
}

export function toView(row: RiskRow, now = new Date()): AiRiskView {
	const likelihood = scale(row.likelihood);
	const impact = scale(row.impact);
	const score = riskScore(likelihood, impact);
	const status = oneOf(RISK_STATUSES, row.status, "open");
	return {
		id: row.id,
		title: row.title,
		description: row.description,
		category: oneOf(RISK_CATEGORIES, row.category, "other"),
		likelihood,
		impact,
		score,
		level: riskLevel(score),
		status,
		treatment: (RISK_TREATMENTS as readonly string[]).includes(row.treatment ?? "") ? (row.treatment as RiskTreatment) : null,
		treatmentPlan: row.treatmentPlan,
		owner: row.owner,
		reviewDate: iso(row.reviewDate),
		assetKeys: row.assetKeys ?? [],
		source: row.source === "manual" || (RISK_RULES as readonly string[]).includes(row.source) ? (row.source as RiskSource) : "manual",
		autoKey: row.autoKey,
		evidence: evidenceOf(row.evidence),
		evidenceLastAt: iso(row.evidenceLastAt),
		acceptedByUserId: row.acceptedByUserId,
		acceptedAt: iso(row.acceptedAt),
		acceptanceExpiresAt: iso(row.acceptanceExpiresAt),
		acceptanceRationale: row.acceptanceRationale,
		acceptanceLapsed: status !== "accepted" && !!row.acceptanceExpiresAt && row.acceptanceExpiresAt.getTime() <= now.getTime(),
		createdByUserId: row.createdByUserId,
		updatedByUserId: row.updatedByUserId,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		closedAt: iso(row.closedAt),
	};
}

// ---------------------------------------------------------------- validation

export type RiskFields = {
	title?: string;
	description?: string;
	category?: RiskCategory;
	likelihood?: number;
	impact?: number;
	status?: RiskStatus;
	treatment?: RiskTreatment | null;
	treatmentPlan?: string;
	owner?: string;
	reviewDate?: Date | null;
	assetKeys?: string[];
	acceptanceRationale?: string;
	acceptanceExpiresAt?: Date | null;
};

function parseDate(value: unknown): Date | null | undefined {
	if (value === null || value === "") return null;
	if (typeof value !== "string" || value.length > 40) return undefined;
	const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value);
	return Number.isFinite(date.getTime()) ? date : undefined;
}

/** Reads the fields a person may set; a field left out is not changed. */
function parseFields(body: Record<string, unknown>, now: Date): [string | null, RiskFields] {
	const m = getMessage();
	const fields: RiskFields = {};
	const text = (name: "title" | "description" | "treatmentPlan" | "owner" | "acceptanceRationale", max: number): string | null => {
		const value = body[name];
		if (value === undefined) return null;
		if (typeof value !== "string") return m.RISK_INVALID_TEXT(name);
		// eslint-disable-next-line no-control-regex
		if (name === "title" && /[\u0000-\u001f\u007f]/.test(value)) return m.RISK_INVALID_TEXT(name);
		if (value.trim().length > max) return m.RISK_TEXT_TOO_LONG(name, max);
		fields[name] = value.trim();
		return null;
	};
	const textErr =
		text("title", MAX_TITLE) ||
		text("description", MAX_DESCRIPTION) ||
		text("treatmentPlan", MAX_PLAN) ||
		text("owner", MAX_OWNER) ||
		text("acceptanceRationale", MAX_RATIONALE);
	if (textErr) return [textErr, fields];
	if (fields.title !== undefined && !fields.title) return [m.RISK_TITLE_REQUIRED, fields];

	if (body.category !== undefined) {
		if (!(RISK_CATEGORIES as readonly unknown[]).includes(body.category)) return [m.RISK_INVALID_FIELD("category"), fields];
		fields.category = body.category as RiskCategory;
	}
	for (const name of ["likelihood", "impact"] as const) {
		if (body[name] === undefined) continue;
		const n = body[name];
		if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 5) return [m.RISK_INVALID_SCALE(name), fields];
		fields[name] = n;
	}
	if (body.status !== undefined) {
		if (!(RISK_STATUSES as readonly unknown[]).includes(body.status)) return [m.RISK_INVALID_FIELD("status"), fields];
		fields.status = body.status as RiskStatus;
	}
	if (body.treatment !== undefined) {
		if (body.treatment === null || body.treatment === "") fields.treatment = null;
		else if ((RISK_TREATMENTS as readonly unknown[]).includes(body.treatment)) fields.treatment = body.treatment as RiskTreatment;
		else return [m.RISK_INVALID_FIELD("treatment"), fields];
	}
	if (body.reviewDate !== undefined) {
		const date = parseDate(body.reviewDate);
		if (date === undefined || (date && date.getTime() > now.getTime() + MAX_ACCEPTANCE_DAYS * DAY_MS)) return [m.RISK_INVALID_FIELD("reviewDate"), fields];
		fields.reviewDate = date;
	}
	if (body.acceptanceExpiresAt !== undefined) {
		const date = parseDate(body.acceptanceExpiresAt);
		// An acceptance runs out after today and not years ahead.
		if (date === undefined || (date && (date.getTime() <= now.getTime() || date.getTime() > now.getTime() + MAX_ACCEPTANCE_DAYS * DAY_MS))) {
			return [m.RISK_INVALID_EXPIRY(MAX_ACCEPTANCE_DAYS), fields];
		}
		fields.acceptanceExpiresAt = date;
	}
	if (body.assetKeys !== undefined) {
		const keys = body.assetKeys;
		if (!Array.isArray(keys) || keys.length > MAX_ASSET_KEYS || !keys.every(isAssetKey)) return [m.RISK_INVALID_ASSET_KEYS(MAX_ASSET_KEYS), fields];
		fields.assetKeys = Array.from(new Set(keys as string[]));
	}
	return [null, fields];
}

const isObject = (input: unknown): input is Record<string, unknown> => !!input && typeof input === "object" && !Array.isArray(input);

/**
 * A risk entered by hand: a title, a category, likelihood and impact are
 * required. It starts open or being treated; accepting it is a change made
 * afterwards, with its rationale and expiry. Anything else in the body, a
 * database config id included, is ignored.
 */
export function parseRiskCreate(input: unknown, now = new Date()): [string | null, (RiskFields & { title: string; category: RiskCategory; likelihood: number; impact: number }) | null] {
	const m = getMessage();
	if (!isObject(input)) return [m.RISK_INVALID_BODY, null];
	const [err, fields] = parseFields(input, now);
	if (err) return [err, null];
	if (!fields.title) return [m.RISK_TITLE_REQUIRED, null];
	if (!fields.category) return [m.RISK_INVALID_FIELD("category"), null];
	if (!fields.likelihood || !fields.impact) return [m.RISK_INVALID_SCALE(!fields.likelihood ? "likelihood" : "impact"), null];
	if (fields.status && fields.status !== "open" && fields.status !== "treating") return [m.RISK_CREATE_STATUS, null];
	if (fields.acceptanceRationale || fields.acceptanceExpiresAt) return [m.RISK_ACCEPTANCE_NEEDS_STATUS, null];
	return [null, { ...fields, title: fields.title, category: fields.category, likelihood: fields.likelihood, impact: fields.impact }];
}

/** A change to one risk: its id and the fields to change. */
export function parseRiskUpdate(input: unknown, now = new Date()): [string | null, { id: string; patch: RiskFields } | null] {
	const m = getMessage();
	if (!isObject(input)) return [m.RISK_INVALID_BODY, null];
	if (!isRiskId(input.id)) return [m.RISK_INVALID_ID, null];
	const [err, patch] = parseFields(input, now);
	if (err) return [err, null];
	if (!Object.keys(patch).length) return [m.RISK_NOTHING_TO_CHANGE, null];
	return [null, { id: input.id, patch }];
}

// ---------------------------------------------------------------- storage

export async function listRiskRows(databaseConfigId: string): Promise<RiskRow[]> {
	return (await prisma.aiRisk.findMany({
		where: { databaseConfigId },
		orderBy: [{ updatedAt: "desc" }],
		take: MAX_RISKS,
	})) as RiskRow[];
}

export async function getRiskRow(databaseConfigId: string, id: string): Promise<RiskRow | null> {
	// Both conditions: an id from another database config is simply not found.
	return (await prisma.aiRisk.findFirst({ where: { id, databaseConfigId } })) as RiskRow | null;
}

export async function createRisk(
	databaseConfigId: string,
	fields: ReturnType<typeof parseRiskCreate>[1] & object,
	userId: string | null,
	now = new Date()
): Promise<AiRiskView> {
	const row = await prisma.aiRisk.create({
		data: {
			databaseConfigId,
			title: fields.title,
			description: fields.description ?? "",
			category: fields.category,
			likelihood: fields.likelihood,
			impact: fields.impact,
			status: fields.status ?? "open",
			treatment: fields.treatment ?? null,
			treatmentPlan: fields.treatmentPlan ?? "",
			owner: fields.owner ?? "",
			reviewDate: fields.reviewDate ?? null,
			assetKeys: fields.assetKeys ?? [],
			source: "manual",
			createdByUserId: userId,
			updatedByUserId: userId,
		},
	});
	return toView(row as RiskRow, now);
}

export type SavedRisk = { before: AiRiskView; after: AiRiskView; changed: string[] };

/**
 * Applies a change to one risk in one database config.
 *
 * Accepting a risk needs a rationale and an expiry, and stamps who accepted it
 * and when; changing either while it stays accepted is accepting it again.
 * Leaving "accepted" clears the acceptance. Closing stamps closedAt, and
 * reopening clears it. Returns the reason and an HTTP status when refused.
 */
export async function updateRisk(
	databaseConfigId: string,
	id: string,
	patch: RiskFields,
	userId: string | null,
	now = new Date()
): Promise<[{ err: string; status: number } | null, SavedRisk | null]> {
	const m = getMessage();
	const existing = await getRiskRow(databaseConfigId, id);
	if (!existing) return [{ err: m.RISK_NOT_FOUND, status: 404 }, null];
	const before = toView(existing, now);
	const status = patch.status ?? before.status;
	const data: Record<string, unknown> = { ...patch };

	if (status === "accepted") {
		const wasAccepted = before.status === "accepted";
		const rationale = patch.acceptanceRationale ?? (wasAccepted ? existing.acceptanceRationale : "");
		const expiry = patch.acceptanceExpiresAt !== undefined ? patch.acceptanceExpiresAt : wasAccepted ? existing.acceptanceExpiresAt : null;
		if (!rationale) return [{ err: m.RISK_ACCEPT_NEEDS_RATIONALE, status: 400 }, null];
		if (!expiry || expiry.getTime() <= now.getTime()) return [{ err: m.RISK_ACCEPT_NEEDS_EXPIRY, status: 400 }, null];
		const reaccepted = !wasAccepted || rationale !== existing.acceptanceRationale || expiry.getTime() !== existing.acceptanceExpiresAt?.getTime();
		data.acceptanceRationale = rationale;
		data.acceptanceExpiresAt = expiry;
		if (reaccepted) {
			data.acceptedByUserId = userId;
			data.acceptedAt = now;
		}
		if (patch.treatment === undefined && !before.treatment) data.treatment = "accept";
	} else {
		if (patch.acceptanceRationale || patch.acceptanceExpiresAt) return [{ err: m.RISK_ACCEPTANCE_NEEDS_STATUS, status: 400 }, null];
		delete data.acceptanceRationale;
		delete data.acceptanceExpiresAt;
		if (before.status === "accepted") {
			// Withdrawn by a person: nothing is left accepted.
			Object.assign(data, { acceptanceRationale: "", acceptanceExpiresAt: null, acceptedByUserId: null, acceptedAt: null });
		}
	}
	if (status === "closed" && before.status !== "closed") data.closedAt = now;
	if (status !== "closed" && before.status === "closed") data.closedAt = null;

	const plain = (value: unknown) => (value instanceof Date ? value.toISOString() : Array.isArray(value) ? value.join("\n") : value === "" || value === undefined ? null : value);
	const current = existing as unknown as Record<string, unknown>;
	const changed = Object.keys(data).filter((field) => plain(data[field]) !== plain(current[field]));
	if (!changed.length) return [null, { before, after: before, changed: [] }];

	const row = await prisma.aiRisk.update({ where: { id: existing.id }, data: { ...data, updatedByUserId: userId } });
	return [null, { before, after: toView(row as RiskRow, now), changed }];
}

// ---------------------------------------------------------------- settings

export const MIN_THRESHOLD = 1;
export const MAX_THRESHOLD = 100;

export async function getScoreThreshold(databaseConfigId: string): Promise<number> {
	const row = await prisma.aiRiskSettings.findUnique({ where: { databaseConfigId }, select: { scoreThreshold: true } });
	return row?.scoreThreshold ?? DEFAULT_SCORE_THRESHOLD;
}

export function parseThreshold(input: unknown): [string | null, number | null] {
	const m = getMessage();
	if (!isObject(input)) return [m.RISK_INVALID_BODY, null];
	const n = input.scoreThreshold;
	if (typeof n !== "number" || !Number.isInteger(n) || n < MIN_THRESHOLD || n > MAX_THRESHOLD) return [m.RISK_INVALID_THRESHOLD(MIN_THRESHOLD, MAX_THRESHOLD), null];
	return [null, n];
}

export async function saveScoreThreshold(databaseConfigId: string, scoreThreshold: number, userId: string | null): Promise<{ before: number; after: number }> {
	const before = await getScoreThreshold(databaseConfigId);
	await prisma.aiRiskSettings.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, scoreThreshold, updatedByUserId: userId },
		update: { scoreThreshold, updatedByUserId: userId },
	});
	return { before, after: scoreThreshold };
}

// ---------------------------------------------------------------- people

// The title, description, treatment plan, owner and acceptance rationale are
// free text a person may be named in. A person export includes every risk
// that names them; erasure clears those fields (a title becomes a neutral
// one) and keeps the risk, so the register still shows it was there.

const PERSON_TEXT_FIELDS = ["title", "description", "treatmentPlan", "owner", "acceptanceRationale"] as const;
type PersonTextField = (typeof PERSON_TEXT_FIELDS)[number];

export const PERSON_RISK_FIELDS = {
	id: true,
	databaseConfigId: true,
	title: true,
	description: true,
	category: true,
	status: true,
	treatment: true,
	treatmentPlan: true,
	owner: true,
	reviewDate: true,
	acceptanceRationale: true,
	acceptanceExpiresAt: true,
	updatedAt: true,
} as const;

function searchable(identity: PersonIdentity): string[] {
	return Array.from(new Set([...identity.names, ...identity.emails].map((v) => v.trim()).filter((v) => v.length >= 3)));
}

/** The risks in these configs whose free text names the person. */
export async function risksNamingPerson(configIds: string[], identity: PersonIdentity) {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return [];
	const candidates = await prisma.aiRisk.findMany({
		where: {
			databaseConfigId: { in: configIds },
			OR: identities.flatMap((value) => PERSON_TEXT_FIELDS.map((field) => ({ [field]: { contains: value, mode: "insensitive" as const } }))),
		},
		select: PERSON_RISK_FIELDS,
	});
	return candidates.filter((row) => PERSON_TEXT_FIELDS.some((field) => textNames(row[field], identities)));
}

/** Clears every free-text field that names the person. Returns the risks changed. */
export async function eraseRisksNamingPerson(configIds: string[], identity: PersonIdentity): Promise<number> {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return 0;
	const rows = await risksNamingPerson(configIds, identity);
	let changed = 0;
	for (const row of rows) {
		const data: Partial<Record<PersonTextField, string>> = {};
		for (const field of PERSON_TEXT_FIELDS) if (textNames(row[field], identities)) data[field] = field === "title" ? getMessage().RISK_TITLE_ERASED : "";
		if (!Object.keys(data).length) continue;
		await prisma.aiRisk.update({ where: { id: row.id }, data });
		changed += 1;
	}
	return changed;
}
