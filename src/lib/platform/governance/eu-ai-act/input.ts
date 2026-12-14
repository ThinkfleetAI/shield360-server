// SHIELD: EU AI Act — reading request bodies.
//
// Pure. Every value is checked for type, length and against its list before
// anything is read or written; anything else in a body, a database config id
// included, is ignored: the environment is always the caller's own.

import getMessage from "@/constants/messages";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { isSafeEvidenceRef } from "@/lib/platform/governance/controls/soa-input";
import {
	ANNEX_IV_ITEMS,
	EU_ROLES,
	INCIDENT_LIMITS,
	LITERACY_LIMITS,
	PROHIBITED_PRACTICES,
	SYSTEM_LIMITS,
	TRANSPARENCY_KEYS,
	isAnnexIiiArea,
	isAnnexIvItem,
	isEuRole,
	isIncidentCategory,
	isIncidentStatus,
	isLiteracyKind,
	isReporterRole,
	isRiskClass,
	isSystemRole,
	type AnnexIiiArea,
	type AnnexIvItem,
	type EuRole,
	type IncidentCategory,
	type IncidentStatus,
	type LiteracyKind,
	type ProhibitedPractice,
	type ProhibitedScreening,
	type ReporterRole,
	type RiskClass,
	type SystemRole,
	type Transparency,
} from "./types";

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const LINE_BREAK_OR_CONTROL = /[\u0000-\u001f\u007f]/;
const DAY_MS = 86_400_000;
/** Nothing under the Regulation happened before it entered into force (1 August 2024). */
const EARLIEST = Date.parse("2024-08-01T00:00:00.000Z");
/** A user id as Shield360 issues them. */
const USER_ID = /^[A-Za-z0-9_-]{6,64}$/;

/** Text: undefined when absent, the trimmed text, or an error. */
function text(body: Record<string, unknown>, field: string, max: number, singleLine = false): [string | null, string | undefined] {
	const m = getMessage();
	const value = body[field];
	if (value === undefined) return [null, undefined];
	if (value === null) return [null, ""];
	if (typeof value !== "string" || (singleLine ? LINE_BREAK_OR_CONTROL : CONTROL).test(value)) return [m.EU_INVALID_FIELD(field), undefined];
	const out = value.trim();
	if (out.length > max) return [m.EU_FIELD_TOO_LONG(field, max), undefined];
	return [null, out];
}

function bool(body: Record<string, unknown>, field: string): [string | null, boolean | undefined] {
	const value = body[field];
	if (value === undefined) return [null, undefined];
	return typeof value === "boolean" ? [null, value] : [getMessage().EU_INVALID_FIELD(field), undefined];
}

/** A past moment: yyyy-mm-dd or an ISO date-time, not after now (a day's grace for time zones), not before the Regulation. */
export function parsePastDate(value: unknown, now: Date): Date | null | undefined {
	if (value === null || value === "") return null;
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}([T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(value.trim())) return undefined;
	const t = Date.parse(value.trim().length === 10 ? `${value.trim()}T00:00:00.000Z` : value.trim());
	if (!Number.isFinite(t) || t > now.getTime() + DAY_MS || t < EARLIEST) return undefined;
	return new Date(t);
}

/** A future or past day: yyyy-mm-dd only, a real calendar day. */
function parseDay(value: unknown): Date | null | undefined {
	if (value === undefined || value === null || value === "") return null;
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
	const t = Date.parse(`${value}T00:00:00.000Z`);
	if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== value) return undefined;
	return new Date(t);
}

// ---------------------------------------------------------------- profile

export type ProfileInput = { roles: EuRole[]; publicBody: boolean; outsideEu: boolean; gpaiSystemicRisk: boolean };

export function parseProfile(input: unknown): [string | null, ProfileInput | null] {
	const m = getMessage();
	if (!isObject(input)) return [m.MALFORMED_INPUTS, null];
	const roles = input.roles;
	if (!Array.isArray(roles) || roles.length > EU_ROLES.length || !roles.every(isEuRole)) return [m.EU_INVALID_FIELD("roles"), null];
	const out: ProfileInput = { roles: EU_ROLES.filter((r) => roles.includes(r)), publicBody: false, outsideEu: false, gpaiSystemicRisk: false };
	for (const field of ["publicBody", "outsideEu", "gpaiSystemicRisk"] as const) {
		const [err, v] = bool(input, field);
		if (err) return [err, null];
		out[field] = v ?? false;
	}
	if (out.gpaiSystemicRisk && !out.roles.includes("gpai_provider")) return [m.EU_SYSTEMIC_NEEDS_GPAI, null];
	return [null, out];
}

// ---------------------------------------------------------------- systems

export type SystemPatch = Partial<{
	riskClass: RiskClass;
	systemRole: SystemRole;
	annexIiiArea: AnnexIiiArea | null;
	annexI: boolean;
	creditOrInsurance: boolean;
	rationale: string;
	transparency: Transparency;
	euDatabaseId: string;
	docRefs: Partial<Record<AnnexIvItem, string>>;
	reviewedAt: Date;
}>;
export type SystemChange = { assetKey: string; patch: SystemPatch };

export function parseSystemChange(input: unknown, now = new Date()): [string | null, SystemChange | null] {
	const m = getMessage();
	if (!isObject(input)) return [m.MALFORMED_INPUTS, null];
	if (!isAssetKey(input.assetKey)) return [m.INVENTORY_INVALID_KEY, null];
	const patch: SystemPatch = {};
	if (input.riskClass !== undefined) {
		if (!isRiskClass(input.riskClass)) return [m.EU_INVALID_FIELD("riskClass"), null];
		patch.riskClass = input.riskClass;
	}
	if (input.systemRole !== undefined) {
		if (!isSystemRole(input.systemRole)) return [m.EU_INVALID_FIELD("systemRole"), null];
		patch.systemRole = input.systemRole;
	}
	if (input.annexIiiArea !== undefined) {
		if (input.annexIiiArea !== null && input.annexIiiArea !== "" && !isAnnexIiiArea(input.annexIiiArea)) return [m.EU_INVALID_FIELD("annexIiiArea"), null];
		patch.annexIiiArea = input.annexIiiArea ? (input.annexIiiArea as AnnexIiiArea) : null;
	}
	for (const field of ["annexI", "creditOrInsurance"] as const) {
		const [err, v] = bool(input, field);
		if (err) return [err, null];
		if (v !== undefined) patch[field] = v;
	}
	const [rErr, rationale] = text(input, "rationale", SYSTEM_LIMITS.rationale);
	if (rErr) return [rErr, null];
	if (rationale !== undefined) patch.rationale = rationale;
	const [dErr, euDatabaseId] = text(input, "euDatabaseId", SYSTEM_LIMITS.euDatabaseId, true);
	if (dErr) return [dErr, null];
	if (euDatabaseId !== undefined) patch.euDatabaseId = euDatabaseId;
	if (input.transparency !== undefined) {
		const t = input.transparency;
		if (!isObject(t)) return [m.EU_INVALID_FIELD("transparency"), null];
		const out: Transparency = {};
		for (const [k, v] of Object.entries(t)) {
			if (!(TRANSPARENCY_KEYS as readonly string[]).includes(k) || typeof v !== "boolean") return [m.EU_INVALID_FIELD("transparency"), null];
			out[k as keyof Transparency] = v;
		}
		patch.transparency = out;
	}
	if (input.docRefs !== undefined) {
		const refs = input.docRefs;
		if (!isObject(refs) || Object.keys(refs).length > ANNEX_IV_ITEMS.length) return [m.EU_INVALID_FIELD("docRefs"), null];
		const out: Partial<Record<AnnexIvItem, string>> = {};
		for (const [k, v] of Object.entries(refs)) {
			if (!isAnnexIvItem(k) || typeof v !== "string" || CONTROL.test(v)) return [m.EU_INVALID_FIELD("docRefs"), null];
			const ref = v.trim();
			if (ref.length > SYSTEM_LIMITS.docRef) return [m.EU_FIELD_TOO_LONG("docRefs", SYSTEM_LIMITS.docRef), null];
			if (!isSafeEvidenceRef(ref)) return [m.SOA_INVALID_EVIDENCE_URL, null];
			if (ref) out[k] = ref;
		}
		patch.docRefs = out;
	}
	if (input.markReviewed !== undefined) {
		if (typeof input.markReviewed !== "boolean") return [m.EU_INVALID_FIELD("markReviewed"), null];
		if (input.markReviewed) patch.reviewedAt = now;
	}
	if (!Object.keys(patch).length) return [m.EU_NOTHING_TO_CHANGE, null];
	return [null, { assetKey: input.assetKey, patch }];
}

/** The system as it would be saved, checked as a whole: what one field allows can depend on another. */
export function systemRefusal(s: { riskClass: RiskClass; annexIiiArea: AnnexIiiArea | null; creditOrInsurance: boolean; rationale: string }): string | null {
	const m = getMessage();
	// Art. 6(4): an Annex III system the provider does not treat as high-risk needs its assessment written down.
	if (s.annexIiiArea && (s.riskClass === "limited" || s.riskClass === "minimal") && !s.rationale.trim()) return m.EU_RATIONALE_REQUIRED;
	// Annex III point 5(b)/(c) are essential services.
	if (s.creditOrInsurance && s.annexIiiArea !== "essential_services") return m.EU_CREDIT_NEEDS_ESSENTIAL;
	return null;
}

// ---------------------------------------------------------------- Art. 5 screening

/** The screening on a new AI request: every Art. 5(1) practice answered true or false. */
export function parseScreening(value: unknown): [string | null, ProhibitedScreening | null] {
	const m = getMessage();
	if (!isObject(value)) return [m.EU_SCREENING_REQUIRED, null];
	const answers = {} as Record<ProhibitedPractice, boolean>;
	for (const p of PROHIBITED_PRACTICES) {
		if (typeof value[p] !== "boolean") return [m.EU_SCREENING_REQUIRED, null];
		answers[p] = value[p] as boolean;
	}
	if (Object.keys(value).some((k) => !(PROHIBITED_PRACTICES as readonly string[]).includes(k))) return [m.EU_INVALID_FIELD("prohibitedScreening"), null];
	return [null, { answers, flagged: PROHIBITED_PRACTICES.filter((p) => answers[p]) }];
}

// ---------------------------------------------------------------- Art. 73 incidents

export type IncidentCreate = {
	assetKey: string;
	title: string;
	summary: string;
	category: IncidentCategory;
	widespread: boolean;
	reporterRole: ReporterRole;
	awareAt: Date;
};

export type IncidentPatch = Partial<{
	title: string;
	summary: string;
	category: IncidentCategory;
	widespread: boolean;
	reporterRole: ReporterRole;
	awareAt: Date;
	status: IncidentStatus;
	providerInformedAt: Date | null;
	initialReportAt: Date | null;
	reportSentAt: Date | null;
	authority: string;
	reference: string;
	correctiveAction: string;
}>;

function incidentFields(input: Record<string, unknown>, now: Date, patch: IncidentPatch): string | null {
	const m = getMessage();
	for (const [field, max, single] of [
		["title", INCIDENT_LIMITS.title, true],
		["summary", INCIDENT_LIMITS.summary, false],
		["authority", INCIDENT_LIMITS.authority, true],
		["reference", INCIDENT_LIMITS.reference, true],
		["correctiveAction", INCIDENT_LIMITS.correctiveAction, false],
	] as const) {
		const [err, v] = text(input, field, max, single);
		if (err) return err;
		if (v !== undefined) patch[field] = v;
	}
	if (input.category !== undefined) {
		if (!isIncidentCategory(input.category)) return m.EU_INVALID_FIELD("category");
		patch.category = input.category;
	}
	if (input.reporterRole !== undefined) {
		if (!isReporterRole(input.reporterRole)) return m.EU_INVALID_FIELD("reporterRole");
		patch.reporterRole = input.reporterRole;
	}
	const [wErr, widespread] = bool(input, "widespread");
	if (wErr) return wErr;
	if (widespread !== undefined) patch.widespread = widespread;
	if (input.awareAt !== undefined) {
		const at = parsePastDate(input.awareAt, now);
		if (!at) return m.EU_INVALID_DATE("awareAt");
		patch.awareAt = at;
	}
	for (const field of ["providerInformedAt", "initialReportAt", "reportSentAt"] as const) {
		if (input[field] === undefined) continue;
		const at = parsePastDate(input[field], now);
		if (at === undefined) return m.EU_INVALID_DATE(field);
		patch[field] = at;
	}
	if (input.status !== undefined) {
		if (!isIncidentStatus(input.status)) return m.EU_INVALID_FIELD("status");
		patch.status = input.status;
	}
	return null;
}

export function parseIncidentCreate(input: unknown, now = new Date()): [string | null, IncidentCreate | null] {
	const m = getMessage();
	if (!isObject(input)) return [m.MALFORMED_INPUTS, null];
	if (!isAssetKey(input.assetKey)) return [m.INVENTORY_INVALID_KEY, null];
	const patch: IncidentPatch = {};
	const err = incidentFields({ ...input, status: undefined, providerInformedAt: undefined, initialReportAt: undefined, reportSentAt: undefined }, now, patch);
	if (err) return [err, null];
	if (!patch.title) return [m.EU_INCIDENT_TITLE_REQUIRED, null];
	if (!patch.category) return [m.EU_INVALID_FIELD("category"), null];
	if (!patch.awareAt) return [m.EU_INVALID_DATE("awareAt"), null];
	return [
		null,
		{
			assetKey: input.assetKey,
			title: patch.title,
			summary: patch.summary ?? "",
			category: patch.category,
			widespread: patch.widespread ?? false,
			reporterRole: patch.reporterRole ?? "deployer",
			awareAt: patch.awareAt,
		},
	];
}

export function parseIncidentPatch(input: unknown, now = new Date()): [string | null, IncidentPatch | null] {
	const m = getMessage();
	if (!isObject(input)) return [m.MALFORMED_INPUTS, null];
	const patch: IncidentPatch = {};
	const err = incidentFields(input, now, patch);
	if (err) return [err, null];
	if (patch.title === "") return [m.EU_INCIDENT_TITLE_REQUIRED, null];
	if (!Object.keys(patch).length) return [m.EU_NOTHING_TO_CHANGE, null];
	return [null, patch];
}

/**
 * The incident as it would be saved, checked as a whole: a report date is
 * never before awareness, and a reported status needs its report date.
 */
export function incidentRefusal(i: { awareAt: Date; status: IncidentStatus; initialReportAt: Date | null; reportSentAt: Date | null; providerInformedAt: Date | null }): string | null {
	const m = getMessage();
	for (const at of [i.initialReportAt, i.reportSentAt, i.providerInformedAt]) {
		if (at && at.getTime() < i.awareAt.getTime() - DAY_MS) return m.EU_REPORT_BEFORE_AWARE;
	}
	if (i.status === "reported_initial" && !i.initialReportAt) return m.EU_STATUS_NEEDS_DATE("initialReportAt");
	if (i.status === "reported" && !i.reportSentAt) return m.EU_STATUS_NEEDS_DATE("reportSentAt");
	return null;
}

// ---------------------------------------------------------------- Art. 4 literacy

export type LiteracyCreate = { userId: string; kind: LiteracyKind; course: string; completedAt: Date; expiresAt: Date | null; evidenceRef: string };

function literacyRow(input: Record<string, unknown>, now: Date): [string | null, Omit<LiteracyCreate, "userId"> | null] {
	const m = getMessage();
	const kind = input.kind === undefined || input.kind === "" ? "training" : input.kind;
	if (!isLiteracyKind(kind)) return [m.EU_INVALID_FIELD("kind"), null];
	const [cErr, course] = text(input, "course", LITERACY_LIMITS.course, true);
	if (cErr) return [cErr, null];
	if (!course) return [m.EU_LITERACY_COURSE_REQUIRED, null];
	const completedAt = parsePastDate(input.completedAt, now);
	if (!completedAt) return [m.EU_INVALID_DATE("completedAt"), null];
	const expiresAt = parseDay(input.expiresAt);
	if (expiresAt === undefined || (expiresAt && expiresAt.getTime() <= completedAt.getTime())) return [m.EU_INVALID_EXPIRY, null];
	const [eErr, evidenceRef] = text(input, "evidenceRef", LITERACY_LIMITS.evidenceRef, true);
	if (eErr) return [eErr, null];
	if (evidenceRef && !isSafeEvidenceRef(evidenceRef)) return [m.SOA_INVALID_EVIDENCE_URL, null];
	return [null, { kind, course, completedAt, expiresAt: expiresAt ?? null, evidenceRef: evidenceRef ?? "" }];
}

export function parseLiteracyCreate(input: unknown, now = new Date()): [string | null, LiteracyCreate | null] {
	const m = getMessage();
	if (!isObject(input)) return [m.MALFORMED_INPUTS, null];
	if (typeof input.userId !== "string" || !USER_ID.test(input.userId)) return [m.EU_INVALID_FIELD("userId"), null];
	const [err, row] = literacyRow(input, now);
	if (err || !row) return [err, null];
	return [null, { userId: input.userId, ...row }];
}

/** One CSV line: quoted fields with doubled quotes, as spreadsheets write them. */
export function splitCsvLine(line: string): string[] {
	const out: string[] = [];
	let cur = "";
	let quoted = false;
	for (let i = 0; i < line.length; i += 1) {
		const ch = line[i];
		if (quoted) {
			if (ch === '"' && line[i + 1] === '"') {
				cur += '"';
				i += 1;
			} else if (ch === '"') quoted = false;
			else cur += ch;
		} else if (ch === '"') quoted = true;
		else if (ch === ",") {
			out.push(cur);
			cur = "";
		} else cur += ch;
	}
	out.push(cur);
	return out.map((v) => v.trim());
}

export type LiteracyCsvRow = { line: number; email: string; row: Omit<LiteracyCreate, "userId"> };
export type LiteracyCsv = { rows: LiteracyCsvRow[]; rejected: { line: number; reason: string }[] };

const CSV_COLUMNS = ["email", "course", "completed_at", "kind", "expires_at", "evidence_ref"] as const;

/**
 * A CSV of completed trainings: a header naming `email`, `course` and
 * `completed_at` (and optionally `kind`, `expires_at`, `evidence_ref`), then
 * one row per completion. Rows that do not parse are listed by line number,
 * never echoed back.
 */
export function parseLiteracyCsv(input: unknown, now = new Date()): [string | null, LiteracyCsv | null] {
	const m = getMessage();
	if (!isObject(input) || typeof input.csv !== "string") return [m.MALFORMED_INPUTS, null];
	if (input.csv.length > LITERACY_LIMITS.csvBytes) return [m.EU_CSV_TOO_LARGE(LITERACY_LIMITS.csvBytes), null];
	const lines = input.csv.replace(/^﻿/, "").split(/\r?\n/);
	const header = splitCsvLine(lines[0] ?? "").map((h) => h.toLowerCase().replace(/[\s-]+/g, "_"));
	const index = Object.fromEntries(CSV_COLUMNS.map((c) => [c, header.indexOf(c)])) as Record<(typeof CSV_COLUMNS)[number], number>;
	if (index.email < 0 || index.course < 0 || index.completed_at < 0) return [m.EU_CSV_HEADER, null];
	const out: LiteracyCsv = { rows: [], rejected: [] };
	for (let i = 1; i < lines.length; i += 1) {
		if (!lines[i].trim()) continue;
		if (out.rows.length + out.rejected.length >= LITERACY_LIMITS.csvRows) return [m.EU_CSV_TOO_MANY(LITERACY_LIMITS.csvRows), null];
		const cells = splitCsvLine(lines[i]);
		const cell = (c: (typeof CSV_COLUMNS)[number]) => (index[c] >= 0 ? cells[index[c]] ?? "" : "");
		const email = cell("email").toLowerCase();
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
			out.rejected.push({ line: i + 1, reason: m.EU_CSV_BAD_EMAIL });
			continue;
		}
		const [err, row] = literacyRow({ course: cell("course"), completedAt: cell("completed_at"), kind: cell("kind"), expiresAt: cell("expires_at"), evidenceRef: cell("evidence_ref") }, now);
		if (err || !row) {
			out.rejected.push({ line: i + 1, reason: err || m.MALFORMED_INPUTS });
			continue;
		}
		out.rows.push({ line: i + 1, email, row });
	}
	return [null, out];
}
