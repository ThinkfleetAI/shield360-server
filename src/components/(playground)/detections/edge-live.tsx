"use client";

/**
 * SHIELD: Shield360 Edge live requests on Detections → Runtime events →
 * Shield360 Edge → Live: the newest requests through Edge (or one instance,
 * route or host), refreshed every few seconds, newest first, with what Edge
 * did and the way to each request's trace. Presentation only.
 */

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Empty, MUTED } from "@/components/(playground)/command/command-parts";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import type { EdgeLiveRow } from "@/lib/security/edge-instances/shared";
import { runtimeTraceHref } from "@/lib/security/runtime-events/shared";
import { cn } from "@/lib/utils";
import { getRequestHeaders } from "@/utils/api";
import { BADGE, TONE } from "./edge-report";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

export const LIVE_POLL_MS = 5000;
const KEEP = 300;

const isoOf = (t: string) => (t.includes("T") ? t : `${t.replace(" ", "T")}Z`);
const clock = (t: string) => new Date(isoOf(t)).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const statusTone = (s: number) => (s >= 500 ? TONE.rose : s >= 400 ? TONE.amber : TONE.stone);

/** New rows first, the ones already shown after, at most KEEP. */
export function mergeLive(fresh: EdgeLiveRow[], shown: EdgeLiveRow[]): EdgeLiveRow[] {
	const seen = new Set(shown.map((r) => r.spanId));
	return [...fresh.filter((r) => !seen.has(r.spanId)), ...shown].slice(0, KEEP);
}

export default function EdgeLive({ filters, projectId }: { filters: Record<string, string>; projectId: string | null }) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	const [rows, setRows] = useState<EdgeLiveRow[]>([]);
	const [paused, setPaused] = useState(false);
	const [failed, setFailed] = useState(false);
	const [updated, setUpdated] = useState<Date | null>(null);
	const [loaded, setLoaded] = useState(false);
	const since = useRef<string | null>(null);
	const key = JSON.stringify(filters);

	const poll = useCallback(async () => {
		if (!projectId) return;
		const params = new URLSearchParams(JSON.parse(key) as Record<string, string>);
		if (since.current) params.set("since", since.current);
		try {
			const res = await fetch(`/api/app-security/edge-live?${params.toString()}`, { headers: getRequestHeaders(), cache: "no-store" });
			const json = (await res.json().catch(() => ({}))) as { data?: EdgeLiveRow[] };
			if (!res.ok || !json.data) throw new Error("live");
			const fresh = json.data;
			if (fresh.length) since.current = isoOf(fresh[0].time);
			else if (!since.current) since.current = new Date(Date.now() - 15 * 60_000).toISOString();
			setRows((prev) => mergeLive(fresh, prev));
			setFailed(false);
			setUpdated(new Date());
		} catch {
			setFailed(true);
		} finally {
			setLoaded(true);
		}
	}, [key, projectId]);

	// A new filter starts over.
	useEffect(() => {
		since.current = null;
		setRows([]);
		setLoaded(false);
	}, [key]);

	useEffect(() => {
		if (paused) return;
		void poll();
		const t = setInterval(() => void poll(), LIVE_POLL_MS);
		return () => clearInterval(t);
	}, [poll, paused]);

	const c = m.EDGE_LIVE_COL;
	const ms = m.EDGE_TRAFFIC_MS;
	return (
		<section aria-label={m.EDGE_LIVE_TITLE} className="flex flex-col gap-2" data-testid="edge-live">
			<div className="flex flex-wrap items-center gap-2">
				<h3 className="text-sm font-semibold">{m.EDGE_LIVE_TITLE}</h3>
				<span className={cn(BADGE, paused ? TONE.stone : TONE.emerald)} aria-live="polite">
					{paused ? m.EDGE_LIVE_PAUSED : m.EDGE_INSTANCE_LIVE_NOW}
				</span>
				<span className={MUTED}>{[updated ? m.EDGE_LIVE_UPDATED(updated.toLocaleTimeString()) : "", rows.length ? m.EDGE_LIVE_SHOWN(rows.length) : ""].filter(Boolean).join(" · ")}</span>
				<Button size="sm" variant="outline" className="ml-auto" onClick={() => setPaused((p) => !p)}>
					{paused ? <Play className="mr-1 h-3.5 w-3.5" aria-hidden /> : <Pause className="mr-1 h-3.5 w-3.5" aria-hidden />}
					{paused ? m.EDGE_LIVE_RESUME : m.EDGE_LIVE_PAUSE}
				</Button>
			</div>
			<p className={MUTED}>{m.EDGE_LIVE_HINT}</p>
			{failed ? (
				<p role="alert" className="text-xs text-amber-700 dark:text-amber-400">
					{m.EDGE_LIVE_LOAD_FAILED}
				</p>
			) : null}
			{loaded && !rows.length ? (
				<Empty text={m.EDGE_LIVE_EMPTY} />
			) : (
				<div className="max-h-128 overflow-auto rounded-md border border-stone-200 dark:border-stone-800">
					<Table className="text-xs">
						<TableHeader>
							<TableRow>
								{(["time", "request", "status", "outcome", "findings", "time_ms", "route", "client", "instance"] as const).map((k) => (
									<TableHead key={k} className={k === "time_ms" ? "text-right" : ""}>
										{c[k]}
									</TableHead>
								))}
							</TableRow>
						</TableHeader>
						<TableBody>
							{rows.map((r) => {
								const trace = inWorkspace(runtimeTraceHref(r) ?? "");
								return (
									<TableRow key={r.spanId} data-testid="edge-live-row">
										<TableCell className="whitespace-nowrap font-mono tabular-nums">
											{trace ? (
												<Link href={trace} className="text-sky-700 hover:underline dark:text-sky-400" title={m.EDGE_LIVE_OPEN_TRACE}>
													{clock(r.time)}
												</Link>
											) : (
												clock(r.time)
											)}
										</TableCell>
										<TableCell className="max-w-[16rem] truncate" title={`${r.method} ${r.host}${r.path}`}>
											<span className="font-medium">{r.method}</span> {r.host}
											<span className="font-mono">{r.path}</span>
										</TableCell>
										<TableCell>
											<span className={`${BADGE} ${statusTone(r.status)}`}>{r.status || "—"}</span>
										</TableCell>
										<TableCell>
											<span className={`${BADGE} ${r.answered ? TONE.emerald : TONE.stone}`}>{m.EDGE_LIVE_OUTCOME[r.answered ? "answered" : "forwarded"]}</span>
										</TableCell>
										<TableCell className="max-w-56 truncate">{r.findings.map((f) => m.EDGE_REPORT_RULE_LABELS[f] ?? f).join(", ") || "—"}</TableCell>
										<TableCell className="whitespace-nowrap text-right tabular-nums">{r.upstreamMs ? m.EDGE_LIVE_APP_TIME(ms(r.durationMs), ms(r.upstreamMs)) : ms(r.durationMs)}</TableCell>
										<TableCell className="whitespace-nowrap">{[r.route, r.app && r.app !== r.route ? `(${r.app})` : ""].filter(Boolean).join(" ") || "—"}</TableCell>
										<TableCell className="whitespace-nowrap font-mono">
											{r.clientNetwork || "—"}
											{r.clientKind ? <span className="ml-1 font-sans text-stone-500">{m.EDGE_REPORT_KIND_LABELS[r.clientKind] ?? r.clientKind}</span> : null}
										</TableCell>
										<TableCell className="max-w-40 truncate font-mono" title={r.instance}>
											{r.instance || "—"}
										</TableCell>
									</TableRow>
								);
							})}
						</TableBody>
					</Table>
				</div>
			)}
		</section>
	);
}
