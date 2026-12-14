import type { IssuedLicense, PortalDeployment, PortalUsageKey, PortalUsageReport } from "@prisma/client";
import prisma from "@/lib/prisma";
import { decodeUsageToken, keyFingerprint, sameKey, verifyUsageSignature, type DecodedUsageToken } from "@/lib/usage/report-signing";
import {
	STATEMENT_FORMAT,
	isMonth,
	isStale,
	parseReportPayload,
	parseStatementPayload,
	previousQuarter,
	quarterMonths,
	quarterOf,
	quarterTrueUp,
	type CustomerUsageView,
	type DeploymentUsageView,
	type LicensedTerms,
	type PortalUsageMonthView,
	type ReportedMonth,
} from "@/lib/usage/reporting-shared";
import { monthOf, shiftMonth } from "@/lib/usage/shared";

// SHIELD: usage reporting, portal side — receiving what self-hosted installs
// report about their usage, and showing it.
//
// A daily report (POST /api/portal/usage, no session) and an offline
// statement (uploaded by the customer in the portal) are verified the same
// way:
//
//   1. The token is decoded only to read which deployment it names.
//   2. The deployment must be registered in the portal and not archived; with
//      the same id registered by two customers, the one that issued the
//      report's licence id. Anything else is refused as unknown.
//   3. The key: the one pinned for that deployment. None pinned yet: the key
//      the token offers, whose signature must verify, under a licence id that
//      Shield360 did not issue to another customer — that key is then pinned
//      (trust on first use). A different key offered later is refused;
//      only a Shield360 administrator can reset the pin (a reinstall that
//      lost its database). Keys are compared without a timing signal.
//   4. One row per deployment and month: a newer count replaces an older one,
//      the same or an older one changes nothing.
//
// Counts, months, the licence id and the version only: the parsers refuse a
// payload carrying anything else.

export type UsageSource = "report" | "statement";

export type ReceiveRefusal =
	| "malformed"
	| "unknown_deployment"
	| "key_required"
	| "key_mismatch"
	| "bad_signature"
	| "future_month";

export type ReceiveOutcome =
	| {
			ok: true;
			customerId: string;
			deploymentRowId: string;
			deploymentId: string;
			/** True when this token's key was pinned just now. */
			pinned: boolean;
			months: { month: string; result: "created" | "updated" | "unchanged" }[];
	  }
	| { ok: false; reason: ReceiveRefusal; customerId?: string; deploymentRowId?: string };

const DAY_MS = 24 * 60 * 60 * 1000;
const isUniqueError = (error: unknown) => !!error && typeof error === "object" && (error as { code?: unknown }).code === "P2002";

/** The registered, active install a token names. Null when there is none, or no single one. */
async function resolveDeployment(deploymentId: string, licenseId: string, customerId?: string): Promise<PortalDeployment | null> {
	const candidates = await prisma.portalDeployment.findMany({
		where: { deploymentId, archivedAt: null, ...(customerId ? { customerId } : {}) },
		take: 10,
	});
	if (candidates.length === 1) return candidates[0];
	if (!candidates.length) return null;
	// The same id registered by two customers: the one that issued this licence.
	const issued = await prisma.issuedLicense.findFirst({ where: { licenseId, portalCustomerId: { in: candidates.map((c) => c.customerId) } } });
	const owners = candidates.filter((c) => issued && c.customerId === issued.portalCustomerId);
	return owners.length === 1 ? owners[0] : null;
}

type KeyCheck = { ok: true; pinned: boolean } | { ok: false; reason: "key_required" | "key_mismatch" | "bad_signature" };

async function checkKey(deployment: PortalDeployment, decoded: DecodedUsageToken, offered: string | undefined, via: UsageSource, licenseId: string): Promise<KeyCheck> {
	const pinned = await prisma.portalUsageKey.findUnique({ where: { portalDeploymentId: deployment.id } });
	if (pinned) {
		if (offered !== undefined && !sameKey(offered, pinned.publicKey)) return { ok: false, reason: "key_mismatch" };
		return verifyUsageSignature(decoded, pinned.publicKey) ? { ok: true, pinned: false } : { ok: false, reason: "bad_signature" };
	}
	if (offered === undefined) return { ok: false, reason: "key_required" };
	if (!verifyUsageSignature(decoded, offered)) return { ok: false, reason: "bad_signature" };
	// Before trusting a first key: a licence Shield360 issued to another customer is not this install's.
	const issued = await prisma.issuedLicense.findFirst({ where: { licenseId } });
	if (issued?.portalCustomerId && issued.portalCustomerId !== deployment.customerId) return { ok: false, reason: "key_mismatch" };
	try {
		await prisma.portalUsageKey.create({
			data: { portalDeploymentId: deployment.id, publicKey: offered, fingerprint: keyFingerprint(offered), pinnedVia: via },
		});
		return { ok: true, pinned: true };
	} catch (error) {
		if (!isUniqueError(error)) throw error;
		// Another request pinned a key first: this one must be that key.
		const winner = await prisma.portalUsageKey.findUnique({ where: { portalDeploymentId: deployment.id } });
		return winner && sameKey(offered, winner.publicKey) ? { ok: true, pinned: false } : { ok: false, reason: "key_mismatch" };
	}
}

/** Whether a month or count time is in the future (a day of clock skew allowed). */
function inFuture(month: ReportedMonth, now: Date): boolean {
	const tomorrow = new Date(now.getTime() + DAY_MS);
	return month.month > monthOf(tomorrow) || Date.parse(month.computedAt) > tomorrow.getTime();
}

/** Stores one month; a newer count replaces an older one, anything else changes nothing. */
async function storeMonth(input: {
	deployment: PortalDeployment;
	licenseId: string;
	productVersion: string;
	month: ReportedMonth;
	source: UsageSource;
	now: Date;
}): Promise<"created" | "updated" | "unchanged"> {
	const where = { portalDeploymentId: input.deployment.id, month: input.month.month };
	const data = {
		licenseId: input.licenseId,
		monitoredPeople: input.month.monitoredPeople,
		productionApps: input.month.productionApps,
		appCalls: BigInt(input.month.appCalls),
		productVersion: input.productVersion,
		computedAt: new Date(input.month.computedAt),
		source: input.source,
		receivedAt: input.now,
	};
	for (let attempt = 0; attempt < 2; attempt++) {
		const existing = await prisma.portalUsageReport.findFirst({ where });
		if (existing) {
			if (data.computedAt.getTime() <= existing.computedAt.getTime()) return "unchanged";
			await prisma.portalUsageReport.update({ where: { id: existing.id }, data });
			return "updated";
		}
		try {
			await prisma.portalUsageReport.create({ data: { ...where, customerId: input.deployment.customerId, ...data } });
			return "created";
		} catch (error) {
			if (!isUniqueError(error)) throw error;
			// Another delivery of the same month landed first: compare against it.
		}
	}
	return "unchanged";
}

/** A daily report from an install. */
export async function receiveUsageReport(token: unknown, now: Date = new Date()): Promise<ReceiveOutcome> {
	const decoded = decodeUsageToken(token);
	const payload = decoded ? parseReportPayload(decoded.raw) : null;
	if (!decoded || !payload) return { ok: false, reason: "malformed" };
	const deployment = await resolveDeployment(payload.deploymentId, payload.licenseId);
	if (!deployment) return { ok: false, reason: "unknown_deployment" };
	const refs = { customerId: deployment.customerId, deploymentRowId: deployment.id };
	const key = await checkKey(deployment, decoded, payload.publicKey, "report", payload.licenseId);
	if (!key.ok) return { ok: false, reason: key.reason, ...refs };
	if (inFuture(payload, now)) return { ok: false, reason: "future_month", ...refs };
	const result = await storeMonth({ deployment, licenseId: payload.licenseId, productVersion: payload.productVersion, month: payload, source: "report", now });
	return { ok: true, ...refs, deploymentId: deployment.deploymentId, pinned: key.pinned, months: [{ month: payload.month, result }] };
}

/**
 * The statement in an uploaded file: the file as downloaded ({ format,
 * statement, contents }) or the bare S360U1 token. Only the signed token is
 * read; `contents` is for people.
 */
export function statementTokenOf(text: unknown): string | null {
	if (typeof text !== "string") return null;
	const trimmed = text.trim();
	if (trimmed.startsWith("{")) {
		try {
			const file = JSON.parse(trimmed) as { format?: unknown; statement?: unknown };
			return file && file.format === STATEMENT_FORMAT && typeof file.statement === "string" ? file.statement : null;
		} catch {
			return null;
		}
	}
	return trimmed || null;
}

/** An offline statement uploaded by a signed-in customer: only for that customer's installs. */
export async function receiveUsageStatement(customerId: string, text: unknown, now: Date = new Date()): Promise<ReceiveOutcome> {
	const decoded = decodeUsageToken(statementTokenOf(text));
	const payload = decoded ? parseStatementPayload(decoded.raw) : null;
	if (!decoded || !payload) return { ok: false, reason: "malformed" };
	const deployment = await resolveDeployment(payload.deploymentId, payload.licenseId, customerId);
	if (!deployment) return { ok: false, reason: "unknown_deployment" };
	const refs = { customerId: deployment.customerId, deploymentRowId: deployment.id };
	const key = await checkKey(deployment, decoded, payload.publicKey, "statement", payload.licenseId);
	if (!key.ok) return { ok: false, reason: key.reason, ...refs };
	if (payload.months.some((month) => inFuture(month, now))) return { ok: false, reason: "future_month", ...refs };
	const months: { month: string; result: "created" | "updated" | "unchanged" }[] = [];
	for (const month of payload.months) {
		months.push({
			month: month.month,
			result: await storeMonth({ deployment, licenseId: payload.licenseId, productVersion: payload.productVersion, month, source: "statement", now }),
		});
	}
	return { ok: true, ...refs, deploymentId: deployment.deploymentId, pinned: key.pinned, months };
}

// ------------------------------------------------------------------ views

const monthView = (row: PortalUsageReport) => ({
	month: row.month,
	monitoredPeople: row.monitoredPeople,
	productionApps: row.productionApps,
});

/** The customer's reported months (newest first), for the portal's Usage page. */
export async function listCustomerUsage(customerId: string, now: Date = new Date()): Promise<PortalUsageMonthView[]> {
	const months = Array.from({ length: 13 }, (_, i) => shiftMonth(monthOf(now), i));
	const [rows, deployments] = await Promise.all([
		prisma.portalUsageReport.findMany({ where: { customerId, month: { in: months } }, orderBy: { month: "desc" }, take: 500 }),
		prisma.portalDeployment.findMany({ where: { customerId }, take: 500 }),
	]);
	const byId = new Map(deployments.map((d) => [d.id, d]));
	return rows
		.filter((row) => byId.has(row.portalDeploymentId))
		.map((row) => {
			const deployment = byId.get(row.portalDeploymentId) as PortalDeployment;
			return {
				...monthView(row),
				deploymentRowId: deployment.id,
				deploymentName: deployment.name,
				deploymentId: deployment.deploymentId,
				appCalls: Number(row.appCalls),
				computedAt: row.computedAt.toISOString(),
				receivedAt: row.receivedAt.toISOString(),
				source: row.source === "statement" ? "statement" : "report",
			};
		});
}

/** What a deployment is licensed for: the licence it reports under, else its newest live one. */
export function licensedTermsFor(
	deployment: PortalDeployment,
	reportedLicenseId: string | null,
	licences: IssuedLicense[],
	now: Date
): LicensedTerms & { licenseId: string | null } {
	const reported = reportedLicenseId ? licences.find((l) => l.licenseId === reportedLicenseId) : undefined;
	const live = licences
		.filter((l) => l.portalDeploymentId === deployment.id && !l.revokedAt && l.expiresAt.getTime() > now.getTime())
		.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
	const chosen = reported ?? live;
	if (!chosen) return { licenseId: reportedLicenseId, users: null, apps: null };
	return { licenseId: chosen.licenseId, users: chosen.users ?? null, apps: chosen.apps ?? null };
}

export function deploymentUsage(input: {
	deployment: PortalDeployment;
	reports: PortalUsageReport[];
	key: PortalUsageKey | null;
	licences: IssuedLicense[];
	now: Date;
}): DeploymentUsageView {
	const { deployment, now } = input;
	const reports = input.reports.filter((r) => r.portalDeploymentId === deployment.id);
	const newestMonth = [...reports].sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0))[0] ?? null;
	const newestReceived = [...reports].sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime())[0] ?? null;
	const licensed = licensedTermsFor(deployment, newestMonth?.licenseId ?? null, input.licences, now);
	const current = quarterOf(monthOf(now));
	const counts = reports.map(monthView);
	const quarters = [quarterTrueUp(current, counts, licensed), quarterTrueUp(previousQuarter(current), counts, licensed)];
	return {
		id: deployment.id,
		deploymentId: deployment.deploymentId,
		name: deployment.name,
		environment: deployment.environment,
		registeredAt: deployment.createdAt.toISOString(),
		licensed,
		lastReceivedAt: newestReceived?.receivedAt.toISOString() ?? null,
		lastSource: newestReceived ? (newestReceived.source === "statement" ? "statement" : "report") : null,
		latest: newestMonth ? { ...monthView(newestMonth), computedAt: newestMonth.computedAt.toISOString() } : null,
		keyPinnedAt: input.key?.pinnedAt.toISOString() ?? null,
		keyFingerprint: input.key?.fingerprint ?? null,
		quarters,
		trueUpDue: quarters.some((q) => q.due),
		stale: isStale(newestReceived?.receivedAt ?? null, deployment.createdAt, now),
	};
}

/** Every customer's installs: licensed against reported, true-up and stale flags. Super admin only. */
export async function usageOverview(now: Date = new Date()): Promise<CustomerUsageView[]> {
	const current = quarterOf(monthOf(now));
	const months = [...quarterMonths(previousQuarter(current)), ...quarterMonths(current)].filter(isMonth);
	const [customers, deployments] = await Promise.all([
		prisma.portalCustomer.findMany({ orderBy: { name: "asc" }, take: 1000 }),
		prisma.portalDeployment.findMany({ where: { archivedAt: null }, take: 5000 }),
	]);
	const ids = deployments.map((d) => d.id);
	const [reports, keys] = ids.length
		? await Promise.all([
				prisma.portalUsageReport.findMany({ where: { portalDeploymentId: { in: ids }, month: { in: months } } }),
				prisma.portalUsageKey.findMany({ where: { portalDeploymentId: { in: ids } } }),
			])
		: [[], []];
	const reportedIds = Array.from(new Set(reports.map((r) => r.licenseId)));
	const licences = ids.length
		? await prisma.issuedLicense.findMany({
				where: { OR: [{ portalDeploymentId: { in: ids } }, ...(reportedIds.length ? [{ licenseId: { in: reportedIds } }] : [])] },
				take: 5000,
			})
		: [];
	const keyBy = new Map(keys.map((k) => [k.portalDeploymentId, k]));
	return customers.map((customer) => {
		const views = deployments
			.filter((d) => d.customerId === customer.id)
			.map((deployment) => deploymentUsage({ deployment, reports, key: keyBy.get(deployment.id) ?? null, licences, now }));
		return {
			customerId: customer.id,
			name: customer.name,
			slug: customer.slug,
			deployments: views,
			trueUpDue: views.some((v) => v.trueUpDue),
			stale: views.some((v) => v.stale),
		};
	});
}

/** Forgets a deployment's pinned key, so the next report's key is pinned. Null when there was none. */
export async function resetUsageKey(deploymentRowId: string): Promise<{ deploymentId: string; customerId: string; fingerprint: string } | null> {
	const key = await prisma.portalUsageKey.findUnique({ where: { portalDeploymentId: deploymentRowId } });
	if (!key) return null;
	const deployment = await prisma.portalDeployment.findFirst({ where: { id: deploymentRowId } });
	await prisma.portalUsageKey.deleteMany({ where: { portalDeploymentId: deploymentRowId } });
	return { deploymentId: deployment?.deploymentId ?? "", customerId: deployment?.customerId ?? "", fingerprint: key.fingerprint };
}
