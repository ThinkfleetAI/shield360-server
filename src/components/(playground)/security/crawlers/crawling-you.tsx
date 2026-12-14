"use client";

// SHIELD: crawler handling — "Who's crawling you" (Security → AI Defense):
// requests, bandwidth, top paths and blocked attempts per crawler and
// category over the last hour, day or week. Every number opens the raw
// requests behind it, and each request its trace (the owner's drill-down
// rule). Reads /api/edge/crawlers/traffic and /api/edge/crawlers/requests,
// which authorize; this is presentation only.

import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/base/buttons/button";
import { Note, QuestionSection, SubHeading } from "@/components/(playground)/command-center/frame/parts";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import getMessage from "@/constants/messages";
import { CRAWLER_CATEGORIES, crawlerState, type CrawlerCategory, type CrawlerState } from "@/lib/security/crawlers/catalog";
import { CRAWLER_WINDOWS, type CrawlerRequestRow, type CrawlerTrafficRow, type CrawlerWindow } from "@/lib/platform/edge/crawler-traffic";
import { runtimeTraceHref } from "@/lib/security/runtime-events/shared";
import { CrawlerBadge } from "./crawler-badge";
import { CRAWLERS_ANCHOR } from "./links";

type Drill = { name: string; state: CrawlerState | "any"; category: CrawlerCategory | null; blocked: boolean; path?: string };

const fmt = (n: number) => n.toLocaleString("en-US");
export function fmtBytes(n: number): string {
	if (n < 1024) return `${n} B`;
	const units = ["KB", "MB", "GB", "TB"];
	let v = n / 1024;
	let i = 0;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i++;
	}
	return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

/** Totals per category, for the category strip. Pure. */
export function categoryTotals(rows: CrawlerTrafficRow[]): Record<CrawlerCategory, { requests: number; blocked: number }> {
	const out = Object.fromEntries(CRAWLER_CATEGORIES.map((c) => [c, { requests: 0, blocked: 0 }])) as Record<CrawlerCategory, { requests: number; blocked: number }>;
	for (const r of rows) {
		const cat: CrawlerCategory = r.category ?? (r.state === "spoofed" ? "fake_crawler" : r.state === "verified" ? "verified_bot" : "unverified_bot");
		out[cat].requests += r.requests;
		out[cat].blocked += r.blocked;
	}
	return out;
}

export default function CrawlingYou() {
	const m = getMessage();
	const search = useSearchParams();
	const inWorkspace = useWorkspaceHref();
	const [window, setWindow] = useState<CrawlerWindow>("24h");
	const [rows, setRows] = useState<CrawlerTrafficRow[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [drill, setDrill] = useState<Drill | null>(() => {
		const name = search?.get("crawler") ?? "";
		const state = search?.get("state");
		if (!name && !state) return null;
		return { name, state: state === "verified" || state === "spoofed" || state === "claimed" ? state : "any", category: null, blocked: search?.get("blocked") === "1" };
	});
	const [requests, setRequests] = useState<CrawlerRequestRow[] | null>(null);
	const [drillError, setDrillError] = useState<string | null>(null);
	// SHIELD: crawler drill-down — bring the opened requests into view.
	const drillRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		if (drill) drillRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
	}, [drill]);

	const load = useCallback(async () => {
		setError(null);
		try {
			const res = await fetch(`/api/edge/crawlers/traffic?window=${window}`);
			const body = (await res.json().catch(() => ({}))) as { rows?: CrawlerTrafficRow[]; err?: string };
			if (!res.ok || !Array.isArray(body.rows)) throw new Error(body.err ?? m.CRAWL_TRAFFIC_FAILED);
			setRows(body.rows);
		} catch (e) {
			setError(e instanceof Error ? e.message : m.CRAWL_TRAFFIC_FAILED);
		}
	}, [window, m]);
	useEffect(() => {
		void load();
	}, [load]);

	useEffect(() => {
		if (!drill) return;
		let live = true;
		setRequests(null);
		setDrillError(null);
		const params = new URLSearchParams({ window, state: drill.state });
		if (drill.name) params.set("name", drill.name);
		if (drill.category) params.set("category", drill.category);
		if (drill.blocked) params.set("blocked", "1");
		if (drill.path) params.set("path", drill.path);
		fetch(`/api/edge/crawlers/requests?${params.toString()}`)
			.then(async (res) => {
				const body = (await res.json().catch(() => ({}))) as { rows?: CrawlerRequestRow[]; err?: string };
				if (!res.ok || !Array.isArray(body.rows)) throw new Error(body.err ?? m.CRAWL_TRAFFIC_FAILED);
				if (live) setRequests(body.rows);
			})
			.catch((e) => live && setDrillError(e instanceof Error ? e.message : m.CRAWL_TRAFFIC_FAILED));
		return () => {
			live = false;
		};
	}, [drill, window, m]);

	const totals = useMemo(() => (rows ? categoryTotals(rows) : null), [rows]);
	const total = rows?.reduce((s, r) => s + r.requests, 0) ?? 0;
	const spoofed = rows?.filter((r) => r.state === "spoofed").reduce((s, r) => s + r.requests, 0) ?? 0;

	return (
		<QuestionSection
			id={CRAWLERS_ANCHOR}
			question={m.CRAWL_VIEW_TITLE}
			answer={rows ? m.CRAWL_VIEW_ANSWER(total, rows.filter((r) => r.name).length, spoofed) : undefined}
			actions={
				<div className="flex items-center gap-1" role="group" aria-label={m.CRAWL_WINDOW_LABEL}>
					{(Object.keys(CRAWLER_WINDOWS) as CrawlerWindow[]).map((w) => (
						<Button key={w} size="xs" color={w === window ? "primary" : "secondary"} aria-pressed={w === window} onPress={() => setWindow(w)}>
							{m.CRAWL_WINDOWS[w]}
						</Button>
					))}
				</div>
			}
		>
			{error ? (
				<div role="alert" className="flex items-center gap-2 rounded-lg bg-error-primary px-3 py-2 text-xs text-error-primary">
					<span>{error}</span>
					<Button size="xs" color="secondary" onPress={() => void load()}>
						{m.CRAWL_RETRY}
					</Button>
				</div>
			) : null}
			{!rows && !error ? <div className="h-24 animate-pulse rounded-xl bg-bg-tertiary" aria-busy /> : null}
			{rows && rows.length === 0 ? <Note>{m.CRAWL_VIEW_EMPTY}</Note> : null}
			{rows && rows.length > 0 && totals ? (
				<>
					<ul className="flex flex-wrap gap-2" aria-label={m.CRAWL_CATEGORIES_LABEL}>
						{CRAWLER_CATEGORIES.map((c) =>
							totals[c].requests ? (
								<li key={c}>
									<button
										type="button"
										onClick={() => setDrill({ name: "", state: "any", category: c, blocked: false })}
										className={`rounded-lg px-2 py-1 text-left text-xs ring-1 hover:bg-bg-secondary ${c === "fake_crawler" ? "text-error-primary ring-error-secondary" : "text-secondary ring-border-secondary"}`}
									>
										<span className="font-medium">{m.CRAWL_CATEGORY_LABELS[c]}</span> <span className="tabular-nums">{fmt(totals[c].requests)}</span>
										{totals[c].blocked ? <span className="text-tertiary"> · {m.CRAWL_BLOCKED_N(totals[c].blocked)}</span> : null}
									</button>
								</li>
							) : null
						)}
					</ul>
					<div className="overflow-x-auto">
						<table className="w-full text-xs" aria-label={m.CRAWL_VIEW_TITLE}>
							<thead>
								<tr className="text-left text-tertiary">
									<th className="py-1 font-medium">{m.CRAWL_COL_CRAWLER}</th>
									<th className="py-1 font-medium">{m.CRAWL_COL_CATEGORY}</th>
									<th className="py-1 text-right font-medium">{m.CRAWL_COL_REQUESTS}</th>
									<th className="py-1 text-right font-medium">{m.CRAWL_COL_BANDWIDTH}</th>
									<th className="py-1 text-right font-medium">{m.CRAWL_COL_BLOCKED}</th>
									<th className="py-1 font-medium">{m.CRAWL_COL_PATHS}</th>
								</tr>
							</thead>
							<tbody>
								{rows.map((r) => {
									// SHIELD: crawler drill-down — every cell opens the requests behind it.
									const open = (blocked: boolean, path?: string) => setDrill({ name: r.name, state: r.state, category: r.name ? null : r.category, blocked, ...(path ? { path } : {}) });
									return (
										<tr key={`${r.name}|${r.state}|${r.category ?? ""}`} className="cursor-pointer border-t border-secondary hover:bg-bg-secondary" onClick={() => open(false)}>
											<td className="py-1">
												<button type="button" className="text-left" onClick={(e) => (e.stopPropagation(), open(false))} aria-label={m.CRAWL_OPEN_CRAWLER(r.name || m.CRAWL_UNNAMED)}>
													{r.name ? <CrawlerBadge badge={{ name: r.name, state: r.state }} /> : <span className="text-secondary underline decoration-dotted">{m.CRAWL_UNNAMED}</span>}
												</button>
												{r.verifiedBy ? <span className="ml-1 text-[10px] text-tertiary">{m.CRAWL_SOURCE_LABELS[r.verifiedBy] ?? r.verifiedBy}</span> : null}
											</td>
											<td className="py-1 text-secondary">
												{r.category ? (
													<button
														type="button"
														className="hover:underline"
														onClick={(e) => (e.stopPropagation(), setDrill({ name: "", state: "any", category: r.category, blocked: false }))}
														aria-label={m.CRAWL_OPEN_CATEGORY(m.CRAWL_CATEGORY_LABELS[r.category])}
													>
														{m.CRAWL_CATEGORY_LABELS[r.category]}
													</button>
												) : (
													""
												)}
											</td>
											<td className="py-1 text-right tabular-nums">
												<button type="button" className="text-brand-secondary hover:underline" onClick={(e) => (e.stopPropagation(), open(false))} aria-label={m.CRAWL_OPEN_REQUESTS(r.requests)}>
													{fmt(r.requests)}
												</button>
											</td>
											<td className="py-1 text-right tabular-nums">
												<button type="button" className="text-brand-secondary hover:underline" onClick={(e) => (e.stopPropagation(), open(false))}>
													{fmtBytes(r.bytes)}
												</button>
											</td>
											<td className="py-1 text-right tabular-nums">
												{r.blocked ? (
													<button type="button" className="text-error-primary hover:underline" onClick={(e) => (e.stopPropagation(), open(true))} aria-label={m.CRAWL_OPEN_BLOCKED(r.blocked)}>
														{fmt(r.blocked)}
													</button>
												) : (
													"0"
												)}
											</td>
											<td className="py-1 font-mono text-[11px] text-secondary">
												{r.paths.map((p) => (
													<button key={p} type="button" className="mr-2 hover:text-brand-secondary hover:underline" onClick={(e) => (e.stopPropagation(), open(false, p))} aria-label={m.CRAWL_OPEN_PATH(p)}>
														{p}
													</button>
												))}
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					</div>
				</>
			) : null}
			{drill ? (
				<div ref={drillRef} className="flex flex-col gap-2 rounded-lg p-2 ring-1 ring-border-secondary" aria-live="polite">
					<div className="flex flex-wrap items-center gap-2">
						<SubHeading>{m.CRAWL_DRILL_TITLE}</SubHeading>
						{drill.name ? <CrawlerBadge badge={{ name: drill.name, state: drill.state === "any" ? crawlerState(null) : drill.state }} /> : null}
						{drill.category ? <span className="text-xs text-secondary">{m.CRAWL_CATEGORY_LABELS[drill.category]}</span> : null}
						{drill.blocked ? <span className="text-xs text-error-primary">{m.CRAWL_DRILL_BLOCKED}</span> : null}
						{drill.path ? <span className="font-mono text-xs text-secondary">{drill.path}</span> : null}
						<Button size="xs" color="secondary" className="ml-auto" onPress={() => setDrill(null)}>
							{m.CRAWL_DRILL_CLOSE}
						</Button>
					</div>
					{drillError ? <p className="text-xs text-error-primary">{drillError}</p> : null}
					{!requests && !drillError ? <div className="h-12 animate-pulse rounded bg-bg-tertiary" aria-busy /> : null}
					{requests && requests.length === 0 ? <Note>{m.CRAWL_DRILL_EMPTY}</Note> : null}
					{requests && requests.length ? (
						<div className="max-h-80 overflow-auto">
							<table className="w-full text-xs" aria-label={m.CRAWL_DRILL_TITLE}>
								<thead>
									<tr className="text-left text-tertiary">
										<th className="py-1 font-medium">{m.CRAWL_COL_TIME}</th>
										<th className="py-1 font-medium">{m.CRAWL_COL_REQUEST}</th>
										<th className="py-1 font-medium">{m.CRAWL_COL_CLIENT}</th>
										<th className="py-1 font-medium">{m.CRAWL_COL_DECISION}</th>
										<th className="py-1 font-medium">{m.CRAWL_COL_TRACE}</th>
									</tr>
								</thead>
								<tbody>
									{requests.map((q, i) => {
										const href = ((h) => (h ? inWorkspace(h) : null))(runtimeTraceHref({ traceId: q.traceId, spanId: q.spanId }));
										return (
											<tr key={`${q.requestId || q.spanId}-${i}`} className="border-t border-secondary">
												<td className="py-1 font-mono">{q.time.slice(5, 19)}</td>
												<td className="py-1 font-mono">
													{q.method} {q.path} <span className="text-tertiary">{q.status || ""}</span>
												</td>
												<td className="py-1">
													{q.name ? <CrawlerBadge badge={{ name: q.name, state: q.state }} compact /> : null} <span className="font-mono text-tertiary">{q.network}</span>
												</td>
												<td className={`py-1 ${q.blocked ? "text-error-primary" : "text-secondary"}`}>{q.blocked ? m.CRAWL_DECISION_BLOCKED(q.findings.join(", ")) : q.findings.length ? m.CRAWL_DECISION_FLAGGED(q.findings.join(", ")) : m.CRAWL_DECISION_ALLOWED}</td>
												<td className="py-1">
													{href ? (
														<a href={href} className="text-brand-secondary hover:underline">
															{m.CRAWL_OPEN_TRACE}
														</a>
													) : null}
												</td>
											</tr>
										);
									})}
								</tbody>
							</table>
						</div>
					) : null}
				</div>
			) : null}
		</QuestionSection>
	);
}
