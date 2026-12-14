"use client";

/**
 * SHIELD: Shield360 Edge instances on Detections → Runtime events → Shield360
 * Edge → Instances: every Edge that sent telemetry or enrolled, with its
 * version, pod, last request, load, answers, errors and routes, and a panel
 * per instance with the way to its live requests, events, traffic and logs.
 * Presentation only: the route decides who may read them.
 */

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Empty, Loading, MUTED, when } from "@/components/(playground)/command/command-parts";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import { WAF_RASP_TABS, wafRaspTabLink } from "@/lib/security/waf-rasp-links";
import { edgeLogsHref, type EdgeInstance } from "@/lib/security/edge-instances/shared";
import { cn } from "@/lib/utils";
import { getRequestHeaders } from "@/utils/api";
import { BADGE, TONE } from "./edge-report";
import { DETECTION_WINDOWS, type DetectionWindow } from "./use-detections";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

const QUIET_MS = 5 * 60_000;
const isoOf = (t: string) => (t.includes("T") ? t : `${t.replace(" ", "T")}Z`);
export const isQuiet = (lastSeen: string, now = Date.now()) => !lastSeen || now - new Date(isoOf(lastSeen)).getTime() > QUIET_MS;

type Load = { state: "idle" | "loading" | "ok" | "denied" | "error"; data: EdgeInstance[] | null; error?: string };

function useEdgeInstances(period: DetectionWindow, projectId: string | null) {
	const [load, setLoad] = useState<Load>({ state: "idle", data: null });
	const seq = useRef(0);
	const run = useCallback(async () => {
		if (!projectId) return;
		const mine = ++seq.current;
		const end = new Date();
		const params = new URLSearchParams({ start: new Date(end.getTime() - DETECTION_WINDOWS[period]).toISOString(), end: end.toISOString() });
		setLoad((prev) => ({ state: "loading", data: prev.data }));
		let next: Load;
		try {
			const res = await fetch(`/api/app-security/edge-instances?${params.toString()}`, { headers: getRequestHeaders(), cache: "no-store" });
			let json: { data?: EdgeInstance[]; err?: string } = {};
			try {
				json = (await res.json()) as typeof json;
			} catch {
				json = {};
			}
			if (res.status === 401 || res.status === 403) next = { state: "denied", data: null, error: json.err };
			else if (!res.ok || !json.data) next = { state: "error", data: null, error: json.err };
			else next = { state: "ok", data: json.data };
		} catch {
			next = { state: "error", data: null };
		}
		if (mine === seq.current) setLoad(next);
	}, [period, projectId]);
	useEffect(() => {
		void run();
	}, [run]);
	return { ...load, reload: run };
}

function StatusBadges({ i }: { i: EdgeInstance }) {
	const m = getMessage();
	const quiet = isQuiet(i.lastSeen);
	return (
		<span className="flex flex-wrap gap-1">
			<span className={`${BADGE} ${quiet ? TONE.stone : TONE.emerald}`} title={quiet ? m.EDGE_INSTANCE_QUIET_HINT : undefined}>
				{quiet ? m.EDGE_INSTANCE_QUIET : m.EDGE_INSTANCE_LIVE_NOW}
			</span>
			{i.enrolled ? (
				<span className={`${BADGE} ${TONE.sky}`}>{m.EDGE_INSTANCE_ENROLLED}</span>
			) : (
				<span className={`${BADGE} ${TONE.amber}`} title={m.EDGE_INSTANCE_NOT_ENROLLED_HINT}>
					{m.EDGE_INSTANCE_NOT_ENROLLED}
				</span>
			)}
		</span>
	);
}

export type InstanceAction = { view: "live" | "events" | "traffic"; instance: string };

function InstancePanel({ i, onOpen }: { i: EdgeInstance; onOpen: (a: InstanceAction) => void }) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	const f = m.EDGE_INSTANCE_FACTS;
	const ms = m.EDGE_TRAFFIC_MS;
	const name = i.name || m.EDGE_FLEET_UNNAMED;
	const facts: [string, string][] = [
		[f.version, i.version],
		[f.pod, i.pod],
		[f.namespace, i.namespace],
		[f.environment, i.environment],
		[f.lastSeen, i.lastSeen ? when(isoOf(i.lastSeen)) : ""],
		[f.firstSeen, i.firstSeen ? when(isoOf(i.firstSeen)) : ""],
		[f.requests, i.requests ? i.requests.toLocaleString() : ""],
		[f.answered, i.requests ? i.answered.toLocaleString() : ""],
		[f.errors, i.requests ? i.errors5xx.toLocaleString() : ""],
		[f.p95, i.requests ? ms(i.p95Ms) : ""],
		[f.health, i.enrolled ? i.enrolled.health : ""],
		[f.lastHeartbeat, i.enrolled?.lastHeartbeat ? when(i.enrolled.lastHeartbeat) : ""],
		[f.policy, i.enrolled?.policyVersion ?? ""],
		[f.enrolledAt, i.enrolled?.enrolledAt ? when(i.enrolled.enrolledAt) : ""],
	];
	return (
		<div className="flex flex-col gap-4" data-testid="edge-instance-panel">
			<SheetHeader>
				<SheetTitle className="flex flex-wrap items-center gap-2">
					{m.EDGE_INSTANCE_PANEL_TITLE(name)}
					<StatusBadges i={i} />
				</SheetTitle>
				<SheetDescription>{i.enrolled ? null : m.EDGE_INSTANCE_NOT_ENROLLED_HINT}</SheetDescription>
			</SheetHeader>
			<dl className="border-t border-stone-200 pt-3 dark:border-stone-800">
				{facts
					.filter(([, v]) => v)
					.map(([label, value]) => (
						<div key={label} className="flex items-baseline justify-between gap-3 py-1 text-sm">
							<dt className="text-stone-500 dark:text-stone-400">{label}</dt>
							<dd className="break-all text-right font-medium text-stone-900 dark:text-stone-100">{value}</dd>
						</div>
					))}
			</dl>
			{i.routes.length ? (
				<section className="border-t border-stone-200 pt-3 dark:border-stone-800">
					<h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.EDGE_INSTANCE_ROUTES}</h3>
					<ul className="flex flex-wrap gap-1">
						{i.routes.map((r) => (
							<li key={r} className={`${BADGE} ${TONE.stone} font-mono`}>
								{r}
							</li>
						))}
					</ul>
				</section>
			) : null}
			<div className="flex flex-wrap gap-2">
				<Button size="sm" onClick={() => onOpen({ view: "live", instance: i.name })}>
					{m.EDGE_INSTANCE_OPEN_LIVE}
				</Button>
				<Button size="sm" variant="outline" onClick={() => onOpen({ view: "events", instance: i.name })}>
					{m.EDGE_INSTANCE_OPEN_EVENTS}
				</Button>
				<Button size="sm" variant="outline" onClick={() => onOpen({ view: "traffic", instance: i.name })}>
					{m.EDGE_INSTANCE_OPEN_TRAFFIC}
				</Button>
				<Button size="sm" variant="outline" asChild>
					<Link href={inWorkspace(edgeLogsHref(i.name)) ?? ""}>{m.EDGE_INSTANCE_OPEN_LOGS}</Link>
				</Button>
				{i.enrolled ? null : (
					<Button size="sm" variant="ghost" asChild>
						<Link href={wafRaspTabLink(WAF_RASP_TABS.edge)}>{m.EDGE_INSTANCE_ENROLL}</Link>
					</Button>
				)}
			</div>
		</div>
	);
}

export default function EdgeInstances({ period, projectId, onOpen }: { period: DetectionWindow; projectId: string | null; onOpen: (a: InstanceAction) => void }) {
	const m = getMessage();
	const load = useEdgeInstances(period, projectId);
	const [selected, setSelected] = useState<number | null>(null);
	const c = m.EDGE_FLEET_COL;
	if (load.state === "denied") return <Empty text={load.error || m.RUNTIME_EVENTS_DENIED} />;
	if (load.state === "error" && !load.data)
		return (
			<div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
				{load.error || m.EDGE_FLEET_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={() => void load.reload()}>
					{m.COMMAND_VIEW_RETRY}
				</Button>
			</div>
		);
	if (!load.data) return <Loading />;
	if (!load.data.length)
		return (
			<div className="flex flex-col gap-1">
				<Empty text={m.EDGE_FLEET_EMPTY} />
				<p className={MUTED}>{m.EDGE_FLEET_EMPTY_HINT}</p>
			</div>
		);
	const rows = load.data;
	const picked = selected !== null ? rows[selected] ?? null : null;
	return (
		<div className="flex flex-col gap-3" data-testid="edge-instances">
			<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
				<Table className="text-xs">
					<TableHeader>
						<TableRow>
							{(["name", "status", "version", "pod", "last", "requests", "answered", "e5", "p95", "routes"] as const).map((k) => (
								<TableHead key={k} className={["requests", "answered", "e5", "p95", "routes"].includes(k) ? "text-right" : ""}>
									{c[k]}
								</TableHead>
							))}
						</TableRow>
					</TableHeader>
					<TableBody>
						{rows.map((i, idx) => (
							<TableRow key={i.name || `unnamed-${idx}`} data-testid="edge-instance-row" className="cursor-pointer" onClick={() => setSelected(idx)}>
								<TableCell>
									<button type="button" className="text-left font-medium text-sky-700 hover:underline dark:text-sky-400" onClick={(e) => (e.stopPropagation(), setSelected(idx))}>
										{i.name || m.EDGE_FLEET_UNNAMED}
									</button>
								</TableCell>
								<TableCell>
									<StatusBadges i={i} />
								</TableCell>
								<TableCell className="font-mono">{i.version || "—"}</TableCell>
								<TableCell className="max-w-48 truncate font-mono" title={i.pod}>
									{i.pod || "—"}
								</TableCell>
								<TableCell className="whitespace-nowrap">{i.lastSeen ? when(isoOf(i.lastSeen)) : "—"}</TableCell>
								<TableCell className="text-right tabular-nums">{i.requests.toLocaleString()}</TableCell>
								<TableCell className="text-right tabular-nums">{i.answered.toLocaleString()}</TableCell>
								<TableCell className={cn("text-right tabular-nums", i.errors5xx && "text-rose-700 dark:text-rose-400")}>{i.errors5xx.toLocaleString()}</TableCell>
								<TableCell className="text-right tabular-nums">{i.requests ? m.EDGE_TRAFFIC_MS(i.p95Ms) : "—"}</TableCell>
								<TableCell className="text-right tabular-nums" title={i.routes.join(", ")}>
									{i.routes.length}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</div>
			<Sheet open={Boolean(picked)} onOpenChange={(open) => !open && setSelected(null)}>
				<SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
					{picked ? (
						<InstancePanel
							i={picked}
							onOpen={(a) => {
								setSelected(null);
								onOpen(a);
							}}
						/>
					) : null}
				</SheetContent>
			</Sheet>
		</div>
	);
}
