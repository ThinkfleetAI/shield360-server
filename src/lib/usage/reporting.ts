import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { UsageReportSender } from "@prisma/client";
import prisma from "@/lib/prisma";
import { licenseRequired } from "@/lib/licensing/required";
import type { LicenseStatus } from "@/lib/licensing/types";
import { generateInstallKeyPair, keyFingerprint, signUsageToken } from "@/lib/usage/report-signing";
import {
	DEFAULT_USAGE_REPORT_URL,
	STATEMENT_FORMAT,
	STATEMENT_MONTHS,
	backoffHours,
	usageReportingSwitchedOff,
	type ReportedMonth,
	type StatementMonth,
	type UsageReportPayload,
	type UsageReportingState,
	type UsageReportingStatus,
	type UsageStatementFile,
	type UsageStatementPayload,
} from "@/lib/usage/reporting-shared";
import { monthOf, shiftMonth } from "@/lib/usage/shared";
import { DEPLOYMENT_SCOPE, snapshotId } from "@/lib/usage/store";

// SHIELD: usage reporting — a self-hosted install's daily usage report.
//
// Once a day a licensed install POSTs one signed report to the customer
// portal (SHIELD360_USAGE_REPORT_URL, default
// https://portal.shield360.ai/api/portal/usage): the licence id, the
// deployment id, the month, monitored people, production applications, AI
// calls, the product version and when the month was counted. Nothing else —
// no names, emails, organisations or application names (reporting-shared.ts
// lists the fields, and the portal refuses any other).
//
// The report is signed with an Ed25519 key this install generates on first
// use and keeps in Postgres (usage_report_sender; the private half encrypted
// with the install's secret). The public key rides along until the portal
// confirms it has pinned it for this deployment — trust on first use: the
// first key the portal sees for a registered deployment is the one it
// accepts from then on, and only a Shield360 administrator can reset it.
//
// SHIELD360_USAGE_REPORTING=off turns it off. Failures are silent: a short
// code is kept for Settings → Licence, and the next try waits 1, 2, 4 … up
// to 24 hours. Nothing here ever affects the product: it runs from its own
// scheduled job, after the usage count, and never throws.
//
// For networks that cannot connect out, an admin downloads the same counts as
// a signed statement (buildUsageStatement) and uploads it to the portal.

type Env = Record<string, string | undefined>;
type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

const SINGLETON = "singleton";
const HOUR_MS = 60 * 60 * 1000;
/** A report is due once this long after the last one (an hourly tick sends about once a day). */
export const REPORT_INTERVAL_MS = 23 * HOUR_MS;
const REQUEST_TIMEOUT_MS = 10_000;
const VERSION = /^[A-Za-z0-9_.+-]{1,64}$/;

let cachedVersion: string | null = null;

/** The running release's version, as package.json names it. */
export function productVersion(env: Env = process.env): string {
	const fromEnv = (env.npm_package_version || "").trim();
	if (VERSION.test(fromEnv)) return fromEnv;
	if (cachedVersion) return cachedVersion;
	let version = "unknown";
	try {
		const parsed = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"))?.version;
		if (typeof parsed === "string" && VERSION.test(parsed)) version = parsed;
	} catch {
		version = "unknown";
	}
	cachedVersion = version;
	return version;
}

/** Where reports go: https only (http only to localhost, for testing). Null when the setting is not such a URL. */
export function reportDestination(env: Env = process.env): URL | null {
	const raw = (env.SHIELD360_USAGE_REPORT_URL || "").trim() || DEFAULT_USAGE_REPORT_URL;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (url.username || url.password) return null;
	const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
	if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
	return url;
}

/** The base licence id when a licence whose signature verified is in force (expired ones included). */
export function reportableLicenseId(status: Pick<LicenseStatus, "required" | "state" | "license">): string | null {
	if (!status.required || status.state === "invalid" || status.state === "not_required") return null;
	return status.license?.licenseId ?? null;
}

async function loadLicenseStatus(): Promise<LicenseStatus | null> {
	try {
		const { getLicenseStatus } = await import("@/lib/licensing/status");
		return await getLicenseStatus();
	} catch {
		return null;
	}
}

async function deploymentId(env: Env): Promise<string | null> {
	try {
		const { deploymentIdOf } = await import("@/lib/licensing/store");
		return await deploymentIdOf(env);
	} catch {
		return null;
	}
}

// ------------------------------------------------------------- the key

const readSender = () => prisma.usageReportSender.findUnique({ where: { id: SINGLETON } });

/**
 * This install's key pair, generated and stored on first use. Two pods
 * racing agree: only the first create lands, and both read back what was
 * stored.
 */
export async function ensureInstallKey(): Promise<{ row: UsageReportSender; privateKey: string }> {
	let row = await readSender();
	if (!row) {
		const { encryptValue } = await import("@/utils/crypto");
		const pair = generateInstallKeyPair();
		await prisma.usageReportSender
			.create({ data: { id: SINGLETON, publicKey: pair.publicKey, privateKey: encryptValue(pair.privateKey) } })
			.catch(() => undefined); // another pod first
		row = await readSender();
		if (!row) throw new Error("key_unavailable");
	}
	const { decryptValue, isEncrypted } = await import("@/utils/crypto");
	const privateKey = decryptValue(row.privateKey, { logErrors: false });
	// Still encrypted: the install's secret changed, and this key cannot be used.
	if (!privateKey || isEncrypted(privateKey)) throw new Error("key_unavailable");
	return { row, privateKey };
}

// ------------------------------------------------------------- the report

/** One month of the install-wide snapshot, or null when it has not been counted. */
async function installMonth(month: string): Promise<(ReportedMonth & { final: boolean }) | null> {
	const row = await prisma.usageSnapshot.findUnique({ where: { id: snapshotId(DEPLOYMENT_SCOPE, month) } });
	if (!row) return null;
	return {
		month: row.month,
		monitoredPeople: row.monitoredPeople,
		productionApps: row.productionApps,
		appCalls: Number(row.appCalls),
		computedAt: row.computedAt.toISOString(),
		final: row.final,
	};
}

/** The report's payload: exactly the fields in REPORT_FIELDS. */
export function reportPayload(input: {
	licenseId: string;
	deploymentId: string;
	month: ReportedMonth;
	productVersion: string;
	publicKey?: string;
}): UsageReportPayload {
	return {
		v: 1,
		kind: "report",
		licenseId: input.licenseId,
		deploymentId: input.deploymentId,
		month: input.month.month,
		monitoredPeople: input.month.monitoredPeople,
		productionApps: input.month.productionApps,
		appCalls: input.month.appCalls,
		productVersion: input.productVersion,
		computedAt: input.month.computedAt,
		...(input.publicKey ? { publicKey: input.publicKey } : {}),
	};
}

export type UsageReportingSummary = {
	state: UsageReportingState;
	sent: string[];
	skipped?: "disabled" | "not_required" | "not_licensed" | "invalid_url" | "backoff" | "not_due" | "no_usage";
	error?: string;
};

export type UsageReportingDeps = {
	now?: Date;
	env?: Env;
	fetchImpl?: FetchLike;
	licenseStatus?: Pick<LicenseStatus, "required" | "state" | "license">;
};

/** The state Settings → Licence shows, before looking at the stored row. */
export function reportingState(env: Env, licenseId: string | null): UsageReportingState {
	if (!licenseRequired(env)) return "not_required";
	if (usageReportingSwitchedOff(env)) return "off";
	if (!licenseId) return "not_licensed";
	return "on";
}

type Attempt = { ok: true; keyPinned: boolean } | { ok: false; error: string; keyRequired?: boolean };

async function post(url: URL, token: string, fetchImpl: FetchLike): Promise<Attempt> {
	let response: Response;
	try {
		response = await fetchImpl(url.toString(), {
			method: "POST",
			redirect: "manual",
			headers: { "content-type": "application/json", "user-agent": "Shield360-usage-report/1" },
			body: JSON.stringify({ report: token }),
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
	} catch (err) {
		const name = err instanceof Error ? err.name : "";
		return { ok: false, error: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network" };
	}
	const body = (await response.json().catch(() => null)) as { data?: { keyPinned?: unknown }; code?: unknown } | null;
	// A redirect is a failure too: the report never follows one.
	if (response.status < 200 || response.status >= 300) {
		return { ok: false, error: `http_${response.status}`, keyRequired: body?.code === "key_required" };
	}
	return { ok: true, keyPinned: body?.data?.keyPinned === true };
}

/**
 * Sends what is due. Never throws: every failure is a short code on the
 * stored row and in the summary.
 */
export async function runUsageReporting(deps: UsageReportingDeps = {}): Promise<UsageReportingSummary> {
	const env = deps.env ?? process.env;
	const now = deps.now ?? new Date();
	const fetchImpl: FetchLike = deps.fetchImpl ?? ((input, init) => fetch(input, init));
	try {
		if (!licenseRequired(env)) return { state: "not_required", sent: [], skipped: "not_required" };
		if (usageReportingSwitchedOff(env)) return { state: "off", sent: [], skipped: "disabled" };
		const status = deps.licenseStatus ?? (await loadLicenseStatus());
		const licenseId = status ? reportableLicenseId(status) : null;
		if (!licenseId) return { state: "not_licensed", sent: [], skipped: "not_licensed" };
		const url = reportDestination(env);
		if (!url) return { state: "on", sent: [], skipped: "invalid_url" };

		const stored = await readSender();
		if (stored?.nextAttemptAt && stored.nextAttemptAt.getTime() > now.getTime()) return { state: "on", sent: [], skipped: "backoff" };

		const month = monthOf(now);
		const previous = shiftMonth(month, 1);
		const targets: { month: ReportedMonth; final: boolean }[] = [];
		// The month before, once more when it is final, so the portal has its last day too.
		if (stored?.lastFinalMonth !== previous) {
			const last = await installMonth(previous);
			if (last?.final) targets.push({ month: last, final: true });
		}
		const due = !stored?.lastSentAt || stored.lastSentMonth !== month || now.getTime() - stored.lastSentAt.getTime() >= REPORT_INTERVAL_MS;
		if (due) {
			const current = await installMonth(month);
			if (current) targets.push({ month: current, final: false });
		}
		if (!targets.length) return { state: "on", sent: [], skipped: due ? "no_usage" : "not_due" };

		const install = await deploymentId(env);
		if (!install) return await recordFailure(now, stored, "no_deployment_id");
		let key: Awaited<ReturnType<typeof ensureInstallKey>>;
		try {
			key = await ensureInstallKey();
		} catch {
			return await recordFailure(now, stored, "key_unavailable");
		}

		const version = productVersion(env);
		let keyPinnedAt = key.row.keyPinnedAt;
		const sent: string[] = [];
		const data: Record<string, unknown> = {};
		for (const target of targets) {
			const payload = reportPayload({
				licenseId,
				deploymentId: install,
				month: target.month,
				productVersion: version,
				...(keyPinnedAt ? {} : { publicKey: key.row.publicKey }),
			});
			const attempt = await post(url, signUsageToken(payload, key.privateKey), fetchImpl);
			if (!attempt.ok) {
				// The portal has no key for this deployment (it was reset): send it again next time.
				if (attempt.keyRequired) await prisma.usageReportSender.update({ where: { id: SINGLETON }, data: { keyPinnedAt: null } }).catch(() => undefined);
				if (sent.length) await prisma.usageReportSender.update({ where: { id: SINGLETON }, data }).catch(() => undefined);
				return await recordFailure(now, key.row, attempt.error, sent);
			}
			if (attempt.keyPinned && !keyPinnedAt) {
				keyPinnedAt = now;
				data.keyPinnedAt = now;
			}
			sent.push(target.month.month);
			if (target.final) data.lastFinalMonth = target.month.month;
			else {
				data.lastSentAt = now;
				data.lastSentMonth = target.month.month;
			}
		}
		await prisma.usageReportSender.update({
			where: { id: SINGLETON },
			data: { ...data, lastAttemptAt: now, lastError: null, failures: 0, nextAttemptAt: null },
		});
		return { state: "on", sent };
	} catch {
		return { state: "on", sent: [], error: "failed" };
	}
}

async function recordFailure(now: Date, row: UsageReportSender | null, error: string, sent: string[] = []): Promise<UsageReportingSummary> {
	const failures = (row?.failures ?? 0) + 1;
	const nextAttemptAt = new Date(now.getTime() + backoffHours(failures) * HOUR_MS);
	if (row) {
		await prisma.usageReportSender
			.update({ where: { id: SINGLETON }, data: { lastAttemptAt: now, lastError: error, failures, nextAttemptAt } })
			.catch(() => undefined);
	}
	return { state: "on", sent, error };
}

// ------------------------------------------------------------- the status

/** What Settings → Licence shows. Never creates the key. */
export async function usageReportingStatus(env: Env = process.env): Promise<UsageReportingStatus> {
	const status = licenseRequired(env) ? await loadLicenseStatus() : null;
	const state = reportingState(env, status ? reportableLicenseId(status) : null);
	const row = state === "not_required" ? null : await readSender().catch(() => null);
	const destination = reportDestination(env);
	return {
		state,
		destination: destination ? destination.host : null,
		lastSentAt: row?.lastSentAt?.toISOString() ?? null,
		lastSentMonth: row?.lastSentMonth ?? null,
		lastAttemptAt: row?.lastAttemptAt?.toISOString() ?? null,
		lastError: row?.lastError ?? null,
		nextAttemptAt: row?.nextAttemptAt?.toISOString() ?? null,
		keyFingerprint: row ? keyFingerprint(row.publicKey) : null,
		keyPinned: !!row?.keyPinnedAt,
	};
}

// ------------------------------------------------------------- the statement

export type StatementOutcome = { ok: true; file: UsageStatementFile; fileName: string } | { ok: false; reason: "not_required" | "not_licensed" | "no_usage" | "key_unavailable" };

/**
 * The offline statement: the install-wide counts of this month and the two
 * before, signed with this install's key. The portal verifies it exactly as
 * it verifies a daily report.
 */
export async function buildUsageStatement(deps: { now?: Date; env?: Env; licenseStatus?: Pick<LicenseStatus, "required" | "state" | "license"> } = {}): Promise<StatementOutcome> {
	const env = deps.env ?? process.env;
	const now = deps.now ?? new Date();
	if (!licenseRequired(env)) return { ok: false, reason: "not_required" };
	const status = deps.licenseStatus ?? (await loadLicenseStatus());
	const licenseId = status ? reportableLicenseId(status) : null;
	if (!licenseId) return { ok: false, reason: "not_licensed" };
	const current = monthOf(now);
	const wanted = Array.from({ length: STATEMENT_MONTHS }, (_, i) => shiftMonth(current, i));
	const months: StatementMonth[] = [];
	for (const month of wanted) {
		const row = await installMonth(month);
		if (row) months.push(row);
	}
	if (!months.length) return { ok: false, reason: "no_usage" };
	const install = await deploymentId(env);
	if (!install) return { ok: false, reason: "key_unavailable" };
	let key: Awaited<ReturnType<typeof ensureInstallKey>>;
	try {
		key = await ensureInstallKey();
	} catch {
		return { ok: false, reason: "key_unavailable" };
	}
	const contents: UsageStatementPayload = {
		v: 1,
		kind: "statement",
		licenseId,
		deploymentId: install,
		productVersion: productVersion(env),
		publicKey: key.row.publicKey,
		generatedAt: now.toISOString(),
		months,
	};
	return {
		ok: true,
		file: { format: STATEMENT_FORMAT, version: 1, statement: signUsageToken(contents, key.privateKey), contents },
		fileName: `shield360-usage-${install}-${current}.json`,
	};
}
