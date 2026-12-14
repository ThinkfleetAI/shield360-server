"use client";

import { useEffect, useState } from "react";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import type { FilterType } from "@/types/store/filter";
import { CrossModulePanel } from "@/components/module-teaser";
import { DetailTrigger } from "@/components/(playground)/workspaces/detail-sheet";
import { SessionCostSheet } from "@/components/(playground)/workspaces/drawers/finance-records";

// The sessions behind a number on the Costs page.
//
// The report says what a person, project, repository, model or tool was
// worth; this says where it went — the sessions that cost the most in the
// window, with the same token, tool and line detail the session page shows,
// and a link into each one. The rows come from the same sessions API the
// agents page uses, so the figures agree.

export type SessionScope = {
	user?: string;
	repo?: string;
	project?: string;
	model?: string;
	/** The agent (claude-code, cursor, codex), as the sessions API names it. */
	vendor?: string;
};

export type SessionRow = {
	session_id: string;
	agent_key?: string;
	vendor: string;
	started_at: string;
	duration_ms: number;
	tool_call_count: number;
	cost_usd: number;
	model: string;
	input_tokens: number;
	output_tokens: number;
	total_tokens: number;
	trace_id: string;
	session_root_span_id: string;
	lines_added: number;
	lines_removed: number;
	repo_url?: string;
	branch?: string;
	user?: string;
};

const TOP = 8;

function money(value: number): string {
	if (value > 0 && value < 0.01) return "<$0.01";
	return `$${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function compactNumber(value: number): string {
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
	if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
	return String(value);
}

function duration(ms: number): string {
	if (!ms || ms <= 0) return "—";
	const minutes = Math.round(ms / 60_000);
	if (minutes < 60) return `${minutes}m`;
	return `${(minutes / 60).toFixed(1)}h`;
}

function shortRepo(repo: string | undefined): string {
	if (!repo) return "";
	return repo.replace(/^https?:\/\/(www\.)?/, "").replace(/\.git$/, "").replace(/^github\.com\//, "");
}

// SHIELD: workspace isolation — a session's page is Security's app page (/agents/<key>);
// Finance and Engineering show the session's row here and link nowhere else: its
// start opens the session's cost panel (workspaces/drawers/finance-records.tsx).

/** The request filters the sessions API understands, from a scope. */
export function runFiltersOf(scope: SessionScope): Record<string, string> {
	const filters: Record<string, string> = {};
	if (scope.user) filters.user = scope.user;
	if (scope.repo) filters.repo = scope.repo;
	if (scope.project) filters.project = scope.project;
	if (scope.model) filters.model = scope.model;
	if (scope.vendor) filters.vendor = scope.vendor;
	return filters;
}

type SessionsBehindProps = {
	scope: SessionScope;
	title: string;
	detail?: string;
	filter: FilterType;
	id?: string;
	compact?: boolean;
};

/**
 * SHIELD: product modules — the coding sessions are Developer's; on the Costs
 * pages without Developer this is the teaser instead.
 */
export default function SessionsBehind(props: SessionsBehindProps) {
	return (
		<CrossModulePanel api={SESSIONS_API} what="sessions">
			<SessionsBehindList {...props} />
		</CrossModulePanel>
	);
}

const SESSIONS_API = "/api/coding-agents/sessions";

function SessionsBehindList({
	scope,
	title,
	detail,
	filter,
	id = "spend-report-sessions-behind",
	/** Inside a narrow panel: the person is shown in place of the repository. */
	compact = false,
}: SessionsBehindProps) {
	const m = getMessage();
	const [rows, setRows] = useState<SessionRow[] | null>(null);
	const [total, setTotal] = useState(0);
	const [failed, setFailed] = useState(false);
	const [opened, setOpened] = useState<{ id: string; label: string } | null>(null);
	const scopeKey = JSON.stringify(runFiltersOf(scope));

	useEffect(() => {
		let cancelled = false;
		setRows(null);
		setFailed(false);
		(async () => {
			try {
				const res = await fetch("/api/coding-agents/sessions", {
					method: "POST",
					headers: getRequestHeaders({ "Content-Type": "application/json" }),
					body: JSON.stringify({
						timeLimit: filter.timeLimit,
						runFilters: JSON.parse(scopeKey),
						sorting: { type: "cost", direction: "desc" },
						limit: TOP,
						offset: 0,
					}),
				});
				if (!res.ok) throw new Error(String(res.status));
				const body = (await res.json()) as { records?: SessionRow[]; total?: number };
				if (cancelled) return;
				setRows(body.records ?? []);
				setTotal(Number(body.total ?? body.records?.length ?? 0));
			} catch {
				if (!cancelled) {
					setFailed(true);
					setRows([]);
				}
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [scopeKey, filter.timeLimit]);

	// One "view all" per agent in the scope: the sessions tab is per agent.
	const agents = Array.from(
		new Map((rows ?? []).filter((r) => r.agent_key).map((r) => [r.agent_key as string, r.vendor])).entries()
	);
	const showRepo = !compact;
	const showPerson = compact && !scope.user;

	return (
		<section id={id} className="rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-950">
			<div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
				<div>
					<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{title}</h3>
					<p className="text-xs text-stone-500 dark:text-stone-400">{detail ?? m.SPEND_REPORT_PERSON_SESSIONS_DETAIL}</p>
				</div>
				{agents.length ? (
					<div className="flex flex-wrap gap-2 text-xs">
						{agents.map(([agentKey, vendor]) => (
							<span key={agentKey} className="text-stone-600 dark:text-stone-300">
								{m.SPEND_REPORT_PERSON_SESSIONS_VIEW_ALL(vendor, total)}
							</span>
						))}
					</div>
				) : null}
			</div>

			{rows === null ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.SPEND_REPORT_PERSON_SESSIONS_LOADING}</p>
			) : failed ? (
				<p className="text-sm text-amber-600 dark:text-amber-400">{m.SPEND_REPORT_PERSON_SESSIONS_FAILED}</p>
			) : rows.length === 0 ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.SPEND_REPORT_PERSON_SESSIONS_NONE}</p>
			) : (
				<div className="overflow-x-auto">
					<table className={`w-full text-sm ${compact ? "min-w-xl" : "min-w-208"}`}>
						<thead>
							<tr className="border-b border-stone-200 text-left text-stone-500 dark:border-stone-800 dark:text-stone-400">
								<th className="py-2 pr-4 font-medium">{m.SPEND_REPORT_PERSON_SESSIONS_STARTED}</th>
								{showPerson ? <th className="py-2 pr-4 font-medium">{m.SPEND_REPORT_SESSIONS_PERSON}</th> : null}
								<th className="py-2 pr-4 font-medium">{m.SPEND_REPORT_PERSON_SESSIONS_AGENT}</th>
								{showRepo ? <th className="py-2 pr-4 font-medium">{m.SPEND_REPORT_PERSON_SESSIONS_REPO}</th> : null}
								<th className="py-2 pr-4 text-right font-medium">{m.SPEND_REPORT_PERSON_SESSIONS_DURATION}</th>
								<th className="py-2 pr-4 text-right font-medium" title={m.SPEND_REPORT_PERSON_SESSIONS_TOKENS_HINT}>
									{m.SPEND_REPORT_PERSON_SESSIONS_TOKENS}
								</th>
								<th className="py-2 pr-4 text-right font-medium">{m.SPEND_REPORT_PERSON_SESSIONS_TOOLS}</th>
								<th className="py-2 pr-4 text-right font-medium">{m.SPEND_REPORT_PERSON_SESSIONS_LINES}</th>
								<th className="py-2 pr-4 text-right font-medium" title={m.SPEND_REPORT_PERSON_SESSIONS_VALUE_HINT}>
									{m.SPEND_REPORT_PERSON_SESSIONS_VALUE}
								</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((row) => {
								const started = row.started_at ? new Date(row.started_at) : null;
								const startedText =
									started && !Number.isNaN(started.getTime())
										? started.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
										: "—";
								return (
									<tr key={row.session_id} className="border-b border-stone-100 dark:border-stone-900">
										<td className="py-2 pr-4 whitespace-nowrap">
											{/* SHIELD: workspace detail drawers — the session's cost panel, in place of its page (Security's). */}
											{row.session_id ? (
												<DetailTrigger onOpen={() => setOpened({ id: row.session_id, label: startedText })} title={m.WORKSPACE_DETAIL_SESSION_OPEN(startedText)}>
													{startedText}
												</DetailTrigger>
											) : (
												startedText
											)}
										</td>
										{showPerson ? (
											<td className="py-2 pr-4">
												<span className="block max-w-48 truncate" title={row.user}>
													{row.user || "—"}
												</span>
											</td>
										) : null}
										<td className="py-2 pr-4">
											<span className="block">{row.vendor || "—"}</span>
											{row.model ? <span className="block text-xs text-stone-500">{row.model}</span> : null}
										</td>
										{showRepo ? (
											<td className="py-2 pr-4">
												<span className="block max-w-[18rem] truncate" title={row.repo_url}>
													{shortRepo(row.repo_url) || "—"}
												</span>
												{row.branch ? <span className="block text-xs text-stone-500">{row.branch}</span> : null}
											</td>
										) : null}
										<td className="py-2 pr-4 text-right tabular-nums">{duration(row.duration_ms)}</td>
										<td className="py-2 pr-4 text-right tabular-nums">
											<span title={`${row.input_tokens.toLocaleString()} in · ${row.output_tokens.toLocaleString()} out`}>
												{compactNumber(row.total_tokens)}
											</span>
											<span className="block text-xs text-stone-500">
												{compactNumber(row.input_tokens)} in · {compactNumber(row.output_tokens)} out
											</span>
										</td>
										<td className="py-2 pr-4 text-right tabular-nums">{row.tool_call_count.toLocaleString()}</td>
										<td className="py-2 pr-4 text-right tabular-nums">
											{row.lines_added > 0 || row.lines_removed > 0 ? (
												<>
													+{row.lines_added.toLocaleString()}
													{row.lines_removed > 0 && <span className="ml-1 text-stone-500">−{row.lines_removed.toLocaleString()}</span>}
												</>
											) : (
												<span className="text-stone-400">—</span>
											)}
										</td>
										<td className="py-2 pr-4 text-right tabular-nums">
											{row.cost_usd > 0 ? money(row.cost_usd) : <span className="text-stone-400">—</span>}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			)}
			{opened ? <SessionCostSheet sessionId={opened.id} label={opened.label} open onOpenChange={(next) => (next ? null : setOpened(null))} /> : null}
		</section>
	);
}
