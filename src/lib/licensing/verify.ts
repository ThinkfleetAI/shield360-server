import { createHash, createPublicKey, timingSafeEqual, verify as verifySignature } from "node:crypto";
import { LICENSE_PUBLIC_KEYS, REVOKED_LICENSE_IDS } from "@/lib/licensing/keys";
import type { LicenseModuleEntry, LicensePayload, LicenseVerification } from "@/lib/licensing/types";
import { isModuleId, orderedModules, parseModuleList } from "@/lib/modules/catalog";
// SHIELD: usage metering — the company-wide terms' shape.
import { parseCompanyWide } from "@/lib/usage/shared";

// SHIELD: licensing — offline verification of a licence string.
//
//   S360L1.<base64url(payload JSON)>.<base64url(Ed25519 signature)>
//
// The signature covers the ASCII bytes "S360L1." + the payload segment exactly
// as it appears in the string, so nothing is re-serialised before checking.
// No network, no clock but the one passed in.

export const LICENSE_PREFIX = "S360L1";
/** A licence is a few hundred bytes; anything this large is not one. */
export const MAX_LICENSE_LENGTH = 16 * 1024;
/** How far ahead of this machine's clock a licence's notBefore may be. */
export const CLOCK_SKEW_MS = 5 * 60 * 1000;
export const DEFAULT_GRACE_DAYS = 30;
export const MAX_GRACE_DAYS = 365;

const B64URL = /^[A-Za-z0-9_-]+$/;
const FEATURE_KEY = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2}))?$/;

/** Strict base64url: the decoded bytes must re-encode to the same text. */
function decodeSegment(segment: string): Buffer | null {
	if (!segment || !B64URL.test(segment)) return null;
	const bytes = Buffer.from(segment, "base64url");
	if (bytes.length === 0 || bytes.toString("base64url") !== segment) return null;
	return bytes;
}

function isString(value: unknown, max: number): value is string {
	return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function parseDate(value: unknown): number | null {
	if (typeof value !== "string" || !ISO_DATE.test(value)) return null;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : null;
}

const isSeatCount = (value: unknown) =>
	typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 10_000_000;

/**
 * SHIELD: product modules — a licence's `modules`: module ids or bundle names
 * (`governance`, `complete`), or `{ id, seats?, expiresAt? }` for one module
 * with its own seats or end date. Null when anything in it is not one of those.
 */
export function parseLicenseModules(value: unknown): LicenseModuleEntry[] | null {
	if (!Array.isArray(value) || value.length === 0 || value.length > 16) return null;
	const entries = new Map<string, LicenseModuleEntry>();
	for (const item of value) {
		if (typeof item === "string") {
			const ids = parseModuleList([item]);
			if (!ids || !ids.length) return null;
			for (const id of ids) if (!entries.has(id)) entries.set(id, { id });
			continue;
		}
		if (!item || typeof item !== "object" || Array.isArray(item)) return null;
		const entry = item as Record<string, unknown>;
		if (!isModuleId(entry.id)) return null;
		if (entry.seats !== undefined && !isSeatCount(entry.seats)) return null;
		if (entry.expiresAt !== undefined && parseDate(entry.expiresAt) === null) return null;
		if (Object.keys(entry).some((key) => !["id", "seats", "expiresAt"].includes(key))) return null;
		// An entry with terms replaces a bare id or bundle for the same module.
		entries.set(entry.id, {
			id: entry.id,
			...(entry.seats !== undefined ? { seats: entry.seats as number } : {}),
			...(entry.expiresAt !== undefined ? { expiresAt: entry.expiresAt as string } : {}),
		});
	}
	return orderedModules(entries.keys()).map((id) => entries.get(id) as LicenseModuleEntry);
}

/** The payload's fields, checked. Null when any field is missing or malformed. */
export function parsePayload(raw: unknown): LicensePayload | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const p = raw as Record<string, unknown>;
	if (p.v !== 1 && p.v !== 2) return null;
	// SHIELD: product modules — v2 is an add-on licence and says so; v1 is a
	// base licence and may say so.
	const addOn = p.v === 2;
	if (addOn ? p.kind !== "addon" : p.kind !== undefined && p.kind !== "base") return null;
	if (!isString(p.kid, 64) || !isString(p.licenseId, 128)) return null;
	const customer = p.customer as Record<string, unknown> | undefined;
	if (!customer || typeof customer !== "object" || Array.isArray(customer)) return null;
	if (!isString(customer.name, 200)) return null;
	if (customer.id !== undefined && !isString(customer.id, 128)) return null;
	if (addOn ? p.seats !== undefined && !isSeatCount(p.seats) : !isSeatCount(p.seats)) return null;
	const features = addOn && p.features === undefined ? [] : p.features;
	if (!Array.isArray(features) || features.length > 64) return null;
	if (!features.every((f) => typeof f === "string" && FEATURE_KEY.test(f))) return null;
	const modules = p.modules === undefined ? undefined : parseLicenseModules(p.modules);
	if (modules === null || (addOn && !modules)) return null;
	const issuedAt = parseDate(p.issuedAt);
	const notBefore = parseDate(p.notBefore);
	const expiresAt = parseDate(p.expiresAt);
	if (issuedAt === null || notBefore === null || expiresAt === null) return null;
	if (expiresAt <= notBefore) return null;
	if (
		p.graceDays !== undefined &&
		(typeof p.graceDays !== "number" || !Number.isInteger(p.graceDays) || p.graceDays < 0 || p.graceDays > MAX_GRACE_DAYS)
	) {
		return null;
	}
	if (p.deploymentId !== undefined && !isString(p.deploymentId, 128)) return null;
	// SHIELD: the machine collector limit, base licences only.
	if (p.collectors !== undefined && (addOn || !isSeatCount(p.collectors))) return null;
	// SHIELD: usage metering — monitored people, production apps and
	// company-wide terms, base licences only. A release from before them
	// drops the fields and verifies the licence unchanged.
	if (p.users !== undefined && (addOn || !isSeatCount(p.users))) return null;
	if (p.apps !== undefined && (addOn || !isSeatCount(p.apps))) return null;
	const companyWide = p.companyWide === undefined ? undefined : parseCompanyWide(p.companyWide);
	if (companyWide === null || (addOn && companyWide)) return null;
	return {
		v: addOn ? 2 : 1,
		...(addOn ? { kind: "addon" as const } : p.kind === "base" ? { kind: "base" as const } : {}),
		kid: p.kid,
		licenseId: p.licenseId,
		customer: { name: customer.name as string, ...(customer.id !== undefined ? { id: customer.id as string } : {}) },
		seats: typeof p.seats === "number" ? p.seats : 0,
		features: Array.from(new Set(features as string[])),
		...(modules ? { modules } : {}),
		issuedAt: p.issuedAt as string,
		notBefore: p.notBefore as string,
		expiresAt: p.expiresAt as string,
		...(p.graceDays !== undefined ? { graceDays: p.graceDays as number } : {}),
		...(p.deploymentId !== undefined ? { deploymentId: p.deploymentId as string } : {}),
		...(p.collectors !== undefined ? { collectors: p.collectors as number } : {}),
		...(p.users !== undefined ? { users: p.users as number } : {}),
		...(p.apps !== undefined ? { apps: p.apps as number } : {}),
		...(companyWide ? { companyWide } : {}),
		// SHIELD: a trial marker on a base licence; anything but true is ignored,
		// as a release from before trials ignores the field altogether.
		...(!addOn && p.trial === true ? { trial: true as const } : {}),
	};
}

/** Equality without a timing signal: both sides are hashed to a fixed length first. */
export function constantTimeEqual(a: string, b: string): boolean {
	const left = createHash("sha256").update(a, "utf8").digest();
	const right = createHash("sha256").update(b, "utf8").digest();
	return timingSafeEqual(left, right);
}

export type VerifyOptions = {
	now?: number;
	/** kid → base64 SPKI DER. Defaults to the keys built into this release. */
	keys?: Readonly<Record<string, string>>;
	revoked?: ReadonlySet<string>;
	/** This deployment's id (SHIELD360_DEPLOYMENT_ID), for licences bound to one. */
	deploymentId?: string;
};

/**
 * Verifies a licence string. Never throws: every failure is a reason.
 *
 * Only the kid is read from the payload before the signature is checked, and
 * only to choose the key; nothing else in it is trusted until it verifies.
 */
export function verifyLicense(token: unknown, options: VerifyOptions = {}): LicenseVerification {
	const now = options.now ?? Date.now();
	const keys = options.keys ?? LICENSE_PUBLIC_KEYS;
	const revoked = options.revoked ?? REVOKED_LICENSE_IDS;
	if (typeof token !== "string") return { ok: false, reason: "malformed" };
	const text = token.trim();
	if (!text || text.length > MAX_LICENSE_LENGTH) return { ok: false, reason: "malformed" };

	const parts = text.split(".");
	if (parts.length !== 3 || parts[0] !== LICENSE_PREFIX) return { ok: false, reason: "malformed" };
	const [, payloadSegment, signatureSegment] = parts;
	const payloadBytes = decodeSegment(payloadSegment);
	const signature = decodeSegment(signatureSegment);
	if (!payloadBytes || !signature || signature.length !== 64) return { ok: false, reason: "malformed" };

	let raw: unknown;
	try {
		raw = JSON.parse(payloadBytes.toString("utf8"));
	} catch {
		return { ok: false, reason: "malformed" };
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "malformed" };
	const record = raw as Record<string, unknown>;
	// SHIELD: product modules — v2 exists only as an add-on licence.
	if (record.v !== 1 && !(record.v === 2 && record.kind === "addon")) return { ok: false, reason: "unsupported_version" };
	const kid = record.kid;
	if (typeof kid !== "string" || !Object.prototype.hasOwnProperty.call(keys, kid)) {
		return { ok: false, reason: "unknown_key" };
	}

	let signed = false;
	try {
		const publicKey = createPublicKey({ key: Buffer.from(keys[kid], "base64"), format: "der", type: "spki" });
		if (publicKey.asymmetricKeyType !== "ed25519") return { ok: false, reason: "unknown_key" };
		signed = verifySignature(null, Buffer.from(`${LICENSE_PREFIX}.${payloadSegment}`, "ascii"), publicKey, signature);
	} catch {
		signed = false;
	}
	if (!signed) return { ok: false, reason: "bad_signature" };

	const payload = parsePayload(raw);
	if (!payload) return { ok: false, reason: "malformed" };
	if (revoked.has(payload.licenseId)) return { ok: false, reason: "revoked", payload };
	if (Date.parse(payload.notBefore) > now + CLOCK_SKEW_MS) return { ok: false, reason: "not_yet_valid", payload };
	if (payload.deploymentId !== undefined) {
		const here = options.deploymentId?.trim() || "";
		if (!here || !constantTimeEqual(payload.deploymentId, here)) {
			return { ok: false, reason: "deployment_mismatch", payload };
		}
	}
	return { ok: true, payload };
}
