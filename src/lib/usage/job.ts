import getMessage from "@/constants/messages";
import type { AlertEventInput } from "@/lib/alerts/emit";
import { licenseRequired } from "@/lib/licensing/required";
import prisma from "@/lib/prisma";
import { productionApps, type AppSource } from "@/lib/usage/apps";
import { collectOrganisationMonth, type UsageQuery } from "@/lib/usage/collect";
import { countPeople, type ActivityObservation, type DirectoryLink } from "@/lib/usage/people";
import { bufferCeiling, monthOf, monthRange, shiftMonth, thresholdToAlert, USAGE_METERS, type UsageAllowances, type UsageMeter } from "@/lib/usage/shared";
import { DEPLOYMENT_SCOPE, markAlerted, resolveAllowances, snapshotId, writeSnapshot, type SnapshotCounts } from "@/lib/usage/store";
import { consoleLog } from "@/utils/log";

// SHIELD: usage metering — the daily job (POST /api/usage/cron).
//
// For every organisation it recomputes the current calendar month (UTC) in
// full from telemetry — monitored people and production applications, by the
// rules in people.ts and apps.ts — and writes one snapshot row. The month
// before is recomputed once more after it ends and marked final, so its
// last day counts too. On a self-hosted install it also writes the whole
// install's row (people merged across organisations, never added up), which
// the licence is measured against.
//
// Then the thresholds: when the current month reaches 90% or 100% of what
// was bought (shared.ts), one `usage.threshold` alert per threshold per month
// goes to the organisation (on a self-hosted install, to every organisation:
// the licence is all of theirs). Nothing is refused here. SHIELD: app limits
// (SaaS) — the hosted plan's production apps are enforced at ingest
// (lib/base316/app-limits.ts); these warnings still come first.
//
// Safe to run twice: a run replaces the month's counts, and which thresholds
// alerted is kept on the row.

export type UsageJobDeps = {
	now?: Date;
	query?: UsageQuery;
	emit?: (input: AlertEventInput) => Promise<void>;
};

export type UsageJobSummary = {
	month: string;
	organisations: number;
	snapshots: number;
	failed: number;
	alerts: number;
};

/** Reads one environment's ClickHouse as the scheduled jobs do. */
export async function liveUsageQuery<T>(sql: string, tenantId: string): Promise<T[]> {
	const { intelligenceDataCollector } = await import("@/lib/platform/common");
	const { data, err } = await intelligenceDataCollector({ query: sql }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	return (Array.isArray(data) ? data : []) as T[];
}

function countsOf(observations: ActivityObservation[], links: DirectoryLink[], apps: AppSource[], logBytes: number): SnapshotCounts {
	const people = countPeople(observations, links);
	const production = productionApps(apps);
	return {
		// SHIELD: application logs — measured, never enforced here.
		logBytes,
		monitoredPeople: people.total,
		peopleBySource: people.bySource,
		unattributedPeople: people.unattributed,
		productionApps: production.apps.length,
		appCalls: production.calls,
		apps: production.apps,
	};
}

/** The alert for one meter crossing one threshold. Counts only: no names. */
export function thresholdAlert(input: {
	organisationId: string;
	meter: UsageMeter;
	threshold: number;
	used: number;
	allowed: number;
	month: string;
	scope: "organisation" | "deployment";
	source: UsageAllowances["source"];
}): AlertEventInput {
	const m = getMessage();
	return {
		organisationId: input.organisationId,
		kind: "usage.threshold",
		severity: input.threshold >= 100 ? "warning" : "info",
		title: m.USAGE_ALERT_TITLE(input.meter, input.threshold, input.source),
		// SHIELD: app limits (SaaS) — a hosted plan's apps have no buffer: a new app past them is refused.
		body:
			input.meter === "apps" && input.source === "plan"
				? m.USAGE_ALERT_BODY_PLAN_APPS(input.used, input.allowed)
				: m.USAGE_ALERT_BODY(input.meter, input.used, input.allowed, bufferCeiling(input.allowed)),
		link: input.source === "license" ? "/settings/license" : "/settings/billing",
		dedupeKey: `usage:${input.scope}:${input.meter}:${input.month}:${input.threshold}`,
		attributes: { meter: input.meter, threshold: input.threshold, used: input.used, allowed: input.allowed, month: input.month },
	};
}

export async function runUsageMetering(deps: UsageJobDeps = {}): Promise<UsageJobSummary> {
	const now = deps.now ?? new Date();
	const query = deps.query ?? liveUsageQuery;
	const emit = deps.emit ?? (async (input: AlertEventInput) => (await import("@/lib/alerts/emit")).emitAlertEvent(input));
	const month = monthOf(now);
	const previous = shiftMonth(month, 1);
	const selfHosted = licenseRequired();

	const organisations = await prisma.organisation.findMany({ select: { id: true }, orderBy: { createdAt: "asc" } });
	const finalPrevious = new Set(
		(await prisma.usageSnapshot.findMany({ where: { month: previous, final: true }, select: { id: true } })).map((row) => row.id)
	);

	const summary: UsageJobSummary = { month, organisations: organisations.length, snapshots: 0, failed: 0, alerts: 0 };
	// The install's people and apps, merged across organisations, per month.
	const install = new Map<string, { observations: ActivityObservation[]; links: DirectoryLink[]; apps: AppSource[]; logBytes: number }>();
	// Months some environment could not be read for: not final, so the next run counts them again.
	const incomplete = new Set<string>();

	for (const { id: organisationId } of organisations) {
		const months = [month];
		// The month before is final once a run after it ended has counted all of it.
		if (!finalPrevious.has(snapshotId(organisationId, previous)) || (selfHosted && !finalPrevious.has(snapshotId(DEPLOYMENT_SCOPE, previous)))) {
			months.push(previous);
		}
		try {
			const environments = await prisma.databaseConfig.findMany({
				where: { project: { organisationId } },
				select: { id: true, environment: true, host: true, port: true, database: true },
			});
			const devices = environments.length
				? await prisma.collectorDevice.findMany({
						where: { databaseConfigId: { in: environments.map((e) => e.id) } },
						select: { id: true, databaseConfigId: true, kind: true, username: true, hostname: true },
					})
				: [];
			for (const target of months) {
				const { start, end } = monthRange(target);
				const collected = environments.length
					? await collectOrganisationMonth({
							environments,
							devices,
							start,
							end: target === month ? now : end,
							query,
							onError: (tenantId, err) =>
								consoleLog(`Usage metering: environment ${tenantId} could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`),
						})
					: { observations: [], links: [], apps: [], logBytes: 0, failed: [] };
				if (collected.failed.length) {
					summary.failed += 1;
					incomplete.add(target);
				}
				await writeSnapshot({
					organisationId,
					month: target,
					counts: countsOf(collected.observations, collected.links, collected.apps, collected.logBytes),
					final: target !== month && !collected.failed.length,
					computedAt: now,
				});
				summary.snapshots += 1;
				if (selfHosted) {
					const merged = install.get(target) ?? { observations: [], links: [], apps: [], logBytes: 0 };
					merged.observations.push(...collected.observations);
					merged.links.push(...collected.links);
					merged.apps.push(...collected.apps);
					// Each organisation's databases are its own, so bytes add up.
					merged.logBytes += collected.logBytes;
					install.set(target, merged);
				}
			}
		} catch (err) {
			summary.failed += 1;
			for (const target of months) incomplete.add(target);
			consoleLog(`Usage metering failed for an organization: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		}
	}

	if (selfHosted) {
		for (const [target, merged] of Array.from(install.entries())) {
			// Only some organisations recounted a month the install has already finalised.
			if (target !== month && finalPrevious.has(snapshotId(DEPLOYMENT_SCOPE, target))) continue;
			try {
				await writeSnapshot({
					organisationId: null,
					month: target,
					counts: countsOf(merged.observations, merged.links, merged.apps, merged.logBytes),
					final: target !== month && !incomplete.has(target),
					computedAt: now,
				});
				summary.snapshots += 1;
			} catch (err) {
				summary.failed += 1;
				consoleLog(`Usage metering: the install's snapshot was not written: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
			}
		}
	}

	summary.alerts = await raiseThresholdAlerts({ month, selfHosted, organisations: organisations.map((o) => o.id), emit });
	return summary;
}

/** Alerts each threshold the current month newly reached. Returns how many were raised. */
async function raiseThresholdAlerts(input: {
	month: string;
	selfHosted: boolean;
	organisations: string[];
	emit: (input: AlertEventInput) => Promise<void>;
}): Promise<number> {
	let raised = 0;
	const check = async (rowId: string, allowances: UsageAllowances, recipients: string[], scope: "organisation" | "deployment") => {
		if (allowances.users === null && allowances.apps === null) return;
		const row = await prisma.usageSnapshot.findUnique({ where: { id: rowId } });
		if (!row) return;
		for (const meter of USAGE_METERS) {
			const allowed = allowances[meter];
			const used = meter === "users" ? row.monitoredPeople : row.productionApps;
			const threshold = thresholdToAlert(used, allowed, meter === "users" ? row.alertedUsers : row.alertedApps);
			if (threshold === null || allowed === null) continue;
			for (const organisationId of recipients) {
				await input.emit(thresholdAlert({ organisationId, meter, threshold, used, allowed, month: input.month, scope, source: allowances.source }));
				raised += 1;
			}
			await markAlerted(rowId, meter, threshold);
		}
	};
	try {
		if (input.selfHosted) {
			if (!input.organisations.length) return 0;
			const { allowances } = await resolveAllowances(input.organisations[0]);
			await check(snapshotId(DEPLOYMENT_SCOPE, input.month), allowances, input.organisations, "deployment");
			return raised;
		}
		for (const organisationId of input.organisations) {
			const { allowances } = await resolveAllowances(organisationId);
			await check(snapshotId(organisationId, input.month), allowances, [organisationId], "organisation");
		}
	} catch (err) {
		consoleLog(`Usage threshold alerts failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	return raised;
}
