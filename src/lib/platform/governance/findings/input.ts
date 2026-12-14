// SHIELD: findings — reading a request. Pure, so the rules are tested without
// a database.
//
// Ids are checked against what exists: a framework must be one the policy
// packs have and each control id one its pack has; a risk id is only shaped
// here (records.ts checks it is in the same environment). Free text is short,
// trimmed and stripped of control characters. Nothing is copied into it from
// telemetry: the platform fills only control ids and titles (suggestions.ts).

import getMessage from "@/constants/messages";
import { POLICY_PACKS, type PolicyPack } from "@/lib/platform/governance/policy-packs";
import {
	EFFECTIVENESS_BASES,
	FINDING_LIMITS,
	SERVER_ONLY_SOURCES,
	SUGGESTED_SOURCES,
	isFindingAction,
	isFindingSeverity,
	isFindingSource,
	isFindingStatus,
	type EffectivenessBasis,
	type FindingSeverity,
	type FindingSource,
	type FindingStatus,
} from "./types";
import type { ActionInput } from "./workflow";

const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The risk register's id shape (risk/records.ts); records.ts checks the risk is in the same environment. */
const RISK_ID = /^[A-Za-z0-9_-]{8,64}$/;
const isRiskId = (value: unknown): value is string => typeof value === "string" && RISK_ID.test(value);
const SUGGESTION_KEY = /^(control_gap|attestation_overdue):[a-z0-9_]{1,40}:[A-Za-z0-9._-]{1,40}$/;

// Control characters other than tab and newline are dropped; text is trimmed.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
export const cleanText = (value: string) => value.replace(CONTROL_CHARS, "").trim();

export type FindingDetails = {
	title: string;
	description: string;
	severity: FindingSeverity;
	owner: string;
	/** yyyy-mm-dd. */
	dueDate: string;
	framework: string;
	controlIds: string[];
	riskId: string | null;
};

export type FindingCreate = FindingDetails & {
	source: FindingSource;
	suggestionKey: string | null;
	/** SHIELD: the internal audit or management review it is raised from. Set by the server, never read from a request. */
	sourceRecordId?: string | null;
};

export type FindingChange =
	| { action: "update"; patch: Partial<FindingDetails> }
	| (ActionInput & { patch?: undefined });

type Errors = string[];

function text(body: Record<string, unknown>, key: string, max: number, errors: Errors): string | undefined {
	if (!(key in body) || body[key] === undefined) return undefined;
	const value = body[key];
	if (value === null) return "";
	if (typeof value !== "string") {
		errors.push(getMessage().FINDING_INVALID_FIELD(key));
		return undefined;
	}
	const cleaned = cleanText(value);
	if (cleaned.length > max) {
		errors.push(getMessage().FINDING_FIELD_TOO_LONG(key, max));
		return undefined;
	}
	return cleaned;
}

/** A due date: a real UTC day, not before yesterday (any timezone's today) and at most FINDING_LIMITS.dueMaxDays ahead. */
export function parseDueDate(value: unknown, now: Date): string | null {
	if (typeof value !== "string" || !DAY.test(value)) return null;
	const t = Date.parse(`${value}T00:00:00.000Z`);
	if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== value) return null;
	const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
	if (t < today - DAY_MS || t > today + FINDING_LIMITS.dueMaxDays * DAY_MS) return null;
	return value;
}

/** The pack of a framework id, or null. */
export const packOf = (framework: unknown, packs: PolicyPack[] = POLICY_PACKS) => packs.find((p) => p.framework === framework) ?? null;

/** Reads `framework` and `controlIds` together: every id must be a control of the framework's pack. */
function controls(body: Record<string, unknown>, errors: Errors, packs: PolicyPack[], required: boolean): { framework: string; controlIds: string[] } | undefined {
	const m = getMessage();
	const hasIds = "controlIds" in body && body.controlIds !== undefined;
	const hasFramework = "framework" in body && body.framework !== undefined;
	if (!hasIds && !hasFramework) return required ? { framework: "", controlIds: [] } : undefined;
	const raw = hasIds ? body.controlIds : [];
	if (!Array.isArray(raw) || raw.some((id) => typeof id !== "string") || raw.length > FINDING_LIMITS.controls) {
		errors.push(m.FINDING_INVALID_CONTROLS(FINDING_LIMITS.controls));
		return undefined;
	}
	const ids = Array.from(new Set((raw as string[]).map((id) => id.trim()).filter(Boolean)));
	const framework = typeof body.framework === "string" ? body.framework.trim() : "";
	if (!ids.length) return { framework: framework && packOf(framework, packs) ? framework : "", controlIds: [] };
	const pack = packOf(framework, packs);
	if (!pack) {
		errors.push(m.FINDING_INVALID_FRAMEWORK);
		return undefined;
	}
	if (ids.some((id) => !pack.controls.some((c) => c.control_id === id))) {
		errors.push(m.FINDING_INVALID_CONTROL);
		return undefined;
	}
	return { framework: pack.framework, controlIds: ids };
}

function details(body: Record<string, unknown>, now: Date, packs: PolicyPack[], creating: boolean, errors: Errors): Partial<FindingDetails> {
	const m = getMessage();
	const out: Partial<FindingDetails> = {};
	const title = text(body, "title", FINDING_LIMITS.title, errors);
	if (title !== undefined) {
		if (!title) errors.push(m.FINDING_TITLE_REQUIRED);
		else out.title = title;
	} else if (creating) errors.push(m.FINDING_TITLE_REQUIRED);
	const description = text(body, "description", FINDING_LIMITS.description, errors);
	if (description !== undefined) out.description = description;
	const owner = text(body, "owner", FINDING_LIMITS.owner, errors);
	if (owner !== undefined) out.owner = owner;
	if ("severity" in body && body.severity !== undefined) {
		if (isFindingSeverity(body.severity)) out.severity = body.severity;
		else errors.push(m.FINDING_INVALID_FIELD("severity"));
	} else if (creating) out.severity = "medium";
	if ("dueDate" in body && body.dueDate !== undefined) {
		const due = parseDueDate(body.dueDate, now);
		if (due) out.dueDate = due;
		else errors.push(m.FINDING_INVALID_DUE_DATE(FINDING_LIMITS.dueMaxDays));
	} else if (creating) errors.push(m.FINDING_INVALID_DUE_DATE(FINDING_LIMITS.dueMaxDays));
	const linked = controls(body, errors, packs, creating);
	if (linked) Object.assign(out, linked);
	if ("riskId" in body && body.riskId !== undefined) {
		if (body.riskId === null || body.riskId === "") out.riskId = null;
		else if (isRiskId(body.riskId)) out.riskId = body.riskId;
		else errors.push(m.FINDING_INVALID_FIELD("riskId"));
	} else if (creating) out.riskId = null;
	return out;
}

const isObject = (body: unknown): body is Record<string, unknown> => !!body && typeof body === "object" && !Array.isArray(body);

/** Reads a new finding. A finding raised from a suggestion names its controls and the suggestion. */
export function parseFindingCreate(body: unknown, now = new Date(), packs: PolicyPack[] = POLICY_PACKS): [string | null, FindingCreate | null] {
	const m = getMessage();
	if (!isObject(body)) return [m.MALFORMED_INPUTS, null];
	const errors: Errors = [];
	const source = body.source === undefined ? "manual" : body.source;
	// SHIELD: security cases — a server-only source is never taken from a request.
	if (!isFindingSource(source) || (SERVER_ONLY_SOURCES as readonly string[]).includes(source)) errors.push(m.FINDING_INVALID_FIELD("source"));
	const out = details(body, now, packs, true, errors);
	let suggestionKey: string | null = null;
	if (body.suggestionKey !== undefined && body.suggestionKey !== null && body.suggestionKey !== "") {
		if (typeof body.suggestionKey === "string" && SUGGESTION_KEY.test(body.suggestionKey)) suggestionKey = body.suggestionKey;
		else errors.push(m.FINDING_INVALID_FIELD("suggestionKey"));
	}
	if (errors.length) return [errors[0], null];
	if ((SUGGESTED_SOURCES as readonly string[]).includes(source as string) && !out.controlIds?.length) return [m.FINDING_CONTROLS_REQUIRED, null];
	return [
		null,
		{
			source: source as FindingSource,
			title: out.title!,
			description: out.description ?? "",
			severity: out.severity ?? "medium",
			owner: out.owner ?? "",
			dueDate: out.dueDate!,
			framework: out.framework ?? "",
			controlIds: out.controlIds ?? [],
			riskId: out.riskId ?? null,
			suggestionKey,
		},
	];
}

/**
 * Reads a change: `{ action: "update", ...details }` (or no action) changes
 * the details; any other action is a step of the workflow with what it
 * records. Fields that do not belong to the action are ignored.
 */
export function parseFindingChange(body: unknown, now = new Date(), packs: PolicyPack[] = POLICY_PACKS): [string | null, FindingChange | null] {
	const m = getMessage();
	if (!isObject(body)) return [m.MALFORMED_INPUTS, null];
	const action = body.action === undefined ? "update" : body.action;
	const errors: Errors = [];
	if (action === "update") {
		const patch = details(body, now, packs, false, errors);
		if (errors.length) return [errors[0], null];
		if (!Object.keys(patch).length) return [m.FINDING_NOTHING_TO_CHANGE, null];
		return [null, { action: "update", patch }];
	}
	if (!isFindingAction(action)) return [m.FINDING_INVALID_ACTION, null];
	const input: ActionInput = { action };
	const read = (key: keyof ActionInput & string, max: number) => {
		const value = text(body, key, max, errors);
		if (value !== undefined) (input as Record<string, unknown>)[key] = value;
	};
	if (action === "contain") read("containment", FINDING_LIMITS.containment);
	if (action === "record_root_cause") read("rootCause", FINDING_LIMITS.rootCause);
	if (action === "plan_action") read("actionPlan", FINDING_LIMITS.actionPlan);
	if (action === "complete_action" && body.reviewDays !== undefined) {
		const n = body.reviewDays;
		if (typeof n === "number" && Number.isInteger(n) && n >= FINDING_LIMITS.reviewDaysMin && n <= FINDING_LIMITS.reviewDaysMax) input.reviewDays = n;
		else errors.push(m.FINDING_INVALID_REVIEW_DAYS(FINDING_LIMITS.reviewDaysMin, FINDING_LIMITS.reviewDaysMax));
	}
	if (action === "verify_effectiveness") {
		if ((EFFECTIVENESS_BASES as readonly unknown[]).includes(body.basis)) input.basis = body.basis as EffectivenessBasis;
		else errors.push(m.FINDING_INVALID_FIELD("basis"));
		if (body.effective !== undefined) {
			if (typeof body.effective === "boolean") input.effective = body.effective;
			else errors.push(m.FINDING_INVALID_FIELD("effective"));
		}
		read("reason", FINDING_LIMITS.effectivenessReason);
	}
	if (action === "accept") {
		read("justification", FINDING_LIMITS.acceptanceJustification);
		read("approver", FINDING_LIMITS.acceptanceApprover);
	}
	if (errors.length) return [errors[0], null];
	return [null, input];
}

// ---------------------------------------------------------------- list filters

export type FindingFilters = {
	status: FindingStatus | null;
	severity: FindingSeverity | null;
	owner: string | null;
	/** A control id; with `framework`, narrows to findings linked to it. */
	control: string | null;
	framework: string | null;
	overdue: boolean;
	/** SHIELD: drill-down (C14) — live (neither accepted nor closed), or awaiting the effectiveness review. */
	stage?: "live" | "review_due" | null;
};

/** Reads `?status=&severity=&owner=&control=&framework=&overdue=1`. A value it does not know is refused. */
export function parseFindingFilters(params: URLSearchParams): [string | null, FindingFilters | null] {
	const m = getMessage();
	const status = params.get("status")?.trim() || "";
	if (status && !isFindingStatus(status)) return [m.FINDING_INVALID_FILTER("status"), null];
	const severity = params.get("severity")?.trim() || "";
	if (severity && !isFindingSeverity(severity)) return [m.FINDING_INVALID_FILTER("severity"), null];
	const owner = cleanText(params.get("owner") || "");
	if (owner.length > FINDING_LIMITS.owner) return [m.FINDING_INVALID_FILTER("owner"), null];
	const framework = params.get("framework")?.trim() || "";
	if (framework && !packOf(framework)) return [m.FINDING_INVALID_FILTER("framework"), null];
	const control = params.get("control")?.trim() || "";
	if (control && !/^[A-Za-z0-9._-]{1,40}$/.test(control)) return [m.FINDING_INVALID_FILTER("control"), null];
	const overdue = params.get("overdue");
	if (overdue && overdue !== "1" && overdue !== "true") return [m.FINDING_INVALID_FILTER("overdue"), null];
	// SHIELD: drill-down (C14) — live: neither accepted nor closed; review_due: awaiting the effectiveness review.
	const stage = params.get("stage")?.trim() || "";
	if (stage && stage !== "live" && stage !== "review_due") return [m.FINDING_INVALID_FILTER("stage"), null];
	return [
		null,
		{
			status: (status as FindingStatus) || null,
			severity: (severity as FindingSeverity) || null,
			owner: owner || null,
			control: control || null,
			framework: framework || null,
			overdue: !!overdue,
			stage: (stage as "live" | "review_due") || null,
		},
	];
}
