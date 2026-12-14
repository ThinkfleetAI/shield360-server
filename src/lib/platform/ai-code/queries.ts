import { connectorDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { escape } from "@/lib/platform/coding-agents/query-builders";
import { REWORK_TIERS, type ReworkTier } from "./classify";
import { reworkCost, type AiCodeSettings } from "./settings";
import { AI_CODE_FINDINGS_TABLE, AI_CODE_PROVENANCE_TABLE, AI_CODE_REWORK_TABLE } from "./tables";

// What the page reads. Every figure here is built from the four tables and
// the project's settings; nothing is estimated at read time except the hours
// and money, which the settings say how to derive.

export type AiCodeWindow = { since: Date; until: Date };

export type AiCodeSummary = {
	aiLinesWritten: number;
	aiSessions: number;
	aiLinesReworked: number;
	aiLinesChurned: number;
	reworkEvents: Record<ReworkTier, number>;
	agentFixEvents: number;
	reworkRate: number | null;
	/** Measured editor time plus the per-line estimate for the rest. */
	reworkHours: number;
	/** The part of reworkHours measured from the collector's application activity. */
	reworkHoursMeasured: number;
	/** Share of reworked lines whose effort was measured rather than assumed. */
	measuredShare: number | null;
	reworkCost: number | null;
	findings: { agent: number; human: number };
	findingsByDriver: Array<{ driver: string; agent: number; human: number }>;
	/** SHIELD: reworkHours per repository, measured where it could be and estimated per line for the rest (as the total). */
	repos: Array<{ repoKey: string; aiLinesWritten: number; aiLinesReworked: number; reworkEvents: number; findings: number; reworkHours: number }>;
	settings: AiCodeSettings;
};

export type ReworkRow = {
	repo_key: string;
	commit_sha: string;
	file_path: string;
	committed_at: string;
	author_kind: string;
	author_login: string;
	tier: string;
	signal: string;
	commit_title: string;
	commit_url: string;
	ai_lines_changed: number;
	human_lines_added: number;
	agent_lines_added: number;
	session_ids: string[];
	vendors: string[];
	ai_authors: string[];
	ai_models: string[];
	ai_permission_modes: string[];
	hours_since_ai_write: number;
	edit_trace_id: string;
	edit_span_id: string;
	measured_minutes: number;
	measured_user: string;
};

export type CostFindingRow = {
	repo_key: string;
	commit_sha: string;
	file_path: string;
	line: number;
	rule_id: string;
	cost_driver: string;
	severity: string;
	title: string;
	author_kind: string;
	session_id: string;
	edit_trace_id: string;
	edit_span_id: string;
	excerpt: string;
	committed_at: string;
};

function chTime(value: Date): string {
	return value.toISOString().slice(0, 23).replace("T", " ");
}

function between(column: string, window: AiCodeWindow): string {
	return `${column} >= parseDateTime64BestEffort('${chTime(window.since)}', 3) AND ${column} <= parseDateTime64BestEffort('${chTime(window.until)}', 3)`;
}

async function rows<T>(tenantId: string, query: string): Promise<T[]> {
	const { data, err } = await connectorDataCollector({ query }, "query", tenantId);
	if (err) {
		if (isMissingTable(err)) return [];
		throw new Error(typeof err === "string" ? err : "The AI code query failed.");
	}
	return (Array.isArray(data) ? data : []) as T[];
}

const num = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : 0);

export async function summariseAiCode(tenantId: string, window: AiCodeWindow, settings: AiCodeSettings): Promise<AiCodeSummary> {
	const tenant = tenantPredicate(tenantId);

	const [written, rework, findings, drivers, perRepoWritten, perRepoRework, perRepoFindings] = await Promise.all([
		rows<{ lines: unknown; sessions: unknown }>(
			tenantId,
			`SELECT uniqExact(repo_key, file_path, fingerprint) AS lines, uniqExact(session_id) AS sessions
			FROM ${AI_CODE_PROVENANCE_TABLE}
			WHERE ${tenant} AND decision != 'reject' AND ${between("written_at", window)}`
		),
		rows<{ author_kind: string; tier: string; events: unknown; lines: unknown; minutes_measured: unknown; measured_lines: unknown }>(
			tenantId,
			// Not "AS measured_minutes": ClickHouse resolves an alias before a column
			// of the same name, so the sumIf below would read the sum and fail with
			// an aggregate inside an aggregate.
			`SELECT author_kind, tier, count() AS events, sum(ai_lines_changed) AS lines,
				sum(measured_minutes) AS minutes_measured, sumIf(ai_lines_changed, measured_minutes > 0) AS measured_lines
			FROM ${AI_CODE_REWORK_TABLE} FINAL
			WHERE ${tenant} AND ${between("committed_at", window)}
			GROUP BY author_kind, tier`
		),
		rows<{ author_kind: string; findings: unknown }>(
			tenantId,
			`SELECT author_kind, count() AS findings
			FROM ${AI_CODE_FINDINGS_TABLE} FINAL
			WHERE ${tenant} AND ${between("committed_at", window)}
			GROUP BY author_kind`
		),
		rows<{ cost_driver: string; author_kind: string; findings: unknown }>(
			tenantId,
			`SELECT cost_driver, author_kind, count() AS findings
			FROM ${AI_CODE_FINDINGS_TABLE} FINAL
			WHERE ${tenant} AND ${between("committed_at", window)}
			GROUP BY cost_driver, author_kind`
		),
		rows<{ repo_key: string; lines: unknown }>(
			tenantId,
			`SELECT repo_key, uniqExact(file_path, fingerprint) AS lines
			FROM ${AI_CODE_PROVENANCE_TABLE}
			WHERE ${tenant} AND decision != 'reject' AND ${between("written_at", window)}
			GROUP BY repo_key`
		),
		rows<{ repo_key: string; events: unknown; lines: unknown; minutes_measured?: unknown; measured_lines?: unknown }>(
			tenantId,
			`SELECT repo_key, count() AS events, sum(ai_lines_changed) AS lines,
				sum(measured_minutes) AS minutes_measured, sumIf(ai_lines_changed, measured_minutes > 0) AS measured_lines
			FROM ${AI_CODE_REWORK_TABLE} FINAL
			WHERE ${tenant} AND author_kind = 'human' AND tier IN ('high', 'medium') AND ${between("committed_at", window)}
			GROUP BY repo_key`
		),
		rows<{ repo_key: string; findings: unknown }>(
			tenantId,
			`SELECT repo_key, count() AS findings
			FROM ${AI_CODE_FINDINGS_TABLE} FINAL
			WHERE ${tenant} AND author_kind = 'agent' AND ${between("committed_at", window)}
			GROUP BY repo_key`
		),
	]);

	const reworkEvents: Record<ReworkTier, number> = { high: 0, medium: 0, low: 0 };
	let aiLinesReworked = 0;
	let aiLinesChurned = 0;
	let agentFixEvents = 0;
	let measuredMinutes = 0;
	let measuredLines = 0;
	for (const row of rework) {
		if (row.author_kind === "agent") {
			agentFixEvents += num(row.events);
			continue;
		}
		const tier = row.tier as ReworkTier;
		if (!REWORK_TIERS.includes(tier)) continue;
		reworkEvents[tier] += num(row.events);
		if (tier === "low") {
			aiLinesChurned += num(row.lines);
			continue;
		}
		aiLinesReworked += num(row.lines);
		measuredMinutes += num(row.minutes_measured);
		measuredLines += num(row.measured_lines);
	}

	const aiLinesWritten = num(written[0]?.lines);
	// Measured where the collector saw the author at work; the per-line
	// estimate only for the lines it did not.
	const estimated = reworkCost(settings, Math.max(0, aiLinesReworked - measuredLines));
	const reworkHours = measuredMinutes / 60 + estimated.hours;
	const cost = { hours: reworkHours, cost: settings.hourlyRate > 0 ? reworkHours * settings.hourlyRate : null };
	const driverMap = new Map<string, { driver: string; agent: number; human: number }>();
	for (const row of drivers) {
		const entry = driverMap.get(row.cost_driver) || { driver: row.cost_driver, agent: 0, human: 0 };
		if (row.author_kind === "agent") entry.agent += num(row.findings);
		else entry.human += num(row.findings);
		driverMap.set(row.cost_driver, entry);
	}

	const repoMap = new Map<string, AiCodeSummary["repos"][number]>();
	const repoEntry = (key: string) => {
		const entry = repoMap.get(key) || { repoKey: key, aiLinesWritten: 0, aiLinesReworked: 0, reworkEvents: 0, findings: 0, reworkHours: 0 };
		repoMap.set(key, entry);
		return entry;
	};
	for (const row of perRepoWritten) repoEntry(row.repo_key).aiLinesWritten = num(row.lines);
	for (const row of perRepoRework) {
		const entry = repoEntry(row.repo_key);
		entry.aiLinesReworked = num(row.lines);
		entry.reworkEvents = num(row.events);
		const lines = num(row.lines);
		const measured = Math.min(lines, num(row.measured_lines));
		entry.reworkHours = num(row.minutes_measured) / 60 + reworkCost(settings, Math.max(0, lines - measured)).hours;
	}
	for (const row of perRepoFindings) repoEntry(row.repo_key).findings = num(row.findings);

	return {
		aiLinesWritten,
		aiSessions: num(written[0]?.sessions),
		aiLinesReworked,
		aiLinesChurned,
		reworkEvents,
		agentFixEvents,
		reworkRate: aiLinesWritten > 0 ? Math.min(1, aiLinesReworked / aiLinesWritten) : null,
		reworkHours: cost.hours,
		reworkHoursMeasured: measuredMinutes / 60,
		measuredShare: aiLinesReworked > 0 ? Math.min(1, measuredLines / aiLinesReworked) : null,
		reworkCost: cost.cost,
		findings: {
			agent: num(findings.find((row) => row.author_kind === "agent")?.findings),
			human: num(findings.find((row) => row.author_kind === "human")?.findings),
		},
		findingsByDriver: Array.from(driverMap.values()).sort((a, b) => b.agent + b.human - (a.agent + a.human)),
		repos: Array.from(repoMap.values()).sort((a, b) => b.aiLinesReworked - a.aiLinesReworked),
		settings,
	};
}

export type ScorecardDimension = "vendor" | "model" | "permission_mode" | "person";

export type ScorecardRow = {
	dimension: ScorecardDimension;
	key: string;
	aiLinesWritten: number;
	aiLinesReworked: number;
	reworkEvents: number;
	reworkRate: number | null;
};

const SCORECARD_DIMENSIONS: Array<{ dimension: ScorecardDimension; written: string; reworked: string }> = [
	{ dimension: "vendor", written: "vendor", reworked: "arrayJoin(vendors)" },
	{ dimension: "model", written: "model", reworked: "arrayJoin(ai_models)" },
	{ dimension: "permission_mode", written: "permission_mode", reworked: "arrayJoin(ai_permission_modes)" },
	{ dimension: "person", written: "user_name", reworked: "arrayJoin(ai_authors)" },
];

/**
 * Rework rate by vendor, by model and by permission mode. Written lines come
 * from the ledger; reworked lines from the high and medium rework events by
 * people. A line reworked in a commit that touched two sessions' lines is
 * counted against each session's model, which overstates a little and is
 * consistent across keys.
 */
export async function scorecardAiCode(tenantId: string, window: AiCodeWindow): Promise<ScorecardRow[]> {
	const tenant = tenantPredicate(tenantId);
	// SHIELD: the dimensions are read together, not one after another (four
	// round trips each waiting on the last made this the executive summary's
	// slowest read); the rows come back in the same order.
	const perDimension = await Promise.all(SCORECARD_DIMENSIONS.map(async (dim) => {
		const [written, reworked] = await Promise.all([
			rows<{ key: string; lines: unknown }>(
				tenantId,
				`SELECT ${dim.written} AS key, uniqExact(repo_key, file_path, fingerprint) AS lines
				FROM ${AI_CODE_PROVENANCE_TABLE}
				WHERE ${tenant} AND decision != 'reject' AND ${between("written_at", window)}
				GROUP BY key`
			),
			rows<{ key: string; lines: unknown; events: unknown }>(
				tenantId,
				`SELECT ${dim.reworked} AS key, sum(ai_lines_changed) AS lines, count() AS events
				FROM ${AI_CODE_REWORK_TABLE} FINAL
				WHERE ${tenant} AND author_kind = 'human' AND tier IN ('high', 'medium') AND ${between("committed_at", window)}
				GROUP BY key`
			),
		]);
		const keys = new Map<string, ScorecardRow>();
		const entry = (key: string) => {
			const k = key || "unknown";
			const row = keys.get(k) || { dimension: dim.dimension, key: k, aiLinesWritten: 0, aiLinesReworked: 0, reworkEvents: 0, reworkRate: null };
			keys.set(k, row);
			return row;
		};
		for (const row of written) entry(row.key).aiLinesWritten = num(row.lines);
		for (const row of reworked) {
			const e = entry(row.key);
			e.aiLinesReworked = num(row.lines);
			e.reworkEvents = num(row.events);
		}
		for (const row of Array.from(keys.values())) {
			row.reworkRate = row.aiLinesWritten > 0 ? Math.min(1, row.aiLinesReworked / row.aiLinesWritten) : null;
		}
		return Array.from(keys.values()).sort((a, b) => b.aiLinesWritten - a.aiLinesWritten);
	}));
	return perDimension.flat();
}

export function parseTier(value: unknown): ReworkTier | undefined {
	return REWORK_TIERS.includes(value as ReworkTier) ? (value as ReworkTier) : undefined;
}

export async function listRework(
	tenantId: string,
	window: AiCodeWindow,
	options: { repoKey?: string; tier?: ReworkTier; authorKind?: "agent" | "human"; limit?: number } = {}
): Promise<ReworkRow[]> {
	const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));
	// SHIELD: "t.committed_at", the column: the select list's toString(...) AS
	// committed_at alias would otherwise win, and a string is not a time.
	const filters = [tenantPredicate(tenantId), between("t.committed_at", window)];
	if (options.repoKey) filters.push(`repo_key = '${escape(options.repoKey)}'`);
	if (options.tier) filters.push(`tier = '${options.tier}'`);
	if (options.authorKind) filters.push(`author_kind = '${options.authorKind}'`);
	return rows<ReworkRow>(
		tenantId,
		`SELECT repo_key, commit_sha, file_path, toString(committed_at) AS committed_at, author_kind, author_login, tier, signal,
			commit_title, commit_url, ai_lines_changed, human_lines_added, agent_lines_added, session_ids, vendors, ai_authors, ai_models, ai_permission_modes, hours_since_ai_write,
			edit_trace_id, edit_span_id, measured_minutes, measured_user
		FROM ${AI_CODE_REWORK_TABLE} AS t FINAL
		WHERE ${filters.join(" AND ")}
		ORDER BY multiIf(tier = 'high', 0, tier = 'medium', 1, 2) ASC, t.committed_at DESC
		LIMIT ${limit}`
	);
}

export async function listCostFindings(
	tenantId: string,
	window: AiCodeWindow,
	options: { repoKey?: string; authorKind?: "agent" | "human"; limit?: number } = {}
): Promise<CostFindingRow[]> {
	const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));
	// SHIELD: the column, not the toString(...) alias (see listRework).
	const filters = [tenantPredicate(tenantId), between("t.committed_at", window)];
	if (options.repoKey) filters.push(`repo_key = '${escape(options.repoKey)}'`);
	if (options.authorKind) filters.push(`author_kind = '${options.authorKind}'`);
	return rows<CostFindingRow>(
		tenantId,
		`SELECT repo_key, commit_sha, file_path, line, rule_id, cost_driver, severity, title, author_kind, session_id, edit_trace_id, edit_span_id, excerpt, toString(committed_at) AS committed_at
		FROM ${AI_CODE_FINDINGS_TABLE} AS t FINAL
		WHERE ${filters.join(" AND ")}
		ORDER BY multiIf(severity = 'high', 0, severity = 'medium', 1, 2) ASC, t.committed_at DESC
		LIMIT ${limit}`
	);
}

/** The time window a request asked for, defaulting to the last 30 days. */
export function windowFrom(body: unknown, defaultDays = 30): AiCodeWindow {
	const raw = (body && typeof body === "object" ? (body as { timeLimit?: { start?: unknown; end?: unknown } }).timeLimit : undefined) || {};
	const until = new Date(String(raw.end || ""));
	const since = new Date(String(raw.start || ""));
	const end = Number.isNaN(until.getTime()) ? new Date() : until;
	const start = Number.isNaN(since.getTime()) ? new Date(end.getTime() - defaultDays * 86400000) : since;
	return { since: start, until: end };
}
