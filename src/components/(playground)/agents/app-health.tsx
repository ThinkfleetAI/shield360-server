"use client";

/**
 * SHIELD: app overview — the top of an app's Overview tab: what needs a look,
 * then performance, open problems, logs and security for the window, each
 * linking to the tab (or page) with the detail. One request
 * (/api/apps/overview); a part the role cannot read says so instead of
 * showing zeros, and a part that failed offers a retry.
 */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowDownRight, ArrowRight, ArrowUpRight, Bug, FileText, Gauge, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { APP_OVERVIEW_RANGES, appAttention, type AppOverview, type AppOverviewPart, type AppOverviewRange } from "@/lib/apps/overview-shared";
import { cn } from "@/lib/utils";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import { DetailTrigger } from "@/components/(playground)/workspaces/detail-sheet";
import { ProblemDetailSheet } from "@/components/(playground)/workspaces/drawers/engineering-records";

type Load = { state: "loading" } | { state: "error" } | { state: "ready"; data: AppOverview };

const HINT = "text-xs text-stone-500 dark:text-stone-400";
const LINK = "inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:underline dark:text-sky-400";
const pct = (v: number) => `${(v * 100).toFixed(v > 0 && v < 0.01 ? 2 : 1)}%`;
const ms = (v: number | null) => (v === null ? "—" : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`);

function Trend({ now, before, worseWhenUp }: { now: number | null; before: number | null | undefined; worseWhenUp: boolean }) {
	const m = getMessage();
	if (now === null || before === null || before === undefined || before === 0) return null;
	const change = (now - before) / before;
	if (Math.abs(change) < 0.05) return <span className={HINT}>{m.APP_OVERVIEW_TREND_FLAT}</span>;
	const up = change > 0;
	const bad = up === worseWhenUp;
	const Icon = up ? ArrowUpRight : ArrowDownRight;
	return (
		<span className={cn("inline-flex items-center gap-0.5 text-xs", bad ? "text-red-600 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400")}>
			<Icon className="h-3 w-3" aria-hidden />
			{m.APP_OVERVIEW_TREND(Math.round(Math.abs(change) * 100), up)}
		</span>
	);
}

/** SHIELD: drill-down (drill3) — with `href`, the figure opens the tab that lists what it counts. */
function Stat({ label, value, children, href }: { label: string; value: string; children?: React.ReactNode; href?: string }) {
	return (
		<div className="min-w-0">
			<p className={HINT}>{label}</p>
			{href ? (
				<Link href={href} className="text-lg font-semibold tabular-nums text-stone-900 hover:underline dark:text-stone-100">
					{value}
				</Link>
			) : (
				<p className="text-lg font-semibold tabular-nums text-stone-900 dark:text-stone-100">{value}</p>
			)}
			{children}
		</div>
	);
}

function Card<T>({ title, icon, part, href, linkLabel, onRetry, children }: { title: string; icon: React.ReactNode; part: AppOverviewPart<T> | null; href: string | null; linkLabel: string; onRetry: () => void; children: (data: T) => React.ReactNode }) {
	const m = getMessage();
	return (
		<section aria-label={title} className="flex flex-col gap-3 rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
			<header className="flex items-center justify-between gap-2">
				<h3 className="flex items-center gap-2 text-sm font-semibold text-stone-900 dark:text-stone-100">
					{icon}
					{title}
				</h3>
				{part?.state === "ok" && href ? (
					<Link href={href} className={LINK}>
						{linkLabel}
						<ArrowRight className="h-3 w-3" aria-hidden />
					</Link>
				) : null}
			</header>
			{part === null ? (
				<div className="h-16 animate-pulse rounded-sm bg-stone-100 dark:bg-stone-800" aria-busy="true" />
			) : part.state === "denied" ? (
				<p className={HINT}>{m.APP_OVERVIEW_DENIED}</p>
			) : part.state === "error" ? (
				<p className="flex items-center gap-2 text-xs text-red-600 dark:text-red-400">
					{m.APP_OVERVIEW_PART_FAILED}
					<Button size="sm" variant="outline" onClick={onRetry}>
						{m.RASP_QUEUE_RETRY}
					</Button>
				</p>
			) : (
				children(part.data)
			)}
		</section>
	);
}

export default function AppHealth({ app, agentKey }: { app: string; agentKey: string }) {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const [range, setRange] = useState<AppOverviewRange>("24h");
	const [load, setLoad] = useState<Load>({ state: "loading" });
	// SHIELD: workspace detail drawers — a problem opens its read-only panel here (the problem page is Engineering's).
	const [problem, setProblem] = useState<{ id: string; title: string } | null>(null);

	const read = useCallback(async () => {
		setLoad({ state: "loading" });
		try {
			const response = await fetch(`/api/apps/overview?${new URLSearchParams({ app, range })}`, { cache: "no-store", headers: getRequestHeaders() });
			const body = (await response.json().catch(() => ({}))) as { data?: AppOverview };
			if (!response.ok || !body.data) return setLoad({ state: "error" });
			setLoad({ state: "ready", data: body.data });
		} catch {
			setLoad({ state: "error" });
		}
	}, [app, range]);

	useEffect(() => {
		if (pingStatus === "success") void read();
	}, [read, pingStatus]);

	const tab = (name: string) => `/agents/${encodeURIComponent(agentKey)}?tab=${name}`;
	const data = load.state === "ready" ? load.data : null;
	const partOf = <K extends "performance" | "problems" | "logs" | "security">(key: K) => (data ? data[key] : load.state === "error" ? ({ state: "error" } as const) : null);
	const attention = data ? appAttention(data) : [];
	const attentionText = (a: (typeof attention)[number]) => {
		switch (a.kind) {
			case "problems":
				return m.APP_OVERVIEW_ATTN_PROBLEMS(a.count ?? 0);
			case "errors":
				return m.APP_OVERVIEW_ATTN_ERRORS(pct(a.value ?? 0));
			case "latency":
				return m.APP_OVERVIEW_ATTN_LATENCY(Math.round(((a.value ?? 1) - 1) * 100));
			case "logs":
				return m.APP_OVERVIEW_ATTN_LOGS(a.count ?? 0);
			case "vulnerabilities":
				return m.APP_OVERVIEW_ATTN_VULNS(a.count ?? 0);
			case "code":
				return m.APP_OVERVIEW_ATTN_CODE(a.count ?? 0);
			default:
				return m.APP_OVERVIEW_ATTN_UNPROTECTED;
		}
	};
	// SHIELD: workspace isolation — problems are Engineering's page; the card below lists them.
	const attentionHref = (a: (typeof attention)[number]) => (a.kind === "problems" ? null : tab(a.tab));

	return (
		<div className="space-y-3" data-testid="app-health">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.APP_OVERVIEW_TITLE}</h2>
				<div className="flex gap-1" role="group" aria-label={m.APP_OVERVIEW_RANGE}>
					{APP_OVERVIEW_RANGES.map((r) => (
						<button
							key={r}
							type="button"
							aria-pressed={range === r}
							onClick={() => setRange(r)}
							className={cn("rounded-sm px-2 py-1 text-xs font-medium", range === r ? "bg-stone-900 text-white dark:bg-white dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800")}
						>
							{m.APP_OVERVIEW_RANGE_LABELS[r]}
						</button>
					))}
				</div>
			</div>

			{data ? (
				attention.length ? (
					<div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/40">
						<p className="mb-1 flex items-center gap-2 text-sm font-medium text-amber-900 dark:text-amber-200">
							<AlertTriangle className="h-4 w-4" aria-hidden />
							{m.APP_OVERVIEW_ATTENTION}
						</p>
						<ul className="space-y-0.5">
							{attention.map((a) => (
								<li key={a.kind}>
									{attentionHref(a) ? (
										<Link href={attentionHref(a)!} className="text-sm text-amber-900 hover:underline dark:text-amber-200">
											{attentionText(a)}
										</Link>
									) : (
										<span className="text-sm text-amber-900 dark:text-amber-200">{attentionText(a)}</span>
									)}
								</li>
							))}
						</ul>
					</div>
				) : (
					<p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
						<ShieldCheck className="h-4 w-4" aria-hidden />
						{m.APP_OVERVIEW_ALL_CLEAR}
					</p>
				)
			) : null}

			<div className="grid gap-3 lg:grid-cols-2">
				<Card title={m.APP_OVERVIEW_PERFORMANCE} icon={<Gauge className="h-4 w-4" aria-hidden />} part={partOf("performance")} href={tab("performance")} linkLabel={m.APP_OVERVIEW_OPEN_PERFORMANCE} onRetry={() => void read()}>
					{(p) =>
						p.requests === 0 ? (
							<p className={HINT}>{m.APP_OVERVIEW_NO_REQUESTS}</p>
						) : (
							<div className="space-y-3">
								<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
									<Stat href={tab("performance")} label={m.APP_OVERVIEW_REQUESTS} value={p.requests.toLocaleString()}>
										<Trend now={p.requests} before={p.previous?.requests} worseWhenUp={false} />
									</Stat>
									<Stat href={tab("performance")} label={m.APP_OVERVIEW_ERROR_RATE} value={pct(p.errorRate)}>
										<Trend now={p.errorRate} before={p.previous?.errorRate} worseWhenUp />
									</Stat>
									<Stat href={tab("performance")} label={m.APP_OVERVIEW_P95} value={ms(p.p95)}>
										<Trend now={p.p95} before={p.previous?.p95} worseWhenUp />
									</Stat>
									<Stat href={tab("performance")} label={m.APP_OVERVIEW_APDEX} value={p.apdex === null ? "—" : p.apdex.toFixed(2)} />
								</div>
								{p.topErrors.length ? (
									<div>
										<p className={`mb-1 ${HINT}`}>{m.APP_OVERVIEW_TOP_ERRORS}</p>
										<ul className="space-y-1">
											{p.topErrors.map((e, i) => (
												<li key={i} className="flex items-baseline justify-between gap-3 text-xs">
													<span className="min-w-0 truncate text-stone-800 dark:text-stone-200" title={e.message}>
														<span className="font-mono">{e.operation}</span>
														{e.type ? <span className="text-stone-500 dark:text-stone-400"> · {e.type}</span> : null}
														{e.message ? <span className="text-stone-500 dark:text-stone-400"> · {e.message}</span> : null}
													</span>
													<span className="shrink-0 tabular-nums text-stone-600 dark:text-stone-300">{e.count.toLocaleString()}</span>
												</li>
											))}
										</ul>
									</div>
								) : null}
							</div>
						)
					}
				</Card>

				<Card title={m.APP_OVERVIEW_PROBLEMS} icon={<Bug className="h-4 w-4" aria-hidden />} part={partOf("problems")} href={null} linkLabel={m.APP_OVERVIEW_OPEN_PROBLEMS} onRetry={() => void read()}>
					{(p) =>
						p.open === 0 ? (
							<p className={HINT}>{m.APP_OVERVIEW_NO_PROBLEMS}</p>
						) : (
							<div className="space-y-2">
								{/* noDrill: the problems counted are the ones listed just below, each opening its record. */}
								<div className="grid grid-cols-2 gap-3">
									{/* noDrill: as above — the list below is these problems. */}
									<Stat label={m.APP_OVERVIEW_OPEN} value={p.open.toLocaleString()} />
									{/* noDrill: the critical ones are marked in the list below. */}
									<Stat label={m.APP_OVERVIEW_CRITICAL} value={p.critical.toLocaleString()} />
								</div>
								<ul className="space-y-1">
									{p.items.map((item) => (
										<li key={item.id} className="text-xs">
											<DetailTrigger onOpen={() => setProblem({ id: item.id, title: item.title })} title={m.WORKSPACE_DETAIL_PROBLEM_OPEN(item.title)}>
												{item.title}
											</DetailTrigger>
											<span className={HINT}> · {formatDateTime(item.startedAt)}</span>
										</li>
									))}
								</ul>
							</div>
						)
					}
				</Card>

				<Card title={m.APP_OVERVIEW_LOGS} icon={<FileText className="h-4 w-4" aria-hidden />} part={partOf("logs")} href={tab("logs")} linkLabel={m.APP_OVERVIEW_OPEN_LOGS} onRetry={() => void read()}>
					{(l) =>
						l.total === 0 ? (
							<p className={HINT}>{m.APP_OVERVIEW_NO_LOGS}</p>
						) : (
							<div className="grid grid-cols-3 gap-3">
								<Stat href={tab("logs")} label={m.APP_OVERVIEW_LOG_ERRORS} value={l.errors.toLocaleString()}>
									<Trend now={l.errors} before={l.previousErrors} worseWhenUp />
								</Stat>
								<Stat href={tab("logs")} label={m.APP_OVERVIEW_LOG_WARNINGS} value={l.warnings.toLocaleString()} />
								<Stat href={tab("logs")} label={m.APP_OVERVIEW_LOG_TOTAL} value={l.total.toLocaleString()} />
							</div>
						)
					}
				</Card>

				<Card title={m.APP_OVERVIEW_SECURITY} icon={<ShieldCheck className="h-4 w-4" aria-hidden />} part={partOf("security")} href={tab("security")} linkLabel={m.APP_OVERVIEW_OPEN_SECURITY} onRetry={() => void read()}>
					{(s) => (
						<div className="grid grid-cols-2 gap-3">
							<Stat href={tab("security")} label={m.APP_OVERVIEW_WAF} value={s.waf ? m.APPSEC_WAF_LABELS[s.waf] ?? s.waf : "—"} />
							<Stat href={tab("security")} label={m.APP_OVERVIEW_RUNTIME} value={s.runtime ? m.APPSEC_RUNTIME_LABELS[s.runtime] ?? s.runtime : "—"} />
							<Stat href={tab("security")} label={m.APP_OVERVIEW_VULNS} value={s.vulnerabilities ? s.vulnerabilities.open.toLocaleString() : "—"} />
							<Stat href={tab("security")} label={m.APP_OVERVIEW_CODE} value={s.code ? s.code.open.toLocaleString() : "—"}>
								{s.code && (s.code.p1 || s.code.secrets) ? <span className="text-xs text-red-600 dark:text-red-400">{m.APP_OVERVIEW_CODE_DETAIL(s.code.p1, s.code.secrets)}</span> : null}
							</Stat>
						</div>
					)}
				</Card>
			</div>
			{problem ? <ProblemDetailSheet id={problem.id} label={problem.title} open onOpenChange={(next) => (next ? null : setProblem(null))} /> : null}
		</div>
	);
}
