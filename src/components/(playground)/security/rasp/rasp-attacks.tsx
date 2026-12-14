"use client";

/**
 * SHIELD: RASP attacks — Security → RASP → Attacks: what the apps' runtime
 * protection caught, one row per app, route and attack type, attacks that were
 * let through (monitor mode) first. "Block this" opens Security → Rules with an
 * unsaved block rule for that app, route and attack; nothing changes until a
 * person who may manage policies saves it. Presentation only: the route
 * decides who may read the events.
 */

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw, ShieldOff } from "lucide-react";
import { SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { DETECTION_WINDOWS, type DetectionWindow } from "@/components/(playground)/detections/use-detections";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import { isSecurityEventId, securityEventHref } from "@/lib/security/event-replay/shared";
import { canBlockAttack, isOpenAttack, RASP_ATTACKS_LIMIT, RASP_GROUP_EVENTS_LIMIT, RASP_RULE_FILTER, raspGroupEventsHref, type RaspAttackGroup, type RaspAttacks, type RaspGroupEvents } from "@/lib/security/rasp/attacks-shared";
import { appSecurityHref } from "@/lib/application-security/shared";
import { RASP_ATTACK_TYPES, RASP_DECISIONS, isRaspAttackType, type RaspDecision } from "@/lib/security/rasp/types";
import { RASP_RULES_PATH, raspRuleDraftLink, wafRaspAppLink } from "@/lib/security/waf-rasp-links";
// SHIELD: behavior profiles.
import { behaviorProfileHref } from "@/lib/security/rasp/behavior";
import { cn } from "@/lib/utils";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const LINK = "text-xs font-medium text-sky-700 hover:underline dark:text-sky-400";
const BADGE = "inline-flex whitespace-nowrap rounded-sm border px-1.5 py-0.5 text-[11px] font-medium";
const OPEN_TONE = "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200";
const BLOCKED_TONE = "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300";
const CHIP = "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-stone-950 dark:focus-visible:ring-stone-300";
const CHIP_ON = "border-stone-900 bg-stone-900 text-white dark:border-white dark:bg-white dark:text-stone-950";
const CHIP_OFF = "border-stone-200 text-stone-600 hover:bg-stone-100 dark:border-stone-800 dark:text-stone-300 dark:hover:bg-stone-800";

type Load = { state: "loading" } | { state: "failed" } | { state: "ready"; data: RaspAttacks & { group?: RaspGroupEvents } };

const isWindow = (v: string | null | undefined): v is DetectionWindow => !!v && v in DETECTION_WINDOWS;
const isDecision = (v: string | null | undefined): v is RaspDecision => !!v && (RASP_DECISIONS as readonly string[]).includes(v);
const count = (n: number) => n.toLocaleString();

function useAttacks(period: DetectionWindow, app: string, attack: string, decision: string, rule = "", group: { route: string } | null = null, shape = "") {
	const ping = useRootStore(getPingStatus);
	const project = useRootStore(getCurrentProject) as { id?: string } | undefined;
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const [tick, setTick] = useState(0);

	useEffect(() => {
		if (ping !== "success") return;
		const controller = new AbortController();
		const end = new Date();
		setLoad({ state: "loading" });
		fetch("/api/app-security/rasp/attacks", {
			method: "POST",
			headers: getRequestHeaders({ "Content-Type": "application/json" }),
			cache: "no-store",
			signal: controller.signal,
			body: JSON.stringify({
				timeLimit: { start: new Date(end.getTime() - DETECTION_WINDOWS[period]).toISOString(), end: end.toISOString() },
				...(app ? { app } : {}),
				...(attack ? { attack } : {}),
				...(decision ? { decision } : {}),
				...(rule ? { rule } : {}),
				...(group ? { route: group.route, events: true } : {}),
				// SHIELD: behavior profiles — one shape's novel behavior events.
				...(shape ? { shape } : {}),
			}),
		})
			.then(async (response) => {
				if (!response.ok) throw new Error(String(response.status));
				const body = (await response.json()) as { data?: RaspAttacks & { group?: RaspGroupEvents } };
				if (!body.data) throw new Error("empty");
				setLoad({ state: "ready", data: body.data });
			})
			.catch(() => {
				if (!controller.signal.aborted) setLoad({ state: "failed" });
			});
		return () => controller.abort();
	}, [ping, project?.id, period, app, attack, decision, rule, group?.route, shape, tick]);

	return { load, reload: useCallback(() => setTick((n) => n + 1), []) };
}

/** SHIELD: security drill-down — a tile that narrows the list (decision) when it can. */
function Tile({ label, value, tone, onClick, active }: { label: string; value: number; tone?: string; onClick?: () => void; active?: boolean }) {
	const body = (
		<>
			<div className={MUTED}>{label}</div>
			<div className={cn("text-lg font-semibold tabular-nums text-stone-900 dark:text-stone-100", tone)}>{count(value)}</div>
		</>
	);
	if (!onClick) return <div className="rounded-md border border-stone-200 px-3 py-2 dark:border-stone-800">{body}</div>;
	return (
		<button type="button" onClick={onClick} aria-pressed={active} className={cn("rounded-md border px-3 py-2 text-left hover:border-stone-400 dark:hover:border-stone-600", active ? "border-stone-900 dark:border-stone-100" : "border-stone-200 dark:border-stone-800")}>
			{body}
		</button>
	);
}

function RowActions({ group, period }: { group: RaspAttackGroup; period: DetectionWindow }) {
	const m = getMessage();
	const open = isOpenAttack(group);
	return (
		<div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
			{/* SHIELD: security drill-down — every event of the group, not only the newest (#20). */}
			<Link className={LINK} href={raspGroupEventsHref(group, period === "7d" ? undefined : period)}>
				{m.RASP_GROUP_ALL_EVENTS(count(group.events))}
			</Link>
			{open && canBlockAttack(group.attack) ? (
				<Button size="sm" variant="outline" asChild>
					<Link href={raspRuleDraftLink(group.app, { route: group.route || undefined, attack: group.attack, action: "block" })} title={m.RASP_ATTACKS_BLOCK_HINT}>
						{m.RASP_ATTACKS_BLOCK}
					</Link>
				</Button>
			) : null}
			{open && !canBlockAttack(group.attack) ? (
				<span className={MUTED} title={m.RASP_ATTACKS_REPORT_ONLY_HINT}>
					{m.RASP_ATTACKS_REPORT_ONLY}
				</span>
			) : null}
			{isSecurityEventId(group.latestEventId) ? (
				<Link className={LINK} href={securityEventHref("rasp", group.latestEventId, { app: group.app, at: group.lastSeen })}>
					{m.RASP_ATTACKS_DETAILS}
				</Link>
			) : null}
			{/* SHIELD: behavior profiles — approve or deny the shapes behind a novel behavior. */}
			{group.attack === "novel_behavior" ? (
				<Link className={LINK} href={behaviorProfileHref(group.app)}>
					{m.RASP_BEHAVIOR_OPEN_PROFILE}
				</Link>
			) : null}
			<Link className={LINK} href={wafRaspAppLink(group.app)}>
				{m.RASP_ATTACKS_APP_SETTINGS}
			</Link>
		</div>
	);
}

/** SHIELD: security drill-down — one group's events, newest first, each opening its replay (#20). */
function GroupEvents({ app, attack, route, events, onClose }: { app: string; attack: string; route: string; events: RaspGroupEvents; onClose: () => void }) {
	const m = getMessage();
	return (
		<section aria-label={m.RASP_GROUP_EVENTS_TITLE(attack, app, route || m.RASP_ATTACKS_NO_ROUTE)} className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
			<div className="flex flex-wrap items-center gap-2">
				<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.RASP_GROUP_EVENTS_TITLE(attack, app, route || m.RASP_ATTACKS_NO_ROUTE)}</h3>
				<Button size="sm" variant="ghost" className="ml-auto" onClick={onClose}>
					{m.DRILL_CLEAR}
				</Button>
			</div>
			{events.events.length ? (
				<div className="overflow-x-auto">
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>{m.RASP_ATTACKS_COL_LAST_SEEN}</TableHead>
								<TableHead>{m.RASP_GROUP_COL_DECISION}</TableHead>
								<TableHead>{m.RASP_GROUP_COL_RULE}</TableHead>
								<TableHead>{m.RASP_GROUP_COL_SINK}</TableHead>
								<TableHead className="text-right">{m.RASP_ATTACKS_COL_EVENTS}</TableHead>
								<TableHead />
							</TableRow>
						</TableHeader>
						<TableBody>
							{events.events.map((e) => (
								<TableRow key={`${e.eventId}:${e.at}`}>
									<TableCell className="whitespace-nowrap text-xs tabular-nums">{formatDateTime(e.at)}</TableCell>
									<TableCell>
										<span className={cn(BADGE, e.decision === "monitored" ? OPEN_TONE : BLOCKED_TONE)}>{m.RASP_ATTACKS_DECISION_LABELS[e.decision] ?? e.decision}</span>
									</TableCell>
									<TableCell className="font-mono text-xs">{e.rule || "—"}</TableCell>
									<TableCell className="font-mono text-xs">{e.sink || "—"}</TableCell>
									<TableCell className="text-right text-xs tabular-nums">{count(e.count)}</TableCell>
									<TableCell className="text-right">
										{isSecurityEventId(e.eventId) ? (
											<Link className={LINK} href={securityEventHref("rasp", e.eventId, { app, at: e.at })}>
												{m.RASP_ATTACKS_DETAILS}
											</Link>
										) : null}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</div>
			) : (
				<p className={MUTED}>{m.RASP_ATTACKS_EMPTY_FILTERED}</p>
			)}
			{events.truncated ? <p className={MUTED}>{m.RASP_GROUP_EVENTS_TRUNCATED(RASP_GROUP_EVENTS_LIMIT)}</p> : null}
		</section>
	);
}

export default function RaspAttacksView() {
	const m = getMessage();
	const router = useRouter();
	const pathname = usePathname();
	const search = useSearchParams();
	const windowParam = search?.get("window");
	const period: DetectionWindow = isWindow(windowParam) ? windowParam : "7d";
	const app = search?.get("app") || "";
	const attackParam = search?.get("attack");
	const attack = isRaspAttackType(attackParam) ? attackParam : "";
	const decisionParam = search?.get("decision");
	const decision = isDecision(decisionParam) ? decisionParam : "";
	// SHIELD: security drill-down — ?rule=: the events one rule reported (custom.<id> for a rules-engine rule).
	const ruleParam = search?.get("rule") || "";
	const rule = RASP_RULE_FILTER.test(ruleParam) ? ruleParam : "";
	// SHIELD: security drill-down — ?events=1&route=: one group's events (with its app and attack).
	const routeParam = search?.get("route");
	const groupKey = search?.get("events") === "1" && app && attack && routeParam !== null && routeParam !== undefined ? routeParam : null;
	const group = useMemo(() => (groupKey === null ? null : { route: groupKey }), [groupKey]);
	// SHIELD: behavior profiles — ?shape=: one novel behavior shape's events (from the Behavior tab).
	const shapeParam = search?.get("shape") || "";
	const shape = shapeParam.length <= 200 ? shapeParam : "";
	const { load, reload } = useAttacks(period, app, attack, decision, rule, group, shape);

	// Apps seen in this window, so the app filter lists real choices; the chosen one stays listed.
	const [knownApps, setKnownApps] = useState<string[]>([]);
	useEffect(() => {
		if (load.state !== "ready") return;
		setKnownApps((prev) => Array.from(new Set([...prev, ...load.data.groups.map((g) => g.app), ...(app ? [app] : [])])).sort());
	}, [load, app]);

	const setParam = (patch: Record<string, string>) => {
		const query = new URLSearchParams(search?.toString() || "");
		for (const [key, value] of Object.entries(patch)) {
			if (value) query.set(key, value);
			else query.delete(key);
		}
		const rest = query.toString();
		router.replace(rest ? `${pathname}?${rest}` : pathname || "", { scroll: false });
	};

	const filtered = Boolean(app || attack || decision || rule || shape);
	const data = load.state === "ready" ? load.data : null;
	const letThrough = useMemo(() => (data ? data.groups.filter(isOpenAttack).reduce((n, g) => n + g.monitored, 0) : 0), [data]);
	const attackLabel = (a: string) => m.RASP_ATTACK_LABELS[a] ?? a;

	let body: React.ReactNode;
	if (load.state === "loading") body = <p className={MUTED}>{m.RASP_ATTACKS_LOADING}</p>;
	else if (load.state === "failed")
		body = (
			<div className="flex items-center gap-3">
				<p className="text-sm text-red-600 dark:text-red-400">{m.RASP_ATTACKS_FAILED}</p>
				<Button size="sm" variant="outline" onClick={reload}>
					{m.RASP_ATTACKS_RETRY}
				</Button>
			</div>
		);
	else if (!data || data.unavailable || data.groups.length === 0)
		body = (
			<div className="flex flex-col items-start gap-2 rounded-md border border-dashed border-stone-300 p-6 dark:border-stone-700">
				<ShieldOff className="h-5 w-5 text-stone-400" aria-hidden />
				<p className="text-sm font-medium text-stone-800 dark:text-stone-200">{filtered ? m.RASP_ATTACKS_EMPTY_FILTERED : m.RASP_ATTACKS_EMPTY}</p>
				{filtered ? null : (
					<>
						<p className={MUTED}>{m.RASP_ATTACKS_EMPTY_HINT}</p>
						<Link className={LINK} href={RASP_RULES_PATH}>
							{m.RASP_ATTACKS_SETUP_LINK}
						</Link>
					</>
				)}
			</div>
		);
	else
		body = (
			<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>{m.RASP_ATTACKS_COL_STATUS}</TableHead>
							<TableHead>{m.RASP_ATTACKS_COL_ATTACK}</TableHead>
							<TableHead>{m.RASP_ATTACKS_COL_APP}</TableHead>
							<TableHead>{m.RASP_ATTACKS_COL_ROUTE}</TableHead>
							<TableHead className="text-right">{m.RASP_ATTACKS_COL_EVENTS}</TableHead>
							<TableHead>{m.RASP_ATTACKS_COL_LAST_SEEN}</TableHead>
							<TableHead className="text-right">
								<span className="sr-only">{m.RASP_ATTACKS_COL_ACTIONS}</span>
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{data.groups.map((g) => (
							<TableRow key={`${g.app}\u0000${g.route}\u0000${g.attack}`}>
								<TableCell>
									<span className={cn(BADGE, isOpenAttack(g) ? OPEN_TONE : BLOCKED_TONE)}>{isOpenAttack(g) ? m.RASP_ATTACKS_STATUS_OPEN : m.RASP_ATTACKS_STATUS_BLOCKED}</span>
								</TableCell>
								<TableCell>
									<div className="text-sm font-medium text-stone-900 dark:text-stone-100">{attackLabel(g.attack)}</div>
									{g.cve ? <div className={MUTED}>{g.cve}</div> : null}
								</TableCell>
								<TableCell className="text-sm">
									<Link className={LINK} href={appSecurityHref(g.app)}>
										{g.app}
									</Link>
								</TableCell>
								<TableCell className="max-w-[18rem]">
									{g.route ? (
										<span className="break-all font-mono text-xs">
											{g.method ? `${g.method} ` : ""}
											{g.route}
										</span>
									) : (
										<span className={MUTED}>{m.RASP_ATTACKS_NO_ROUTE}</span>
									)}
								</TableCell>
								<TableCell className="text-right">
									<div className="text-sm tabular-nums">{count(g.events)}</div>
									<div className={MUTED}>{m.RASP_ATTACKS_EVENTS_SPLIT(count(g.blocked), count(g.monitored))}</div>
								</TableCell>
								<TableCell className="whitespace-nowrap text-xs tabular-nums">{formatDateTime(g.lastSeen)}</TableCell>
								<TableCell>
									<RowActions group={g} period={period} />
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</div>
		);

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-2">
				<div role="group" aria-label={m.RASP_ATTACKS_FILTER_DECISION} className="flex flex-wrap gap-1.5">
					{(["", ...RASP_DECISIONS] as const).map((d) => (
						<button key={d || "all"} type="button" aria-pressed={decision === d} onClick={() => setParam({ decision: d })} className={cn(CHIP, decision === d ? CHIP_ON : CHIP_OFF)}>
							{m.RASP_ATTACKS_DECISION_LABELS[d || "all"]}
						</button>
					))}
				</div>
				<select aria-label={m.RASP_ATTACKS_FILTER_ATTACK} className={cn(SELECT_CLASSES, "w-48")} value={attack} onChange={(e) => setParam({ attack: e.target.value })}>
					<option value="">{m.RASP_ATTACKS_ALL_ATTACKS}</option>
					{RASP_ATTACK_TYPES.map((a) => (
						<option key={a} value={a}>
							{attackLabel(a)}
						</option>
					))}
				</select>
				<select aria-label={m.RASP_ATTACKS_FILTER_APP} className={cn(SELECT_CLASSES, "w-48")} value={app} onChange={(e) => setParam({ app: e.target.value })}>
					<option value="">{m.RASP_ATTACKS_ALL_APPS}</option>
					{knownApps.map((a) => (
						<option key={a} value={a}>
							{a}
						</option>
					))}
				</select>
				<select aria-label={m.DETECTIONS_WINDOW} className={cn(SELECT_CLASSES, "w-40")} value={period} onChange={(e) => setParam({ window: isWindow(e.target.value) && e.target.value !== "7d" ? e.target.value : "" })}>
					{(Object.keys(DETECTION_WINDOWS) as DetectionWindow[]).map((w) => (
						<option key={w} value={w}>
							{m.DETECTIONS_WINDOW_LABELS[w]}
						</option>
					))}
				</select>
				{rule ? (
					<button type="button" className={cn(CHIP, CHIP_ON)} onClick={() => setParam({ rule: "" })} aria-label={m.RASP_ATTACKS_CLEAR_RULE(rule)}>
						{m.RASP_ATTACKS_RULE_CHIP(rule)}
					</button>
				) : null}
				{shape ? (
					<button type="button" className={cn(CHIP, CHIP_ON)} onClick={() => setParam({ shape: "" })} aria-label={m.RASP_BEHAVIOR_CLEAR_SHAPE(shape)}>
						{m.RASP_BEHAVIOR_SHAPE_CHIP(shape)}
					</button>
				) : null}
				<Button size="sm" variant="outline" className="ml-auto" onClick={reload} disabled={load.state === "loading"}>
					<RefreshCw className={cn("mr-1 h-3.5 w-3.5", load.state === "loading" && "animate-spin")} aria-hidden />
					{m.COMMAND_VIEW_REFRESH}
				</Button>
			</div>

			{data && !data.unavailable ? (
				<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
					<Tile label={m.RASP_ATTACKS_TILE_EVENTS} value={data.totals.events} onClick={() => setParam({ decision: "" })} active={!decision} />
					<Tile label={m.RASP_ATTACKS_TILE_LET_THROUGH} value={data.totals.monitored} tone={data.totals.monitored ? "text-amber-700 dark:text-amber-300" : undefined} onClick={() => setParam({ decision: "monitored" })} active={decision === "monitored"} />
					<Tile label={m.RASP_ATTACKS_TILE_BLOCKED} value={data.totals.blocked} onClick={() => setParam({ decision: "blocked" })} active={decision === "blocked"} />
					<Tile label={m.RASP_ATTACKS_TILE_APPS} value={data.totals.apps} />
				</div>
			) : null}

			{letThrough > 0 ? (
				<p role="note" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
					{m.RASP_ATTACKS_LET_THROUGH_NOTICE(count(letThrough))}{" "}
					<Link className="font-medium underline underline-offset-2" href={RASP_RULES_PATH}>
						{m.NAV_RASP_RULES}
					</Link>
				</p>
			) : null}

			{group && data?.group ? (
				<GroupEvents app={app} attack={attackLabel(attack)} route={group.route} events={data.group} onClose={() => setParam({ events: "", route: "" })} />
			) : null}

			{body}

			{data?.truncated ? <p className={MUTED}>{m.RASP_ATTACKS_TRUNCATED(RASP_ATTACKS_LIMIT)}</p> : null}
		</div>
	);
}
