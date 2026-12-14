// SHIELD: managed services — the rules, kept pure so they are tested without a
// database or a request.
//
// An organisation may let a monitoring provider (providers.ts) in: named
// staff of that provider may read its alerts, cases, analyst findings, costs,
// budgets, inventory and compliance status, and write findings for it to act
// on, until a date. They change nothing and see nothing sensitive. Four
// things hold them to that, each enforced on the server:
//
//   1. Their permissions are the provider role's (rbac/catalog.ts:
//      PROVIDER_PERMISSIONS) and nothing else, and none at all once the grant
//      is revoked or has expired (rbac/permissions.ts).
//   2. Code that only asks "who is signed in" answers "nobody" for a
//      provider's request that changes something — any method but a read —
//      unless it is one of the few below or a query a permission wrapper
//      declared as a read the provider holds, and for every export, download
//      and reveal path (access.ts, providerMayRequest here).
//   3. The environments their session lists carry no connection details
//      (db-config.ts), as for an Auditor.
//   4. They hold no seat, are not held to the organisation's SSO (they sign
//      in under their provider's own policy), cannot be given another role,
//      and an API key one of them made is worth nothing.

import getMessage from "@/constants/messages";
import { PROVIDER_PERMISSIONS, normalisePermission } from "@/lib/rbac/catalog";
import { emailBelongsToProvider, managedProvider, type Provider } from "@/lib/managed/providers";
// SHIELD: managed tiers — the tier and response targets a grant carries.
import { isManagedTier, parseResponseTargets, type ManagedTier, type ResponseTargets } from "@/lib/managed/tiers";

/** The longest a grant may run from the day it is given or extended. */
export const PROVIDER_GRANT_MAX_DAYS = 366;
/** Staff named on one grant, invitations included. */
export const PROVIDER_GRANT_MAX_STAFF = 25;
/** The one change a provider makes. */
export const MANAGED_FINDINGS_PATH = "/api/managed/findings";
export const FINDING_CREATE_KEY = "managed_findings.create";
// SHIELD: managed tiers — what else a provider writes: a proposal (never an
// execution), a playbook trigger the organisation pre-approved, and their
// first response to a finding. Approving, declining and undoing are the
// organisation's and stay refused to a provider here.
export const ACTION_PROPOSE_KEY = "managed_actions.propose";
export const MANAGED_ACTIONS_PATH = "/api/managed/actions";
// SHIELD: security journey — a comment on a recommendation (the route checks the grant again).
const PROVIDER_WRITES = [
	/^\/api\/managed\/playbooks\/[A-Za-z0-9_-]{1,64}\/trigger$/,
	/^\/api\/managed\/findings\/[A-Za-z0-9_-]{1,64}\/respond$/,
	/^\/api\/security\/journey\/[a-z_]{1,32}\.[a-z_]{1,48}\/comments$/,
];

const DAY_MS = 86_400_000;
const READ_METHODS = ["GET", "HEAD", "OPTIONS"];

/** Whether a grant no longer lets anybody in: revoked, or past (or without) its expiry. */
export function providerGrantEnded(
	grant: { revokedAt?: Date | null; expiresAt?: Date | null } | null | undefined,
	now = new Date()
): boolean {
	if (!grant || grant.revokedAt) return true;
	const expiry = grant.expiresAt;
	if (!(expiry instanceof Date) || Number.isNaN(expiry.getTime())) return true;
	return expiry.getTime() <= now.getTime();
}

export type ProviderGrantStatus = "active" | "expired" | "revoked";

export function providerGrantStatus(grant: { revokedAt?: Date | null; expiresAt?: Date | null }, now = new Date()): ProviderGrantStatus {
	if (grant.revokedAt) return "revoked";
	return providerGrantEnded(grant, now) ? "expired" : "active";
}

// ------------------------------------------------------------ the requests

type Route = { path: string; prefix?: boolean; methods: string[] };

/**
 * What a provider's staff member may change whatever their grant says:
 * signing in and out, and moving to another organisation they belong to
 * (a provider works for several).
 */
const ALWAYS: Route[] = [
	{ path: "/api/auth", prefix: true, methods: ["GET", "HEAD", "OPTIONS", "POST"] },
	{ path: "/api/organisation/current", prefix: true, methods: ["POST"] },
	{ path: "/api/organisation/invitation", prefix: true, methods: ["GET", "POST", "DELETE"] },
];

/** While the grant lasts, before anything else: what they may read after it ends. */
const ALWAYS_READ = ["/api/me/access", "/api/user/profile", "/api/organisation"];

/**
 * Paths that hand data out of the screens, or show what a screen hides. A
 * provider is refused these whatever permission the route asks for.
 */
const NEVER = /\/(export|exports|download|downloads|reveal|content|contents|raw)(\/|$)/i;

/**
 * Who works at the organisation, and how it signs them in: its members,
 * invitations, roles, Auditors, SSO and SCIM, the people directory and roster,
 * one person's data, and the AI accounts people sign in with. None of it is
 * a provider's, whatever permission the route asks for.
 */
const PEOPLE = [
	"/api/organisation/auditors",
	"/api/organisation/members",
	"/api/organisation/roles",
	"/api/organisation/projects",
	"/api/organisation/sso",
	"/api/organisation/scim",
	"/api/organisation/invitation-email",
	"/api/organisation/provenance",
	"/api/organisation/closure",
	"/api/organisation/export",
	"/api/visibility/person-data",
	"/api/visibility/roster",
	"/api/visibility/directory",
	"/api/visibility/ai-accounts",
	"/api/api-key",
	"/api/vault",
];

/** An organisation named in the path: what it is and its projects may be read, nothing about its people. */
const NAMED_ORGANISATION_READ = /^\/api\/organisation\/[A-Za-z0-9_-]{1,64}(\/projects)?$/;
const NAMED_ORGANISATION = /^\/api\/organisation\/[A-Za-z0-9_-]{1,64}\//;
/** Choosing the project to work in is the caller's own state, like switching organisation. */
const CHOOSE_PROJECT = /^\/api\/organisation\/[A-Za-z0-9_-]{1,64}\/projects\/current\/[A-Za-z0-9_-]{1,64}$/;

function matches(routes: Route[], pathname: string, method: string): boolean {
	return routes.some(
		(route) => route.methods.includes(method) && (pathname === route.path || (!!route.prefix && pathname.startsWith(`${route.path}/`)))
	);
}

const underAny = (prefixes: string[], pathname: string) => prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/** Whether a path is about the organisation's people or how they sign in. */
function aboutPeople(pathname: string): boolean {
	if (underAny(PEOPLE, pathname)) return true;
	// /api/organisation/<id>/… other than the organisation itself and its project list.
	return NAMED_ORGANISATION.test(pathname) && !NAMED_ORGANISATION_READ.test(pathname) && !CHOOSE_PROJECT.test(pathname);
}

/** Whether a permission key is one a provider holds and that only reads. */
export function providerReadKey(key: string | null | undefined): boolean {
	if (!key) return false;
	const normalised = normalisePermission(key);
	return normalised !== FINDING_CREATE_KEY && normalised !== ACTION_PROPOSE_KEY && PROVIDER_PERMISSIONS.includes(normalised);
}

/**
 * Whether a provider's staff member may make this API request. `declaredKey`
 * is the permission a wrapper said the route needs (route-access.ts), when
 * one did: a POST that only queries (dashboards, reports) is let through
 * only when that key is one of the provider's reads. Every route still
 * checks its own permission after this.
 */
export function providerMayRequest(input: { pathname: string; method: string; ended: boolean; declaredKey?: string | null }): boolean {
	const method = (input.method || "").toUpperCase();
	const pathname = input.pathname || "";
	// A path with dot segments or doubled slashes is never one of ours.
	if (!pathname.startsWith("/") || /(^|\/)\.\.?(\/|$)|\/\//.test(pathname)) return false;
	if (matches(ALWAYS, pathname, method)) return true;
	if (input.ended) return READ_METHODS.includes(method) && ALWAYS_READ.includes(pathname);
	if (NEVER.test(pathname) || aboutPeople(pathname)) return false;
	if (method === "POST" && CHOOSE_PROJECT.test(pathname)) return true;
	if (READ_METHODS.includes(method)) return true;
	if (method === "POST" && pathname === MANAGED_FINDINGS_PATH) return true;
	// SHIELD: managed tiers.
	if (method === "POST" && (pathname === MANAGED_ACTIONS_PATH || PROVIDER_WRITES.some((re) => re.test(pathname)))) return true;
	return method === "POST" && providerReadKey(input.declaredKey);
}

// ---------------------------------------------------------------- granting

const EMAIL = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The end of a UTC day given as yyyy-mm-dd, or null for anything else. */
export function endOfUtcDay(value: unknown): Date | null {
	if (typeof value !== "string") return null;
	const match = DAY.exec(value.trim());
	if (!match) return null;
	const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
	const start = Date.UTC(year, month - 1, day);
	const date = new Date(start);
	if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
	return new Date(start + DAY_MS - 1);
}

/** The last day a grant may run to: PROVIDER_GRANT_MAX_DAYS from today (UTC). */
export function latestGrantExpiry(now = new Date()): Date {
	const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
	return new Date(today + (PROVIDER_GRANT_MAX_DAYS + 1) * DAY_MS - 1);
}

function parseExpiry(value: unknown, now: Date): Date | null {
	const expiresAt = endOfUtcDay(value);
	if (!expiresAt) return null;
	if (expiresAt.getTime() <= now.getTime() || expiresAt.getTime() > latestGrantExpiry(now).getTime()) return null;
	return expiresAt;
}

/** Addresses, lower case and de-duplicated, every one at the provider's domains; or the reason not. */
function parseStaff(value: unknown, provider: Provider, required: boolean): [string | null, string[]] {
	const m = getMessage();
	if (value === undefined && !required) return [null, []];
	if (!Array.isArray(value)) return [m.MANAGED_STAFF_REQUIRED, []];
	const emails: string[] = [];
	for (const raw of value) {
		const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
		if (!email || email.length > 254 || !EMAIL.test(email)) return [m.INVALID_EMAIL_FORMAT, []];
		if (!emailBelongsToProvider(provider, email)) return [m.MANAGED_STAFF_WRONG_DOMAIN(provider.name, provider.emailDomains.join(", ")), []];
		if (!emails.includes(email)) emails.push(email);
	}
	if (required && !emails.length) return [m.MANAGED_STAFF_REQUIRED, []];
	if (emails.length > PROVIDER_GRANT_MAX_STAFF) return [m.MANAGED_STAFF_LIMIT(PROVIDER_GRANT_MAX_STAFF), []];
	return [null, emails];
}

export type GrantInput = { provider: Provider; expiresAt: Date; staff: string[]; tier: ManagedTier; responseTargets: Partial<ResponseTargets> | null };

/**
 * Reads `{ providerKey, expiresOn: "yyyy-mm-dd", staff: [email…] }`. The
 * expiry is required, after now and at most PROVIDER_GRANT_MAX_DAYS away;
 * access ends at the end of that UTC day. Every address must be the
 * provider's.
 */
export function parseGrantInput(body: unknown, now = new Date()): [string | null, GrantInput | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const raw = body as Record<string, unknown>;
	const provider = managedProvider(raw.providerKey);
	if (!provider) return [m.MANAGED_UNKNOWN_PROVIDER, null];
	const expiresAt = parseExpiry(raw.expiresOn, now);
	if (!expiresAt) return [m.MANAGED_EXPIRY_REQUIRED(PROVIDER_GRANT_MAX_DAYS), null];
	const [staffErr, staff] = parseStaff(raw.staff, provider, true);
	if (staffErr) return [staffErr, null];
	// SHIELD: managed tiers — Watch unless the grant says otherwise.
	if (raw.tier !== undefined && !isManagedTier(raw.tier)) return [m.MANAGED_TIER_INVALID, null];
	const responseTargets = raw.responseTargets === undefined ? null : parseResponseTargets(raw.responseTargets);
	if (responseTargets === undefined) return [m.MANAGED_TARGETS_INVALID, null];
	return [null, { provider, expiresAt, staff, tier: isManagedTier(raw.tier) ? raw.tier : "watch", responseTargets }];
}

export type GrantChange = {
	expiresAt?: Date;
	addStaff: string[];
	removeStaff: string[];
	/** SHIELD: managed tiers. */
	tier?: ManagedTier;
	/** Undefined: unchanged; null: back to the tier's defaults. */
	responseTargets?: Partial<ResponseTargets> | null;
};

/** Reads `{ expiresOn?, addStaff?: [email…], removeStaff?: [email…] }` for a grant of `provider`. */
export function parseGrantChange(body: unknown, provider: Provider, now = new Date()): [string | null, GrantChange | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const raw = body as Record<string, unknown>;
	let expiresAt: Date | undefined;
	if (raw.expiresOn !== undefined) {
		const parsed = parseExpiry(raw.expiresOn, now);
		if (!parsed) return [m.MANAGED_EXPIRY_REQUIRED(PROVIDER_GRANT_MAX_DAYS), null];
		expiresAt = parsed;
	}
	const [addErr, addStaff] = parseStaff(raw.addStaff, provider, false);
	if (addErr) return [addErr, null];
	// Removing is by address alone: one that left the provider's domain can still be taken off.
	const removeStaff: string[] = [];
	if (raw.removeStaff !== undefined) {
		if (!Array.isArray(raw.removeStaff)) return [m.MALFORMED_INPUTS, null];
		for (const value of raw.removeStaff) {
			const email = typeof value === "string" ? value.trim().toLowerCase() : "";
			if (!email || email.length > 254) return [m.INVALID_EMAIL_FORMAT, null];
			if (!removeStaff.includes(email)) removeStaff.push(email);
		}
	}
	// SHIELD: managed tiers.
	if (raw.tier !== undefined && !isManagedTier(raw.tier)) return [m.MANAGED_TIER_INVALID, null];
	const tier = isManagedTier(raw.tier) ? raw.tier : undefined;
	const responseTargets = raw.responseTargets === undefined ? undefined : parseResponseTargets(raw.responseTargets);
	if (raw.responseTargets !== undefined && responseTargets === undefined) return [m.MANAGED_TARGETS_INVALID, null];
	if (!expiresAt && !addStaff.length && !removeStaff.length && !tier && responseTargets === undefined) return [m.MALFORMED_INPUTS, null];
	return [null, { expiresAt, addStaff, removeStaff, ...(tier ? { tier } : {}), ...(responseTargets !== undefined ? { responseTargets } : {}) }];
}

// ---------------------------------------------------------------- findings

export const FINDING_SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];
// SHIELD: CVE impact reports — "vulnerability": a known CVE in what the organisation runs.
export const FINDING_CATEGORIES = ["spend", "shadow_ai", "data", "agents", "coverage", "compliance", "vulnerability", "other"] as const;
export type FindingCategory = (typeof FINDING_CATEGORIES)[number];
export const FINDING_STATUSES = ["open", "acknowledged", "resolved", "dismissed"] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

export const FINDING_TITLE_MAX = 200;
export const FINDING_TEXT_MAX = 4000;
export const FINDING_NOTE_MAX = 1000;
const FINDING_REFS_MAX = 50;
const REF_ID = /^[A-Za-z0-9_-]{1,64}$/;
const EXTERNAL_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export type FindingRefs = { alerts: string[]; cases: string[]; analystFindings: string[] };

export type FindingInput = {
	severity: FindingSeverity;
	category: FindingCategory;
	title: string;
	summary: string;
	recommendation: string | null;
	databaseConfigId: string | null;
	refs: FindingRefs;
	externalId: string | null;
};

const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
	typeof value === "string" && (values as readonly string[]).includes(value);

/** Text without control characters other than newlines and tabs, trimmed. */
function cleanText(value: unknown): string {
	return typeof value === "string" ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim() : "";
}

function parseRefs(value: unknown): FindingRefs | null {
	const refs: FindingRefs = { alerts: [], cases: [], analystFindings: [] };
	if (value === undefined || value === null) return refs;
	if (typeof value !== "object" || Array.isArray(value)) return null;
	const raw = value as Record<string, unknown>;
	for (const key of ["alerts", "cases", "analystFindings"] as const) {
		const list = raw[key];
		if (list === undefined) continue;
		if (!Array.isArray(list) || list.length > FINDING_REFS_MAX) return null;
		for (const id of list) {
			if (typeof id !== "string" || !REF_ID.test(id)) return null;
			if (!refs[key].includes(id)) refs[key].push(id);
		}
	}
	return refs;
}

/**
 * Reads a provider's finding: `{ severity, category, title, summary,
 * recommendation?, databaseConfigId?, refs?: { alerts, cases,
 * analystFindings }, externalId? }`. Lengths are capped rather than cut, so
 * the writer sees what did not fit.
 */
export function parseFindingInput(body: unknown): [string | null, FindingInput | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const raw = body as Record<string, unknown>;
	if (!isOneOf(FINDING_SEVERITIES, raw.severity)) return [m.MANAGED_FINDING_INVALID_SEVERITY, null];
	if (!isOneOf(FINDING_CATEGORIES, raw.category)) return [m.MANAGED_FINDING_INVALID_CATEGORY, null];
	const title = cleanText(raw.title);
	if (!title || title.length > FINDING_TITLE_MAX) return [m.MANAGED_FINDING_TITLE_REQUIRED(FINDING_TITLE_MAX), null];
	const summary = cleanText(raw.summary);
	if (!summary || summary.length > FINDING_TEXT_MAX) return [m.MANAGED_FINDING_SUMMARY_REQUIRED(FINDING_TEXT_MAX), null];
	const recommendation = cleanText(raw.recommendation);
	if (recommendation.length > FINDING_TEXT_MAX) return [m.MANAGED_FINDING_TOO_LONG(FINDING_TEXT_MAX), null];
	let databaseConfigId: string | null = null;
	if (raw.databaseConfigId !== undefined && raw.databaseConfigId !== null && raw.databaseConfigId !== "") {
		if (typeof raw.databaseConfigId !== "string" || !REF_ID.test(raw.databaseConfigId)) return [m.MALFORMED_INPUTS, null];
		databaseConfigId = raw.databaseConfigId;
	}
	const refs = parseRefs(raw.refs);
	if (!refs) return [m.MALFORMED_INPUTS, null];
	let externalId: string | null = null;
	if (raw.externalId !== undefined && raw.externalId !== null) {
		if (typeof raw.externalId !== "string" || !EXTERNAL_ID.test(raw.externalId)) return [m.MALFORMED_INPUTS, null];
		externalId = raw.externalId;
	}
	return [
		null,
		{ severity: raw.severity, category: raw.category, title, summary, recommendation: recommendation || null, databaseConfigId, refs, externalId },
	];
}

export type FindingStatusChange = { status: Exclude<FindingStatus, "open"> | "open"; note: string | null };

/** Reads `{ status, note? }` — the organisation acting on a finding. */
export function parseFindingStatus(body: unknown): [string | null, FindingStatusChange | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const raw = body as Record<string, unknown>;
	if (!isOneOf(FINDING_STATUSES, raw.status)) return [m.MANAGED_FINDING_INVALID_STATUS, null];
	const note = cleanText(raw.note);
	if (note.length > FINDING_NOTE_MAX) return [m.MANAGED_FINDING_TOO_LONG(FINDING_NOTE_MAX), null];
	return [null, { status: raw.status, note: note || null }];
}

/** The alert severity a finding of this severity raises. */
export function findingAlertSeverity(severity: FindingSeverity): "info" | "warning" | "critical" {
	if (severity === "critical") return "critical";
	if (severity === "high" || severity === "medium") return "warning";
	return "info";
}
