"use client";

import { useState, type ReactNode } from "react";
import getMessage from "@/constants/messages";
import type { CodingSessionDigest } from "@/lib/platform/coding-agents/queries";
import type { SessionCoverage } from "@/lib/platform/coding-agents/coverage";
import type { TraceCost } from "@/lib/workspaces/detail-summaries";
import type { AppCalls } from "@/lib/platform/spend/app-cost-shared";
import type { CodingSessionUsageLine } from "@/lib/platform/coding-agents/queries";
import DetailSheet, { DetailFacts, DetailSection, DetailTrigger, useDetailRead } from "../detail-sheet";

// SHIELD: workspace detail drawers — Finance's panels on spend whose full
// record is another workspace's page: a coding-agent session (Security's app
// page) and a "Cost of code" example trace (Engineering's trace page). Cost,
// tokens, who paid and where it ran; never prompts, responses or tool calls.

export function money(value: number | null | undefined): string {
	if (value === null || value === undefined || !Number.isFinite(value)) return "";
	if (value > 0 && value < 0.01) return "<$0.01";
	return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
const compact = (value: number) => (value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 1_000 ? `${(value / 1_000).toFixed(1)}k` : String(value));
function duration(ms: number): string {
	if (!ms || ms <= 0) return "";
	if (ms < 1000) return `${Math.round(ms)} ms`;
	const minutes = ms / 60_000;
	if (minutes < 1) return `${(ms / 1000).toFixed(1)} s`;
	return minutes < 60 ? `${Math.round(minutes)}m` : `${(minutes / 60).toFixed(1)}h`;
}

type SessionDigestBody = { data: CodingSessionDigest; coverage: SessionCoverage | null };

/** One coding-agent session's cost (Finance's spend report). */
export function SessionCostSheet({ sessionId, label, open, onOpenChange }: { sessionId: string; label: string; open: boolean; onOpenChange: (open: boolean) => void }) {
	const m = getMessage();
	const [read, retry] = useDetailRead<SessionDigestBody>(open ? `/api/coding-agents/sessions/${encodeURIComponent(sessionId)}/digest` : null, { unwrap: false });
	// SHIELD: drill-down (F2) — the session's own usage lines, one per model call.
	const [usage] = useDetailRead<{ lines: CodingSessionUsageLine[]; truncated: boolean }>(open ? `/api/coding-agents/sessions/${encodeURIComponent(sessionId)}/usage` : null);
	return (
		<DetailSheet open={open} onOpenChange={onOpenChange} title={label || m.WORKSPACE_DETAIL_SESSION_TITLE} description={m.WORKSPACE_DETAIL_SESSION_DESCRIPTION} read={read} onRetry={retry} testId="session-cost-sheet">
			{({ data: d, coverage: c }) => (
				<>
					<DetailFacts
						rows={[
							{ label: m.WORKSPACE_DETAIL_SESSION_API_EQUIVALENT, value: money(c?.apiEquivalentUsd ?? d.cost_usd) },
							{ label: m.WORKSPACE_DETAIL_SESSION_CHARGED, value: c ? (c.chargedUsd === null ? m.WORKSPACE_DETAIL_SESSION_CHARGED_UNKNOWN : money(c.chargedUsd)) : "" },
							{ label: m.WORKSPACE_DETAIL_SESSION_COVERAGE, value: c ? m.WORKSPACE_DETAIL_SESSION_COVERAGE_LABELS[c.coverage] || c.coverage : "" },
							{ label: m.WORKSPACE_DETAIL_SESSION_SEAT, value: c?.subscription ? `${c.subscription.name} · ${c.subscription.plan}` : "" },
							{ label: m.WORKSPACE_DETAIL_SESSION_PRICE_BASIS, value: c ? `${m.WORKSPACE_DETAIL_SESSION_PRICE_BASIS_LABELS[c.priceBasis] || c.priceBasis}${c.pricedAs ? ` (${c.pricedAs})` : ""}` : "" },
						]}
					/>
					<DetailSection title={m.WORKSPACE_DETAIL_SESSION_TITLE}>
						<DetailFacts
							rows={[
								{ label: m.WORKSPACE_DETAIL_SESSION_AGENT, value: d.tool },
								{ label: m.WORKSPACE_DETAIL_SESSION_MODEL, value: d.model },
								{ label: m.WORKSPACE_DETAIL_SESSION_DURATION, value: duration(d.duration_ms) },
								{ label: m.WORKSPACE_DETAIL_SESSION_TOKENS, value: m.WORKSPACE_DETAIL_SESSION_TOKENS_VALUE(compact(d.input_tokens), compact(d.output_tokens), compact(d.cache_read_tokens)) },
								{ label: m.WORKSPACE_DETAIL_SESSION_REPO, value: [d.repo_url, d.branch].filter(Boolean).join(" · ") },
								{ label: m.WORKSPACE_DETAIL_SESSION_LINES, value: d.lines_added || d.lines_removed ? `+${d.lines_added.toLocaleString()} −${d.lines_removed.toLocaleString()}` : "" },
								{ label: m.WORKSPACE_DETAIL_SESSION_COMMITS, value: d.commit_count || d.pr_count ? m.WORKSPACE_DETAIL_SESSION_COMMITS_VALUE(d.commit_count, d.pr_count) : "" },
							]}
						/>
					</DetailSection>
					<DetailSection title={m.SESSION_USAGE_TITLE}>
						{usage.state === "ready" ? (
							usage.data.lines.length ? (
								<>
									<ul className="flex flex-col gap-1 text-sm" data-testid="session-usage-lines">
										{usage.data.lines.map((l) => (
											<li key={`${l.spanId}:${l.at}`} className="flex flex-wrap justify-between gap-2">
												<span className="text-xs text-text-primary">
													<span className="tabular-nums text-tertiary">{l.at.slice(0, 19).replace("T", " ")}</span> <span className="font-mono">{l.model || l.operation}</span>
												</span>
												<span className="text-xs text-tertiary">
													{money(l.costUsd)} · {m.WORKSPACE_DETAIL_TOKENS_IN_OUT(compact(l.inputTokens), compact(l.outputTokens))}
												</span>
											</li>
										))}
									</ul>
									{usage.data.truncated ? <p className="text-xs text-tertiary">{m.SESSION_USAGE_TRUNCATED(usage.data.lines.length)}</p> : null}
								</>
							) : (
								<p className="text-sm text-tertiary">{m.WORKSPACE_DETAIL_NONE}</p>
							)
						) : usage.state === "loading" ? (
							<p className="text-sm text-tertiary">{m.SESSION_USAGE_LOADING}</p>
						) : usage.state === "idle" ? null : (
							<p className="text-sm text-tertiary">{m.SESSION_USAGE_UNAVAILABLE}</p>
						)}
					</DetailSection>
				</>
			)}
		</DetailSheet>
	);
}

/** One "Cost of code" example: what its trace's model calls cost (Finance's Costs). */
export function TraceCostSheet({ traceId, spanId, label, open, onOpenChange }: { traceId: string; spanId: string; label: string; open: boolean; onOpenChange: (open: boolean) => void }) {
	const m = getMessage();
	const url = open ? `/api/costs/code/trace?${new URLSearchParams({ traceId, spanId }).toString()}` : null;
	const [read, retry] = useDetailRead<TraceCost>(url);
	return (
		<DetailSheet open={open} onOpenChange={onOpenChange} title={label || m.WORKSPACE_DETAIL_TRACE_TITLE} description={m.WORKSPACE_DETAIL_TRACE_DESCRIPTION} read={read} onRetry={retry} testId="trace-cost-sheet">
			{(t) => (
				<>
					<DetailFacts
						rows={[
							{ label: m.WORKSPACE_DETAIL_TRACE_COST, value: money(t.cost) },
							{ label: m.WORKSPACE_DETAIL_TRACE_CALLS, value: t.calls.toLocaleString() },
							{ label: m.WORKSPACE_DETAIL_SESSION_TOKENS, value: m.WORKSPACE_DETAIL_TOKENS_IN_OUT(compact(t.inputTokens), compact(t.outputTokens)) },
							{ label: m.WORKSPACE_DETAIL_TRACE_SERVICE, value: t.service },
							{ label: m.WORKSPACE_DETAIL_TRACE_ENTRY, value: t.entry },
							{ label: m.WORKSPACE_DETAIL_SESSION_DURATION, value: duration(t.durationMs) },
							{ label: m.WORKSPACE_DETAIL_TRACE_EXAMPLE, value: t.example ? [t.example.operation, t.example.model, money(t.example.cost)].filter(Boolean).join(" · ") : "" },
						]}
					/>
					<DetailSection title={m.WORKSPACE_DETAIL_TRACE_BY_MODEL}>
						{t.models.length ? (
							<ul className="flex flex-col gap-1 text-sm">
								{t.models.map((row) => (
									<li key={row.model} className="flex flex-wrap justify-between gap-2">
										<span className="font-mono text-xs text-text-primary">{row.model}</span>
										<span className="text-xs text-tertiary">
											{money(row.cost)} · {m.WORKSPACE_DETAIL_TRACE_MODEL_ROW(row.calls, compact(row.inputTokens), compact(row.outputTokens))}
										</span>
									</li>
								))}
							</ul>
						) : (
							<p className="text-sm text-tertiary">{m.WORKSPACE_DETAIL_NONE}</p>
						)}
					</DetailSection>
				</>
			)}
		</DetailSheet>
	);
}

/** A "Cost of code" example that opens its trace's cost panel (Finance's Costs). */
export function TraceCostLink({ traceId, spanId, label, className, children }: { traceId: string; spanId: string; label: string; className?: string; children: ReactNode }) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<DetailTrigger onOpen={() => setOpen(true)} className={className} title={label}>
				{children}
			</DetailTrigger>
			<TraceCostSheet traceId={traceId} spanId={spanId} label={label} open={open} onOpenChange={setOpen} />
		</>
	);
}

/**
 * SHIELD: drill-down (F1) — one app's cost, down to its priced calls (Finance's
 * Costs → Apps): the costliest calls in the window, each opening its trace's
 * cost panel. Stays in Finance: the trace page itself is Engineering's.
 */
export function AppCallsSheet({ app, window, open, onOpenChange }: { app: string; window: { start: string; end: string }; open: boolean; onOpenChange: (open: boolean) => void }) {
	const m = getMessage();
	const url = open ? `/api/costs/applications/calls?${new URLSearchParams({ app, start: window.start, end: window.end }).toString()}` : null;
	const [read, retry] = useDetailRead<AppCalls>(url);
	return (
		<DetailSheet open={open} onOpenChange={onOpenChange} title={m.APP_CALLS_TITLE(app)} description={m.APP_CALLS_DESCRIPTION} read={read} onRetry={retry} testId="app-calls-sheet">
			{(d) =>
				d.calls.length ? (
					<>
						<ul className="flex flex-col gap-1.5 text-sm">
							{d.calls.map((c) => (
								<li key={`${c.traceId}:${c.spanId}`} className="flex flex-wrap items-baseline justify-between gap-2">
									<TraceCostLink traceId={c.traceId} spanId={c.spanId} label={m.APP_CALLS_CALL(c.operation || c.model, c.at.slice(0, 19))} className="text-xs">
										<span className="tabular-nums">{c.at.slice(0, 19).replace("T", " ")}</span> <span className="font-mono">{c.model || c.operation}</span>
									</TraceCostLink>
									<span className="text-xs text-tertiary">
										{money(c.cost)} · {m.WORKSPACE_DETAIL_TOKENS_IN_OUT(compact(c.inputTokens), compact(c.outputTokens))}
									</span>
								</li>
							))}
						</ul>
						{d.truncated ? <p className="text-xs text-tertiary">{m.APP_CALLS_TRUNCATED(d.calls.length)}</p> : null}
					</>
				) : (
					<p className="text-sm text-tertiary">{m.WORKSPACE_DETAIL_NONE}</p>
				)
			}
		</DetailSheet>
	);
}
