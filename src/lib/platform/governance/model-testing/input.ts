// SHIELD: model testing — reading what a request asks for. Pure.
//
// Each register's fields are described once (SPECS); a create needs every
// required field, a change reads only the fields it carries. Anything not
// described is ignored, so an id, a database config or a status in the body
// changes nothing. Text is trimmed and capped; lists are de-duplicated.
// The unfair discrimination test and the drift measurement are sent as
// aggregates and their measures are computed here from those aggregates, not
// taken from the request.

import getMessage from "@/constants/messages";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { discriminationRecord, type DiscriminationInput, type DiscriminationRecord, type GroupAggregate } from "./discrimination";
import { DEFAULT_ACT, DEFAULT_WARN, driftLevel, psi } from "./drift";
import {
	CHANGE_KINDS,
	COMPLAINT_CATEGORIES,
	COMPLAINT_OUTCOMES,
	LIMITS,
	REGULATORY_ACTION_TYPES,
	REGULATORY_STATUSES,
	REVIEW_CONCLUSIONS,
	REVIEW_LAWS,
	VALIDATION_ACTIONS,
	VALIDATION_DECISIONS,
	VALIDATION_KINDS,
	VALIDATION_METHODS,
	VALIDATION_SCOPES,
	isDay,
	isRecordId,
	type Attachment,
	type ProxyAnalysis,
	type Register,
	type ValidationAction,
} from "./types";

type Body = Record<string, unknown>;
export type Parsed<T> = [string, null] | [null, T];

type Spec =
	| { kind: "text"; max: number; required?: boolean }
	| { kind: "day"; required?: boolean; nullable?: boolean }
	| { kind: "enum"; list: readonly string[]; required?: boolean; nullable?: boolean }
	| { kind: "enums"; list: readonly string[]; required?: boolean }
	| { kind: "bool" }
	| { kind: "number"; min: number; max: number }
	| { kind: "ids" }
	| { kind: "attachments" }
	| { kind: "proxy" }
	| { kind: "discrimination" }
	| { kind: "ref"; required?: boolean };

const T = (max: number, required = false): Spec => ({ kind: "text", max, required });

export const SPECS: Record<Register, Record<string, Spec>> = {
	validations: {
		validatedOn: { kind: "day", required: true },
		kind: { kind: "enum", list: VALIDATION_KINDS, required: true },
		method: { kind: "enum", list: VALIDATION_METHODS, required: true },
		performedBy: T(LIMITS.shortText),
		independent: { kind: "bool" },
		scope: { kind: "enums", list: VALIDATION_SCOPES },
		scopeOther: T(LIMITS.shortText),
		methodology: T(LIMITS.text),
		results: T(LIMITS.text),
		materialDifferences: { kind: "bool" },
		materialDifferencesNotes: T(LIMITS.notes),
		decision: { kind: "enum", list: VALIDATION_DECISIONS, nullable: true },
		decisionNotes: T(LIMITS.notes),
		findingIds: { kind: "ids" },
		attachments: { kind: "attachments" },
		discrimination: { kind: "discrimination" },
		proxy: { kind: "proxy" },
	},
	monitoring: {
		measuredOn: { kind: "day", required: true },
		variable: T(LIMITS.variable, true),
		baselineLabel: T(LIMITS.shortText),
		currentLabel: T(LIMITS.shortText),
		warnAt: { kind: "number", min: 0, max: 10 },
		actAt: { kind: "number", min: 0, max: 10 },
		notes: T(LIMITS.notes),
	},
	"material-changes": {
		changedOn: { kind: "day", required: true },
		kinds: { kind: "enums", list: CHANGE_KINDS, required: true },
		description: T(LIMITS.notes, true),
		revalidateBy: { kind: "day" },
	},
	"compliance-reviews": {
		reviewedOn: { kind: "day", required: true },
		reviewer: T(LIMITS.shortText, true),
		laws: { kind: "enums", list: REVIEW_LAWS, required: true },
		lawsOther: T(LIMITS.shortText),
		conclusion: { kind: "enum", list: REVIEW_CONCLUSIONS, required: true },
		notes: T(LIMITS.text),
		findingIds: { kind: "ids" },
	},
	"regulatory-actions": {
		actionType: { kind: "enum", list: REGULATORY_ACTION_TYPES, required: true },
		jurisdiction: T(LIMITS.reference, true),
		openedOn: { kind: "day", required: true },
		closedOn: { kind: "day", nullable: true },
		status: { kind: "enum", list: REGULATORY_STATUSES },
		reference: T(LIMITS.reference),
		summary: T(LIMITS.text),
	},
	complaints: {
		externalRef: { kind: "ref", required: true },
		receivedOn: { kind: "day", required: true },
		category: { kind: "enum", list: COMPLAINT_CATEGORIES, required: true },
		outcome: { kind: "enum", list: COMPLAINT_OUTCOMES },
		remediation: T(LIMITS.notes),
		resolvedOn: { kind: "day", nullable: true },
	},
};

/**
 * A complaint's reference in the complaint system: letters, digits and
 * . _ : / # - only, no spaces and no "@" — so a name or an email address
 * cannot be recorded in its place.
 */
const REF = /^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,119}$/;
export const isExternalRef = (value: unknown): value is string => typeof value === "string" && REF.test(value);

const label = (field: string) => getMessage().MODEL_TESTING_FIELD_LABELS[field] || field;
const invalid = (field: string): [string, null] => [getMessage().MODEL_TESTING_INVALID_FIELD(label(field)), null];

const cleanText = (value: string, max: number) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);

function parseAttachments(value: unknown): Attachment[] | null {
	if (!Array.isArray(value) || value.length > LIMITS.attachments) return null;
	const out: Attachment[] = [];
	for (const item of value) {
		if (!item || typeof item !== "object") return null;
		const { name, location } = item as Body;
		if (typeof name !== "string" || typeof location !== "string") return null;
		const n = cleanText(name, LIMITS.shortText);
		if (!n) return null;
		out.push({ name: n, location: cleanText(location, LIMITS.notes) });
	}
	return out;
}

function parseProxy(value: unknown): ProxyAnalysis | null | undefined {
	if (value === null) return null;
	if (!value || typeof value !== "object") return undefined;
	const { variables, method, findings, action } = value as Body;
	if (!Array.isArray(variables) || variables.length > LIMITS.proxyVariables || variables.some((v) => typeof v !== "string")) return undefined;
	if ([method, findings, action].some((v) => v !== undefined && typeof v !== "string")) return undefined;
	const names = Array.from(new Set((variables as string[]).map((v) => cleanText(v, LIMITS.variable)).filter(Boolean)));
	return { variables: names, method: cleanText((method as string) ?? "", LIMITS.notes), findings: cleanText((findings as string) ?? "", LIMITS.text), action: cleanText((action as string) ?? "", LIMITS.notes) };
}

const count = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1e9;
const stat = (v: unknown): v is number | null => v === null || (typeof v === "number" && Number.isFinite(v));

/** The aggregates the browser computed; the measures are recomputed from them. Undefined when malformed. */
function parseDiscrimination(value: unknown): DiscriminationRecord | null | undefined {
	if (value === null) return null;
	if (!value || typeof value !== "object") return undefined;
	const b = value as Body;
	if (typeof b.groupColumn !== "string" || typeof b.outcomeColumn !== "string") return undefined;
	if (b.scoreColumn !== undefined && b.scoreColumn !== null && typeof b.scoreColumn !== "string") return undefined;
	if (!Array.isArray(b.groups) || !b.groups.length || b.groups.length > LIMITS.groups) return undefined;
	const groups: GroupAggregate[] = [];
	const seen = new Set<string>();
	for (const g of b.groups) {
		if (!g || typeof g !== "object") return undefined;
		const { group, n, favourable, scored = 0, meanScore = null, sdScore = null } = g as Body;
		if (typeof group !== "string" || !count(n) || !count(favourable) || favourable > n || !count(scored) || scored > n || !stat(meanScore) || !stat(sdScore)) return undefined;
		if (sdScore !== null && (sdScore as number) < 0) return undefined;
		const name = cleanText(group, LIMITS.groupLabel);
		if (!name || seen.has(name)) return undefined;
		seen.add(name);
		groups.push({ group: name, n, favourable, scored, meanScore: scored ? (meanScore as number | null) : null, sdScore: scored > 1 ? (sdScore as number | null) : null });
	}
	const favourableValues = Array.isArray(b.favourableValues) ? (b.favourableValues as unknown[]).filter((v): v is string => typeof v === "string").map((v) => cleanText(v, LIMITS.groupLabel)).slice(0, 20) : [];
	const rows = count(b.rows) ? b.rows : groups.reduce((s, g) => s + g.n, 0);
	const input: DiscriminationInput = {
		groupColumn: cleanText(b.groupColumn, LIMITS.variable),
		outcomeColumn: cleanText(b.outcomeColumn, LIMITS.variable),
		scoreColumn: typeof b.scoreColumn === "string" && b.scoreColumn.trim() ? cleanText(b.scoreColumn, LIMITS.variable) : null,
		favourableValues,
		rows,
		skipped: count(b.skipped) ? b.skipped : 0,
		groups,
	};
	return discriminationRecord(input);
}

/**
 * Reads a register's fields. `partial` (a change) reads only those present
 * and requires none. Returns the values keyed by field.
 */
export function parseFields(register: Register, body: unknown, partial: boolean): Parsed<Record<string, unknown>> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const b = body as Body;
	const out: Record<string, unknown> = {};
	for (const [field, spec] of Object.entries(SPECS[register])) {
		const present = field in b && b[field] !== undefined;
		if (!present) {
			if (!partial && "required" in spec && spec.required) return [m.MODEL_TESTING_REQUIRED(label(field)), null];
			continue;
		}
		const value = b[field];
		switch (spec.kind) {
			case "text": {
				if (typeof value !== "string") return invalid(field);
				const text = cleanText(value, spec.max);
				if (spec.required && !text) return [m.MODEL_TESTING_REQUIRED(label(field)), null];
				out[field] = text;
				break;
			}
			case "ref":
				if (!isExternalRef(value)) return invalid(field);
				out[field] = value;
				break;
			case "day":
				if (value === null && spec.nullable) out[field] = null;
				else if (isDay(value)) out[field] = value;
				else return invalid(field);
				break;
			case "enum":
				if (value === null && spec.nullable) out[field] = null;
				else if (typeof value === "string" && spec.list.includes(value)) out[field] = value;
				else return invalid(field);
				break;
			case "enums": {
				if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || !spec.list.includes(v))) return invalid(field);
				const list = spec.list.filter((v) => (value as string[]).includes(v));
				if (spec.required && !list.length) return [m.MODEL_TESTING_REQUIRED(label(field)), null];
				out[field] = list;
				break;
			}
			case "bool":
				if (typeof value !== "boolean") return invalid(field);
				out[field] = value;
				break;
			case "number":
				if (typeof value !== "number" || !Number.isFinite(value) || value < spec.min || value > spec.max) return invalid(field);
				out[field] = value;
				break;
			case "ids":
				if (!Array.isArray(value) || value.length > LIMITS.findingIds || value.some((v) => !isRecordId(v))) return invalid(field);
				out[field] = Array.from(new Set(value as string[]));
				break;
			case "attachments": {
				const list = parseAttachments(value);
				if (!list) return invalid(field);
				out[field] = list;
				break;
			}
			case "proxy": {
				const proxy = parseProxy(value);
				if (proxy === undefined) return invalid(field);
				out[field] = proxy;
				break;
			}
			case "discrimination": {
				const record = parseDiscrimination(value);
				if (record === undefined) return invalid(field);
				out[field] = record;
				break;
			}
		}
	}
	// Cross-field checks.
	if (register === "regulatory-actions" && typeof out.closedOn === "string" && typeof out.openedOn === "string" && out.closedOn < out.openedOn) return invalid("closedOn");
	if (register === "complaints" && typeof out.resolvedOn === "string" && typeof out.receivedOn === "string" && out.resolvedOn < out.receivedOn) return invalid("resolvedOn");
	if (register === "material-changes" && typeof out.revalidateBy === "string" && typeof out.changedOn === "string" && out.revalidateBy < out.changedOn) return invalid("revalidateBy");
	if (register === "monitoring" && typeof out.warnAt === "number" && typeof out.actAt === "number" && out.actAt < out.warnAt) return invalid("actAt");
	return [null, out];
}

export type DriftInput = { value: number; level: ReturnType<typeof driftLevel>; warnAt: number; actAt: number; bins: { label: string; expected: number; actual: number; contribution: number }[] };

/** The two binned distributions of a drift measurement (counts or proportions); the PSI and level are computed here. */
export function parseDrift(body: Body): Parsed<DriftInput> {
	const m = getMessage();
	const { expected, actual, labels } = body;
	const nums = (v: unknown): v is number[] => Array.isArray(v) && v.length >= 2 && v.length <= LIMITS.bins && v.every((x) => typeof x === "number" && Number.isFinite(x) && x >= 0);
	if (!nums(expected) || !nums(actual) || expected.length !== actual.length) return [m.MODEL_TESTING_INVALID_BINS, null];
	if (labels !== undefined && (!Array.isArray(labels) || labels.length !== expected.length || labels.some((l) => typeof l !== "string"))) return [m.MODEL_TESTING_INVALID_BINS, null];
	const result = psi(expected, actual, ((labels as string[] | undefined) ?? []).map((l) => cleanText(l, LIMITS.groupLabel)));
	if (!result) return [m.MODEL_TESTING_INVALID_BINS, null];
	const warnAt = typeof body.warnAt === "number" ? body.warnAt : DEFAULT_WARN;
	const actAt = typeof body.actAt === "number" ? body.actAt : DEFAULT_ACT;
	return [null, { value: result.value, level: driftLevel(result.value, warnAt, actAt), warnAt, actAt, bins: result.bins }];
}

export type CreateInput = { assetKey: string; fields: Record<string, unknown>; drift?: DriftInput };

/** A new record: the asset, its fields and, for a drift measurement, the computed index. */
export function parseCreate(register: Register, body: unknown): Parsed<CreateInput> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const b = body as Body;
	if (!isAssetKey(b.assetKey)) return [m.INVENTORY_INVALID_KEY, null];
	const [err, fields] = parseFields(register, b, false);
	if (err || !fields) return [err ?? m.MALFORMED_INPUTS, null];
	if (register !== "monitoring") return [null, { assetKey: b.assetKey, fields }];
	const [driftErr, drift] = parseDrift(b);
	if (driftErr || !drift) return [driftErr ?? m.MODEL_TESTING_INVALID_BINS, null];
	return [null, { assetKey: b.assetKey, fields, drift }];
}

/** A complaint import: { assetKey, rows: [{ externalRef, receivedOn, category, outcome?, remediation?, resolvedOn? }] }. */
export function parseComplaintImport(body: unknown): Parsed<{ assetKey: string; rows: Record<string, unknown>[] }> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const b = body as Body;
	if (!isAssetKey(b.assetKey)) return [m.INVENTORY_INVALID_KEY, null];
	if (!Array.isArray(b.rows) || !b.rows.length || b.rows.length > LIMITS.importRows) return [m.MODEL_TESTING_IMPORT_ROWS(LIMITS.importRows), null];
	const rows: Record<string, unknown>[] = [];
	for (let i = 0; i < b.rows.length; i += 1) {
		const [err, fields] = parseFields("complaints", b.rows[i], false);
		if (err || !fields) return [m.MODEL_TESTING_IMPORT_ROW(i + 1, err ?? m.MALFORMED_INPUTS), null];
		rows.push(fields);
	}
	return [null, { assetKey: b.assetKey, rows }];
}

export type ChangeInput = { action: "update"; fields: Record<string, unknown> } | { action: ValidationAction; notes: string };

/** A change to a record: its fields, or (a validation) a step of its sign-off. */
export function parseChange(register: Register, body: unknown): Parsed<ChangeInput> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const b = body as Body;
	const action = b.action ?? "update";
	if (action === "update") {
		const [err, fields] = parseFields(register, b, true);
		if (err || !fields) return [err ?? m.MALFORMED_INPUTS, null];
		if (!Object.keys(fields).length) return [m.MODEL_TESTING_NOTHING_TO_CHANGE, null];
		return [null, { action: "update", fields }];
	}
	if (register !== "validations" || typeof action !== "string" || !(VALIDATION_ACTIONS as readonly string[]).includes(action)) return [m.MODEL_TESTING_INVALID_ACTION, null];
	if (b.notes !== undefined && typeof b.notes !== "string") return invalid("signOffNotes");
	return [null, { action: action as ValidationAction, notes: cleanText((b.notes as string | undefined) ?? "", LIMITS.notes) }];
}

/** The cadence settings: { assetKey? ("*" or omitted for the default), months, revalidateDays }. */
export function parseCadence(body: unknown): Parsed<{ assetKey: string; months: number | null; revalidateDays: number | null; clear: boolean }> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const b = body as Body;
	const assetKey = b.assetKey === undefined || b.assetKey === "*" ? "*" : b.assetKey;
	if (assetKey !== "*" && !isAssetKey(assetKey)) return [m.INVENTORY_INVALID_KEY, null];
	if (b.clear === true) {
		if (assetKey === "*") return invalid("clear");
		return [null, { assetKey: assetKey as string, months: null, revalidateDays: null, clear: true }];
	}
	const int = (v: unknown, max: number) => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max;
	if (!int(b.months, LIMITS.cadenceMonths)) return invalid("months");
	if (b.revalidateDays !== undefined && !int(b.revalidateDays, LIMITS.revalidateDays)) return invalid("revalidateDays");
	return [null, { assetKey: assetKey as string, months: b.months as number, revalidateDays: (b.revalidateDays as number | undefined) ?? null, clear: false }];
}
