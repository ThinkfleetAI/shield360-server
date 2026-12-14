// SHIELD: internal audits and management reviews — reading a request. Pure,
// so the rules are tested without a database.
//
// Frameworks and control ids are checked against the policy packs; user ids
// are only shaped here (records.ts checks each is a member of the
// organisation); record ids are cuids. Free text is short, trimmed and
// stripped of control characters, as findings' is (findings/input.ts). Fields
// that do not belong to an action are ignored.

import getMessage from "@/constants/messages";
import { POLICY_PACKS, type PolicyPack } from "@/lib/platform/governance/policy-packs";
import { cleanText, packOf, parseDueDate } from "@/lib/platform/governance/findings/input";
import { FINDING_LIMITS, isFindingSeverity, type FindingSeverity } from "@/lib/platform/governance/findings/types";
import {
	MS_LIMITS,
	addDays,
	dayKey,
	dayOf,
	daysBetween,
	isActionCategory,
	isActionStatus,
	isConclusion,
	isRecordId,
	isUserId,
	startOfUtcDay,
	type ActionCategory,
	type ActionStatus,
	type Conclusion,
} from "./types";

type Errors = string[];
type Body = Record<string, unknown>;
const isObject = (body: unknown): body is Body => !!body && typeof body === "object" && !Array.isArray(body);

function text(body: Body, key: string, max: number, errors: Errors): string | undefined {
	if (!(key in body) || body[key] === undefined) return undefined;
	const value = body[key];
	if (value === null) return "";
	if (typeof value !== "string") {
		errors.push(getMessage().MS_INVALID_FIELD(key));
		return undefined;
	}
	const cleaned = cleanText(value);
	if (cleaned.length > max) {
		errors.push(getMessage().MS_FIELD_TOO_LONG(key, max));
		return undefined;
	}
	return cleaned;
}

/** A day within MS_LIMITS.dateRangeDays of today, either way. */
export function parseNearDay(value: unknown, now: Date): string | null {
	const day = dayOf(value);
	if (!day) return null;
	const today = startOfUtcDay(now);
	if (day < addDays(today, -MS_LIMITS.dateRangeDays) || day > addDays(today, MS_LIMITS.dateRangeDays)) return null;
	return dayKey(day);
}

function userIds(value: unknown, max: number, key: string, errors: Errors): string[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value) || value.length > max || value.some((v) => !isUserId(v))) {
		errors.push(getMessage().MS_INVALID_USERS(key, max));
		return undefined;
	}
	return Array.from(new Set(value as string[]));
}

// ---------------------------------------------------------------- internal audits

export type AuditDetails = {
	title: string;
	framework: string;
	controlIds: string[];
	scope: string;
	criteria: string;
	plannedDate: string;
	leadAuditorUserId: string | null;
	leadAuditorName: string;
};
export type AuditCreate = AuditDetails & { overrideReason: string };

export type AuditChange =
	| { action: "update"; patch: Partial<AuditDetails>; overrideReason?: string }
	| { action: "start"; overrideReason?: string }
	| { action: "report"; summary?: string }
	| { action: "conclude"; conclusions: { controlId: string; conclusion: Conclusion; note: string }[]; summary?: string }
	| { action: "raise_finding"; controlId: string; severity?: FindingSeverity; dueDate?: string; owner?: string };

/** Reads framework and controlIds together: every id must be a control of the framework's pack. */
function scopeOf(body: Body, errors: Errors, packs: PolicyPack[], required: boolean): { framework: string; controlIds: string[] } | undefined {
	const m = getMessage();
	const hasFramework = body.framework !== undefined;
	const hasIds = body.controlIds !== undefined;
	if (!hasFramework && !hasIds) {
		if (required) errors.push(m.MS_INVALID_FRAMEWORK);
		return undefined;
	}
	const pack = packOf(body.framework, packs);
	if (!pack) {
		errors.push(m.MS_INVALID_FRAMEWORK);
		return undefined;
	}
	const raw = hasIds ? body.controlIds : [];
	if (!Array.isArray(raw) || raw.length > MS_LIMITS.controls || raw.some((id) => typeof id !== "string")) {
		errors.push(m.MS_INVALID_CONTROLS(MS_LIMITS.controls));
		return undefined;
	}
	const ids = Array.from(new Set((raw as string[]).map((id) => id.trim()).filter(Boolean)));
	if (ids.some((id) => !pack.controls.some((c) => c.control_id === id))) {
		errors.push(m.MS_INVALID_CONTROL);
		return undefined;
	}
	return { framework: pack.framework, controlIds: ids };
}

function auditDetails(body: Body, now: Date, packs: PolicyPack[], creating: boolean, errors: Errors): Partial<AuditDetails> {
	const m = getMessage();
	const out: Partial<AuditDetails> = {};
	const title = text(body, "title", MS_LIMITS.title, errors);
	if (title !== undefined) {
		if (!title) errors.push(m.MS_TITLE_REQUIRED);
		else out.title = title;
	} else if (creating) errors.push(m.MS_TITLE_REQUIRED);
	const scope = scopeOf(body, errors, packs, creating);
	if (scope) Object.assign(out, scope);
	const scopeText = text(body, "scope", MS_LIMITS.scope, errors);
	if (scopeText !== undefined) out.scope = scopeText;
	const criteria = text(body, "criteria", MS_LIMITS.criteria, errors);
	if (criteria !== undefined) out.criteria = criteria;
	if (body.plannedDate !== undefined) {
		const day = parseNearDay(body.plannedDate, now);
		if (day) out.plannedDate = day;
		else errors.push(m.MS_INVALID_DATE("plannedDate"));
	} else if (creating) errors.push(m.MS_INVALID_DATE("plannedDate"));
	if (body.leadAuditorUserId !== undefined) {
		if (body.leadAuditorUserId === null || body.leadAuditorUserId === "") out.leadAuditorUserId = null;
		else if (isUserId(body.leadAuditorUserId)) out.leadAuditorUserId = body.leadAuditorUserId;
		else errors.push(m.MS_INVALID_FIELD("leadAuditorUserId"));
	}
	const name = text(body, "leadAuditorName", MS_LIMITS.leadAuditorName, errors);
	if (name !== undefined) out.leadAuditorName = name;
	return out;
}

export function parseAuditCreate(body: unknown, now = new Date(), packs: PolicyPack[] = POLICY_PACKS): [string | null, AuditCreate | null] {
	const m = getMessage();
	if (!isObject(body)) return [m.MALFORMED_INPUTS, null];
	const errors: Errors = [];
	const out = auditDetails(body, now, packs, true, errors);
	const overrideReason = text(body, "overrideReason", MS_LIMITS.overrideReason, errors) ?? "";
	if (errors.length) return [errors[0], null];
	return [
		null,
		{
			title: out.title!,
			framework: out.framework!,
			controlIds: out.controlIds ?? [],
			scope: out.scope ?? "",
			criteria: out.criteria ?? "",
			plannedDate: out.plannedDate!,
			leadAuditorUserId: out.leadAuditorUserId ?? null,
			leadAuditorName: out.leadAuditorName ?? "",
			overrideReason,
		},
	];
}

export function parseAuditChange(body: unknown, now = new Date(), packs: PolicyPack[] = POLICY_PACKS): [string | null, AuditChange | null] {
	const m = getMessage();
	if (!isObject(body)) return [m.MALFORMED_INPUTS, null];
	const action = body.action === undefined ? "update" : body.action;
	const errors: Errors = [];
	if (action === "update") {
		const patch = auditDetails(body, now, packs, false, errors);
		const overrideReason = text(body, "overrideReason", MS_LIMITS.overrideReason, errors);
		if (errors.length) return [errors[0], null];
		if (!Object.keys(patch).length && overrideReason === undefined) return [m.MS_NOTHING_TO_CHANGE, null];
		return [null, { action: "update", patch, ...(overrideReason !== undefined ? { overrideReason } : {}) }];
	}
	if (action === "start") {
		const overrideReason = text(body, "overrideReason", MS_LIMITS.overrideReason, errors);
		if (errors.length) return [errors[0], null];
		return [null, { action: "start", ...(overrideReason !== undefined ? { overrideReason } : {}) }];
	}
	if (action === "report") {
		const summary = text(body, "summary", MS_LIMITS.summary, errors);
		if (errors.length) return [errors[0], null];
		return [null, { action: "report", ...(summary !== undefined ? { summary } : {}) }];
	}
	if (action === "conclude") {
		const raw = body.conclusions === undefined ? [] : body.conclusions;
		if (!Array.isArray(raw) || raw.length > MS_LIMITS.conclusionsPerRequest) return [m.MS_INVALID_FIELD("conclusions"), null];
		const conclusions: { controlId: string; conclusion: Conclusion; note: string }[] = [];
		for (const item of raw) {
			if (!isObject(item) || typeof item.controlId !== "string" || !/^[A-Za-z0-9._-]{1,40}$/.test(item.controlId) || !isConclusion(item.conclusion)) {
				return [m.MS_INVALID_FIELD("conclusions"), null];
			}
			const note = text(item, "note", MS_LIMITS.note, errors) ?? "";
			conclusions.push({ controlId: item.controlId, conclusion: item.conclusion, note });
		}
		const summary = text(body, "summary", MS_LIMITS.summary, errors);
		if (errors.length) return [errors[0], null];
		if (!conclusions.length && summary === undefined) return [m.MS_NOTHING_TO_CHANGE, null];
		return [null, { action: "conclude", conclusions, ...(summary !== undefined ? { summary } : {}) }];
	}
	if (action === "raise_finding") {
		if (typeof body.controlId !== "string" || !/^[A-Za-z0-9._-]{1,40}$/.test(body.controlId)) return [m.MS_INVALID_FIELD("controlId"), null];
		const out: Extract<AuditChange, { action: "raise_finding" }> = { action: "raise_finding", controlId: body.controlId };
		if (body.severity !== undefined) {
			if (!isFindingSeverity(body.severity)) return [m.MS_INVALID_FIELD("severity"), null];
			out.severity = body.severity;
		}
		if (body.dueDate !== undefined) {
			const due = parseDueDate(body.dueDate, now);
			if (!due) return [m.FINDING_INVALID_DUE_DATE(FINDING_LIMITS.dueMaxDays), null];
			out.dueDate = due;
		}
		const owner = text(body, "owner", FINDING_LIMITS.owner, errors);
		if (owner !== undefined) out.owner = owner;
		if (errors.length) return [errors[0], null];
		return [null, out];
	}
	return [m.MS_INVALID_ACTION, null];
}

// ---------------------------------------------------------------- management reviews

export type ReviewDetails = {
	title: string;
	periodFrom: string;
	periodTo: string;
	meetingDate: string;
	attendeeUserIds: string[];
	externalAttendees: string[];
	issuesChanges: string;
	interestedParties: string;
	improvementOpportunities: string;
};
export type ReviewCreate = Pick<ReviewDetails, "title" | "periodFrom" | "periodTo" | "meetingDate" | "attendeeUserIds" | "externalAttendees">;

export type ActionDetails = { category: ActionCategory; description: string; owner: string; dueDate: string };

export type ReviewChange =
	| { action: "update"; patch: Partial<ReviewDetails> }
	| { action: "hold" }
	| { action: "sign_off" }
	| { action: "add_action"; item: ActionDetails }
	| { action: "update_action"; actionId: string; patch: Partial<ActionDetails> & { status?: ActionStatus } }
	| { action: "remove_action"; actionId: string }
	| { action: "raise_finding"; actionId: string; severity?: FindingSeverity; dueDate?: string };

/** Checks a period: real days, from not after to, at most MS_LIMITS.periodMaxDays long. */
export function periodError(from: string, to: string): string | null {
	const start = dayOf(from);
	const end = dayOf(to);
	const m = getMessage();
	if (!start || !end || start > end) return m.REVIEW_INVALID_PERIOD(MS_LIMITS.periodMaxDays);
	if (daysBetween(start, end) > MS_LIMITS.periodMaxDays) return m.REVIEW_INVALID_PERIOD(MS_LIMITS.periodMaxDays);
	return null;
}

function externalNames(value: unknown, errors: Errors): string[] | undefined {
	if (value === undefined) return undefined;
	const m = getMessage();
	if (!Array.isArray(value) || value.length > MS_LIMITS.externalAttendees || value.some((v) => typeof v !== "string")) {
		errors.push(m.REVIEW_INVALID_EXTERNAL(MS_LIMITS.externalAttendees, MS_LIMITS.externalName));
		return undefined;
	}
	const names = Array.from(new Set((value as string[]).map(cleanText).filter(Boolean)));
	if (names.some((n) => n.length > MS_LIMITS.externalName)) {
		errors.push(m.REVIEW_INVALID_EXTERNAL(MS_LIMITS.externalAttendees, MS_LIMITS.externalName));
		return undefined;
	}
	return names;
}

function reviewDetails(body: Body, now: Date, creating: boolean, errors: Errors): Partial<ReviewDetails> {
	const m = getMessage();
	const out: Partial<ReviewDetails> = {};
	const title = text(body, "title", MS_LIMITS.title, errors);
	if (title !== undefined) {
		if (!title) errors.push(m.MS_TITLE_REQUIRED);
		else out.title = title;
	} else if (creating) errors.push(m.MS_TITLE_REQUIRED);
	for (const key of ["periodFrom", "periodTo", "meetingDate"] as const) {
		if (body[key] !== undefined) {
			const day = parseNearDay(body[key], now);
			if (day) out[key] = day;
			else errors.push(m.MS_INVALID_DATE(key));
		} else if (creating) errors.push(m.MS_INVALID_DATE(key));
	}
	const attendees = userIds(body.attendeeUserIds, MS_LIMITS.attendees, "attendeeUserIds", errors);
	if (attendees) out.attendeeUserIds = attendees;
	const external = externalNames(body.externalAttendees, errors);
	if (external) out.externalAttendees = external;
	if (!creating) {
		for (const key of ["issuesChanges", "interestedParties", "improvementOpportunities"] as const) {
			const value = text(body, key, MS_LIMITS.reviewText, errors);
			if (value !== undefined) out[key] = value;
		}
	}
	return out;
}

export function parseReviewCreate(body: unknown, now = new Date()): [string | null, ReviewCreate | null] {
	const m = getMessage();
	if (!isObject(body)) return [m.MALFORMED_INPUTS, null];
	const errors: Errors = [];
	const out = reviewDetails(body, now, true, errors);
	if (errors.length) return [errors[0], null];
	const period = periodError(out.periodFrom!, out.periodTo!);
	if (period) return [period, null];
	return [
		null,
		{
			title: out.title!,
			periodFrom: out.periodFrom!,
			periodTo: out.periodTo!,
			meetingDate: out.meetingDate!,
			attendeeUserIds: out.attendeeUserIds ?? [],
			externalAttendees: out.externalAttendees ?? [],
		},
	];
}

function actionDetails(body: Body, now: Date, creating: boolean, errors: Errors): Partial<ActionDetails> {
	const m = getMessage();
	const out: Partial<ActionDetails> = {};
	if (body.category !== undefined) {
		if (isActionCategory(body.category)) out.category = body.category;
		else errors.push(m.MS_INVALID_FIELD("category"));
	} else if (creating) out.category = "improvement";
	const description = text(body, "description", MS_LIMITS.actionDescription, errors);
	if (description !== undefined) {
		if (!description) errors.push(m.REVIEW_ACTION_DESCRIPTION_REQUIRED);
		else out.description = description;
	} else if (creating) errors.push(m.REVIEW_ACTION_DESCRIPTION_REQUIRED);
	const owner = text(body, "owner", MS_LIMITS.actionOwner, errors);
	if (owner !== undefined) out.owner = owner;
	if (creating && !out.owner) errors.push(m.REVIEW_ACTION_OWNER_REQUIRED);
	if (body.dueDate !== undefined) {
		const due = parseDueDate(body.dueDate, now);
		if (due) out.dueDate = due;
		else errors.push(m.FINDING_INVALID_DUE_DATE(FINDING_LIMITS.dueMaxDays));
	} else if (creating) errors.push(m.FINDING_INVALID_DUE_DATE(FINDING_LIMITS.dueMaxDays));
	return out;
}

export function parseReviewChange(body: unknown, now = new Date()): [string | null, ReviewChange | null] {
	const m = getMessage();
	if (!isObject(body)) return [m.MALFORMED_INPUTS, null];
	const action = body.action === undefined ? "update" : body.action;
	const errors: Errors = [];
	const actionId = () => (isRecordId(body.actionId) ? body.actionId : null);
	switch (action) {
		case "update": {
			const patch = reviewDetails(body, now, false, errors);
			if (errors.length) return [errors[0], null];
			if (!Object.keys(patch).length) return [m.MS_NOTHING_TO_CHANGE, null];
			return [null, { action: "update", patch }];
		}
		case "hold":
		case "sign_off":
			return [null, { action: action as "hold" | "sign_off" }];
		case "add_action": {
			const item = actionDetails(body, now, true, errors);
			if (errors.length) return [errors[0], null];
			return [null, { action: "add_action", item: item as ActionDetails }];
		}
		case "update_action": {
			const id = actionId();
			if (!id) return [m.MS_INVALID_FIELD("actionId"), null];
			const patch: Partial<ActionDetails> & { status?: ActionStatus } = actionDetails(body, now, false, errors);
			if (body.status !== undefined) {
				if (isActionStatus(body.status)) patch.status = body.status;
				else errors.push(m.MS_INVALID_FIELD("status"));
			}
			if (errors.length) return [errors[0], null];
			if (!Object.keys(patch).length) return [m.MS_NOTHING_TO_CHANGE, null];
			return [null, { action: "update_action", actionId: id, patch }];
		}
		case "remove_action": {
			const id = actionId();
			return id ? [null, { action: "remove_action", actionId: id }] : [m.MS_INVALID_FIELD("actionId"), null];
		}
		case "raise_finding": {
			const id = actionId();
			if (!id) return [m.MS_INVALID_FIELD("actionId"), null];
			const out: Extract<ReviewChange, { action: "raise_finding" }> = { action: "raise_finding", actionId: id };
			if (body.severity !== undefined) {
				if (!isFindingSeverity(body.severity)) return [m.MS_INVALID_FIELD("severity"), null];
				out.severity = body.severity;
			}
			if (body.dueDate !== undefined) {
				const due = parseDueDate(body.dueDate, now);
				if (!due) return [m.FINDING_INVALID_DUE_DATE(FINDING_LIMITS.dueMaxDays), null];
				out.dueDate = due;
			}
			return [null, out];
		}
	}
	return [m.MS_INVALID_ACTION, null];
}

// ---------------------------------------------------------------- settings

export type SettingsChange = { reviewIntervalMonths?: number; auditFrequencyMonths?: number };

export function parseSettingsChange(body: unknown): [string | null, SettingsChange | null] {
	const m = getMessage();
	if (!isObject(body)) return [m.MALFORMED_INPUTS, null];
	const out: SettingsChange = {};
	for (const key of ["reviewIntervalMonths", "auditFrequencyMonths"] as const) {
		const value = body[key];
		if (value === undefined) continue;
		if (typeof value !== "number" || !Number.isInteger(value) || value < MS_LIMITS.intervalMinMonths || value > MS_LIMITS.intervalMaxMonths) {
			return [m.MS_INVALID_INTERVAL(key, MS_LIMITS.intervalMinMonths, MS_LIMITS.intervalMaxMonths), null];
		}
		out[key] = value;
	}
	if (!Object.keys(out).length) return [m.MS_NOTHING_TO_CHANGE, null];
	return [null, out];
}

/** Reads `?framework=` for the audit programme; the default is ISO/IEC 42001 when it has a pack. */
export function parseProgrammeFramework(params: URLSearchParams, packs: PolicyPack[] = POLICY_PACKS): [string | null, string | null] {
	const framework = params.get("framework")?.trim() || "";
	if (!framework) return [null, (packs.find((p) => p.framework === "iso_42001") ?? packs[0])?.framework ?? null];
	return packOf(framework, packs) ? [null, framework] : [getMessage().MS_INVALID_FRAMEWORK, null];
}
