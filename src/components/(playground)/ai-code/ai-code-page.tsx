"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ArrowUpRight, GitCompareArrows, Play, SlidersHorizontal } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import AiCodeSettingsDialog, { type AiCodeSettingsValue } from "./ai-code-settings-dialog";
// SHIELD: net value of AI code.
import AiCodeValuePanel from "./ai-code-value-panel";
import type { AiCodeNetValue } from "@/lib/platform/ai-code/net-value";
import { effortMethod as describeEffort, hourlyRate } from "./effort-method";

// Agent-written code that people later had to fix.
//
// The page reads in this order: the assumptions the money is built from, the
// figures, then the rows behind them. Every figure names its method, because
// the number a CFO repeats is the one that has to survive being questioned.

type Summary = {
	aiLinesWritten: number;
	aiSessions: number;
	aiLinesReworked: number;
	aiLinesChurned: number;
	reworkEvents: { high: number; medium: number; low: number };
	agentFixEvents: number;
	reworkRate: number | null;
	reworkHours: number;
	reworkHoursMeasured: number;
	measuredShare: number | null;
	reworkCost: number | null;
	findings: { agent: number; human: number };
	findingsByDriver: Array<{ driver: string; agent: number; human: number }>;
	repos: Array<{ repoKey: string; aiLinesWritten: number; aiLinesReworked: number; reworkEvents: number; findings: number }>;
	settings: AiCodeSettingsValue;
};

type ReworkRow = {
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

type FindingRow = {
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

type ScorecardRow = {
	dimension: "vendor" | "model" | "permission_mode";
	key: string;
	aiLinesWritten: number;
	aiLinesReworked: number;
	reworkEvents: number;
	reworkRate: number | null;
};

type AttestationRow = {
	repo_key: string;
	commit_sha: string;
	committed_at: string;
	key_id: string;
	added_lines: number;
	agent_lines: number;
	sessions: number;
};

type Attestations = { rows: AttestationRow[]; keyId: string | null; publicKeyPem: string | null };

type RepoStatus = {
	connectorId: string;
	name: string;
	repoKey: string | null;
	state: { at?: string; ok?: boolean; message?: string; lastWalkedAt?: string; commitsWalked?: number; pullsChecked?: number; pullsMessage?: string };
};

type WalkOutcome = { ok: boolean; repoKey: string | null; message: string; commitsWalked: number; reworkRows: number };

const WINDOW_DAYS = 30;

const HEADER_TONE =
	"border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-900 dark:bg-violet-950 dark:text-violet-300";

const TIER_STYLES: Record<string, string> = {
	high: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
	medium: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
	low: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300",
};

const SEVERITY_STYLES: Record<string, string> = {
	high: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
	medium: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
	low: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300",
};

function windowBody(extra: Record<string, unknown> = {}) {
	const end = new Date();
	const start = new Date(end.getTime() - WINDOW_DAYS * 86400000);
	return { timeLimit: { start: start.toISOString(), end: end.toISOString() }, ...extra };
}

function shortRepo(repoKey: string): string {
	return repoKey.replace(/^github\.com\//, "");
}

function shortSha(sha: string): string {
	return sha.slice(0, 7);
}

function whenLabel(value: string | undefined): string {
	if (!value) return "";
	const date = new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
	if (Number.isNaN(date.getTime())) return value;
	return date.toLocaleString();
}

function percent(value: number | null): string {
	if (value === null) return "—";
	return `${(value * 100).toFixed(1)}%`;
}

// SHIELD: in dollars, as the executive summary shows the same rework cost.
function money(value: number): string {
	return value.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

function tierLabel(tier: string): string {
	const m = getMessage();
	if (tier === "high") return m.AI_CODE_TIER_HIGH;
	if (tier === "medium") return m.AI_CODE_TIER_MEDIUM;
	return m.AI_CODE_TIER_LOW;
}

function signalLabel(signal: string): string {
	const m = getMessage();
	if (signal === "revert") return m.AI_CODE_SIGNAL_REVERT;
	if (signal === "fix_message") return m.AI_CODE_SIGNAL_FIX_MESSAGE;
	if (signal === "issue_ref") return m.AI_CODE_SIGNAL_ISSUE_REF;
	return m.AI_CODE_SIGNAL_CHURN;
}

function driverLabel(driver: string): string {
	const m = getMessage();
	switch (driver) {
		case "db_iops":
			return m.AI_CODE_DRIVER_DB_IOPS;
		case "memory":
			return m.AI_CODE_DRIVER_MEMORY;
		case "compute":
			return m.AI_CODE_DRIVER_COMPUTE;
		case "egress":
			return m.AI_CODE_DRIVER_EGRESS;
		case "log_ingest":
			return m.AI_CODE_DRIVER_LOG_INGEST;
		case "storage":
			return m.AI_CODE_DRIVER_STORAGE;
		default:
			return driver;
	}
}

function authorLabel(kind: string): string {
	const m = getMessage();
	return kind === "agent" ? m.AI_CODE_AUTHOR_AGENT : m.AI_CODE_AUTHOR_HUMAN;
}

/** How the effort figure was arrived at: measured where the collector saw the author, assumed for the rest. */
function effortMethod(data: Pick<Summary, "measuredShare" | "reworkHoursMeasured">, settings: AiCodeSettingsValue): string {
	return describeEffort(data.measuredShare, data.reworkHoursMeasured, settings.minutesPerLine);
}

/** Where the edit that wrote the lines opens: the trace, on that edit's span. */
function editHref(spanId: string, traceId: string): string | null {
	if (!spanId) return null;
	const params = new URLSearchParams({ from: "ai-code" });
	if (traceId) params.set("traceId", traceId);
	return `/telemetry/traces/${encodeURIComponent(spanId)}?${params.toString()}`;
}

/** SHIELD: page standard — `target` is the section of this page the number comes from; the tile scrolls there. */
function Tile({ label, value, help, tone, target }: { label: string; value: string; help: string; tone?: string; target?: string }) {
	const body = (
		<>
			<p className="text-xs text-stone-500 dark:text-stone-400">{label}</p>
			<p className={`mt-1 text-2xl font-semibold ${tone || "text-stone-900 dark:text-stone-100"}`}>{value}</p>
			<p className="text-xs text-stone-500 dark:text-stone-400">{help}</p>
		</>
	);
	if (!target) return <div className="rounded-md border border-stone-200 dark:border-stone-700 p-3">{body}</div>;
	return (
		<button
			type="button"
			aria-label={getMessage().TILE_OPEN(label)}
			onClick={() => document.getElementById(target)?.scrollIntoView?.({ behavior: "smooth", block: "start" })}
			className="rounded-md border border-stone-200 p-3 text-left transition-shadow hover:border-stone-300 hover:shadow-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-stone-950 dark:border-stone-700 dark:hover:border-stone-600 dark:focus-visible:ring-stone-300"
		>
			{body}
		</button>
	);
}

function SectionTitle({ title, help, id }: { title: string; help: string; id?: string }) {
	return (
		<div id={id} className={id ? "scroll-mt-4" : undefined}>
			<h2 className="text-sm font-semibold text-stone-800 dark:text-stone-200">{title}</h2>
			<p className="text-xs text-stone-500 dark:text-stone-400">{help}</p>
		</div>
	);
}

const TH = "text-left font-medium px-3 py-2";
const TD = "px-3 py-2 align-top";

const SCORECARD_DIMENSIONS: Array<{ dimension: ScorecardRow["dimension"]; label: string }> = [
	{ dimension: "vendor", label: getMessage().AI_CODE_DIM_VENDOR },
	{ dimension: "model", label: getMessage().AI_CODE_DIM_MODEL },
	{ dimension: "permission_mode", label: getMessage().AI_CODE_DIM_PERMISSION_MODE },
];

function rateTone(rate: number | null): string {
	if (rate === null) return "text-stone-500 dark:text-stone-400";
	if (rate >= 0.2) return "text-red-700 dark:text-red-300";
	if (rate >= 0.1) return "text-amber-700 dark:text-amber-300";
	return "text-stone-800 dark:text-stone-200";
}

function ScorecardTable({ title, rows }: { title: string; rows: ScorecardRow[] }) {
	const m = getMessage();
	return (
		<div className="rounded-md border border-stone-200 dark:border-stone-700 overflow-hidden">
			<table className="w-full text-sm">
				<thead className="bg-stone-50 dark:bg-stone-900 text-stone-500 dark:text-stone-400">
					<tr>
						<th className={TH}>{title}</th>
						<th className={`${TH} text-right`}>{m.AI_CODE_COL_WRITTEN}</th>
						<th className={`${TH} text-right`}>{m.AI_CODE_COL_REWORKED}</th>
						<th className={`${TH} text-right`}>{m.AI_CODE_COL_RATE}</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => (
						<tr key={row.key} className="border-t border-stone-200 dark:border-stone-700">
							<td className={`${TD} font-medium text-stone-800 dark:text-stone-200`}>{row.key}</td>
							<td className={`${TD} text-right`}>{row.aiLinesWritten.toLocaleString()}</td>
							<td className={`${TD} text-right`}>{row.aiLinesReworked.toLocaleString()}</td>
							<td className={`${TD} text-right font-medium ${rateTone(row.reworkRate)}`}>{percent(row.reworkRate)}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function AiCodePage() {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const [settingsOpen, setSettingsOpen] = useState(false);
	// SHIELD: drill-down (E18) — ?repo= and ?driver= narrow the rework and findings to one repository or cost driver; rows set them too.
	const [repoFilter, setRepoFilter] = useState(() => (typeof window === "undefined" ? "" : (new URLSearchParams(window.location.search).get("repo") || "").slice(0, 300)));
	const [driverFilter, setDriverFilter] = useState(() => (typeof window === "undefined" ? "" : (new URLSearchParams(window.location.search).get("driver") || "").slice(0, 100)));

	const summary = useFetchWrapper<Summary>();
	const rework = useFetchWrapper<ReworkRow[]>();
	const findings = useFetchWrapper<FindingRow[]>();
	const repos = useFetchWrapper<RepoStatus[]>();
	const scorecard = useFetchWrapper<ScorecardRow[]>();
	const attestations = useFetchWrapper<Attestations>();
	const run = useFetchWrapper<WalkOutcome[]>();
	const value = useFetchWrapper<AiCodeNetValue>();

	const failure = useCallback(
		(id: string) => (err?: string) => toast.error(err || m.AI_CODE_LOAD_FAILED, { id }),
		[m.AI_CODE_LOAD_FAILED]
	);

	const load = useCallback(() => {
		summary.fireRequest({ url: "/api/ai-code/summary", requestType: "POST", body: JSON.stringify(windowBody()), responseDataKey: "data", failureCb: failure("ai-code-summary") });
		rework.fireRequest({ url: "/api/ai-code/rework", requestType: "POST", body: JSON.stringify(windowBody({ limit: 200 })), responseDataKey: "data", failureCb: failure("ai-code-rework") });
		findings.fireRequest({ url: "/api/ai-code/findings", requestType: "POST", body: JSON.stringify(windowBody({ limit: 200 })), responseDataKey: "data", failureCb: failure("ai-code-findings") });
		repos.fireRequest({ url: "/api/ai-code/repos", requestType: "GET", responseDataKey: "data", failureCb: failure("ai-code-repos") });
		scorecard.fireRequest({ url: "/api/ai-code/scorecard", requestType: "POST", body: JSON.stringify(windowBody()), responseDataKey: "data", failureCb: failure("ai-code-scorecard") });
		attestations.fireRequest({ url: "/api/ai-code/attestations", requestType: "POST", body: JSON.stringify(windowBody()), responseDataKey: "data", failureCb: failure("ai-code-attestations") });
		// SHIELD: net value of AI code; its own error state, no toast.
		value.fireRequest({ url: "/api/ai-code/value", requestType: "POST", body: JSON.stringify(windowBody()), responseDataKey: "data" });
		// fireRequest identities change per render in this hook, so the
		// callbacks are intentionally not dependencies.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	const runNow = useCallback(() => {
		run.fireRequest({
			url: "/api/ai-code/run",
			requestType: "POST",
			body: JSON.stringify({}),
			responseDataKey: "data",
			successCb: (outcomes: WalkOutcome[]) => {
				const list = Array.isArray(outcomes) ? outcomes : [];
				const failed = list.filter((outcome) => !outcome.ok);
				if (failed.length) {
					toast.error(failed.map((outcome) => `${outcome.repoKey ? shortRepo(outcome.repoKey) : "?"}: ${outcome.message}`).join("\n"), { id: "ai-code-run" });
				} else {
					toast.success(
						m.AI_CODE_RUN_DONE(
							list.length,
							list.reduce((sum, outcome) => sum + outcome.commitsWalked, 0),
							list.reduce((sum, outcome) => sum + outcome.reworkRows, 0)
						),
						{ id: "ai-code-run" }
					);
				}
				load();
			},
			failureCb: (err?: string) => toast.error(err || m.AI_CODE_RUN_FAILED, { id: "ai-code-run" }),
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [load]);

	useEffect(() => {
		if (pingStatus !== "pending") load();
	}, [pingStatus, load]);

	const data = summary.data && typeof summary.data === "object" ? summary.data : null;
	const reworkRows = (Array.isArray(rework.data) ? rework.data : []).filter((r) => !repoFilter || r.repo_key === repoFilter);
	const findingRows = (Array.isArray(findings.data) ? findings.data : []).filter((r) => (!repoFilter || r.repo_key === repoFilter) && (!driverFilter || r.cost_driver === driverFilter));
	const repoRows = Array.isArray(repos.data) ? repos.data : [];
	const scorecardRows = Array.isArray(scorecard.data) ? scorecard.data : [];
	const attested = attestations.data && typeof attestations.data === "object" ? attestations.data : null;
	const attestationRows = Array.isArray(attested?.rows) ? attested!.rows : [];
	const settings = data?.settings ?? null;
	const pickRepo = (key: string) => {
		setRepoFilter((cur) => (cur === key ? "" : key));
		document.getElementById("ai-code-rework")?.scrollIntoView({ behavior: "smooth", block: "start" });
	};
	const pickDriver = (driver: string) => {
		setDriverFilter((cur) => (cur === driver ? "" : driver));
		document.getElementById("ai-code-findings")?.scrollIntoView({ behavior: "smooth", block: "start" });
	};

	const empty = useMemo(
		() => !data || (data.aiLinesWritten === 0 && reworkRows.length === 0 && findingRows.length === 0),
		[data, reworkRows.length, findingRows.length]
	);

	return (
		<div className="flex flex-col w-full h-full">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_DEVELOP}
				title={m.FEATURE_AI_CODE}
				description={m.AI_CODE_DESCRIPTION}
				icon={<GitCompareArrows className="h-4 w-4" />}
				tone={HEADER_TONE}
				actions={
					<>
						<Badge variant="outline">{m.AI_CODE_WINDOW_LABEL}</Badge>
						<FeatureAccess access="ai_code.configure" hideWhenDenied>
							<Button size="sm" variant="outline" onClick={() => setSettingsOpen(true)}>
								<SlidersHorizontal className="w-3.5 h-3.5 mr-2" />
								{m.AI_CODE_SETTINGS}
							</Button>
						</FeatureAccess>
						<FeatureAccess access="ai_code.run" hideWhenDenied>
							<Button size="sm" onClick={runNow} disabled={run.isLoading || repoRows.length === 0}>
								<Play className="w-3.5 h-3.5 mr-2" />
								{run.isLoading ? m.AI_CODE_RUNNING : m.AI_CODE_RUN_NOW}
							</Button>
						</FeatureAccess>
					</>
				}
			/>

			<div className="flex flex-col w-full h-full p-4 gap-5 overflow-auto">
				<section className="flex flex-col gap-2">
					<SectionTitle title={m.AI_CODE_REPOS_TITLE} help={m.AI_CODE_REPOS_HELP} />
					{repoRows.length === 0 ? (
						<p className="text-sm text-stone-500 dark:text-stone-400">
							{/* SHIELD: results already here came from walks before; "no repository" above them read as a contradiction. */}
							{data?.repos?.length ? m.AI_CODE_REPOS_DATA_ONLY(data.repos.length) : m.AI_CODE_REPOS_EMPTY}{" "}
							<Link href="/connectors" className="underline">
								{m.AI_CODE_REPOS_OPEN_CONNECTORS}
							</Link>
						</p>
					) : (
						<div className="flex flex-wrap gap-2">
							{repoRows.map((repo) => (
								<div key={repo.connectorId} className="flex items-center gap-2 rounded-md border border-stone-200 dark:border-stone-700 px-3 py-1.5 text-sm">
									<span className="font-medium text-stone-800 dark:text-stone-200">{repo.repoKey ? shortRepo(repo.repoKey) : repo.name}</span>
									{repo.state?.at ? (
										<span className={`text-xs ${repo.state.ok === false ? "text-red-600 dark:text-red-400" : "text-stone-500 dark:text-stone-400"}`} title={[repo.state.message, repo.state.pullsMessage].filter(Boolean).join(" · ")}>
											{repo.state.ok === false ? repo.state.message : m.AI_CODE_REPOS_WALKED(whenLabel(repo.state.at))}
											{repo.state.pullsChecked ? ` · ${m.AI_CODE_REPOS_PULLS(repo.state.pullsChecked)}` : ""}
										</span>
									) : (
										<span className="text-xs text-stone-500 dark:text-stone-400">{m.AI_CODE_REPOS_NEVER}</span>
									)}
								</div>
							))}
						</div>
					)}
				</section>

				{empty ? (
					<div className="flex flex-col items-center justify-center gap-2 rounded-md border border-dashed border-stone-300 dark:border-stone-700 p-10 text-center">
						<GitCompareArrows className="w-8 h-8 text-stone-400" />
						<p className="text-stone-600 dark:text-stone-300 font-medium">{m.AI_CODE_EMPTY_TITLE}</p>
						<p className="text-stone-500 dark:text-stone-400 text-sm max-w-lg">{m.AI_CODE_EMPTY_BODY}</p>
					</div>
				) : data ? (
					<>
						<div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
							<Tile target="ai-code-by-repo" label={m.AI_CODE_TILE_WRITTEN} value={data.aiLinesWritten.toLocaleString()} help={m.AI_CODE_TILE_WRITTEN_HELP(data.aiSessions)} />
							<Tile
								target="ai-code-rework"
								label={m.AI_CODE_TILE_REWORKED}
								value={data.aiLinesReworked.toLocaleString()}
								help={m.AI_CODE_TILE_REWORKED_HELP(data.reworkEvents.high, data.reworkEvents.medium)}
								tone={data.aiLinesReworked > 0 ? "text-amber-700 dark:text-amber-300" : undefined}
							/>
							<Tile target="ai-code-rework" label={m.AI_CODE_TILE_RATE} value={percent(data.reworkRate)} help={m.AI_CODE_TILE_RATE_HELP} />
							{data.reworkCost !== null && settings ? (
								<Tile target="ai-code-rework" label={m.AI_CODE_TILE_COST_WINDOW(WINDOW_DAYS)} value={money(data.reworkCost)} help={`${data.reworkHours.toFixed(1)} h · ${effortMethod(data, settings)} · ${m.AI_CODE_TILE_COST_HELP(hourlyRate(settings.hourlyRate))}`} tone="text-red-700 dark:text-red-300" />
							) : (
								<Tile target="ai-code-rework" label={m.AI_CODE_TILE_EFFORT_WINDOW(WINDOW_DAYS)} value={`${data.reworkHours.toFixed(1)} h`} help={settings ? `${effortMethod(data, settings)} · ${m.AI_CODE_TILE_COST_UNSET}` : m.AI_CODE_TILE_COST_UNSET} />
							)}
							<Tile target="ai-code-by-repo" label={m.AI_CODE_TILE_CHURN} value={data.aiLinesChurned.toLocaleString()} help={m.AI_CODE_TILE_CHURN_HELP} />
							<Tile target="ai-code-rework" label={m.AI_CODE_TILE_AGENT_FIX} value={data.agentFixEvents.toLocaleString()} help={m.AI_CODE_TILE_AGENT_FIX_HELP} />
							<Tile target="ai-code-findings" label={m.AI_CODE_TILE_FINDINGS} value={(data.findings.agent + data.findings.human).toLocaleString()} help={m.AI_CODE_TILE_FINDINGS_HELP(data.findings.agent, data.findings.human)} />
						</div>

						{/* SHIELD: net value of AI code. */}
						<AiCodeValuePanel data={value.data && typeof value.data === "object" ? value.data : null} failed={!!value.error} />

						<div className="grid gap-4 grid-cols-1 lg:grid-cols-2">
							<section className="flex flex-col gap-2">
								<SectionTitle id="ai-code-by-repo" title={m.AI_CODE_BY_REPO_TITLE} help={m.AI_CODE_REWORK_HELP} />
								<div className="rounded-md border border-stone-200 dark:border-stone-700 overflow-hidden">
									<table className="w-full text-sm">
										<thead className="bg-stone-50 dark:bg-stone-900 text-stone-500 dark:text-stone-400">
											<tr>
												<th className={TH}>{m.AI_CODE_COL_REPO}</th>
												<th className={`${TH} text-right`}>{m.AI_CODE_COL_WRITTEN}</th>
												<th className={`${TH} text-right`}>{m.AI_CODE_COL_REWORKED}</th>
												<th className={`${TH} text-right`}>{m.AI_CODE_COL_EVENTS}</th>
												<th className={`${TH} text-right`}>{m.AI_CODE_COL_FINDINGS}</th>
											</tr>
										</thead>
										<tbody>
											{data.repos.map((repo) => (
												<tr key={repo.repoKey} className="border-t border-stone-200 dark:border-stone-700">
													<td className={`${TD} font-medium text-stone-800 dark:text-stone-200`}>
														<button type="button" onClick={() => pickRepo(repo.repoKey)} aria-pressed={repoFilter === repo.repoKey} className="text-left text-sky-700 hover:underline dark:text-sky-400">
															{shortRepo(repo.repoKey)}
														</button>
													</td>
													<td className={`${TD} text-right`}>{repo.aiLinesWritten.toLocaleString()}</td>
													<td className={`${TD} text-right`}>{repo.aiLinesReworked.toLocaleString()}</td>
													<td className={`${TD} text-right`}>{repo.reworkEvents.toLocaleString()}</td>
													<td className={`${TD} text-right`}>{repo.findings.toLocaleString()}</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							</section>

							<section className="flex flex-col gap-2">
								<SectionTitle title={m.AI_CODE_BY_DRIVER_TITLE} help={m.AI_CODE_FINDINGS_HELP} />
								<div className="rounded-md border border-stone-200 dark:border-stone-700 overflow-hidden">
									<table className="w-full text-sm">
										<thead className="bg-stone-50 dark:bg-stone-900 text-stone-500 dark:text-stone-400">
											<tr>
												<th className={TH}>{m.AI_CODE_COL_DRIVER}</th>
												<th className={`${TH} text-right`}>{m.AI_CODE_AUTHOR_AGENT}</th>
												<th className={`${TH} text-right`}>{m.AI_CODE_AUTHOR_HUMAN}</th>
											</tr>
										</thead>
										<tbody>
											{data.findingsByDriver.map((row) => (
												<tr key={row.driver} className="border-t border-stone-200 dark:border-stone-700">
													<td className={`${TD} font-medium text-stone-800 dark:text-stone-200`}>
														<button type="button" onClick={() => pickDriver(row.driver)} aria-pressed={driverFilter === row.driver} className="text-left text-sky-700 hover:underline dark:text-sky-400">
															{driverLabel(row.driver)}
														</button>
													</td>
													<td className={`${TD} text-right`}>{row.agent.toLocaleString()}</td>
													<td className={`${TD} text-right`}>{row.human.toLocaleString()}</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							</section>
						</div>

						<section className="flex flex-col gap-2">
							<SectionTitle title={m.AI_CODE_SCORECARD_TITLE} help={m.AI_CODE_SCORECARD_HELP} />
							{scorecardRows.length === 0 ? (
								<p className="text-sm text-stone-500 dark:text-stone-400">{m.AI_CODE_SCORECARD_EMPTY}</p>
							) : (
								<div className="grid gap-4 grid-cols-1 lg:grid-cols-3">
									{SCORECARD_DIMENSIONS.map((dim) => (
										<ScorecardTable key={dim.dimension} title={dim.label} rows={scorecardRows.filter((row) => row.dimension === dim.dimension)} />
									))}
								</div>
							)}
						</section>

						<section className="flex flex-col gap-2">
							<SectionTitle id="ai-code-rework" title={m.AI_CODE_REWORK_TITLE} help={m.AI_CODE_LOW_TIER_NOTE} />
							{repoFilter || driverFilter ? (
								<div className="flex flex-wrap items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
									<span>{m.AI_CODE_NARROWED(repoFilter ? shortRepo(repoFilter) : "", driverFilter ? driverLabel(driverFilter) : "")}</span>
									<Button size="sm" variant="outline" onClick={() => (setRepoFilter(""), setDriverFilter(""))}>
										{m.DRILL_SHOW_ALL}
									</Button>
								</div>
							) : null}
							<div className="rounded-md border border-stone-200 dark:border-stone-700 overflow-auto">
								<table className="w-full text-sm">
									<thead className="bg-stone-50 dark:bg-stone-900 text-stone-500 dark:text-stone-400">
										<tr>
											<th className={TH}>{m.AI_CODE_COL_WHY}</th>
											<th className={TH}>{m.AI_CODE_COL_COMMIT}</th>
											<th className={TH}>{m.AI_CODE_COL_FILE}</th>
											<th className={TH}>{m.AI_CODE_COL_WHO}</th>
											<th className={`${TH} text-right`}>{m.AI_CODE_COL_AI_LINES}</th>
											<th className={`${TH} text-right`}>{m.AI_CODE_COL_AFTER}</th>
											<th className={`${TH} text-right`}>{m.AI_CODE_COL_EFFORT}</th>
											<th className={TH}>{m.AI_CODE_COL_WRITTEN_BY}</th>
										</tr>
									</thead>
									<tbody>
										{reworkRows.map((row) => (
											<tr key={`${row.commit_sha}-${row.file_path}`} className="border-t border-stone-200 dark:border-stone-700">
												<td className={TD}>
													<Badge className={TIER_STYLES[row.tier] || TIER_STYLES.low} title={signalLabel(row.signal)}>
														{tierLabel(row.tier)}
													</Badge>
												</td>
												<td className={TD}>
													<div className="flex flex-col">
														<span className="text-stone-800 dark:text-stone-200">{row.commit_title || shortSha(row.commit_sha)}</span>
														<span className="text-xs text-stone-500 dark:text-stone-400">
															{shortRepo(row.repo_key)} ·{" "}
															{row.commit_url ? (
																<a href={row.commit_url} target="_blank" rel="noreferrer" className="font-mono hover:underline">
																	{shortSha(row.commit_sha)}
																</a>
															) : (
																<span className="font-mono">{shortSha(row.commit_sha)}</span>
															)}{" "}
															· {whenLabel(row.committed_at)}
														</span>
													</div>
												</td>
												<td className={`${TD} font-mono text-xs text-stone-600 dark:text-stone-300`}>{row.file_path}</td>
												<td className={TD}>
													<span className="text-stone-700 dark:text-stone-300">{row.author_login || authorLabel(row.author_kind)}</span>{" "}
													<span className="ml-1 text-xs text-stone-500 dark:text-stone-400">({authorLabel(row.author_kind)})</span>
												</td>
												<td className={`${TD} text-right`}>{row.ai_lines_changed.toLocaleString()}</td>
												<td className={`${TD} text-right text-stone-500 dark:text-stone-400`}>{m.AI_CODE_HOURS_AFTER(row.hours_since_ai_write)}</td>
												<td className={`${TD} text-right`}>
													{row.measured_minutes > 0 ? (
														<span className="text-stone-800 dark:text-stone-200" title={m.AI_CODE_EFFORT_MEASURED_TITLE(row.measured_user)}>
															{Math.round(row.measured_minutes)} min
														</span>
													) : settings ? (
														<span className="text-stone-500 dark:text-stone-400" title={m.AI_CODE_EFFORT_ESTIMATED_TITLE}>
															~{Math.round(row.ai_lines_changed * settings.minutesPerLine)} min
														</span>
													) : (
														"—"
													)}
												</td>
												<td className={TD}>
													<span className="text-stone-700 dark:text-stone-300">{(row.vendors || []).join(", ") || m.AI_CODE_AUTHOR_AGENT}</span>
													{/* SHIELD: the agent and the person who ran it ran together ("cursorzane.hartwell"). */}
													{(row.ai_authors || []).length ? <span className="text-xs text-stone-500 dark:text-stone-400">{` · ${row.ai_authors.join(", ")}`}</span> : null}
													{editHref(row.edit_span_id, row.edit_trace_id) ? (
														<Link href={editHref(row.edit_span_id, row.edit_trace_id)!} title={m.AI_CODE_OPEN_SESSION} className="ml-1 inline-flex align-middle text-stone-400 hover:text-stone-700 dark:hover:text-stone-200">
															<ArrowUpRight className="w-3.5 h-3.5" />
														</Link>
													) : null}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						</section>

						{findingRows.length ? (
							<section className="flex flex-col gap-2">
								<SectionTitle id="ai-code-findings" title={m.AI_CODE_FINDINGS_TITLE} help={m.AI_CODE_FINDINGS_HELP} />
								<div className="rounded-md border border-stone-200 dark:border-stone-700 overflow-auto">
									<table className="w-full text-sm">
										<thead className="bg-stone-50 dark:bg-stone-900 text-stone-500 dark:text-stone-400">
											<tr>
												<th className={TH}>{m.AI_CODE_COL_PATTERN}</th>
												<th className={TH}>{m.AI_CODE_COL_DRIVER}</th>
												<th className={TH}>{m.AI_CODE_COL_WRITTEN_BY}</th>
												<th className={TH}>{m.AI_CODE_COL_FILE}</th>
												<th className={TH}>{m.AI_CODE_COL_LINE}</th>
												<th className={TH}>{m.AI_CODE_COL_COMMIT}</th>
											</tr>
										</thead>
										<tbody>
											{findingRows.map((row) => (
												<tr key={`${row.commit_sha}-${row.file_path}-${row.rule_id}-${row.line}`} className="border-t border-stone-200 dark:border-stone-700">
													<td className={TD}>
														<div className="flex items-center gap-2">
															<Badge className={SEVERITY_STYLES[row.severity] || SEVERITY_STYLES.low}>{row.severity}</Badge>
															<span className="text-stone-800 dark:text-stone-200">{row.title}</span>
														</div>
													</td>
													<td className={`${TD} text-stone-600 dark:text-stone-300`}>{driverLabel(row.cost_driver)}</td>
													<td className={TD}>
														<span className="text-stone-700 dark:text-stone-300">{authorLabel(row.author_kind)}</span>
														{editHref(row.edit_span_id, row.edit_trace_id) ? (
															<Link href={editHref(row.edit_span_id, row.edit_trace_id)!} title={m.AI_CODE_OPEN_SESSION} className="ml-1 inline-flex align-middle text-stone-400 hover:text-stone-700 dark:hover:text-stone-200">
																<ArrowUpRight className="w-3.5 h-3.5" />
															</Link>
														) : null}
													</td>
													<td className={`${TD} font-mono text-xs text-stone-600 dark:text-stone-300`}>{row.file_path}</td>
													<td className={`${TD} font-mono text-xs text-stone-600 dark:text-stone-300`} title={row.excerpt}>
														{row.line}
													</td>
													<td className={`${TD} text-xs text-stone-500 dark:text-stone-400`}>
														{shortRepo(row.repo_key)} · <span className="font-mono">{shortSha(row.commit_sha)}</span>
													</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							</section>
						) : null}
					</>
				) : null}
			</div>

			<section className="flex flex-col gap-2 px-4 pb-4">
				<SectionTitle title={m.AI_CODE_ATTEST_TITLE} help={m.AI_CODE_ATTEST_HELP} />
				{attested?.keyId ? (
					<details className="text-xs text-stone-500 dark:text-stone-400">
						<summary className="cursor-pointer">{m.AI_CODE_ATTEST_KEY(attested.keyId)}</summary>
						<pre className="mt-1 whitespace-pre-wrap rounded-md border border-stone-200 p-2 font-mono text-[11px] dark:border-stone-700">{attested.publicKeyPem}</pre>
					</details>
				) : null}
				{attestationRows.length === 0 ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.AI_CODE_ATTEST_EMPTY}</p>
				) : (
					<div className="rounded-md border border-stone-200 dark:border-stone-700 overflow-auto">
						<table className="w-full text-sm">
							<thead className="bg-stone-50 dark:bg-stone-900 text-stone-500 dark:text-stone-400">
								<tr>
									<th className={TH}>{m.AI_CODE_COL_COMMIT}</th>
									<th className={TH}>{m.AI_CODE_COL_REPO}</th>
									<th className={`${TH} text-right`}>{m.AI_CODE_COL_AGENT_SHARE}</th>
									<th className={`${TH} text-right`}>{m.AI_CODE_COL_SESSIONS}</th>
									<th className={TH}>{m.AI_CODE_ATTEST_DOWNLOAD}</th>
								</tr>
							</thead>
							<tbody>
								{attestationRows.map((row) => (
									<tr key={`${row.repo_key}-${row.commit_sha}`} className="border-t border-stone-200 dark:border-stone-700">
										<td className={`${TD} font-mono text-xs`}>{shortSha(row.commit_sha)} <span className="text-stone-500 dark:text-stone-400">· {whenLabel(row.committed_at)}</span></td>
										<td className={TD}>{shortRepo(row.repo_key)}</td>
										<td className={`${TD} text-right`}>{row.added_lines > 0 ? `${((row.agent_lines / row.added_lines) * 100).toFixed(0)}%` : "—"}</td>
										<td className={`${TD} text-right`}>{row.sessions}</td>
										<td className={TD}>
											<a className="text-xs underline" href={`/api/ai-code/attestations/${encodeURIComponent(row.commit_sha)}?repoKey=${encodeURIComponent(row.repo_key)}`} target="_blank" rel="noreferrer">
												JSON
											</a>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</section>

			<AiCodeSettingsDialog
				open={settingsOpen}
				onOpenChange={setSettingsOpen}
				value={settings}
				onSaved={() => load()}
			/>
		</div>
	);
}
