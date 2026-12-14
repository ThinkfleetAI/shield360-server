import getMessage from "@/constants/messages";
import { licenseRequired as licenseRequiredNow } from "@/lib/licensing/required";
import { demoEnabled } from "@/lib/demo/config";

// SHIELD: licensing — where read-only admin is enforced.
//
// Choke points, all inert unless SHIELD360_DEPLOYMENT=self-hosted:
//   - withAudit (lib/audit/route.ts) asks refuseWhenLicenseReadOnly before
//     every change route runs;
//   - the permission wrappers (withPermission, withEntitledPermission,
//     withCurrentOrganisationPermission, withRouteAccess) and the neutral
//     connector, memory and scanner access wrappers ask
//     refuseChangeForAccess, for requests whose access key is not a read —
//     so a POST that only queries (metrics, reports) is never refused;
//   - POST /api/collector/enroll asks refuseEnrolmentWhenLicenseReadOnly
//     before a machine or browser is enrolled.
//
// A request that passes through several of these is evaluated once: the
// decision is remembered per Request object.
//
// Everything that keeps evidence flowing is left alone: ingest, collector
// device telemetry and policy fetches, guard config and events, extension
// downloads and updates, sign-in, and reading data. So are the changes a
// person still needs while unlicensed: installing a licence, their own
// account, switching organisation, closing or exporting an organisation,
// erasure requests, legal holds, acknowledging alerts, and revoking
// credentials (an API key, an install key, a machine) — refusing a
// revocation would be a security failure, not a licence term.
//
// Fails open: when the licence cannot be evaluated (Postgres unreachable) the
// change goes ahead. A licensing fault must never take configuration down.

export const LICENSE_READ_ONLY_CODE = "license_read_only";

const EXEMPT_PREFIXES = [
	"/api/license",
	"/api/auth",
	"/api/user",
	"/api/me",
	"/api/organisation/current",
	"/api/organisation/closure",
	"/api/organisation/export",
	"/api/visibility/person-data",
	"/api/compliance/legal-holds",
	"/api/alerting/events",
	"/api/ingest/otlp",
	"/api/collector/device",
	"/api/collector/enroll",
	"/api/guard",
	"/api/extension",
];

/** Revoking a credential stays possible: only DELETE, only these. */
const REVOCATION_PATTERNS = [
	/^\/api\/api-key\/[^/]+$/,
	/^\/api\/collector\/install-keys\/[^/]+$/,
	/^\/api\/collector\/devices\/[^/]+$/,
	// SHIELD: hosted AI proxy keys.
	/^\/api\/collector\/proxy-keys\/[^/]+$/,
];

const matchesPrefix = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

/** Whether a change to this path is allowed whatever the licence says. */
export function exemptFromLicense(pathname: string, method: string): boolean {
	if (EXEMPT_PREFIXES.some((prefix) => matchesPrefix(pathname, prefix))) return true;
	return method.toUpperCase() === "DELETE" && REVOCATION_PATTERNS.some((pattern) => pattern.test(pathname));
}

async function refusedByLicense(): Promise<boolean> {
	const { licenseRequired, licenseAllowsChange } = await import("@/lib/licensing/status");
	if (!licenseRequired()) return false;
	try {
		return !(await licenseAllowsChange()).allowed;
	} catch {
		return false;
	}
}

/**
 * The last segment of an access key that only reads: `metrics.read`,
 * `compliance.dataprotection.view`, `pricing.export`, `compliance.reveal`
 * (seeing a masked value), and the connector/memory/scanner `read` and
 * `test` (a connection check) actions.
 * Everything else (manage, create, update, delete, configure, run, …) changes.
 */
const READ_ACTIONS = new Set(["read", "view", "list", "export", "reveal", "test"]);

/** Whether an access key (`vault.read`, `vault:read`, or a bare action like `read`) only reads. */
export function isReadAccessKey(key: string): boolean {
	const last = key.trim().replace(/:/g, ".").split(".").pop() || "";
	return READ_ACTIONS.has(last);
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// One decision per request, however many wrappers ask.
const decisions = new WeakMap<object, Promise<boolean>>();

async function decide(request: Request): Promise<boolean> {
	let pathname = "";
	try {
		pathname = new URL(request.url).pathname;
	} catch {
		return false;
	}
	const method = typeof request?.method === "string" ? request.method.toUpperCase() : "POST";
	if (READ_METHODS.has(method)) return false;
	if (exemptFromLicense(pathname, method)) return false;
	return refusedByLicense();
}

function refusedFor(request: Request): Promise<boolean> {
	if (!request || typeof request !== "object") return decide(request);
	let pending = decisions.get(request);
	if (!pending) {
		pending = decide(request);
		decisions.set(request, pending);
	}
	return pending;
}

const readOnlyResponse = () =>
	Response.json({ err: getMessage().LICENSE_READ_ONLY_REFUSED, code: LICENSE_READ_ONLY_CODE }, { status: 403 });

/** A 403 when an unlicensed self-hosted deployment is asked to change something, else null. */
export async function refuseWhenLicenseReadOnly(request: Request): Promise<Response | null> {
	// SHIELD: demo — the public demo organisation is read-only too, and every
	// choke point above already asks this function. Inert unless the demo is
	// configured (lib/demo/config.ts).
	const { refuseDemoChange } = await import("@/lib/demo/read-only");
	const demo = await refuseDemoChange(request);
	if (demo) return demo;
	return (await refusedFor(request)) ? readOnlyResponse() : null;
}

/**
 * The same refusal for a route guarded by an access key: never for a key that
 * only reads, so POST queries keep working while read-only.
 */
export async function refuseChangeForAccess(request: Request, accessKey: string): Promise<Response | null> {
	if (isReadAccessKey(accessKey)) return null;
	return refuseWhenLicenseReadOnly(request);
}

type RouteHandler = (request: any, context: any) => Promise<Response> | Response;

/**
 * For the neutral access wrappers that are identity functions in CE: returns
 * the handler itself where no licence is required (decided when the route
 * module loads, from the deployment's environment) or when the action only
 * reads; otherwise a wrapper that refuses changes while read-only.
 */
export function guardLicensedChange<THandler>(accessKey: string, handler: THandler): THandler {
	// SHIELD: demo — also wrapped when the deployment offers the read-only demo.
	if ((!licenseRequiredNow() && !demoEnabled()) || isReadAccessKey(accessKey) || typeof handler !== "function") return handler;
	const inner = handler as unknown as RouteHandler;
	const wrapped = async (request: Request, context: any) => {
		const refused = await refuseChangeForAccess(request, accessKey);
		if (refused) return refused;
		return inner(request, context);
	};
	return wrapped as unknown as THandler;
}

/** A 403 when an unlicensed self-hosted deployment is asked to enrol a new machine or browser, else null. */
export async function refuseEnrolmentWhenLicenseReadOnly(): Promise<Response | null> {
	if (!(await refusedByLicense())) return null;
	return Response.json({ err: getMessage().LICENSE_ENROLL_READ_ONLY, code: LICENSE_READ_ONLY_CODE }, { status: 403 });
}

/**
 * SHIELD: licensing — the machine collector limit. A new machine is refused
 * once the machines active in the last 30 days reach the licence's limit plus
 * its margin; browser extensions and AI proxies never count, and enrolled
 * machines keep reporting. The limit comes from the (cached) status, the
 * count is read fresh, so a burst of enrolments cannot all slip past it.
 * Inert outside a self-hosted deployment and on a licence without a limit.
 */
export async function refuseEnrolmentOverCollectorLimit(kind: string): Promise<Response | null> {
	if (kind !== "machine" || !licenseRequiredNow()) return null;
	const { getLicenseStatus, collectorUsage } = await import("@/lib/licensing/status");
	const status = await getLicenseStatus().catch(() => null);
	const limit = status?.license?.collectors;
	if (!status || !limit || !["valid", "expiring", "grace"].includes(status.state)) return null;
	const { countActiveCollectors } = await import("@/lib/licensing/store");
	const active = await countActiveCollectors().catch(() => null);
	if (!collectorUsage(limit, active).enrolmentBlocked) return null;
	const m = getMessage();
	return Response.json(
		{ err: m.LICENSE_COLLECTOR_LIMIT_REACHED(limit), code: "license_collector_limit", limit: "collectors", allowed: limit },
		{ status: 402 }
	);
}

/**
 * The licence check alone, for a change route that cannot go through withAudit
 * or a permission wrapper (organisation creation: it must work with no
 * organisation yet, and from one that is closing).
 */
export function withLicensedChange<THandler>(handler: THandler): THandler {
	const inner = handler as unknown as RouteHandler;
	const wrapped = async (request: Request, context: any) => {
		const refused = await refuseWhenLicenseReadOnly(request);
		if (refused) return refused;
		return inner(request, context);
	};
	return wrapped as unknown as THandler;
}
