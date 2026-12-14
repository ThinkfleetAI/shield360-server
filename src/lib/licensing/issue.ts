import { createPrivateKey, createPublicKey, randomBytes, sign, type KeyObject } from "node:crypto";
import getMessage from "@/constants/messages";
import { LICENSE_PUBLIC_KEYS } from "@/lib/licensing/keys";
import type { LicenseModuleEntry } from "@/lib/licensing/types";
import { LICENSE_PREFIX, MAX_GRACE_DAYS } from "@/lib/licensing/verify";
import { isModuleId, MODULE_IDS, orderedModules, parseModuleList, type ModuleId } from "@/lib/modules/catalog";
// SHIELD: usage metering — company-wide terms.
import { parseCompanyWide, type CompanyWideTerms } from "@/lib/usage/shared";
import { TRIAL_GRACE_DAYS, TRIAL_MAX_GRACE_DAYS, withinTrialLimit } from "@/lib/licensing/trial";

// SHIELD: licensing — signs licences inside the hosted SaaS, for a platform
// administrator (Settings → Super admin → Licences). Server only: it reads the
// signing key from the environment, and never reaches a client bundle.
//
// The same token as tools/licensing/issue.mjs and nothing else: the payload is
// built field for field as the CLI builds it, serialised once, and the
// signature covers "S360L1." + that payload segment. lib/licensing/verify.ts
// is what every release checks it with.
//
// The private key comes only from SHIELD360_LICENSE_SIGNING_KEY (PEM text, or
// base64 of the PEM) and is never logged, returned or stored. A key whose
// public half is not the one keys.ts lists for the kid is refused: no release
// would accept what it signs.

export const DEFAULT_SIGNING_KID = "2026-09";
export const FEATURE_KEY = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
/** Customer ids and deployment ids: what an operator can type into an env var or a CRM. */
export const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const MAX_CUSTOMER_NAME = 200;
export const MAX_NOTE = 500;
export const MAX_FEATURES = 64;
export const MAX_SEATS = 10_000_000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2}))?$/;

export type SigningKeyProblem = "not_configured" | "unreadable" | "not_ed25519" | "kid_unlisted" | "mismatch";

export type SigningKey = { ok: true; kid: string; key: KeyObject } | { ok: false; kid: string; problem: SigningKeyProblem };

export type IssueInput = {
	kind: "base" | "addon";
	customerName: string;
	customerId?: string;
	seats?: number;
	/** Undefined on a base licence: every module. */
	modules?: LicenseModuleEntry[];
	features: string[];
	/** ISO timestamps. notBefore undefined means now. */
	notBefore?: string;
	expiresAt: string;
	graceDays?: number;
	deploymentId?: string;
	/** SHIELD: the machine collector limit (base licences); undefined: none. */
	collectors?: number;
	/** SHIELD: usage metering — monitored people, production apps, company-wide terms (base licences); undefined: none. */
	users?: number;
	apps?: number;
	companyWide?: CompanyWideTerms;
	/** SHIELD: a trial (lib/licensing/trial.ts): base, every module, short. */
	trial?: boolean;
	note?: string;
};

/** The payload exactly as tools/licensing/issue.mjs writes it (key order included). */
export type IssuedPayload = {
	v: 1 | 2;
	kind?: "addon";
	kid: string;
	licenseId: string;
	customer: { name: string; id?: string };
	seats?: number;
	features: string[];
	modules?: (ModuleId | LicenseModuleEntry)[];
	issuedAt: string;
	notBefore: string;
	expiresAt: string;
	graceDays?: number;
	deploymentId?: string;
	collectors?: number;
	users?: number;
	apps?: number;
	companyWide?: CompanyWideTerms;
	/** SHIELD: present only on a trial; older releases ignore it. */
	trial?: true;
};

const PEM_MARKER = "-----BEGIN ";

/** The PEM text in SHIELD360_LICENSE_SIGNING_KEY: as given, or decoded from base64. */
function pemOf(raw: string): string | null {
	const text = raw.trim();
	if (!text) return null;
	if (text.includes(PEM_MARKER)) return text.replace(/\\n/g, "\n");
	const decoded = Buffer.from(text.replace(/\s+/g, ""), "base64").toString("utf8");
	return decoded.includes(PEM_MARKER) ? decoded : null;
}

const spkiOf = (key: KeyObject) => createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64");

/**
 * The signing key from the environment, checked against the public key listed
 * for its kid. Never throws, and never puts the key in a problem.
 */
export function loadSigningKey(
	env: Record<string, string | undefined> = process.env,
	keys: Readonly<Record<string, string>> = LICENSE_PUBLIC_KEYS
): SigningKey {
	const kid = env.SHIELD360_LICENSE_SIGNING_KID?.trim() || DEFAULT_SIGNING_KID;
	const raw = env.SHIELD360_LICENSE_SIGNING_KEY;
	if (!raw || !raw.trim()) return { ok: false, kid, problem: "not_configured" };
	const pem = pemOf(raw);
	if (!pem) return { ok: false, kid, problem: "unreadable" };
	let key: KeyObject;
	try {
		key = createPrivateKey(pem);
	} catch {
		return { ok: false, kid, problem: "unreadable" };
	}
	if (key.asymmetricKeyType !== "ed25519") return { ok: false, kid, problem: "not_ed25519" };
	if (!Object.prototype.hasOwnProperty.call(keys, kid)) return { ok: false, kid, problem: "kid_unlisted" };
	if (keys[kid] !== spkiOf(key)) return { ok: false, kid, problem: "mismatch" };
	return { ok: true, kid, key };
}

/** What the issuer page may know about the key: never the key. */
export function signingKeyStatus(
	env: Record<string, string | undefined> = process.env,
	keys: Readonly<Record<string, string>> = LICENSE_PUBLIC_KEYS
): { configured: boolean; kid: string; problem?: SigningKeyProblem } {
	const loaded = loadSigningKey(env, keys);
	return loaded.ok ? { configured: true, kid: loaded.kid } : { configured: false, kid: loaded.kid, problem: loaded.problem };
}

export const newLicenseId = () => `lic_${randomBytes(8).toString("hex")}`;

/** The payload for `input`, as the CLI builds it. */
export function buildPayload(input: IssueInput, kid: string, licenseId: string, now: Date = new Date()): IssuedPayload {
	const addOn = input.kind === "addon";
	const payload: IssuedPayload = {
		// A module licence is v2 so a release from before modules refuses it
		// rather than mistaking it for the deployment's licence.
		v: addOn ? 2 : 1,
		...(addOn ? { kind: "addon" as const } : {}),
		kid,
		licenseId,
		customer: { name: input.customerName.trim(), ...(input.customerId ? { id: input.customerId } : {}) },
		...(input.seats !== undefined ? { seats: input.seats } : {}),
		features: Array.from(new Set(input.features)),
		...(input.modules
			? { modules: input.modules.map((entry) => (Object.keys(entry).length === 1 ? entry.id : entry)) }
			: {}),
		issuedAt: now.toISOString(),
		notBefore: input.notBefore ?? now.toISOString(),
		expiresAt: input.expiresAt,
	};
	if (input.graceDays !== undefined) payload.graceDays = input.graceDays;
	if (input.deploymentId) payload.deploymentId = input.deploymentId;
	if (input.collectors !== undefined && !addOn) payload.collectors = input.collectors;
	// SHIELD: usage metering — after collectors, in the CLI's order.
	if (input.users !== undefined && !addOn) payload.users = input.users;
	if (input.apps !== undefined && !addOn) payload.apps = input.apps;
	if (input.companyWide !== undefined && !addOn) payload.companyWide = input.companyWide;
	if (input.trial && !addOn) payload.trial = true;
	return payload;
}

/** S360L1.<payload>.<signature>, signed over "S360L1." + the payload segment. */
export function signPayload(payload: IssuedPayload, key: KeyObject): string {
	const segment = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
	const signature = sign(null, Buffer.from(`${LICENSE_PREFIX}.${segment}`, "ascii"), key).toString("base64url");
	return `${LICENSE_PREFIX}.${segment}.${signature}`;
}

export class SigningKeyError extends Error {
	constructor(readonly problem: SigningKeyProblem) {
		super(getMessage().LICENSE_ISSUER_KEY_PROBLEM(problem));
	}
}

/** Signs a licence for `input` with the configured key. Throws SigningKeyError when there is none fit to sign. */
export function issueLicense(
	input: IssueInput,
	options: { env?: Record<string, string | undefined>; keys?: Readonly<Record<string, string>>; now?: Date; licenseId?: string } = {}
): { token: string; payload: IssuedPayload } {
	const signing = loadSigningKey(options.env, options.keys);
	if (!signing.ok) throw new SigningKeyError(signing.problem);
	const payload = buildPayload(input, signing.kid, options.licenseId ?? newLicenseId(), options.now);
	return { token: signPayload(payload, signing.key), payload };
}

// ---------------------------------------------------------------- input

/** "2027-09-30" is the end of that day (expiry) or its start (not-before), UTC. */
function isoDate(value: unknown, endOfDay: boolean): string | null {
	if (typeof value !== "string") return null;
	const text = value.trim();
	if (!ISO_DATE.test(text)) return null;
	const ms = Date.parse(DATE_ONLY.test(text) ? `${text}T${endOfDay ? "23:59:59.000" : "00:00:00.000"}Z` : text);
	return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const isSeats = (value: unknown): value is number =>
	typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_SEATS;

const blank = (value: unknown) => value === undefined || value === null || (typeof value === "string" && !value.trim());

function parseModules(value: unknown): LicenseModuleEntry[] | null {
	if (!Array.isArray(value) || value.length === 0 || value.length > 16) return null;
	const entries = new Map<ModuleId, LicenseModuleEntry>();
	for (const item of value) {
		if (typeof item === "string") {
			const ids = parseModuleList([item]);
			if (!ids || !ids.length) return null;
			for (const id of ids) if (!entries.has(id)) entries.set(id, { id });
			continue;
		}
		if (!item || typeof item !== "object" || Array.isArray(item)) return null;
		const raw = item as Record<string, unknown>;
		if (!isModuleId(raw.id)) return null;
		if (Object.keys(raw).some((key) => !["id", "seats", "expiresAt"].includes(key))) return null;
		const entry: LicenseModuleEntry = { id: raw.id };
		if (!blank(raw.seats)) {
			if (!isSeats(raw.seats)) return null;
			entry.seats = raw.seats;
		}
		if (!blank(raw.expiresAt)) {
			const date = isoDate(raw.expiresAt, true);
			if (!date) return null;
			entry.expiresAt = date;
		}
		entries.set(raw.id, entry);
	}
	return orderedModules(entries.keys()).map((id) => entries.get(id as ModuleId) as LicenseModuleEntry);
}

/**
 * An issue request's body to an IssueInput, or the message that says what is
 * wrong with it. Every field is checked here, before anything is signed.
 */
export function parseIssueRequest(body: unknown, now: Date = new Date()): [string, null] | [null, IssueInput] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.LICENSE_ISSUER_INVALID_BODY, null];
	const b = body as Record<string, unknown>;
	const kind = b.kind === undefined ? "base" : b.kind;
	if (kind !== "base" && kind !== "addon") return [m.LICENSE_ISSUER_INVALID_KIND, null];
	const addOn = kind === "addon";
	// SHIELD: a trial is a base licence with a marker, not a kind of its own.
	if (b.trial !== undefined && typeof b.trial !== "boolean") return [m.LICENSE_ISSUER_INVALID_TRIAL, null];
	const trial = b.trial === true;
	if (trial && addOn) return [m.LICENSE_ISSUER_INVALID_TRIAL, null];

	const customerName = typeof b.customerName === "string" ? b.customerName.trim() : "";
	if (!customerName || customerName.length > MAX_CUSTOMER_NAME) return [m.LICENSE_ISSUER_INVALID_CUSTOMER, null];
	let customerId: string | undefined;
	if (!blank(b.customerId)) {
		if (typeof b.customerId !== "string" || !IDENTIFIER.test(b.customerId.trim())) return [m.LICENSE_ISSUER_INVALID_CUSTOMER_ID, null];
		customerId = b.customerId.trim();
	}
	if (addOn && !customerId) return [m.LICENSE_ISSUER_ADDON_NEEDS_CUSTOMER_ID, null];

	let seats: number | undefined;
	if (!blank(b.seats)) {
		if (!isSeats(b.seats)) return [m.LICENSE_ISSUER_INVALID_SEATS, null];
		seats = b.seats;
	} else if (!addOn) return [m.LICENSE_ISSUER_INVALID_SEATS, null];

	let modules: LicenseModuleEntry[] | undefined;
	if (!blank(b.modules) && !(Array.isArray(b.modules) && b.modules.length === 0 && !addOn)) {
		const parsed = parseModules(b.modules);
		if (!parsed) return [m.LICENSE_ISSUER_INVALID_MODULES, null];
		modules = parsed;
	}
	if (addOn && !modules) return [m.LICENSE_ISSUER_ADDON_NEEDS_MODULES, null];
	// A trial grants every module: it is how a customer sees the whole product.
	if (trial && modules) return [m.LICENSE_ISSUER_TRIAL_MODULES, null];

	const rawFeatures = blank(b.features) ? [] : b.features;
	if (!Array.isArray(rawFeatures) || rawFeatures.length > MAX_FEATURES) return [m.LICENSE_ISSUER_INVALID_FEATURES, null];
	const features: string[] = [];
	for (const feature of rawFeatures) {
		if (typeof feature !== "string" || !FEATURE_KEY.test(feature.trim())) return [m.LICENSE_ISSUER_INVALID_FEATURES, null];
		if (!features.includes(feature.trim())) features.push(feature.trim());
	}

	let notBefore: string | undefined;
	if (!blank(b.notBefore)) {
		const date = isoDate(b.notBefore, false);
		if (!date) return [m.LICENSE_ISSUER_INVALID_DATES, null];
		notBefore = date;
	}
	const expiresAt = isoDate(b.expiresAt, true);
	if (!expiresAt) return [m.LICENSE_ISSUER_INVALID_DATES, null];
	const start = notBefore ? Date.parse(notBefore) : now.getTime();
	if (Date.parse(expiresAt) <= start || Date.parse(expiresAt) <= now.getTime()) return [m.LICENSE_ISSUER_INVALID_DATES, null];
	for (const entry of modules || []) {
		if (entry.expiresAt && Date.parse(entry.expiresAt) <= start) return [m.LICENSE_ISSUER_INVALID_DATES, null];
	}
	if (trial && !withinTrialLimit(start, Date.parse(expiresAt))) return [m.LICENSE_ISSUER_TRIAL_TOO_LONG, null];

	let graceDays: number | undefined;
	if (!blank(b.graceDays)) {
		if (typeof b.graceDays !== "number" || !Number.isInteger(b.graceDays) || b.graceDays < 0 || b.graceDays > MAX_GRACE_DAYS) {
			return [m.LICENSE_ISSUER_INVALID_GRACE, null];
		}
		graceDays = b.graceDays;
	}
	if (trial) {
		if (graceDays !== undefined && graceDays > TRIAL_MAX_GRACE_DAYS) return [m.LICENSE_ISSUER_INVALID_GRACE, null];
		graceDays = graceDays ?? TRIAL_GRACE_DAYS;
	}

	let deploymentId: string | undefined;
	if (!blank(b.deploymentId)) {
		if (typeof b.deploymentId !== "string" || !IDENTIFIER.test(b.deploymentId.trim())) return [m.LICENSE_ISSUER_INVALID_DEPLOYMENT, null];
		deploymentId = b.deploymentId.trim();
	}

	// SHIELD: the machine collector limit, on the customer's licence only.
	let collectors: number | undefined;
	if (!blank(b.collectors)) {
		if (addOn || !isSeats(b.collectors)) return [m.LICENSE_ISSUER_INVALID_COLLECTORS, null];
		collectors = b.collectors;
	}

	// SHIELD: usage metering — monitored people, production apps and company-wide
	// terms, on the customer's licence only.
	let users: number | undefined;
	if (!blank(b.users)) {
		if (addOn || !isSeats(b.users)) return [m.LICENSE_ISSUER_INVALID_USERS, null];
		users = b.users;
	}
	let apps: number | undefined;
	if (!blank(b.apps)) {
		if (addOn || !isSeats(b.apps)) return [m.LICENSE_ISSUER_INVALID_APPS, null];
		apps = b.apps;
	}
	let companyWide: CompanyWideTerms | undefined;
	if (!blank(b.companyWide)) {
		const parsed = parseCompanyWide(b.companyWide);
		if (addOn || !parsed) return [m.LICENSE_ISSUER_INVALID_COMPANY_WIDE, null];
		companyWide = parsed;
	}

	let note: string | undefined;
	if (!blank(b.note)) {
		if (typeof b.note !== "string" || b.note.trim().length > MAX_NOTE) return [m.LICENSE_ISSUER_INVALID_NOTE, null];
		note = b.note.trim();
	}

	return [
		null,
		{
			kind,
			customerName,
			...(customerId ? { customerId } : {}),
			...(seats !== undefined ? { seats } : {}),
			...(modules ? { modules } : {}),
			features,
			...(notBefore ? { notBefore } : {}),
			expiresAt,
			...(graceDays !== undefined ? { graceDays } : {}),
			...(deploymentId ? { deploymentId } : {}),
			...(collectors !== undefined ? { collectors } : {}),
			...(users !== undefined ? { users } : {}),
			...(apps !== undefined ? { apps } : {}),
			...(companyWide ? { companyWide } : {}),
			...(trial ? { trial: true } : {}),
			...(note ? { note } : {}),
		},
	];
}

/** Every module id, for the form: from the catalogue, never a copy. */
export const ISSUABLE_MODULES: readonly ModuleId[] = MODULE_IDS;
