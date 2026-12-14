import type { Prisma, UsageSnapshot } from "@prisma/client";
import prisma from "@/lib/prisma";
import { licenseRequired } from "@/lib/licensing/required";
import type { ModuleGrantView } from "@/lib/modules/entitlements";
import {
	NO_ALLOWANCES,
	USAGE_BUFFER_PERCENT,
	USAGE_HISTORY_MONTHS,
	USAGE_WARN_PERCENT,
	licenseAllowances,
	meterStatus,
	monthOf,
	planAllowances,
	shiftMonth,
	usageWarnings,
	type UsageAllowances,
	type UsageMonthView,
	type UsagePeopleBySource,
	type UsageView,
	type UsageWarning,
} from "@/lib/usage/shared";

// SHIELD: usage metering — the monthly snapshots in Postgres, what was
// bought, and the two together as the usage API and the admin banner show
// them. Server only.

/** The id of the self-hosted install's own row for a month. */
export const DEPLOYMENT_SCOPE = "deployment";

export const snapshotId = (scope: string, month: string) => `${scope}:${month}`;

/** Applications kept per month in a snapshot, most calls first. */
export const MAX_SNAPSHOT_APPS = 200;

export type SnapshotCounts = {
	monitoredPeople: number;
	peopleBySource: UsagePeopleBySource;
	unattributedPeople: number;
	productionApps: number;
	appCalls: number;
	apps: { name: string; calls: number }[];
	/** SHIELD: application logs — bytes of log records sent in the month. */
	logBytes?: number;
};

/** Writes a month's counts, keeping which thresholds already alerted. */
export async function writeSnapshot(input: { organisationId: string | null; month: string; counts: SnapshotCounts; final: boolean; computedAt: Date }) {
	const id = snapshotId(input.organisationId ?? DEPLOYMENT_SCOPE, input.month);
	const data = {
		monitoredPeople: input.counts.monitoredPeople,
		peopleBySource: input.counts.peopleBySource as unknown as Prisma.InputJsonValue,
		unattributedPeople: input.counts.unattributedPeople,
		productionApps: input.counts.productionApps,
		appCalls: BigInt(Math.max(0, Math.floor(input.counts.appCalls))),
		apps: input.counts.apps.slice(0, MAX_SNAPSHOT_APPS) as unknown as Prisma.InputJsonValue,
		...(typeof input.counts.logBytes === "number" ? { logBytes: BigInt(Math.max(0, Math.floor(input.counts.logBytes))) } : {}),
		final: input.final,
		computedAt: input.computedAt,
	};
	return prisma.usageSnapshot.upsert({
		where: { id },
		create: { id, organisationId: input.organisationId, month: input.month, ...data },
		update: data,
	});
}

export async function markAlerted(id: string, meter: "users" | "apps", threshold: number) {
	await prisma.usageSnapshot.update({ where: { id }, data: meter === "users" ? { alertedUsers: threshold } : { alertedApps: threshold } });
}

const asSources = (value: unknown): UsagePeopleBySource => {
	const raw = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
	const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
	return { machine: n(raw.machine), browser: n(raw.browser), gateway: n(raw.gateway) };
};

const asApps = (value: unknown): { name: string; calls: number }[] =>
	Array.isArray(value)
		? value
				.filter((a): a is { name: string; calls: number } => !!a && typeof a === "object" && typeof (a as { name?: unknown }).name === "string")
				.map((a) => ({ name: a.name, calls: Number(a.calls) || 0 }))
		: [];

export function viewOf(row: UsageSnapshot): UsageMonthView {
	return {
		month: row.month,
		monitoredPeople: row.monitoredPeople,
		peopleBySource: asSources(row.peopleBySource),
		unattributedPeople: row.unattributedPeople,
		productionApps: row.productionApps,
		// A BigInt does not survive JSON; a month's calls fit a double exactly.
		appCalls: Number(row.appCalls),
		apps: asApps(row.apps),
		// SHIELD: application logs — null for a month counted before logs were measured.
		logBytes: row.logBytes === null || row.logBytes === undefined ? null : Number(row.logBytes),
		final: row.final,
		computedAt: row.computedAt.toISOString(),
	};
}

// -------------------------------------------------------------- allowances

/**
 * SHIELD: plans (SaaS) — the production apps the hosted plan allows (base tier
 * plus app add-ons, lib/base316/plans.ts limitsFor); null when it cannot be
 * read or the plan sells none.
 */
export async function planProductionApps(organisationId: string): Promise<number | null> {
	try {
		const { planSnapshot } = await import("@/lib/base316/plan-record");
		return (await planSnapshot(organisationId))?.limits.productionApps ?? null;
	} catch {
		return null;
	}
}

/**
 * What the organisation bought and what it is measured on. A self-hosted
 * licence covers the whole install, so it is measured against the install's
 * own row; a hosted plan against the organisation's. Never throws: what
 * cannot be read is unlimited, which warns about nothing.
 */
export async function resolveAllowances(
	organisationId: string,
	grants?: ModuleGrantView[]
): Promise<{ allowances: UsageAllowances; scope: "organisation" | "deployment" }> {
	try {
		// SHIELD: public demo — its data is synthetic, so what was bought means nothing there: no meters, no banner, no alerts.
		const { isDemoOrganisationId } = await import("@/lib/demo/config");
		if (isDemoOrganisationId(organisationId)) return { allowances: NO_ALLOWANCES, scope: "organisation" };
		if (licenseRequired()) {
			const { getLicenseStatus } = await import("@/lib/licensing/status");
			const status = await getLicenseStatus();
			return { allowances: licenseAllowances(status.license), scope: "deployment" };
		}
		const { moduleChannel, entitlementsFor } = await import("@/lib/modules/entitlements");
		if (moduleChannel() !== "hosted") return { allowances: NO_ALLOWANCES, scope: "organisation" };
		const held = grants ?? (await entitlementsFor(organisationId)).grants;
		return { allowances: planAllowances(held, await planProductionApps(organisationId)), scope: "organisation" };
	} catch {
		return { allowances: NO_ALLOWANCES, scope: "organisation" };
	}
}

// -------------------------------------------------------------------- view

/** The current month and the 12 before it for one organisation, with the meters. */
export async function usageView(organisationId: string, now: Date = new Date()): Promise<UsageView> {
	const month = monthOf(now);
	const months = Array.from({ length: USAGE_HISTORY_MONTHS + 1 }, (_, i) => shiftMonth(month, i));
	const [rows, resolved] = await Promise.all([
		prisma.usageSnapshot.findMany({ where: { organisationId, month: { in: months } } }),
		resolveAllowances(organisationId),
	]);
	const byMonth = new Map(rows.map((row) => [row.month, viewOf(row)]));
	const current = byMonth.get(month) ?? null;
	let measuredRow: UsageMonthView | null = current;
	if (resolved.scope === "deployment") {
		const deployment = await prisma.usageSnapshot.findUnique({ where: { id: snapshotId(DEPLOYMENT_SCOPE, month) } });
		measuredRow = deployment ? viewOf(deployment) : null;
	}
	const people = measuredRow?.monitoredPeople ?? 0;
	const apps = measuredRow?.productionApps ?? 0;
	return {
		month,
		current,
		history: months
			.slice(1)
			.map((m) => byMonth.get(m))
			.filter((v): v is UsageMonthView => !!v),
		allowances: resolved.allowances,
		measured: { scope: resolved.scope, monitoredPeople: people, productionApps: apps },
		meters: { users: meterStatus(people, resolved.allowances.users), apps: meterStatus(apps, resolved.allowances.apps) },
		warnPercent: USAGE_WARN_PERCENT,
		bufferPercent: USAGE_BUFFER_PERCENT,
	};
}

/** The banner's warnings for an organisation. Never throws: an unreadable count warns about nothing. */
export async function usageWarningsFor(organisationId: string, grants?: ModuleGrantView[], now: Date = new Date()): Promise<UsageWarning[]> {
	try {
		const { allowances, scope } = await resolveAllowances(organisationId, grants);
		if (allowances.users === null && allowances.apps === null) return [];
		const id = snapshotId(scope === "deployment" ? DEPLOYMENT_SCOPE : organisationId, monthOf(now));
		const row = await prisma.usageSnapshot.findUnique({ where: { id }, select: { monitoredPeople: true, productionApps: true } });
		if (!row) return [];
		return usageWarnings({ users: meterStatus(row.monitoredPeople, allowances.users), apps: meterStatus(row.productionApps, allowances.apps) });
	} catch {
		return [];
	}
}
