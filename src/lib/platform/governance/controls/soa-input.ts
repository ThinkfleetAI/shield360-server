// SHIELD: Statement of Applicability — reading and checking a change.
//
// Pure, so the rules are tested without a database. A change names one
// control of an attestable framework (the pack decides which ids exist) and
// any of the fields below; the result is checked as a whole, so an entry can
// never be saved as not applicable without a justification.

import getMessage from "@/constants/messages";
import { POLICY_PACKS, type PolicyPack } from "@/lib/platform/governance/policy-packs";
import type { GovernancePolicyFramework } from "@/types/governance-report";
import { reviewDueAt } from "./attestation";
import { APPLICABILITY, SOA_LIMITS, type Applicability, type SoaEntry } from "./types";

const DAY_MS = 86_400_000;

export const SOA_FIELDS = ["applicability", "justification", "owner", "evidenceRef", "reviewCadenceDays", "lastReviewedAt", "reviewedBy"] as const;
export type SoaField = (typeof SOA_FIELDS)[number];

export type SoaPatch = Partial<{
	applicability: Applicability;
	justification: string;
	owner: string;
	evidenceRef: string;
	reviewCadenceDays: number;
	/** ISO date-time, or null to clear. */
	lastReviewedAt: string | null;
	reviewedBy: string;
}>;

export type SoaChange = { framework: GovernancePolicyFramework; controlId: string; patch: SoaPatch };

/** The packs that carry a Statement of Applicability. */
export function attestablePacks(packs: PolicyPack[] = POLICY_PACKS): PolicyPack[] {
	return packs.filter((p) => p.attestable);
}

export function attestablePack(framework: unknown, packs: PolicyPack[] = POLICY_PACKS): PolicyPack | null {
	return attestablePacks(packs).find((p) => p.framework === framework) ?? null;
}

/** Whether `controlId` is a control of the attestable framework: ids are checked against the pack, never trusted. */
export function isSoaControl(framework: unknown, controlId: unknown, packs: PolicyPack[] = POLICY_PACKS): boolean {
	const pack = attestablePack(framework, packs);
	return !!pack && typeof controlId === "string" && pack.controls.some((c) => c.control_id === controlId);
}

// Control characters other than tab and newline are dropped; text is trimmed.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const clean = (value: string) => value.replace(CONTROL_CHARS, "").trim();

/** A URL in an evidence reference must be http(s); anything else with a scheme is refused, plain notes are fine. */
export function isSafeEvidenceRef(value: string): boolean {
	const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value.trim());
	if (!scheme) return true;
	return /^https?$/i.test(scheme[1]) && /^https?:\/\/[^\s]+$/i.test(value.trim());
}

/** Whether the evidence reference should be shown as a link. */
export const isEvidenceUrl = (value: string) => /^https?:\/\/[^\s]+$/i.test(value.trim());

function text(body: Record<string, unknown>, key: SoaField, max: number, errors: string[]): string | undefined {
	if (!(key in body) || body[key] === undefined) return undefined;
	const value = body[key];
	if (value === null) return "";
	if (typeof value !== "string") {
		errors.push(getMessage().SOA_INVALID_FIELD(key));
		return undefined;
	}
	const cleaned = clean(value);
	if (cleaned.length > max) {
		errors.push(getMessage().SOA_FIELD_TOO_LONG(key, max));
		return undefined;
	}
	return cleaned;
}

/**
 * Reads a change from a request body. Returns an error message for a body
 * that is not an object, a framework without a Statement of Applicability, a
 * control id the pack does not have, or a field of the wrong kind.
 */
export function parseSoaChange(body: unknown, now = new Date(), packs: PolicyPack[] = POLICY_PACKS): [string | null, SoaChange | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const b = body as Record<string, unknown>;
	const framework = typeof b.framework === "string" ? b.framework.trim() : "";
	if (!attestablePack(framework, packs)) return [m.SOA_INVALID_FRAMEWORK, null];
	const controlId = typeof b.controlId === "string" ? b.controlId.trim() : "";
	if (!isSoaControl(framework, controlId, packs)) return [m.SOA_INVALID_CONTROL, null];

	const errors: string[] = [];
	const patch: SoaPatch = {};
	if ("applicability" in b && b.applicability !== undefined) {
		if (typeof b.applicability === "string" && (APPLICABILITY as readonly string[]).includes(b.applicability)) patch.applicability = b.applicability as Applicability;
		else errors.push(m.SOA_INVALID_FIELD("applicability"));
	}
	const justification = text(b, "justification", SOA_LIMITS.justification, errors);
	if (justification !== undefined) patch.justification = justification;
	const owner = text(b, "owner", SOA_LIMITS.owner, errors);
	if (owner !== undefined) patch.owner = owner;
	const evidenceRef = text(b, "evidenceRef", SOA_LIMITS.evidenceRef, errors);
	if (evidenceRef !== undefined) {
		if (isSafeEvidenceRef(evidenceRef)) patch.evidenceRef = evidenceRef;
		else errors.push(m.SOA_INVALID_EVIDENCE_URL);
	}
	const reviewedBy = text(b, "reviewedBy", SOA_LIMITS.reviewedBy, errors);
	if (reviewedBy !== undefined) patch.reviewedBy = reviewedBy;
	if ("reviewCadenceDays" in b && b.reviewCadenceDays !== undefined) {
		const n = b.reviewCadenceDays;
		if (typeof n === "number" && Number.isInteger(n) && n >= SOA_LIMITS.cadenceMinDays && n <= SOA_LIMITS.cadenceMaxDays) patch.reviewCadenceDays = n;
		else errors.push(m.SOA_INVALID_CADENCE(SOA_LIMITS.cadenceMinDays, SOA_LIMITS.cadenceMaxDays));
	}
	if (b.markReviewed === true) {
		patch.lastReviewedAt = now.toISOString();
	} else if ("lastReviewedAt" in b && b.lastReviewedAt !== undefined) {
		const v = b.lastReviewedAt;
		if (v === null || v === "") patch.lastReviewedAt = null;
		else {
			const t = typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? Date.parse(v) : NaN;
			// A review date may be today in any timezone, never later; and not before the standard existed.
			if (!Number.isFinite(t) || t > now.getTime() + DAY_MS || t < Date.parse("2020-01-01")) errors.push(m.SOA_INVALID_REVIEW_DATE);
			else patch.lastReviewedAt = new Date(t).toISOString();
		}
	} else if ("markReviewed" in b && typeof b.markReviewed !== "boolean") {
		errors.push(m.SOA_INVALID_FIELD("markReviewed"));
	}
	if (errors.length) return [errors[0], null];
	return [null, { framework: framework as GovernancePolicyFramework, controlId, patch }];
}

/**
 * Applies a change to the entry it replaces and checks the result. The
 * justification is required for not applicable, whichever field changed.
 */
export function mergeSoa(before: SoaEntry, patch: SoaPatch): [string | null, { after: SoaEntry; changed: SoaField[] } | null] {
	const m = getMessage();
	const after: SoaEntry = { ...before };
	const changed: SoaField[] = [];
	for (const key of SOA_FIELDS) {
		if (!(key in patch)) continue;
		const value = patch[key];
		if (value === undefined || value === before[key]) continue;
		(after as Record<string, unknown>)[key] = value;
		changed.push(key);
	}
	if (after.applicability === "not_applicable" && !after.justification.trim()) return [m.SOA_JUSTIFICATION_REQUIRED, null];
	after.reviewDueAt = reviewDueAt(after.lastReviewedAt, after.reviewCadenceDays);
	return [null, { after, changed }];
}
