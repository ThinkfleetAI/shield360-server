// SHIELD: auditor access — the rules, kept pure so they are tested without a
// database or a request.
//
// An Auditor is an external person given read-only access to one
// environment's compliance evidence until a date. Three things hold them to
// that, each enforced on the server on every request:
//
//   1. Their permissions are the Auditor role's read-only grants and nothing
//      else, and none at all once their access has ended (rbac/permissions.ts).
//   2. Code that only asks "who is signed in" (getCurrentUser) answers
//      "nobody" for an Auditor whose request is not one of the routes below,
//      so a route that checks no permission is closed to them too (access.ts).
//   3. The environment every session request resolves to is the one they
//      were given, whatever environment the request names (db-config.ts).

import getMessage from "@/constants/messages";

/** The longest an Auditor's access may run from the day it is granted. */
export const AUDITOR_MAX_DAYS = 180;
/** Auditors with access that has not ended, per organisation, invitations included. */
export const AUDITOR_MAX_ACTIVE = 10;

const DAY_MS = 86_400_000;
const READ = ["GET", "HEAD", "OPTIONS"] as const;
const ANY = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"] as const;

type Route = { path: string; prefix?: boolean; pattern?: RegExp; methods: readonly string[] };

/**
 * What an Auditor may still do once their access has ended, or before it
 * begins to matter: sign in and out, see their own account and what they may
 * do, and move to another organisation they belong to.
 */
const ALWAYS: Route[] = [
	{ path: "/api/auth", prefix: true, methods: ANY },
	{ path: "/api/me/access", methods: READ },
	{ path: "/api/user/profile", methods: READ },
	{ path: "/api/organisation", methods: READ },
	{ path: "/api/organisation/current", prefix: true, methods: ["POST"] },
	{ path: "/api/organisation/invitation", prefix: true, methods: ["GET", "POST", "DELETE"] },
];

/**
 * The evidence an Auditor may read while their access lasts. Reads only,
 * except the audit log, whose list and export are POST queries that change
 * nothing. Each route still checks its own permission.
 */
const EVIDENCE: Route[] = [
	// The app shell: the environment's connection check, its config (with the
	// connection details left out for an Auditor, db-config.ts) and the
	// project list (only their own project, for an Auditor).
	{ path: "/api/clickhouse", methods: ["POST"] },
	{ path: "/api/db-config", methods: READ },
	{ path: "", pattern: /^\/api\/organisation\/[A-Za-z0-9_-]{1,64}\/projects$/, methods: READ },
	{ path: "/api/governance/controls", prefix: true, methods: READ },
	{ path: "/api/governance/evidence-package", prefix: true, methods: READ },
	{ path: "/api/governance/risks", prefix: true, methods: READ },
	// SHIELD: findings and corrective actions — the list and one finding with
	// its steps, read only. Exact paths: not the suggestions, which are not
	// records, and no prefix that a later route under it would inherit.
	{ path: "/api/governance/findings", methods: READ },
	{ path: "", pattern: /^\/api\/governance\/findings\/[a-z0-9]{20,40}$/, methods: READ },
	// SHIELD: internal audits and management reviews — the lists and one
	// record each, read only. Exact paths, as the findings': no prefix that a
	// later route under them would inherit.
	{ path: "/api/governance/internal-audits", methods: READ },
	{ path: "", pattern: /^\/api\/governance\/internal-audits\/[a-z0-9]{20,40}$/, methods: READ },
	{ path: "/api/governance/management-reviews", methods: READ },
	{ path: "", pattern: /^\/api\/governance\/management-reviews\/[a-z0-9]{20,40}$/, methods: READ },
	// SHIELD: AI intake — the list and one request with its steps, read only.
	// Exact paths, as above: not the review route under a request.
	{ path: "/api/governance/intake", methods: READ },
	{ path: "", pattern: /^\/api\/governance\/intake\/[a-z0-9]{20,40}$/, methods: READ },
	// SHIELD: transports — the list and one transport with its diff and steps,
	// read only. Exact paths: not the review, impact (telemetry and costs) or
	// changes routes.
	{ path: "/api/governance/transports", methods: READ },
	{ path: "", pattern: /^\/api\/governance\/transports\/[a-z0-9]{20,40}$/, methods: READ },
	// SHIELD: AI system impact assessments — the list, one assessment and its
	// PDF or HTML, read only. Exact paths, as the findings': no prefix that a
	// later route under them would inherit.
	{ path: "/api/governance/impact-assessments", methods: READ },
	{ path: "", pattern: /^\/api\/governance\/impact-assessments\/[a-z0-9]{20,40}$/, methods: READ },
	{ path: "", pattern: /^\/api\/governance\/impact-assessments\/[a-z0-9]{20,40}\/export$/, methods: READ },
	// SHIELD: model testing and oversight — the systems, each register, one
	// record and a register's export, read only. Exact paths: not the cadence.
	{ path: "/api/governance/model-testing", methods: READ },
	{ path: "", pattern: /^\/api\/governance\/model-testing\/(?:validations|monitoring|material-changes|compliance-reviews|regulatory-actions|complaints)$/, methods: READ },
	{ path: "", pattern: /^\/api\/governance\/model-testing\/(?:validations|monitoring|material-changes|compliance-reviews|regulatory-actions|complaints)\/[a-z0-9]{20,40}$/, methods: READ },
	{ path: "", pattern: /^\/api\/governance\/model-testing\/(?:validations|monitoring|material-changes|compliance-reviews|regulatory-actions|complaints)\/export$/, methods: READ },
	// SHIELD: EU AI Act — the statement, its export, the incident register and
	// a system's technical documentation pack, read only. Exact paths: not the
	// literacy records, which name members, nor any route that changes them.
	{ path: "/api/governance/eu-ai-act", methods: READ },
	{ path: "/api/governance/eu-ai-act/export", methods: READ },
	{ path: "/api/governance/eu-ai-act/incidents", methods: READ },
	{ path: "/api/governance/eu-ai-act/technical-documentation", methods: READ },
	// The inventory's list only: counts of people and machines, with usage and
	// spend left out for an Auditor. The asset page and the export name people
	// and machines and carry spend evidence, so they are not theirs.
	{ path: "/api/governance/inventory", methods: READ },
	// SHIELD: NAIC AI system register — profiles, tiers and the risk methodology. No people or usage.
	{ path: "/api/governance/ai-systems", prefix: true, methods: READ },
	// SHIELD: role views — the Compliance overview is an Auditor's home. Its route
	// leaves out what names people or describes their work for them.
	{ path: "/api/compliance/overview", methods: ["POST"] },
	// SHIELD: business command centers — the Compliance & Risk home, read only:
	// counts, and no hold names or risk owners for an Auditor.
	{ path: "/api/compliance/command-center", methods: READ },
	// SHIELD: agent authorization is read by an Auditor as evidence, inside
	// Compliance: the agents.authorized control check and the evidence
	// package's agent-authorization.json and .csv. Its screens are Security's
	// and stay closed to them, as every route here must be Compliance or core.
	{ path: "/api/compliance/audit", methods: ["POST"] },
	{ path: "/api/compliance/audit/export", methods: ["POST"] },
];

function matches(routes: Route[], pathname: string, method: string): boolean {
	const verb = method.toUpperCase();
	// A path with dot segments or doubled slashes is never one of ours.
	if (!pathname.startsWith("/") || /(^|\/)\.\.?(\/|$)|\/\//.test(pathname)) return false;
	return routes.some(
		(route) =>
			route.methods.includes(verb) &&
			(route.pattern
				? route.pattern.test(pathname)
				: pathname === route.path || (!!route.prefix && pathname.startsWith(`${route.path}/`)))
	);
}

/** Whether an Auditor whose access is current may make this API request. */
export function auditorMayRequest(pathname: string, method: string): boolean {
	return matches(ALWAYS, pathname, method) || matches(EVIDENCE, pathname, method);
}

/** Whether an Auditor whose access has ended may still make this API request. */
export function auditorMayRequestAfterEnd(pathname: string, method: string): boolean {
	return matches(ALWAYS, pathname, method);
}

/**
 * Whether an Auditor's access has ended: past its expiry, or never given one,
 * or no longer tied to an environment (deleted, or never set).
 */
export function auditorAccessEnded(
	membership: { accessExpiresAt: Date | null | undefined; scopeDatabaseConfigId: string | null | undefined },
	now = new Date()
): boolean {
	if (!membership.scopeDatabaseConfigId) return true;
	const expiry = membership.accessExpiresAt;
	if (!(expiry instanceof Date) || Number.isNaN(expiry.getTime())) return true;
	return expiry.getTime() <= now.getTime();
}

export type AuditorStatus = "active" | "expired" | "pending";

// ---------------------------------------------------------------- inviting

export type AuditorInvite = { email: string; databaseConfigId: string; expiresAt: Date };

const EMAIL = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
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

/** The last day an expiry may be set to: AUDITOR_MAX_DAYS from today (UTC). */
export function latestAuditorExpiry(now = new Date()): Date {
	const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
	return new Date(today + (AUDITOR_MAX_DAYS + 1) * DAY_MS - 1);
}

/**
 * Reads `{ email, databaseConfigId, expiresOn }`. The expiry is a UTC day
 * (yyyy-mm-dd), required, after now and at most AUDITOR_MAX_DAYS away; access
 * ends at the end of that day. The environment is only shaped here; the
 * caller checks it belongs to the organisation.
 */
export function parseAuditorInvite(body: unknown, now = new Date()): [string | null, AuditorInvite | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const raw = body as Record<string, unknown>;
	const email = typeof raw.email === "string" ? raw.email.trim().toLowerCase() : "";
	if (!email || email.length > 254 || !EMAIL.test(email)) return [m.INVALID_EMAIL_FORMAT, null];
	const databaseConfigId = typeof raw.databaseConfigId === "string" ? raw.databaseConfigId.trim() : "";
	if (!ID.test(databaseConfigId)) return [m.AUDITOR_INVALID_ENVIRONMENT, null];
	const expiresAt = endOfUtcDay(raw.expiresOn);
	if (!expiresAt) return [m.AUDITOR_EXPIRY_REQUIRED(AUDITOR_MAX_DAYS), null];
	if (expiresAt.getTime() <= now.getTime() || expiresAt.getTime() > latestAuditorExpiry(now).getTime()) {
		return [m.AUDITOR_EXPIRY_REQUIRED(AUDITOR_MAX_DAYS), null];
	}
	return [null, { email, databaseConfigId, expiresAt }];
}
