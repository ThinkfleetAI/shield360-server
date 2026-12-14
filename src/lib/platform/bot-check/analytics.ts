import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import type { BotCheckScope } from "./store";
import { BOT_CHECK_LIMITS, BOT_CHECK_VERDICTS, type BotCheckVerdict } from "./types";

// SHIELD: Shield360 Bot Check — analytics: how the checks of one environment's
// sites went over a window, for the Bot Check dashboard. Every number is a
// siteverify call recorded in bot_check_events (kept 30 days), always within
// the caller's current database config. Aggregated in the database; no row,
// visitor hash or token leaves here.

export const BOT_CHECK_RANGES = { "24h": 24 * 3_600_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 } as const;
export type BotCheckRange = keyof typeof BOT_CHECK_RANGES;
export type BotCheckBucket = "hour" | "day";

/** Rows in each top list. */
const TOP = 10;

export type AnalyticsQuery = { range: BotCheckRange; siteId: string | null };

export type CountRow = { value: string; count: number };

export type BotCheckAnalytics = {
	range: BotCheckRange;
	bucket: BotCheckBucket;
	since: string;
	until: string;
	totals: {
		checks: number;
		passed: number;
		failed: number;
		/** Distinct visitors (keyed hashes, per site), not people. */
		visitors: number;
		byVerdict: Record<BotCheckVerdict, number>;
		/** SHIELD: challenges the widgets were given (whole UTC hours touching the window). */
		issued: number;
		/** Checks that spent a challenge's token: the challenges that reached siteverify. */
		redeemed: number;
	};
	/** One row per bucket, every bucket present, counts by verdict and failed, and challenges issued. */
	series: Array<{ at: string; failed: number; issued: number } & Record<BotCheckVerdict, number>>;
	sites: Array<{ id: string; name: string; checks: number; failed: number; likelyBots: number; issued: number; redeemed: number }>;
	hostnames: Array<CountRow & { failed: number }>;
	errors: CountRow[];
	signals: CountRow[];
	agents: CountRow[];
	scopes: CountRow[];
};

const SITE_ID = /^[a-z0-9]{20,40}$/;

/** The window and site from a query string; null when either is malformed. */
export function parseAnalyticsQuery(params: URLSearchParams): AnalyticsQuery | null {
	const range = params.get("range") ?? "24h";
	if (!Object.prototype.hasOwnProperty.call(BOT_CHECK_RANGES, range)) return null;
	const site = params.get("site");
	if (site && !SITE_ID.test(site)) return null;
	return { range: range as BotCheckRange, siteId: site || null };
}

export const bucketOf = (range: BotCheckRange): BotCheckBucket => (range === "30d" ? "day" : "hour");

const floorTo = (at: Date, bucket: BotCheckBucket) => {
	const d = new Date(at);
	d.setUTCMinutes(0, 0, 0);
	if (bucket === "day") d.setUTCHours(0);
	return d;
};

/** Every bucket start from the one holding `since` to the one holding `until`, UTC. */
export function bucketStarts(since: Date, until: Date, bucket: BotCheckBucket): string[] {
	const step = bucket === "day" ? 86_400_000 : 3_600_000;
	const out: string[] = [];
	for (let t = floorTo(since, bucket).getTime(); t <= until.getTime(); t += step) out.push(new Date(t).toISOString());
	return out;
}

const emptyVerdicts = () => Object.fromEntries(BOT_CHECK_VERDICTS.map((v) => [v, 0])) as Record<BotCheckVerdict, number>;
const isVerdict = (value: string): value is BotCheckVerdict => (BOT_CHECK_VERDICTS as readonly string[]).includes(value);
const num = (value: unknown) => Number(value ?? 0);

type SeriesRow = { at: Date; verdict: string; success: boolean; count: bigint | number };
type IssuedRow = { at: Date; site_id: string; issued: bigint | number };

/** Folds the per-bucket counts into the dashboard's series and totals. Pure. */
export function foldSeries(rows: SeriesRow[], starts: string[], issuedRows: IssuedRow[] = []) {
	const byAt = new Map(starts.map((at) => [at, { at, failed: 0, issued: 0, ...emptyVerdicts() }]));
	const totals = { checks: 0, passed: 0, failed: 0, byVerdict: emptyVerdicts() };
	for (const row of rows) {
		const at = new Date(row.at).toISOString();
		const count = num(row.count);
		const verdict = isVerdict(row.verdict) ? row.verdict : "unknown";
		const bucket = byAt.get(at);
		if (bucket) {
			bucket[verdict] += count;
			if (!row.success) bucket.failed += count;
		}
		totals.checks += count;
		totals.byVerdict[verdict] += count;
		if (row.success) totals.passed += count;
		else totals.failed += count;
	}
	for (const row of issuedRows) {
		const bucket = byAt.get(new Date(row.at).toISOString());
		if (bucket) bucket.issued += num(row.issued);
	}
	return { series: Array.from(byAt.values()), totals };
}

/**
 * The dashboard for one environment, or for one of its sites. Null when the
 * site is not in the caller's environment.
 */
export async function botCheckAnalytics(scope: BotCheckScope, query: AnalyticsQuery, now = new Date()): Promise<BotCheckAnalytics | null> {
	const sites = await prisma.botCheckSite.findMany({ where: { databaseConfigId: scope.databaseConfigId }, select: { id: true, name: true }, orderBy: { createdAt: "asc" } });
	if (query.siteId && !sites.some((site) => site.id === query.siteId)) return null;

	const bucket = bucketOf(query.range);
	const since = new Date(now.getTime() - BOT_CHECK_RANGES[query.range]);
	// Always the environment, so another environment's site id cannot widen it.
	const where = Prisma.sql`database_config_id = ${scope.databaseConfigId} AND created_at >= ${since}${query.siteId ? Prisma.sql` AND site_id = ${query.siteId}` : Prisma.empty}`;
	const top = (column: Prisma.Sql) => prisma.$queryRaw<Array<{ value: string; count: bigint }>>`
		SELECT ${column} AS value, count(*) AS count FROM bot_check_events WHERE ${where} AND ${column} IS NOT NULL AND ${column} <> ''
		GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${TOP}`;
	const unnested = (column: Prisma.Sql) => prisma.$queryRaw<Array<{ value: string; count: bigint }>>`
		SELECT code AS value, count(*) AS count FROM bot_check_events, unnest(${column}) AS code WHERE ${where}
		GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${TOP}`;

	// SHIELD: challenges are counted per whole UTC hour, from the hour holding `since`.
	const issuedWhere = Prisma.sql`database_config_id = ${scope.databaseConfigId} AND hour >= ${floorTo(since, "hour")}${query.siteId ? Prisma.sql` AND site_id = ${query.siteId}` : Prisma.empty}`;
	const [seriesRows, visitorRows, siteRows, hostRows, errors, signals, agents, scopes, issuedRows] = await Promise.all([
		prisma.$queryRaw<SeriesRow[]>`
			SELECT date_trunc(${bucket}, created_at) AS at, verdict, success, count(*) AS count FROM bot_check_events WHERE ${where}
			GROUP BY 1, 2, 3 ORDER BY 1`,
		prisma.$queryRaw<Array<{ visitors: bigint }>>`SELECT count(DISTINCT visitor_hash) AS visitors FROM bot_check_events WHERE ${where}`,
		prisma.$queryRaw<Array<{ site_id: string; checks: bigint; failed: bigint; bots: bigint; redeemed: bigint }>>`
			SELECT site_id, count(*) AS checks, count(*) FILTER (WHERE NOT success) AS failed, count(*) FILTER (WHERE verdict = 'likely_bot') AS bots,
				count(*) FILTER (WHERE token_hash IS NOT NULL AND created_at >= COALESCE((
					SELECT min(c.hour) FROM bot_check_challenge_counts c WHERE c.database_config_id = ${scope.databaseConfigId} AND c.site_id = e.site_id
				), 'infinity'::timestamptz)) AS redeemed
			FROM bot_check_events e WHERE ${where} GROUP BY 1`,
		prisma.$queryRaw<Array<{ value: string; count: bigint; failed: bigint }>>`
			SELECT hostname AS value, count(*) AS count, count(*) FILTER (WHERE NOT success) AS failed FROM bot_check_events
			WHERE ${where} AND hostname <> '' GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${TOP}`,
		unnested(Prisma.sql`error_codes`),
		unnested(Prisma.sql`signals`),
		top(Prisma.sql`agent`),
		top(Prisma.sql`scope`),
		prisma.$queryRaw<IssuedRow[]>`
			SELECT date_trunc(${bucket}, hour) AS at, site_id, sum(issued) AS issued FROM bot_check_challenge_counts WHERE ${issuedWhere} GROUP BY 1, 2`,
	]);

	const { series, totals } = foldSeries(seriesRows, bucketStarts(since, now, bucket), issuedRows);
	const bySite = new Map(siteRows.map((row) => [row.site_id, row]));
	const issuedBySite = new Map<string, number>();
	for (const row of issuedRows) issuedBySite.set(row.site_id, (issuedBySite.get(row.site_id) ?? 0) + num(row.issued));
	const counts = (rows: Array<{ value: string; count: bigint }>): CountRow[] => rows.map((row) => ({ value: String(row.value).slice(0, BOT_CHECK_LIMITS.hostname), count: num(row.count) }));
	return {
		range: query.range,
		bucket,
		since: since.toISOString(),
		until: now.toISOString(),
		totals: {
			...totals,
			visitors: num(visitorRows[0]?.visitors),
			issued: Array.from(issuedBySite.values()).reduce((a, b) => a + b, 0),
			redeemed: siteRows.reduce((a, row) => a + num(row.redeemed), 0),
		},
		series,
		sites: sites
			.filter((site) => !query.siteId || site.id === query.siteId)
			.map((site) => {
				const row = bySite.get(site.id);
				return { id: site.id, name: site.name, checks: num(row?.checks), failed: num(row?.failed), likelyBots: num(row?.bots), issued: issuedBySite.get(site.id) ?? 0, redeemed: num(row?.redeemed) };
			})
			.sort((a, b) => b.checks - a.checks || a.name.localeCompare(b.name)),
		hostnames: hostRows.map((row) => ({ value: row.value, count: num(row.count), failed: num(row.failed) })),
		errors: counts(errors),
		signals: counts(signals),
		agents: counts(agents),
		scopes: counts(scopes),
	};
}
