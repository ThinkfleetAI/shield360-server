// SHIELD: licensing — shapes shared by the server and the licence page.
// Types only: safe to import from client components.

import type { ModuleId } from "@/lib/modules/catalog";
import type { CompanyWideTerms } from "@/lib/usage/shared";

/**
 * SHIELD: product modules — one module a licence grants, optionally with its
 * own seats and its own end date (the licence's grace is added to it).
 */
export type LicenseModuleEntry = { id: ModuleId; seats?: number; expiresAt?: string };

/**
 * `v: 1` is a base licence: the deployment's licence, which decides seats,
 * expiry and read-only. Without `modules` it grants every module (every licence
 * issued before modules existed). `v: 2` is an add-on licence (`kind:
 * "addon"`): it only adds modules to a base licence, and a release that
 * predates add-ons refuses it rather than mistaking it for a base licence.
 */
export type LicensePayload = {
	v: 1 | 2;
	kind?: "base" | "addon";
	kid: string;
	licenseId: string;
	customer: { name: string; id?: string };
	/** Seats on a base licence; 0 on an add-on that names none. */
	seats: number;
	features: string[];
	/** SHIELD: product modules. Absent on a base licence: every module. */
	modules?: LicenseModuleEntry[];
	/** ISO dates. */
	issuedAt: string;
	notBefore: string;
	expiresAt: string;
	/** Days after expiry before admin changes are refused. Defaults to 30. */
	graceDays?: number;
	/** When set, the licence only verifies where SHIELD360_DEPLOYMENT_ID matches. */
	deploymentId?: string;
	/**
	 * SHIELD: the most machine collectors active in the last 30 days. Past it
	 * (plus a 10% margin) new machines cannot enrol; enrolled ones keep
	 * reporting. Absent: no limit (every licence issued before limits).
	 */
	collectors?: number;
	/**
	 * SHIELD: usage metering — the monitored people (people whose AI use a
	 * collector, browser extension or AI gateway reports; not dashboard users)
	 * and the production AI applications the licence covers. Past 90% and
	 * 100% admins are warned; nothing is refused. Absent: no limit (every
	 * licence issued before usage terms). Base licences only.
	 */
	users?: number;
	apps?: number;
	/** SHIELD: usage metering — a company-wide licence: the headcount, or the band, it covers. */
	companyWide?: CompanyWideTerms;
	/**
	 * SHIELD: a trial licence (lib/licensing/trial.ts). Only `true` is ever
	 * written; releases that predate trials ignore it.
	 */
	trial?: true;
};

export type LicenseInvalidReason =
	| "malformed"
	| "unsupported_version"
	| "unknown_key"
	| "bad_signature"
	| "not_yet_valid"
	| "revoked"
	| "deployment_mismatch"
	| "unreadable"
	// SHIELD: product modules — an add-on whose customer is not the base licence's.
	| "customer_mismatch"
	// An add-on licence given where a base licence is needed, or the reverse.
	| "wrong_kind";

export type LicenseVerification =
	| { ok: true; payload: LicensePayload }
	| { ok: false; reason: LicenseInvalidReason; payload?: LicensePayload };

export type LicenseState =
	| "not_required"
	| "valid"
	| "expiring"
	| "grace"
	| "install_grace"
	| "read_only"
	| "invalid";

/** Where the licence in force came from. env and file are managed by the deployment. */
export type LicenseSource = "env" | "file" | "upload" | "none";

/** A licence's contents, without its signature. */
export type LicenseSummary = Omit<LicensePayload, "v"> & { graceDays: number };

export type LicenseStatus = {
	required: boolean;
	state: LicenseState;
	/**
	 * Days left in the current phase: to expiry (valid, expiring), to the end
	 * of the grace period (grace), or to the end of the first-install grace
	 * (install_grace, and invalid while that grace lasts). Null otherwise.
	 */
	daysLeft: number | null;
	/** Why the licence in force was refused, when state is invalid. */
	reason?: LicenseInvalidReason;
	license: LicenseSummary | null;
	seats: { licensed: number | null; used: number | null; exceeded: boolean };
	/** SHIELD: machine collectors active in the last 30 days against the licence's limit. */
	collectors?: { licensed: number | null; active: number | null; exceeded: boolean; enrolmentBlocked: boolean };
	source: LicenseSource;
	/** True when the licence comes from the environment or a file: the UI cannot change it. */
	managedByDeployment: boolean;
	/**
	 * SHIELD: licensing — this install's deployment id, which the customer
	 * gives Shield360 to have a licence issued for this install only.
	 */
	deploymentId?: string;
	uploadedAt?: string;
	/** SHIELD: product modules — add-on licences, wherever they came from. */
	addOns?: LicenseAddOnStatus[];
	/** SHIELD: product modules — what the licences grant together. */
	modules?: LicensedModules;
	/** SHIELD: licensing — the signed revocation list in force and any list that was ignored. */
	revocations?: LicenseRevocationStatus;
};

/** Where a signed revocation list came from. */
export type RevocationListSource = "image" | "upload" | "online";

export type RevocationProblemReason =
	| "malformed"
	| "unsupported_version"
	| "unknown_key"
	| "bad_signature"
	| "unreadable"
	| "fetch_failed"
	| "invalid_url";

/** SHIELD: licensing — the revocations this install applies. Licence ids are never listed. */
export type LicenseRevocationStatus = {
	/** Ids in REVOKED_LICENSE_IDS, built into this release. */
	builtIn: number;
	/** The newest valid signed list, or null when there is none. */
	list: { source: RevocationListSource; sequence: number; issuedAt: string; kid: string; count: number; updatedAt?: string } | null;
	/** Lists that were ignored, and why. */
	problems: { source: RevocationListSource; reason: RevocationProblemReason }[];
	online: { enabled: boolean; lastCheckedAt: string | null };
};

/** One add-on licence and whether it counts. */
export type LicenseAddOnStatus = {
	licenseId: string | null;
	source: LicenseSource;
	/** valid, expiring and grace count; expired and invalid do not. */
	state: "valid" | "expiring" | "grace" | "expired" | "invalid";
	reason?: LicenseInvalidReason;
	daysLeft: number | null;
	license: LicenseSummary | null;
	uploadedAt?: string;
};

/** The modules the licences grant together, and where each comes from. */
export type LicensedModules = {
	granted: ModuleId[];
	entries: { id: ModuleId; licenseIds: string[]; seats: number | null; expiresAt: string | null }[];
	/** True when the base licence names no modules, or none is in force: every module. */
	allByDefault: boolean;
};

/** What every signed-in person is told, for the banner. */
export type LicenseBannerStatus = Pick<LicenseStatus, "required" | "state" | "daysLeft"> & {
	seatsExceeded?: boolean;
	/** SHIELD: the licence in force is a trial, and when it ends. */
	trial?: { expiresAt: string };
};

export const LICENSE_BANNER_STATES: ReadonlyArray<LicenseState> = [
	"expiring",
	"grace",
	"install_grace",
	"read_only",
	"invalid",
];
