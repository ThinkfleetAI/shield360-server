// SHIELD: security cases and the review queue — reading requests. Everything
// a route takes is checked here before anything is read or written, and
// refused with a message the screen can show.

import getMessage from "@/constants/messages";
import { parseFeedRowId } from "@/lib/platform/compliance/feed-ids";
import {
	CASE_ACTIONS,
	CASE_LIMITS,
	REVIEW_LIMITS,
	isCaseAction,
	isCaseSeverity,
	isCaseStatus,
	isDismissReason,
	isEvidenceKind,
	isRecordId,
	isReviewOutcome,
	isReviewSource,
	type CaseAction,
	type CaseSeverity,
	type CaseStatus,
	type DismissReason,
	type EvidenceKind,
	type ReviewOutcome,
	type ReviewSource,
	type SamplingFilters,
} from "./types";

type Parsed<T> = [string | null, T | null];

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
/** A user id from the session store: a cuid, or the ids older accounts were given. */
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function text(value: unknown, max: number, field: string, required = false): Parsed<string> {
	const m = getMessage();
	if (value === undefined || value === null) return required ? [m.CASE_FIELD_REQUIRED(field), null] : [null, ""];
	if (typeof value !== "string" || value.length > max || CONTROL.test(value)) return [m.CASE_INVALID_FIELD(field), null];
	const trimmed = value.trim();
	if (required && !trimmed) return [m.CASE_FIELD_REQUIRED(field), null];
	return [null, trimmed];
}

/** A due date: yyyy-mm-dd (end of that UTC day) or an ISO time, in the future and not too far. */
export function parseDue(value: unknown, now = new Date()): Parsed<Date> {
	const m = getMessage();
	if (typeof value !== "string") return [m.CASE_INVALID_FIELD("slaDueAt"), null];
	const at = DAY.test(value) ? new Date(`${value}T23:59:59.000Z`) : new Date(value);
	if (!Number.isFinite(at.getTime())) return [m.CASE_INVALID_FIELD("slaDueAt"), null];
	if (at.getTime() < now.getTime() - 60_000 || at.getTime() > now.getTime() + CASE_LIMITS.slaMaxDays * 86_400_000) return [m.CASE_DUE_OUT_OF_RANGE(CASE_LIMITS.slaMaxDays), null];
	return [null, at];
}

/**
 * Evidence is named, never described: its kind and its id in its own store.
 * What it says, when it happened and who it is about are read from the
 * stored record on the server (records.ts resolveEvidence), so a request
 * cannot forge facts or point a case at someone else. Anything else in an
 * evidence entry is refused.
 */
export type EvidenceInput = { kind: Exclude<EvidenceKind, "review_item">; ref: string };

/** A story or a detection alert: a record id. */
const RECORD_REF = /^[A-Za-z0-9_-]{1,64}$/;

export function parseEvidenceList(raw: unknown, required = false): Parsed<EvidenceInput[]> {
	const m = getMessage();
	if (raw === undefined || raw === null) return required ? [m.CASE_EVIDENCE_REQUIRED, null] : [null, []];
	if (!Array.isArray(raw)) return [m.CASE_INVALID_FIELD("evidence"), null];
	if (required && !raw.length) return [m.CASE_EVIDENCE_REQUIRED, null];
	if (raw.length > CASE_LIMITS.evidencePerRequest) return [m.CASE_TOO_MUCH_EVIDENCE(CASE_LIMITS.evidencePerRequest), null];
	const out: EvidenceInput[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (!isRecord(item) || !isEvidenceKind(item.kind) || typeof item.ref !== "string") return [m.CASE_INVALID_EVIDENCE, null];
		// Only the kind and the id: facts, times and people come from the record.
		if (Object.keys(item).some((k) => k !== "kind" && k !== "ref")) return [m.CASE_EVIDENCE_ID_ONLY, null];
		// Review items are linked by the review route itself, never by a request.
		if (item.kind === "review_item") return [m.CASE_INVALID_EVIDENCE, null];
		const row = item.kind === "violation" || item.kind === "data_protection" ? parseFeedRowId(item.ref) : null;
		const valid = item.kind === "violation" ? !!row : item.kind === "data_protection" ? row?.source === "guard" : RECORD_REF.test(item.ref);
		if (!valid) return [m.CASE_INVALID_EVIDENCE, null];
		const key = `${item.kind}\u0001${item.ref}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ kind: item.kind, ref: item.ref });
	}
	return [null, out];
}

export type CaseCreate = {
	title: string;
	description: string;
	severity: CaseSeverity | null;
	assigneeUserId: string | null;
	slaDueAt: Date | null;
	/** One case for all the evidence, or one per person it is about. */
	group: "single" | "per_subject";
	evidence: EvidenceInput[];
};

export function parseCaseCreate(raw: unknown, now = new Date()): Parsed<CaseCreate> {
	const m = getMessage();
	if (!isRecord(raw)) return [m.MALFORMED_INPUTS, null];
	const [te, title] = text(raw.title, CASE_LIMITS.title, "title");
	if (te) return [te, null];
	const [de, description] = text(raw.description, CASE_LIMITS.description, "description");
	if (de) return [de, null];
	let severity: CaseSeverity | null = null;
	if (raw.severity !== undefined && raw.severity !== null) {
		if (!isCaseSeverity(raw.severity)) return [m.CASE_INVALID_FIELD("severity"), null];
		severity = raw.severity;
	}
	let assigneeUserId: string | null = null;
	if (raw.assigneeUserId !== undefined && raw.assigneeUserId !== null && raw.assigneeUserId !== "") {
		if (typeof raw.assigneeUserId !== "string" || !USER_ID.test(raw.assigneeUserId)) return [m.CASE_INVALID_FIELD("assigneeUserId"), null];
		assigneeUserId = raw.assigneeUserId;
	}
	let slaDueAt: Date | null = null;
	if (raw.slaDueAt !== undefined && raw.slaDueAt !== null && raw.slaDueAt !== "") {
		const [due, at] = parseDue(raw.slaDueAt, now);
		if (due) return [due, null];
		slaDueAt = at;
	}
	const group = raw.group === undefined ? "single" : raw.group;
	if (group !== "single" && group !== "per_subject") return [m.CASE_INVALID_FIELD("group"), null];
	const [ee, evidence] = parseEvidenceList(raw.evidence);
	if (ee || !evidence) return [ee, null];
	if (!evidence.length && !title) return [m.CASE_FIELD_REQUIRED("title"), null];
	return [null, { title: title as string, description: description as string, severity, assigneeUserId, slaDueAt, group, evidence }];
}

export type CaseChange =
	| { action: "update"; title?: string; description?: string; severity?: CaseSeverity; slaDueAt?: Date }
	| { action: "assign"; assigneeUserId: string | null }
	| { action: CaseAction; resolution?: string; dismissReason?: DismissReason; note?: string; raiseFinding?: boolean };

export function parseCaseChange(raw: unknown, now = new Date()): Parsed<CaseChange> {
	const m = getMessage();
	if (!isRecord(raw)) return [m.MALFORMED_INPUTS, null];
	const action = raw.action;
	if (action === "update") {
		const out: { action: "update"; title?: string; description?: string; severity?: CaseSeverity; slaDueAt?: Date } = { action: "update" };
		if (raw.title !== undefined) {
			const [e, v] = text(raw.title, CASE_LIMITS.title, "title", true);
			if (e) return [e, null];
			out.title = v as string;
		}
		if (raw.description !== undefined) {
			const [e, v] = text(raw.description, CASE_LIMITS.description, "description");
			if (e) return [e, null];
			out.description = v as string;
		}
		if (raw.severity !== undefined) {
			if (!isCaseSeverity(raw.severity)) return [m.CASE_INVALID_FIELD("severity"), null];
			out.severity = raw.severity;
		}
		if (raw.slaDueAt !== undefined) {
			const [e, v] = parseDue(raw.slaDueAt, now);
			if (e) return [e, null];
			out.slaDueAt = v as Date;
		}
		return [null, out];
	}
	if (action === "assign") {
		const id = raw.assigneeUserId;
		if (id === null || id === "") return [null, { action: "assign", assigneeUserId: null }];
		if (typeof id !== "string" || !USER_ID.test(id)) return [m.CASE_INVALID_FIELD("assigneeUserId"), null];
		return [null, { action: "assign", assigneeUserId: id }];
	}
	if (!isCaseAction(action)) return [m.CASE_INVALID_ACTION, null];
	const out: { action: CaseAction; resolution?: string; dismissReason?: DismissReason; note?: string; raiseFinding?: boolean } = { action };
	if (raw.resolution !== undefined) {
		const [e, v] = text(raw.resolution, CASE_LIMITS.resolution, "resolution");
		if (e) return [e, null];
		out.resolution = v as string;
	}
	if (raw.note !== undefined) {
		const [e, v] = text(raw.note, CASE_LIMITS.resolution, "note");
		if (e) return [e, null];
		out.note = v as string;
	}
	if (raw.dismissReason !== undefined) {
		if (!isDismissReason(raw.dismissReason)) return [m.CASE_INVALID_FIELD("dismissReason"), null];
		out.dismissReason = raw.dismissReason;
	}
	if (raw.raiseFinding !== undefined) {
		if (typeof raw.raiseFinding !== "boolean") return [m.CASE_INVALID_FIELD("raiseFinding"), null];
		if (raw.raiseFinding && action !== "escalate") return [m.CASE_INVALID_FIELD("raiseFinding"), null];
		out.raiseFinding = raw.raiseFinding;
	}
	return [null, out];
}

export function parseComment(raw: unknown): Parsed<string> {
	const m = getMessage();
	if (!isRecord(raw)) return [m.MALFORMED_INPUTS, null];
	const [e, body] = text(raw.body, CASE_LIMITS.comment, "body", true);
	return e ? [e, null] : [null, body];
}

export type CaseFilters = { status?: CaseStatus | "open"; severity?: CaseSeverity; assignee?: "me" | "none" | string; breached?: boolean };

export function parseCaseFilters(params: URLSearchParams): Parsed<CaseFilters> {
	const m = getMessage();
	const out: CaseFilters = {};
	const status = params.get("status");
	if (status) {
		if (status !== "open" && !isCaseStatus(status)) return [m.CASE_INVALID_FIELD("status"), null];
		out.status = status as CaseStatus | "open";
	}
	const severity = params.get("severity");
	if (severity) {
		if (!isCaseSeverity(severity)) return [m.CASE_INVALID_FIELD("severity"), null];
		out.severity = severity;
	}
	const assignee = params.get("assignee");
	if (assignee) {
		if (assignee !== "me" && assignee !== "none" && !USER_ID.test(assignee)) return [m.CASE_INVALID_FIELD("assignee"), null];
		out.assignee = assignee;
	}
	if (params.get("breached") === "1") out.breached = true;
	return [null, out];
}

export const isCaseId = isRecordId;
export const CASE_ACTION_LIST = CASE_ACTIONS;

// ---------------------------------------------------------------- review queue

export type SamplingPolicyInput = {
	name: string;
	enabled: boolean;
	source: ReviewSource;
	ratePerTenThousand: number;
	maxPerRun: number;
	slaHours: number;
	filters: SamplingFilters;
};

const int = (v: unknown, min: number, max: number): number | null => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null);
const FILTER_VALUE = /^[A-Za-z0-9_.:@/ -]{1,120}$/;

function parseSamplingFilters(raw: unknown, source: ReviewSource): Parsed<SamplingFilters> {
	const m = getMessage();
	if (raw === undefined || raw === null) return [null, {}];
	if (!isRecord(raw)) return [m.CASE_INVALID_FIELD("filters"), null];
	const allowed = source === "interactions" ? ["model", "service"] : ["category", "outcome", "tool"];
	const out: SamplingFilters = {};
	for (const [key, value] of Object.entries(raw)) {
		if (value === "" || value === null || value === undefined) continue;
		if (!allowed.includes(key) || typeof value !== "string" || !FILTER_VALUE.test(value.trim())) return [m.CASE_INVALID_FIELD(`filters.${key}`), null];
		out[key as keyof SamplingFilters] = value.trim();
	}
	return [null, out];
}

/** A sampling policy from a request. With `base`, fields left out keep their stored values. */
export function parseSamplingPolicy(raw: unknown, base?: SamplingPolicyInput): Parsed<SamplingPolicyInput> {
	const m = getMessage();
	if (!isRecord(raw)) return [m.MALFORMED_INPUTS, null];
	const pick = (key: keyof SamplingPolicyInput) => (raw[key] === undefined && base ? base[key] : raw[key]);
	const [ne, name] = text(pick("name"), REVIEW_LIMITS.name, "name", true);
	if (ne) return [ne, null];
	const enabled = pick("enabled") ?? true;
	if (typeof enabled !== "boolean") return [m.CASE_INVALID_FIELD("enabled"), null];
	const source = pick("source");
	if (!isReviewSource(source)) return [m.CASE_INVALID_FIELD("source"), null];
	const rate = int(pick("ratePerTenThousand") ?? 100, REVIEW_LIMITS.rateMin, REVIEW_LIMITS.rateMax);
	if (rate === null) return [m.CASE_INVALID_FIELD("ratePerTenThousand"), null];
	const perRun = int(pick("maxPerRun") ?? 20, REVIEW_LIMITS.perRunMin, REVIEW_LIMITS.perRunMax);
	if (perRun === null) return [m.CASE_INVALID_FIELD("maxPerRun"), null];
	const sla = int(pick("slaHours") ?? 72, REVIEW_LIMITS.slaHoursMin, REVIEW_LIMITS.slaHoursMax);
	if (sla === null) return [m.CASE_INVALID_FIELD("slaHours"), null];
	const [fe, filters] = parseSamplingFilters(raw.filters === undefined && base ? base.filters : raw.filters, source);
	if (fe || !filters) return [fe, null];
	return [null, { name: name as string, enabled, source, ratePerTenThousand: rate, maxPerRun: perRun, slaHours: sla, filters }];
}

export type ReviewDecision = { outcome: ReviewOutcome; note: string; openCase: boolean };

export function parseReviewDecision(raw: unknown): Parsed<ReviewDecision> {
	const m = getMessage();
	if (!isRecord(raw)) return [m.MALFORMED_INPUTS, null];
	if (!isReviewOutcome(raw.outcome)) return [m.CASE_INVALID_FIELD("outcome"), null];
	const [ne, note] = text(raw.note, REVIEW_LIMITS.note, "note");
	if (ne) return [ne, null];
	const openCase = raw.openCase === undefined ? false : raw.openCase;
	if (typeof openCase !== "boolean") return [m.CASE_INVALID_FIELD("openCase"), null];
	if (openCase && raw.outcome !== "violation") return [m.CASE_INVALID_FIELD("openCase"), null];
	return [null, { outcome: raw.outcome, note: note as string, openCase }];
}

export type RevealTarget = { type: "case" | "review_item"; id: string };

export function parseRevealTarget(raw: unknown): Parsed<RevealTarget> {
	const m = getMessage();
	if (!isRecord(raw)) return [m.MALFORMED_INPUTS, null];
	if ((raw.type !== "case" && raw.type !== "review_item") || !isRecordId(raw.id)) return [m.MALFORMED_INPUTS, null];
	return [null, { type: raw.type, id: raw.id }];
}
