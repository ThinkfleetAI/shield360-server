// SHIELD: AI system impact assessments — reading request bodies.
//
// Every value is checked before anything is read or written: the asset key's
// shape, each section's type and length, choices against their lists, and a
// mitigation's link against what it may point at. Anything else in a body,
// a database config id included, is ignored: the environment is always the
// caller's own.

import getMessage from "@/constants/messages";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";
import { FUNDAMENTAL_RIGHTS, isFundamentalRight } from "@/lib/platform/governance/eu-ai-act/types";
import {
	AFFECTED_GROUPS,
	ASSESSMENT_LIMITS,
	DECISIONS,
	DEFAULT_PERIOD_DAYS,
	GUARD_SETTINGS,
	HARM_SCALE,
	MITIGATION_KINDS,
	OVERSIGHT_MODES,
	RESIDUAL_LEVELS,
	SOCIETAL_LEVELS,
	isHarmCategory,
	isPeriodDays,
	type AffectedGroup,
	type Decision,
	type Harm,
	type HumanSections,
	type Mitigation,
	type OversightMode,
	type PeriodDays,
	type ResidualLevel,
	type SocietalLevel,
} from "./types";

export type AssessmentCreate = { assetKey: string; periodDays: PeriodDays };

export type AssessmentChange =
	| { action: "update"; patch: Partial<HumanSections> }
	| { action: "refresh_facts"; periodDays: PeriodDays | null }
	| { action: "submit" }
	| { action: "return" }
	| { action: "approve"; nextReviewDate: string; createRisks: boolean };

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const POLICY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

function parsePeriod(value: unknown): PeriodDays | null | undefined {
	if (value === undefined || value === null) return null;
	return isPeriodDays(value) ? value : undefined;
}

export function parseAssessmentCreate(input: unknown): [string | null, AssessmentCreate | null] {
	const m = getMessage();
	if (!isObject(input)) return [m.MALFORMED_INPUTS, null];
	if (!isAssetKey(input.assetKey)) return [m.INVENTORY_INVALID_KEY, null];
	const period = parsePeriod(input.periodDays);
	if (period === undefined) return [m.IMPACT_INVALID_PERIOD, null];
	return [null, { assetKey: input.assetKey, periodDays: period ?? DEFAULT_PERIOD_DAYS }];
}

const TEXT_FIELDS = {
	purpose: ASSESSMENT_LIMITS.purpose,
	context: ASSESSMENT_LIMITS.context,
	affectedNotes: ASSESSMENT_LIMITS.affectedNotes,
	mitigationNotes: ASSESSMENT_LIMITS.mitigationNotes,
	residualNotes: ASSESSMENT_LIMITS.residualNotes,
	oversightNotes: ASSESSMENT_LIMITS.oversightNotes,
	societalNotes: ASSESSMENT_LIMITS.societalNotes,
	decisionNotes: ASSESSMENT_LIMITS.decisionNotes,
	// SHIELD: EU AI Act Art. 27.
	friaUsage: ASSESSMENT_LIMITS.friaUsage,
	friaGovernance: ASSESSMENT_LIMITS.friaGovernance,
	friaNotification: ASSESSMENT_LIMITS.friaNotification,
} as const;
type TextField = keyof typeof TEXT_FIELDS;

function oneOf<T extends string>(list: readonly T[], value: unknown): T | null | undefined {
	if (value === null || value === "") return null;
	return typeof value === "string" && (list as readonly string[]).includes(value) ? (value as T) : undefined;
}

const scaled = (value: unknown) => typeof value === "number" && (HARM_SCALE as readonly number[]).includes(value);

/** A control a mitigation names: "<framework>/<control id>", both known to a policy pack. */
export function isControlRef(ref: string): boolean {
	const slash = ref.indexOf("/");
	if (slash <= 0) return false;
	const framework = ref.slice(0, slash);
	const controlId = ref.slice(slash + 1);
	return POLICY_PACKS.some((p) => p.framework === framework && p.controls.some((c) => c.control_id === controlId));
}

function parseMitigation(value: unknown): Mitigation | null {
	if (!isObject(value)) return null;
	const kind = oneOf(MITIGATION_KINDS, value.kind);
	const ref = typeof value.ref === "string" ? value.ref.trim() : "";
	if (!kind || !ref || ref.length > ASSESSMENT_LIMITS.mitigationRef) return null;
	if (kind === "control" && !isControlRef(ref)) return null;
	if (kind === "policy" && !POLICY_ID.test(ref)) return null;
	if (kind === "guard" && !(GUARD_SETTINGS as readonly string[]).includes(ref)) return null;
	return { kind, ref };
}

function parseHarm(value: unknown): [string | null, Harm | null] {
	const m = getMessage();
	if (!isObject(value) || !isHarmCategory(value.category)) return [m.IMPACT_INVALID_HARM, null];
	if (!scaled(value.likelihood) || !scaled(value.severity)) return [m.IMPACT_INVALID_HARM_SCALE, null];
	const residual = oneOf(RESIDUAL_LEVELS, value.residual);
	if (!residual) return [m.IMPACT_INVALID_HARM, null];
	const notes = value.notes === undefined ? "" : value.notes;
	if (typeof notes !== "string" || CONTROL_CHARS.test(notes)) return [m.IMPACT_INVALID_TEXT("harms"), null];
	if (notes.trim().length > ASSESSMENT_LIMITS.harmNotes) return [m.IMPACT_TEXT_TOO_LONG("harms", ASSESSMENT_LIMITS.harmNotes), null];
	return [null, { category: value.category, likelihood: value.likelihood as number, severity: value.severity as number, residual, notes: notes.trim() }];
}

/** The sections an update sets; a section left out keeps its value. */
export function parseSections(body: Record<string, unknown>): [string | null, Partial<HumanSections> | null] {
	const m = getMessage();
	const patch: Partial<HumanSections> = {};
	for (const [name, max] of Object.entries(TEXT_FIELDS) as [TextField, number][]) {
		const value = body[name];
		if (value === undefined) continue;
		if (typeof value !== "string" || CONTROL_CHARS.test(value)) return [m.IMPACT_INVALID_TEXT(name), null];
		if (value.trim().length > max) return [m.IMPACT_TEXT_TOO_LONG(name, max), null];
		patch[name] = value.trim();
	}
	if (body.affectedGroups !== undefined) {
		const groups = body.affectedGroups;
		if (!Array.isArray(groups) || groups.length > AFFECTED_GROUPS.length || groups.some((g) => !(AFFECTED_GROUPS as readonly unknown[]).includes(g))) {
			return [m.IMPACT_INVALID_CHOICE("affectedGroups"), null];
		}
		patch.affectedGroups = Array.from(new Set(groups as AffectedGroup[]));
	}
	// SHIELD: EU AI Act Art. 27 — the fundamental rights the use may affect.
	if (body.fundamentalRights !== undefined) {
		const rights = body.fundamentalRights;
		if (!Array.isArray(rights) || rights.length > FUNDAMENTAL_RIGHTS.length || !rights.every(isFundamentalRight)) return [m.IMPACT_INVALID_CHOICE("fundamentalRights"), null];
		patch.fundamentalRights = Array.from(new Set(rights));
	}
	if (body.harms !== undefined) {
		if (!Array.isArray(body.harms) || body.harms.length > ASSESSMENT_LIMITS.harms) return [m.IMPACT_INVALID_HARM, null];
		const harms: Harm[] = [];
		for (const raw of body.harms) {
			const [err, harm] = parseHarm(raw);
			if (err || !harm) return [err, null];
			if (harms.some((h) => h.category === harm.category)) return [m.IMPACT_DUPLICATE_HARM, null];
			harms.push(harm);
		}
		patch.harms = harms;
	}
	if (body.mitigations !== undefined) {
		if (!Array.isArray(body.mitigations) || body.mitigations.length > ASSESSMENT_LIMITS.mitigations) return [m.IMPACT_INVALID_MITIGATION, null];
		const out: Mitigation[] = [];
		for (const raw of body.mitigations) {
			const mitigation = parseMitigation(raw);
			if (!mitigation) return [m.IMPACT_INVALID_MITIGATION, null];
			if (!out.some((x) => x.kind === mitigation.kind && x.ref === mitigation.ref)) out.push(mitigation);
		}
		patch.mitigations = out;
	}
	const choice = <T extends string>(name: "residualRisk" | "oversight" | "societalImpact" | "decision", list: readonly T[]): string | null => {
		if (body[name] === undefined) return null;
		const value = oneOf(list, body[name]);
		if (value === undefined) return m.IMPACT_INVALID_CHOICE(name);
		(patch as Record<string, unknown>)[name] = value;
		return null;
	};
	const choiceErr =
		choice<ResidualLevel>("residualRisk", RESIDUAL_LEVELS) ||
		choice<OversightMode>("oversight", OVERSIGHT_MODES) ||
		choice<SocietalLevel>("societalImpact", SOCIETAL_LEVELS) ||
		choice<Decision>("decision", DECISIONS);
	if (choiceErr) return [choiceErr, null];
	return [null, patch];
}

/** A next review date: a UTC day after today, and not years ahead. */
export function parseNextReview(value: unknown, now: Date): string | null {
	if (typeof value !== "string") return null;
	const match = DAY.exec(value.trim());
	if (!match) return null;
	const [y, mo, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
	const at = Date.UTC(y, mo - 1, d);
	const date = new Date(at);
	if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
	const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
	if (at <= today || at > today + ASSESSMENT_LIMITS.nextReviewMaxDays * DAY_MS) return null;
	return value.trim();
}

export function parseAssessmentChange(input: unknown, now = new Date()): [string | null, AssessmentChange | null] {
	const m = getMessage();
	if (!isObject(input)) return [m.MALFORMED_INPUTS, null];
	switch (input.action) {
		case "update": {
			const [err, patch] = parseSections(input);
			if (err || !patch) return [err, null];
			if (!Object.keys(patch).length) return [m.IMPACT_NOTHING_TO_CHANGE, null];
			return [null, { action: "update", patch }];
		}
		case "refresh_facts": {
			const period = parsePeriod(input.periodDays);
			if (period === undefined) return [m.IMPACT_INVALID_PERIOD, null];
			return [null, { action: "refresh_facts", periodDays: period }];
		}
		case "submit":
		case "return":
			return [null, { action: input.action }];
		case "approve": {
			const nextReviewDate = parseNextReview(input.nextReviewDate, now);
			if (!nextReviewDate) return [m.IMPACT_INVALID_NEXT_REVIEW(ASSESSMENT_LIMITS.nextReviewMaxDays), null];
			if (input.createRisks !== undefined && typeof input.createRisks !== "boolean") return [m.IMPACT_INVALID_CHOICE("createRisks"), null];
			return [null, { action: "approve", nextReviewDate, createRisks: input.createRisks === true }];
		}
		default:
			return [m.IMPACT_INVALID_ACTION, null];
	}
}
