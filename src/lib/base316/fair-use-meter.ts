import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { usesBase316 } from "@/lib/base316/config";
import { fairUseLimits, telemetryCeiling, usagePeriod } from "@/lib/base316/fair-use";
import { planSnapshot } from "@/lib/base316/plan-record";
import { TELEMETRY_FAIR_USE, telemetryCeilingPercent } from "@/lib/base316/plans";
import { withLease } from "@/lib/scheduler/lease";
import { tierForHost } from "@/lib/tenancy/clickhouse-admin";
import { consoleLog } from "@/utils/log";

// SHIELD: hosted fair use — the hourly telemetry count.
//
// For each organisation, the spans stored this calendar month (UTC) in the
// trace tables of its databases on Shield360's own ClickHouse servers: one
// count() per database, reading only the Timestamp column of this month's
// partitions. A database on a customer's own ClickHouse costs Shield360
// nothing and is not counted; two configs on one database count it once.
//
// The total replaces the month's figure (hosted_usage.telemetry_spans), which
// the ingest check reads (fair-use.ts). Then, once a month each, an alert at
// 90% of the allowance, at 100%, and when ingest starts being refused above
// the hard ceiling. Once across the fleet, under a lease.

const LEASE = "hosted-fair-use-meter";
const LEASE_TTL_MS = 15 * 60_000;
const TABLE = /^[A-Za-z0-9_]{1,128}$/;
const DEFAULT_TRACES_TABLE = "otel_traces";

export type MeterTarget = { databaseConfigId: string; table: string };

export type MeterDeps = {
	/** Spans in `target.table` since `since`. */
	countSpans: (target: MeterTarget, since: Date) => Promise<number>;
	emit: typeof emitAlertEvent;
	/** Whether the platform administers the server a config points at. */
	platformServer: (host: string, port: string) => boolean;
};

const clickHouseTime = (date: Date) => date.toISOString().slice(0, 19).replace("T", " ");

async function liveCountSpans(target: MeterTarget, since: Date): Promise<number> {
	const { intelligenceDataCollector } = await import("@/lib/platform/common");
	const { data, err } = await intelligenceDataCollector(
		{
			query: `SELECT count() AS spans FROM ${target.table} WHERE Timestamp >= toDateTime({since:String}, 'UTC')`,
			query_params: { since: clickHouseTime(since) },
			enable_readonly: true,
		},
		"query",
		target.databaseConfigId
	);
	if (err) throw new Error(typeof err === "string" ? err.slice(0, 200) : "count failed");
	const rows = (Array.isArray(data) ? data : (data as { data?: unknown[] } | undefined)?.data) as { spans?: unknown }[] | undefined;
	const spans = Number(rows?.[0]?.spans ?? 0);
	return Number.isFinite(spans) && spans > 0 ? spans : 0;
}

const livePlatformServer = (host: string, port: string) => tierForHost(host, port) !== null;

const liveDeps: MeterDeps = { countSpans: liveCountSpans, emit: emitAlertEvent, platformServer: livePlatformServer };

/** Each organisation's databases on Shield360's servers, one config per database. */
export async function meterTargets(deps: Pick<MeterDeps, "platformServer">): Promise<Map<string, MeterTarget[]>> {
	const configs = await prisma.databaseConfig.findMany({
		where: { project: { organisation: { terminatedAt: null } } },
		select: { id: true, host: true, port: true, database: true, tracesTable: true, project: { select: { organisationId: true } } },
		orderBy: { createdAt: "asc" },
	});
	const byOrganisation = new Map<string, MeterTarget[]>();
	const seen = new Set<string>();
	for (const config of configs) {
		const organisationId = config.project?.organisationId;
		if (!organisationId || !deps.platformServer(config.host, config.port)) continue;
		const table = config.tracesTable?.trim() || DEFAULT_TRACES_TABLE;
		if (!TABLE.test(table)) continue;
		const where = `${config.host}:${config.port}/${config.database}/${table}`;
		if (seen.has(where)) continue;
		seen.add(where);
		const list = byOrganisation.get(organisationId) ?? [];
		list.push({ databaseConfigId: config.id, table });
		byOrganisation.set(organisationId, list);
	}
	return byOrganisation;
}

type Crossing = "telemetryWarnedAt" | "telemetryReachedAt" | "telemetryCeilingAt";

async function claim(id: string, column: Crossing, now: Date) {
	const { count } = await prisma.hostedUsage.updateMany({ where: { id, [column]: null }, data: { [column]: now } });
	return count === 1;
}

const whole = (value: number) => Math.round(value).toLocaleString("en-US");

/** Raises the alert for the highest threshold newly crossed; lower ones are marked as passed. */
async function raiseCrossings(
	organisationId: string,
	row: { id: string; telemetryWarnedAt: Date | null; telemetryReachedAt: Date | null; telemetryCeilingAt: Date | null },
	used: number,
	allowed: number,
	period: string,
	now: Date,
	emit: MeterDeps["emit"]
): Promise<number> {
	const m = getMessage();
	const percent = allowed > 0 ? (used / allowed) * 100 : used > 0 ? Infinity : 0;
	const ceiling = telemetryCeiling(allowed);
	const steps: { column: Crossing; crossed: boolean; kind: string; severity: "warning" | "critical"; title: string; body: string }[] = [
		{
			column: "telemetryCeilingAt",
			crossed: used > ceiling,
			kind: "fair_use.telemetry_ceiling",
			severity: "critical",
			title: m.FAIR_USE_TELEMETRY_CEILING_TITLE,
			body: m.FAIR_USE_TELEMETRY_CEILING_BODY(whole(used), whole(allowed), telemetryCeilingPercent()),
		},
		{
			column: "telemetryReachedAt",
			crossed: percent >= 100,
			kind: "fair_use.telemetry_reached",
			severity: "warning",
			title: m.FAIR_USE_TELEMETRY_REACHED_TITLE,
			body: m.FAIR_USE_TELEMETRY_REACHED_BODY(whole(used), whole(allowed), telemetryCeilingPercent()),
		},
		{
			column: "telemetryWarnedAt",
			crossed: percent >= TELEMETRY_FAIR_USE.warnAtPercent,
			kind: "fair_use.telemetry_threshold",
			severity: "warning",
			title: m.FAIR_USE_TELEMETRY_WARNED_TITLE(TELEMETRY_FAIR_USE.warnAtPercent),
			body: m.FAIR_USE_TELEMETRY_WARNED_BODY(whole(used), whole(allowed)),
		},
	];
	let raised = 0;
	let alerted = false;
	for (const step of steps) {
		if (!step.crossed || row[step.column] || !(await claim(row.id, step.column, now))) continue;
		if (alerted) continue;
		alerted = true;
		raised += 1;
		await emit({
			organisationId,
			kind: step.kind,
			severity: step.severity,
			title: step.title,
			body: step.body,
			link: "/settings/billing",
			dedupeKey: `${step.kind}:${period}`,
			attributes: { period, used, allowed },
		});
	}
	return raised;
}

export type MeterResult = { organisations: number; counted: number; failed: number; alerts: number };

/** One pass over every organisation. */
export async function meterTelemetry(now = new Date(), deps: MeterDeps = liveDeps): Promise<MeterResult> {
	const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
	const period = usagePeriod(now);
	const targets = await meterTargets(deps);
	const result: MeterResult = { organisations: targets.size, counted: 0, failed: 0, alerts: 0 };
	for (const [organisationId, list] of Array.from(targets.entries())) {
		let total = 0;
		try {
			for (const target of list) total += await deps.countSpans(target, since);
		} catch (err) {
			// Keep the last good figure: a partial count would read as a drop.
			result.failed += 1;
			consoleLog(`Hosted fair use: telemetry count for ${organisationId} failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
			continue;
		}
		try {
			const row = await prisma.hostedUsage.upsert({
				where: { organisationId_period: { organisationId, period } },
				create: { organisationId, period, telemetrySpans: BigInt(total), telemetryCountedAt: now },
				update: { telemetrySpans: BigInt(total), telemetryCountedAt: now },
			});
			result.counted += 1;
			const allowed = (await fairUseLimits(organisationId))?.telemetrySpansPerMonth ?? null;
			// SHIELD: four-pillar billing — a paid plan is never refused (its usage above the allowance is
			// billed), so it gets no refusal warnings; Free is warned here and capped at ingest.
			const free = (await planSnapshot(organisationId).catch(() => null))?.effectivePlan === "personal";
			if (allowed !== null && free) result.alerts += await raiseCrossings(organisationId, row, total, allowed, period, now, deps.emit);
		} catch (err) {
			result.failed += 1;
			consoleLog(`Hosted fair use: telemetry usage for ${organisationId} not saved: ${err instanceof Error ? err.name : "error"}`);
		}
	}
	return result;
}

export async function runFairUseMeter(now = new Date(), deps: MeterDeps = liveDeps) {
	if (!usesBase316()) return { ran: false, reason: "not-hosted" };
	const outcome = await withLease(LEASE, LEASE_TTL_MS, () => meterTelemetry(now, deps));
	return outcome.ran ? { ran: true, ...outcome.result } : { ran: false, reason: "lease-held" };
}
