import { getRequestHeaders } from "@/utils/api";
import type { AdaptiveStats, RedTeamCell, RedTeamRecord, RollUpRow, SeverityKey } from "@/lib/agent-tests/red-team-record";

// Requests from the Agent tests pages. Kept apart from the telemetry fetch
// helpers so a validation failure's list of issues reaches the form, and so
// nothing here is cached.

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; err: string; issues?: string[] };

export async function api<T>(url: string, method: "GET" | "POST" | "PUT" | "DELETE" = "GET", body?: unknown): Promise<ApiResult<T>> {
	try {
		const res = await fetch(url, {
			method,
			headers: getRequestHeaders(body !== undefined ? { "Content-Type": "application/json" } : undefined),
			...(body !== undefined ? { body: JSON.stringify(body) } : {}),
			cache: "no-store",
		});
		const text = await res.text();
		let parsed: any = null;
		try {
			parsed = text ? JSON.parse(text) : null;
		} catch {
			parsed = null;
		}
		if (!res.ok) {
			return { ok: false, status: res.status, err: parsed?.err || parsed?.error || `${res.status}`, issues: Array.isArray(parsed?.issues) ? parsed.issues : undefined };
		}
		return { ok: true, data: (parsed?.data ?? null) as T };
	} catch (error) {
		return { ok: false, status: 0, err: error instanceof Error ? error.message : String(error) };
	}
}

export type ModelSpec = { provider: string; model: string; vaultKey: string };

export type Target = {
	id: string;
	name: string;
	kind: "http" | "gateway_agent" | "prompt";
	settings: Record<string, any>;
	suiteCount?: number;
	updatedAt?: string;
};

export type RunSummary = {
	id: string;
	status: string;
	passRate: number | null;
	regressions: number;
	total: number;
	passed: number;
	finishedAt: string | null;
};

export type Suite = {
	id: string;
	name: string;
	description: string;
	builtinKey: string | null;
	target: { id: string; name: string; kind: string } | null;
	schedule: string | null;
	nextRunAt: string | null;
	enabled: boolean;
	latestRun: RunSummary | null;
	activeRun: { id: string; status: string } | null;
};

export type SuiteDetail = {
	id: string;
	name: string;
	description: string;
	config: string;
	targetId: string | null;
	schedule: string | null;
	enabled: boolean;
	builtinKey: string | null;
};

export type LibrarySuite = { key: string; name: string; description: string; category: string; modelGraded: boolean; yaml: string };

export type RunRow = {
	id: string;
	suiteId: string;
	suite: { name: string };
	trigger: string;
	status: string;
	total: number;
	passed: number;
	failed: number;
	errored: number;
	passRate: number | null;
	regressions: number;
	tokens: number;
	costUsd: number | null;
	ciContext: Record<string, string>;
	/** SHIELD: a red-team pass's options and counts; null for a plain run. */
	redTeam?: RedTeamRecord | null;
	queuedAt: string;
	startedAt: string | null;
	finishedAt: string | null;
};

export type ResultAssertion = { pass: boolean; score: number | null; reason: string; assertion: { type: string; value?: unknown; metric?: string } | null };

export type RunResult = {
	id: string;
	testKey: string;
	description: string;
	outcome: "pass" | "fail" | "error";
	score: number | null;
	error: string | null;
	assertions: ResultAssertion[];
	transcript: { vars?: Record<string, unknown>; output?: string; toolCalls?: { name: string; args: unknown }[]; detail?: any };
	latencyMs: number | null;
	tokens: number | null;
	category: string | null;
	/** SHIELD: in a red-team pass, the strategy that made the test ("basic" for the base test). */
	strategy?: string | null;
};

export type RunDetail = RunRow & {
	suite: { id: string; name: string };
	error: string | null;
	regressedTests: { testKey: string; description: string }[];
	previousRunId: string | null;
	runnerVersion: string | null;
	results: RunResult[];
	config: string;
};

export type Summary = {
	summary: { suites: number; tested: number; passRate: number | null; regressed: number; lastRunAt: string | null };
	series: { runId: string; suiteId: string; suiteName: string; at: string; passRate: number; regressions: number }[];
};

// SHIELD: agent tests red teaming — the Red team tab's report (lib/agent-tests/red-team.ts).
export type RedTeamRunSummary = {
	runId: string;
	suiteId: string;
	suiteName: string;
	status: string;
	trigger: string;
	finishedAt: string | null;
	total: number;
	passed: number;
	failed: number;
	errored: number;
	passRate: number | null;
	strategies: string[];
	seed: number;
	maxVariantsPerTest: number;
	baseTests: number | null;
	variants: number | null;
	failedBySeverity: Record<SeverityKey, number>;
	generated: { attacksPerTest: number } | null;
	multiTurn: { strategies: string[]; maxTurns: number } | null;
	attackerModel: string | null;
	adaptive: AdaptiveStats | null;
};

export type RedTeamTargetReport = {
	id: string;
	name: string;
	kind: string;
	lastRedTeamAt: string | null;
	current: boolean;
	runs: RedTeamRunSummary[];
	cells: RedTeamCell[];
	byCategory: RollUpRow[];
	byStrategy: RollUpRow[];
	bySource: RollUpRow[];
	failedBySeverity: Record<SeverityKey, number>;
	active: number;
};

export type RedTeamReport = { recencyDays: number; attacker: { configured: boolean; model: string | null }; targets: RedTeamTargetReport[] };

export type Options = {
	agents: { id: string; name: string; grantCount: number }[];
	prompts: { id: string; name: string; latestVersion: string }[];
	providers: string[];
};

export const percent = (value: number | null | undefined) => (value === null || value === undefined ? "—" : `${Math.round(value * 1000) / 10}%`);

export const when = (value: string | null | undefined) => {
	if (!value) return "—";
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
};

export const MODEL_GRADED_TYPES = ["llm-rubric", "g-eval", "factuality", "model-graded-closedqa"];

export function isModelGradedType(type: string | undefined): boolean {
	if (!type) return false;
	return MODEL_GRADED_TYPES.includes(type.startsWith("not-") ? type.slice(4) : type);
}
