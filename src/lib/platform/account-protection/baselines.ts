import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { SIGN_IN_EVENTS_TABLE, ACCOUNT_BASELINES_TABLE } from "./table-details";
import type { AccountBaseline, BaselineStatus } from "./types";

// Baseline learning: for each UPN, accumulate the IPs, countries, devices,
// hours and velocities seen during the learning window, then mark the
// baseline active once the window closes.

const chTime = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");

async function query<T>(sql: string, tenantId: string): Promise<T[]> {
	const { data, err } = await dataCollector({ query: sql }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	return (Array.isArray(data) ? data : []) as T[];
}

async function run(sql: string, tenantId: string) {
	const { err } = await dataCollector({ query: sql }, "command", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse command failed");
}

async function insert(table: string, values: Record<string, unknown>[], tenantId: string) {
	if (!values.length) return;
	for (let i = 0; i < values.length; i += 5000) {
		const { err } = await dataCollector(
			{ table, values: values.slice(i, i + 5000) },
			"insert",
			tenantId,
		);
		if (err) throw new Error(typeof err === "string" ? err : "ClickHouse insert failed");
	}
}

type SignInAgg = {
	upn: string;
	ips: string[];
	countries: string[];
	cities: string[];
	devices: string[];
	user_agents: string[];
	client_apps: string[];
	hours: number[];
	weekdays: number[];
	total: number;
	failed: number;
	days: number;
	is_service_account: number;
};

/**
 * Compute or update baselines for all UPNs in a tenant.
 *
 * For accounts still in `learning`, we recompute the full baseline from
 * the sign-in events within the learning window. For accounts whose
 * learning window has elapsed, we mark them `active`.
 */
export async function computeBaselines(
	tenantId: string,
	learningDays: number,
	serviceAccountLearningDays: number,
	serviceAccountUpns: Set<string>,
): Promise<{ learned: number; activated: number }> {
	const now = new Date();
	const tp = tenantPredicate(tenantId);

	const aggs = await query<SignInAgg>(
		`SELECT
			upn,
			groupUniqArray(200)(ip_address) AS ips,
			groupUniqArray(50)(country) AS countries,
			groupUniqArray(50)(city) AS cities,
			groupUniqArray(200)(device_id) AS devices,
			groupUniqArray(200)(user_agent) AS user_agents,
			groupUniqArray(100)(client_app) AS client_apps,
			groupArray(toHour(timestamp)) AS hours,
			groupArray(toDayOfWeek(timestamp)) AS weekdays,
			count() AS total,
			countIf(outcome = 'failure' OR outcome = 'lockout') AS failed,
			uniq(toDate(timestamp)) AS days,
			max(is_service_account) AS is_service_account
		FROM ${SIGN_IN_EVENTS_TABLE} FINAL
		WHERE ${tp} AND upn != ''
		GROUP BY upn
		HAVING total > 0`,
		tenantId,
	);

	if (!aggs.length) return { learned: 0, activated: 0 };

	const existingRows = await query<{ upn: string; status: string; learning_started: string }>(
		`SELECT upn, status, learning_started FROM ${ACCOUNT_BASELINES_TABLE} FINAL WHERE ${tp}`,
		tenantId,
	);
	const existing = new Map(existingRows.map((r) => [r.upn, r]));

	let learned = 0;
	let activated = 0;
	const rows: Record<string, unknown>[] = [];

	for (const agg of aggs) {
		const isSvc = agg.is_service_account === 1 || serviceAccountUpns.has(agg.upn);
		const windowDays = isSvc ? serviceAccountLearningDays : learningDays;

		const prev = existing.get(agg.upn);
		const learningStarted = prev ? new Date(prev.learning_started) : now;
		const windowElapsed = now.getTime() - learningStarted.getTime() > windowDays * 24 * 60 * 60 * 1000;
		const prevStatus = (prev?.status || "learning") as BaselineStatus;

		let status: BaselineStatus;
		if (prevStatus === "active" || prevStatus === "stale") {
			status = prevStatus;
		} else if (windowElapsed) {
			status = "active";
			activated++;
		} else {
			status = "learning";
		}

		const hourHist = new Array(24).fill(0);
		for (const h of agg.hours) hourHist[h] = (hourHist[h] || 0) + 1;
		const weekdayHist = new Array(7).fill(0);
		for (const d of agg.weekdays) weekdayHist[d % 7] = (weekdayHist[d % 7] || 0) + 1;

		const days = Math.max(agg.days, 1);

		rows.push({
			database_config_id: tenantId,
			upn: agg.upn,
			is_service_account: isSvc ? 1 : 0,
			learning_started: chTime(learningStarted),
			learning_ended: status === "active" && prevStatus === "learning" ? chTime(now) : null,
			observation_count: agg.total,
			known_ips: JSON.stringify(filterEmpty(agg.ips)),
			known_countries: JSON.stringify(filterEmpty(agg.countries)),
			known_cities: JSON.stringify(filterEmpty(agg.cities)),
			known_devices: JSON.stringify(filterEmpty(agg.devices)),
			known_user_agents: JSON.stringify(filterEmpty(agg.user_agents).slice(0, 50)),
			known_client_apps: JSON.stringify(filterEmpty(agg.client_apps)),
			hour_histogram: JSON.stringify(hourHist),
			weekday_histogram: JSON.stringify(weekdayHist),
			avg_logins_per_day: Math.round((agg.total / days) * 100) / 100,
			max_logins_per_day: agg.total,
			avg_failed_per_day: Math.round((agg.failed / days) * 100) / 100,
			max_failed_per_day: agg.failed,
			status,
			updated_at: chTime(now),
		});
		learned++;
	}

	await insert(ACCOUNT_BASELINES_TABLE, rows, tenantId);
	return { learned, activated };
}

function filterEmpty(arr: string[]): string[] {
	return arr.filter((s) => s && s.trim());
}

export async function readBaseline(tenantId: string, upn: string): Promise<AccountBaseline | null> {
	const rows = await query<Record<string, unknown>>(
		`SELECT * FROM ${ACCOUNT_BASELINES_TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND upn = '${esc(upn)}' LIMIT 1`,
		tenantId,
	);
	if (!rows.length) return null;
	return parseBaselineRow(rows[0]);
}

export async function listBaselines(
	tenantId: string,
	opts: { status?: BaselineStatus; isServiceAccount?: boolean; limit?: number; offset?: number },
): Promise<{ baselines: AccountBaseline[]; total: number }> {
	const tp = tenantPredicate(tenantId);
	const filters = [tp];
	if (opts.status) filters.push(`status = '${esc(opts.status)}'`);
	if (opts.isServiceAccount !== undefined) filters.push(`is_service_account = ${opts.isServiceAccount ? 1 : 0}`);
	const where = filters.join(" AND ");
	const limit = Math.min(opts.limit || 50, 200);
	const offset = opts.offset || 0;

	const [rows, countRows] = await Promise.all([
		query<Record<string, unknown>>(
			`SELECT * FROM ${ACCOUNT_BASELINES_TABLE} FINAL WHERE ${where} ORDER BY upn LIMIT ${limit} OFFSET ${offset}`,
			tenantId,
		),
		query<{ c: number }>(
			`SELECT count() AS c FROM ${ACCOUNT_BASELINES_TABLE} FINAL WHERE ${where}`,
			tenantId,
		),
	]);

	return {
		baselines: rows.map(parseBaselineRow),
		total: countRows[0]?.c || 0,
	};
}

export async function resetBaseline(tenantId: string, upn: string): Promise<void> {
	await run(
		`DELETE FROM ${ACCOUNT_BASELINES_TABLE} WHERE ${tenantPredicate(tenantId)} AND upn = '${esc(upn)}'`,
		tenantId,
	);
}

function parseBaselineRow(row: Record<string, unknown>): AccountBaseline {
	return {
		databaseConfigId: String(row.database_config_id || ""),
		upn: String(row.upn || ""),
		isServiceAccount: row.is_service_account === 1,
		learningStarted: new Date(String(row.learning_started)),
		learningEnded: row.learning_ended ? new Date(String(row.learning_ended)) : null,
		observationCount: Number(row.observation_count || 0),
		knownIps: safeJsonArray(row.known_ips),
		knownCountries: safeJsonArray(row.known_countries),
		knownCities: safeJsonArray(row.known_cities),
		knownDevices: safeJsonArray(row.known_devices),
		knownUserAgents: safeJsonArray(row.known_user_agents),
		knownClientApps: safeJsonArray(row.known_client_apps),
		hourHistogram: safeJsonArray(row.hour_histogram).map(Number),
		weekdayHistogram: safeJsonArray(row.weekday_histogram).map(Number),
		avgLoginsPerDay: Number(row.avg_logins_per_day || 0),
		maxLoginsPerDay: Number(row.max_logins_per_day || 0),
		avgFailedPerDay: Number(row.avg_failed_per_day || 0),
		maxFailedPerDay: Number(row.max_failed_per_day || 0),
		status: (row.status as BaselineStatus) || "learning",
		updatedAt: new Date(String(row.updated_at)),
	};
}

function safeJsonArray(value: unknown): string[] {
	if (typeof value !== "string") return [];
	try {
		const parsed = JSON.parse(value);
		return Array.isArray(parsed) ? parsed.map(String) : [];
	} catch {
		return [];
	}
}
