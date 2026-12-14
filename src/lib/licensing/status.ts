import { readFileSync } from "node:fs";
import { licenseRequired } from "@/lib/licensing/required";
import { DEFAULT_GRACE_DAYS, verifyLicense } from "@/lib/licensing/verify";
import { allModulesByDefault, claimsAddOn, evaluateAddOns, licensedModules, splitLicenses, type LicenseToken } from "@/lib/licensing/modules";
import type {
	LicenseBannerStatus,
	LicenseInvalidReason,
	LicensePayload,
	LicenseSource,
	LicenseState,
	LicenseStatus,
	LicenseSummary,
} from "@/lib/licensing/types";

// SHIELD: licensing — what state this deployment's licence is in.
//
// Licensing is inert unless SHIELD360_DEPLOYMENT=self-hosted. Everywhere else
// (our SaaS included) the state is `not_required` and every check passes
// without reading a file or a table.
//
// Self-hosted, the licence in force is the first of:
//   1. SHIELD360_LICENSE        the licence string itself
//   2. SHIELD360_LICENSE_FILE   a path to a file holding it (a mounted Secret)
//   3. the licence uploaded in Settings → Licence (Postgres)
// The first two are managed by the deployment and win when set.
// SHIELD: product modules — each source may also hold add-on licences, which
// stack onto the base licence; see modules.ts for precedence and merging.
//
//   valid → expiring (under 30 days) → grace (graceDays, default 30) → read_only
//
// Read-only refuses admin changes and new enrolments only: collection, ingest,
// enforcement, sign-in and reading data carry on (see enforcement.ts). No
// licence at all gets a 14-day first-install grace, once, measured from the
// first time the platform ran without one and never after it has been licensed.
// Seats over the licensed number only warn.

export const DAY_MS = 24 * 60 * 60 * 1000;
export const EXPIRING_DAYS = 30;
export const INSTALL_GRACE_DAYS = 14;
export const STATUS_CACHE_MS = 60 * 1000;

type Env = Record<string, string | undefined>;

export { licenseRequired };

const NOT_REQUIRED: LicenseStatus = Object.freeze({
	required: false,
	state: "not_required",
	daysLeft: null,
	license: null,
	seats: Object.freeze({ licensed: null, used: null, exceeded: false }),
	source: "none",
	managedByDeployment: false,
	addOns: [],
	modules: allModulesByDefault(),
}) as LicenseStatus;

type Resolved = { source: LicenseSource; token: string | null; unreadable?: boolean; uploadedAt?: Date };

/**
 * SHIELD: product modules — the base licence (the first source that holds
 * one, as before) and every add-on licence, from all three sources. The
 * environment variable and the file may each hold several licences separated
 * by whitespace or commas; add-ons are told apart before verification only to
 * sort them, and are verified on their own (modules.ts).
 */
async function resolveLicenses(env: Env): Promise<{ base: Resolved; addOns: LicenseToken[] }> {
	const addOns: LicenseToken[] = [];
	let base: Resolved | null = null;
	const take = (source: LicenseSource, tokens: string[], uploadedAt?: Date) => {
		for (const token of tokens) {
			if (claimsAddOn(token)) addOns.push({ source, token, ...(uploadedAt ? { uploadedAt } : {}) });
			else if (!base) base = { source, token, ...(uploadedAt ? { uploadedAt } : {}) };
		}
	};

	take("env", splitLicenses(env.SHIELD360_LICENSE));
	const file = env.SHIELD360_LICENSE_FILE?.trim();
	if (file) {
		let text = "";
		try {
			text = readFileSync(file, "utf8").trim();
		} catch {
			text = "";
		}
		if (!text && !base) base = { source: "file", token: null, unreadable: true };
		take("file", splitLicenses(text));
	}
	const store = await import("@/lib/licensing/store");
	if (!base) {
		const stored = await store.readStoredLicense();
		if (stored) take("upload", [stored.token], stored.uploadedAt);
	}
	for (const stored of await store.readStoredAddOns()) take("upload", [stored.token], stored.uploadedAt);
	return { base: base ?? { source: "none", token: null }, addOns };
}

/** SHIELD: new machines may enrol up to the limit plus this percentage of it (rounded up). */
export const COLLECTOR_MARGIN_PERCENT = 10;

/** The licence's collector limit against the active count; enrolment stops once the margin is used too. */
export function collectorUsage(licensed: number, active: number | null) {
	// Whole-number arithmetic: 100 * 1.1 is 110.00000000000001 in floating point.
	const ceiling = licensed + Math.ceil((licensed * COLLECTOR_MARGIN_PERCENT) / 100);
	return {
		licensed,
		active,
		exceeded: active !== null && active > licensed,
		enrolmentBlocked: active !== null && active >= ceiling,
	};
}

const daysUntil = (from: number, to: number) => Math.max(0, Math.ceil((to - from) / DAY_MS));

export function summarise(payload: LicensePayload): LicenseSummary {
	const { v: _v, ...rest } = payload;
	return { ...rest, graceDays: payload.graceDays ?? DEFAULT_GRACE_DAYS };
}

/** The phase a verified licence is in at `now`. */
export function phaseOf(payload: LicensePayload, now: number): { state: LicenseState; daysLeft: number } {
	const expiresAt = Date.parse(payload.expiresAt);
	const graceEnds = expiresAt + (payload.graceDays ?? DEFAULT_GRACE_DAYS) * DAY_MS;
	if (now < expiresAt) {
		const daysLeft = daysUntil(now, expiresAt);
		return { state: expiresAt - now < EXPIRING_DAYS * DAY_MS ? "expiring" : "valid", daysLeft };
	}
	if (now < graceEnds) return { state: "grace", daysLeft: daysUntil(now, graceEnds) };
	return { state: "read_only", daysLeft: 0 };
}

/** Evaluates the licence now, with no cache. Throws only when Postgres cannot be read. */
export async function evaluateLicenseStatus(env: Env = process.env, now: number = Date.now()): Promise<LicenseStatus> {
	if (!licenseRequired(env)) return NOT_REQUIRED;
	const store = await import("@/lib/licensing/store");
	const { base: resolved, addOns: addOnTokens } = await resolveLicenses(env);
	// SHIELD: licensing — this install's deployment id (the configured one, or
	// the one generated on first start), which a bound licence must name.
	const deploymentId = await store.deploymentIdOf(env).catch(() => (env.SHIELD360_DEPLOYMENT_ID || "").trim() || undefined);
	// SHIELD: licensing — the built-in revocations plus the newest signed list (revocation-sources.ts).
	const { loadRevocations } = await import("@/lib/licensing/revocation-sources");
	const revocation = await loadRevocations(env, { now }).catch(() => null);
	const revoked = revocation ? { revoked: revocation.revoked } : {};
	const verification = resolved.token ? verifyLicense(resolved.token, { now, deploymentId, ...revoked }) : null;
	// SHIELD: product modules — add-ons and the modules everything grants together.
	const verifiedBase = verification?.ok ? verification.payload : null;
	const addOns = evaluateAddOns(addOnTokens, { now, deploymentId, base: verifiedBase, ...revoked });
	const moduleFields = { addOns: addOns.statuses, modules: licensedModules(verifiedBase, addOns.counting, now) };
	const used = await store.countSeatsUsed().catch(() => null);
	const managedByDeployment = resolved.source === "env" || resolved.source === "file";
	const base = {
		required: true,
		source: resolved.source,
		managedByDeployment,
		...(deploymentId ? { deploymentId } : {}),
		...(resolved.uploadedAt ? { uploadedAt: resolved.uploadedAt.toISOString() } : {}),
		...(revocation ? { revocations: revocation.status } : {}),
	};

	if (verification?.ok) {
		const { payload } = verification;
		await store.recordLicensed(new Date(now)).catch(() => undefined);
		const { state, daysLeft } = phaseOf(payload, now);
		// SHIELD: the machine collector limit, when the licence sets one.
		const collectors =
			payload.collectors !== undefined
				? collectorUsage(payload.collectors, await store.countActiveCollectors(new Date(now)).catch(() => null))
				: undefined;
		return {
			...base,
			state,
			daysLeft,
			license: summarise(payload),
			seats: { licensed: payload.seats, used, exceeded: used !== null && used > payload.seats },
			...(collectors ? { collectors } : {}),
			...moduleFields,
		};
	}

	// No licence, or one that does not verify: the same as beyond grace, except
	// for the first-install grace on a deployment that has never been licensed.
	const platform = await store.readPlatformState();
	let daysLeft = 0;
	if (!platform.firstLicensedAt) {
		const started = await store.recordStartedWithoutLicense(new Date(now));
		daysLeft = daysUntil(now, started.getTime() + INSTALL_GRACE_DAYS * DAY_MS);
	}
	const reason: LicenseInvalidReason | undefined = resolved.unreadable
		? "unreadable"
		: verification && !verification.ok
			? verification.reason
			: undefined;
	const payload = verification && !verification.ok ? verification.payload : undefined;
	const state: LicenseState = reason ? "invalid" : daysLeft > 0 ? "install_grace" : "read_only";
	return {
		...base,
		state,
		daysLeft,
		...(reason ? { reason } : {}),
		// Only a licence whose signature verified is described (revoked, not yet
		// valid, bound elsewhere); a forged or garbled one is not.
		license: payload ? summarise(payload) : null,
		seats: {
			licensed: payload?.seats ?? null,
			used,
			exceeded: used !== null && payload !== undefined && used > payload.seats,
		},
		...moduleFields,
	};
}

let cached: { at: number; status: LicenseStatus } | null = null;
let inflight: Promise<LicenseStatus> | null = null;

/** Forgets the cached status, e.g. after a licence is uploaded or removed. */
export function clearLicenseStatusCache() {
	cached = null;
	inflight = null;
}

/** The licence status, evaluated at most once a minute per process. */
export async function getLicenseStatus(): Promise<LicenseStatus> {
	if (!licenseRequired()) return NOT_REQUIRED;
	const now = Date.now();
	if (cached && now - cached.at < STATUS_CACHE_MS && now >= cached.at) return cached.status;
	if (!inflight) {
		const pending = evaluateLicenseStatus(process.env, now)
			.then((status) => {
				if (inflight === pending) cached = { at: now, status };
				return status;
			})
			.finally(() => {
				if (inflight === pending) inflight = null;
			});
		inflight = pending;
	}
	return inflight;
}

/** Whether a state still allows admin changes. */
export function stateAllowsChange(status: Pick<LicenseStatus, "state" | "daysLeft">): boolean {
	switch (status.state) {
		case "read_only":
			return false;
		case "invalid":
			// A licence that does not verify counts as none: allowed only while
			// the first-install grace lasts.
			return (status.daysLeft ?? 0) > 0;
		default:
			return true;
	}
}

/** Whether admin changes (configuration, policy, settings, enrolment) are allowed. */
export async function licenseAllowsChange(): Promise<{ allowed: boolean; reason?: LicenseState }> {
	if (!licenseRequired()) return { allowed: true };
	const status = await getLicenseStatus();
	return stateAllowsChange(status) ? { allowed: true } : { allowed: false, reason: status.state };
}

/**
 * Whether the licence includes a feature key. Always true where no licence is
 * required and during the first-install grace. Read-only does not remove
 * features; it is enforced separately.
 */
export async function hasLicensedFeature(key: string): Promise<boolean> {
	if (!licenseRequired()) return true;
	const status = await getLicenseStatus();
	if (status.state === "install_grace") return true;
	if (status.state === "invalid" || !status.license) return false;
	return status.license.features.includes(key) || status.license.features.includes("*");
}

/** What every signed-in person may see, for the banner. Null when it cannot be worked out. */
export async function getLicenseBannerStatus(): Promise<LicenseBannerStatus | null> {
	try {
		const status = await getLicenseStatus();
		return {
			required: status.required,
			state: status.state,
			daysLeft: status.daysLeft,
			seatsExceeded: status.seats.exceeded,
			...(status.license?.trial ? { trial: { expiresAt: status.license.expiresAt } } : {}),
		};
	} catch {
		return null;
	}
}
