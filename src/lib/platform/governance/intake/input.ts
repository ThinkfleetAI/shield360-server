// SHIELD: AI intake — reading what a request body says. Every field is
// checked for type and length; anything else in the body, a database config
// id or a requester included, is ignored: the environment is the caller's own
// and the requester is whoever is signed in.

import getMessage from "@/constants/messages";
import { describeKey, isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { RISK_RATINGS, type RiskRating } from "@/lib/platform/governance/inventory/types";
import {
	INTAKE_LIMITS,
	INTAKE_STATUSES,
	OPEN_STATUSES,
	isIntakeAssetType,
	isIntakeDataCategory,
	isRequesterAction,
	isReviewAction,
	type IntakeAssetType,
	type IntakeDataCategory,
	type IntakeStatus,
	type RequesterAction,
	type ReviewAction,
} from "./types";
import type { StepInput } from "./workflow";
// SHIELD: EU AI Act Art. 5 — the prohibited-practice screening.
import { parseScreening } from "@/lib/platform/governance/eu-ai-act/input";
import type { ProhibitedScreening } from "@/lib/platform/governance/eu-ai-act/types";

const isObject = (input: unknown): input is Record<string, unknown> => !!input && typeof input === "object" && !Array.isArray(input);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const LINE_BREAK_OR_CONTROL = /[\u0000-\u001f\u007f]/;
/** A vendor id as the approved list names providers. */
const VENDOR = /^[a-z0-9][a-z0-9 ._-]{0,63}$/i;

/** The details a requester writes, and may change while the request waits. */
export type IntakeDetails = {
	purpose: string;
	useCase: string;
	dataCategories: IntakeDataCategory[];
	users: string;
	justification: string;
	requestedDays: number;
	/** SHIELD: EU AI Act Art. 5 — required on a new request; may be answered again while it waits. */
	prohibitedScreening?: ProhibitedScreening;
};

export type IntakeCreate = IntakeDetails & { assetType: IntakeAssetType; assetKey: string | null; name: string; vendor: string };

type TextField = "name" | "vendor" | "purpose" | "useCase" | "users" | "justification" | "question" | "answer" | "owner" | "conditions" | "reason";

/** A text field: undefined when absent, the trimmed text, or an error. */
function readText(body: Record<string, unknown>, field: TextField, max: number, singleLine = false): [string | null, string | undefined] {
	const m = getMessage();
	const value = body[field];
	if (value === undefined) return [null, undefined];
	if (typeof value !== "string") return [m.INTAKE_INVALID_FIELD(field), undefined];
	if ((singleLine ? LINE_BREAK_OR_CONTROL : CONTROL).test(value)) return [m.INTAKE_INVALID_FIELD(field), undefined];
	const text = value.trim();
	if (text.length > max) return [m.INTAKE_TEXT_TOO_LONG(field, max), undefined];
	return [null, text];
}

function readDetails(body: Record<string, unknown>, partial: boolean, requireScreening = true): [string | null, Partial<IntakeDetails>] {
	const m = getMessage();
	const out: Partial<IntakeDetails> = {};
	for (const [field, max] of [
		["purpose", INTAKE_LIMITS.purpose],
		["useCase", INTAKE_LIMITS.useCase],
		["users", INTAKE_LIMITS.users],
		["justification", INTAKE_LIMITS.justification],
	] as const) {
		const [err, text] = readText(body, field, max, field === "useCase");
		if (err) return [err, out];
		if (text !== undefined) out[field] = text;
	}
	if (body.dataCategories !== undefined) {
		const list = body.dataCategories;
		if (!Array.isArray(list) || list.length > INTAKE_LIMITS.dataCategories || !list.every(isIntakeDataCategory)) return [m.INTAKE_INVALID_FIELD("dataCategories"), out];
		out.dataCategories = Array.from(new Set(list as IntakeDataCategory[]));
	}
	if (body.requestedDays !== undefined) {
		const days = body.requestedDays;
		if (typeof days !== "number" || !Number.isInteger(days) || days < INTAKE_LIMITS.daysMin || days > INTAKE_LIMITS.daysMax) {
			return [m.INTAKE_INVALID_DAYS(INTAKE_LIMITS.daysMin, INTAKE_LIMITS.daysMax), out];
		}
		out.requestedDays = days;
	}
	// SHIELD: EU AI Act Art. 5 — every practice answered, on a new request from the
	// form and on any change to the answers. A request filed from Copilot or the
	// Office add-in may come without it; it cannot be approved until answered.
	if ((!partial && requireScreening) || body.prohibitedScreening !== undefined) {
		const [err, screening] = parseScreening(body.prohibitedScreening);
		if (err || !screening) return [err, out];
		out.prohibitedScreening = screening;
	}
	if (!partial) {
		if (!out.purpose) return [m.INTAKE_PURPOSE_REQUIRED, out];
		if (!out.justification) return [m.INTAKE_JUSTIFICATION_REQUIRED, out];
	} else {
		if (out.purpose === "") return [m.INTAKE_PURPOSE_REQUIRED, out];
		if (out.justification === "") return [m.INTAKE_JUSTIFICATION_REQUIRED, out];
	}
	return [null, out];
}

/**
 * A new request: what (a type, a name and, for a model, its vendor), an
 * inventory asset key when it is about one already seen, and the details. The
 * key must be a well-formed key of the same type.
 */
export function parseIntakeCreate(input: unknown, options: { requireScreening?: boolean } = {}): [string | null, IntakeCreate | null] {
	const m = getMessage();
	if (!isObject(input)) return [m.INTAKE_INVALID_BODY, null];
	if (!isIntakeAssetType(input.assetType)) return [m.INTAKE_INVALID_FIELD("assetType"), null];
	const assetType = input.assetType;
	let assetKey: string | null = null;
	if (input.assetKey !== undefined && input.assetKey !== null && input.assetKey !== "") {
		if (!isAssetKey(input.assetKey)) return [m.INTAKE_INVALID_FIELD("assetKey"), null];
		if (describeKey(input.assetKey).type !== assetType) return [m.INTAKE_KEY_TYPE_MISMATCH, null];
		assetKey = input.assetKey;
	}
	const [nameErr, name] = readText(input, "name", INTAKE_LIMITS.name, true);
	if (nameErr) return [nameErr, null];
	if (!name) return [m.INTAKE_NAME_REQUIRED, null];
	const [vendorErr, vendorText] = readText(input, "vendor", INTAKE_LIMITS.vendor, true);
	if (vendorErr) return [vendorErr, null];
	const vendor = vendorText ?? "";
	if (vendor && !VENDOR.test(vendor)) return [m.INTAKE_INVALID_FIELD("vendor"), null];
	// A model is approved on the list under its provider, so the provider is needed.
	if (assetType === "model" && !vendor) return [m.INTAKE_VENDOR_REQUIRED, null];
	const [detailsErr, details] = readDetails(input, false, options.requireScreening ?? true);
	if (detailsErr) return [detailsErr, null];
	return [
		null,
		{
			assetType,
			assetKey,
			name,
			vendor,
			purpose: details.purpose ?? "",
			useCase: details.useCase ?? "",
			dataCategories: details.dataCategories ?? [],
			users: details.users ?? "",
			justification: details.justification ?? "",
			requestedDays: details.requestedDays ?? INTAKE_LIMITS.daysDefault,
			...(details.prohibitedScreening ? { prohibitedScreening: details.prohibitedScreening } : {}),
		},
	];
}

export type RequesterChange =
	| { action: "update"; patch: Partial<IntakeDetails> }
	| { action: Exclude<RequesterAction, "update">; answer?: string };

/** The requester's change: `{ action: "update", ...details }`, `{ action: "respond", answer }` or `{ action: "withdraw" }`. */
export function parseRequesterChange(input: unknown): [string | null, RequesterChange | null] {
	const m = getMessage();
	if (!isObject(input)) return [m.INTAKE_INVALID_BODY, null];
	if (!isRequesterAction(input.action)) return [m.INTAKE_INVALID_ACTION, null];
	if (input.action === "update") {
		const [err, patch] = readDetails(input, true);
		if (err) return [err, null];
		if (!Object.keys(patch).length) return [m.INTAKE_NOTHING_TO_CHANGE, null];
		return [null, { action: "update", patch }];
	}
	if (input.action === "respond") {
		const [err, answer] = readText(input, "answer", INTAKE_LIMITS.answer);
		if (err) return [err, null];
		return [null, { action: "respond", answer }];
	}
	return [null, { action: "withdraw" }];
}

/** A reviewer's step: `{ action, question? | riskRating, owner, conditions?, expiresOn, raiseRisk? | reason }`. */
export function parseReviewStep(input: unknown): [string | null, (StepInput & { action: ReviewAction }) | null] {
	const m = getMessage();
	if (!isObject(input)) return [m.INTAKE_INVALID_BODY, null];
	if (!isReviewAction(input.action)) return [m.INTAKE_INVALID_ACTION, null];
	const step: StepInput & { action: ReviewAction } = { action: input.action };
	for (const [field, max] of [
		["question", INTAKE_LIMITS.question],
		["owner", INTAKE_LIMITS.owner],
		["conditions", INTAKE_LIMITS.conditions],
		["reason", INTAKE_LIMITS.reason],
	] as const) {
		const [err, text] = readText(input, field, max, field === "owner");
		if (err) return [err, null];
		if (text !== undefined) step[field] = text;
	}
	if (input.riskRating !== undefined) {
		if (!(RISK_RATINGS as readonly unknown[]).includes(input.riskRating)) return [m.INTAKE_INVALID_FIELD("riskRating"), null];
		step.riskRating = input.riskRating as RiskRating;
	}
	if (input.expiresOn !== undefined) {
		if (typeof input.expiresOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input.expiresOn)) return [m.INTAKE_EXPIRY_REQUIRED(INTAKE_LIMITS.expiryMaxDays), null];
		step.expiresOn = input.expiresOn;
	}
	if (input.raiseRisk !== undefined) {
		if (typeof input.raiseRisk !== "boolean") return [m.INTAKE_INVALID_FIELD("raiseRisk"), null];
		step.raiseRisk = input.raiseRisk;
	}
	return [null, step];
}

// ---------------------------------------------------------------- filters

export type IntakeFilters = { status?: IntakeStatus | "open"; mine?: boolean; type?: IntakeAssetType; q?: string };

/** Reads `?status=&mine=1&type=&q=`; an unknown value is refused, not ignored. */
export function parseIntakeFilters(params: URLSearchParams): [string | null, IntakeFilters | null] {
	const m = getMessage();
	const filters: IntakeFilters = {};
	const value = (name: string) => {
		const raw = params.get(name);
		return raw === null || raw.trim() === "" ? undefined : raw.trim();
	};
	const status = value("status");
	if (status) {
		if (status !== "open" && !(INTAKE_STATUSES as readonly string[]).includes(status)) return [m.INTAKE_INVALID_FILTER("status"), null];
		filters.status = status as IntakeFilters["status"];
	}
	const mine = value("mine");
	if (mine) {
		if (mine !== "1" && mine !== "0") return [m.INTAKE_INVALID_FILTER("mine"), null];
		filters.mine = mine === "1";
	}
	const type = value("type");
	if (type) {
		if (!isIntakeAssetType(type)) return [m.INTAKE_INVALID_FILTER("type"), null];
		filters.type = type;
	}
	const q = value("q");
	if (q) {
		if (q.length > 200) return [m.INTAKE_INVALID_FILTER("q"), null];
		filters.q = q;
	}
	return [null, filters];
}

export const isOpenStatus = (status: IntakeStatus) => (OPEN_STATUSES as readonly string[]).includes(status);
