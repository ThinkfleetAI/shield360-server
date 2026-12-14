"use client";

/**
 * SHIELD: Command — the command view.
 *
 * One live view of every app and agent across the projects the caller may
 * read in the current organization: health (incidents, alerts, uptime,
 * issues, infrastructure) from /api/command/overview, and runtime protection,
 * guard decisions, AI security and AI analyst findings from
 * /api/command/security, live connections from /api/command/live and recent
 * logs from /api/command/logs. All are polled; filters narrow by project (on
 * the server), severity (on the server for logs, here otherwise) and app or
 * agent (here). App rows, live connections, security events and log records
 * open in their own project and environment.
 *
 * Presentation only. The routes enforce the permission, the Security module
 * (402 on plans without it) and each project's role on their own; this page
 * shows the upgrade teaser instead of the security part when the plan lacks
 * it, and never sends that request. The page itself sits behind the neutral
 * feature-access hook for the command view (an override may refuse there) and
 * behind CommandPageGate, which asks the summaries' own server gate first, so
 * a role without the command view sees the refusal instead of a page that
 * loads and then fails. The server's checks stay the authority.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Activity, AlertTriangle, Loader2, Network, RefreshCw, Radar, ScrollText, ShieldAlert } from "lucide-react";
import FeatureAccess from "@/components/rbac/feature-access";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Panel, ValueTile } from "@/components/(playground)/compliance/parts";
import { SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { CrossModulePanel, ModuleTeaser } from "@/components/module-teaser";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import { openInProjectEnvironment } from "@/helpers/client/project";
import {
	COMMAND_WINDOWS,
	DEFAULT_COMMAND_WINDOW,
	isCommandWindow,
	type CommandFeedItem,
	type CommandLive,
	type CommandLogs,
	type CommandOverview,
	type CommandOverviewTotals,
	type CommandProjectStatus,
	type CommandSecurity,
	type CommandWindow,
} from "@/lib/command/shared";
import {
	ALL_APPS,
	COMMAND_SEVERITY_FILTERS,
	agentPath,
	appViewCounts,
	commandAppOptions,
	commandAppRows,
	commandLivePath,
	commandPath,
	filterAppRows,
	filterFeed,
	filterLive,
	filterLogs,
	filterRefs,
	isCommandSeverityFilter,
	overviewTotalsFor,
	sectionLabels,
	securityTilesFor,
	type CommandAppRow,
	type CommandAppView,
	type CommandFilters,
	type CommandSeverityFilter,
	type TileValue,
} from "@/lib/command/view";
import { getCurrentOrganisation } from "@/selectors/organisation";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
// SHIELD: workspace isolation — the command view shows only the workspaces the person holds.
import { useModuleAccess } from "@/features/module-access";
import { availableWorkspaces, type WorkspaceId } from "@/lib/workspaces/catalog";
import { heldWorkspaces, hrefForHolder } from "@/lib/workspaces/routes";
import { useCommandPoll, type CommandPoll } from "./use-command-poll";
// SHIELD: behavior engine — its findings across projects.
import BehaviorPart from "./behavior-part";
// SHIELD: Command center — shared pieces, the apps grid with its panels, and the threat map.
import { clock, count, Empty, LINK, Loading, MUTED, NUM, SeverityBadge, when, type CommandOpen } from "./command-parts";
import { AppPanel, AppsGrid, AppViewChips, EventPanel } from "./command-apps";
import { ThreatMap } from "./command-threats";
// SHIELD: investigation charts — the live connections as a flow that filters the list.
import ActiveFilters from "@/components/charts/active-filters";
import ChartFrame from "@/components/charts/chart-frame";
import { FlowSankey, FlowTable } from "@/components/charts/flow-sankey";
import { selectionLabels, type FlowGraph, type FlowSelection } from "@/lib/charts/flow";
import { filterLiveByFlow, liveFlow } from "@/lib/command/flow";
import { cn } from "@/lib/utils";
// SHIELD: one Live view — the live map link opens Live's Outbound direction.
import { OUTBOUND_LIVE_HREF } from "@/lib/security/live/directions";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";
const SECURITY_API = "/api/command/security";
// Two series, blocked and monitored: rose and amber, a shade lighter on dark.
const CHART_VARS = "[--cmd-blocked:#e11d48] [--cmd-monitored:#d97706] dark:[--cmd-blocked:#fb7185] dark:[--cmd-monitored:#fbbf24]";

function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
	const m = getMessage();
	return (
		<div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
			<span className="flex items-center gap-2 font-medium">
				<AlertTriangle className="h-4 w-4" aria-hidden />
				{m.COMMAND_VIEW_ERROR_TITLE}
			</span>
			<span>{message}</span>
			<Button size="sm" variant="outline" onClick={onRetry}>
				{m.COMMAND_VIEW_RETRY}
			</Button>
		</div>
	);
}

/** An error while earlier data is on screen: one line above it. */
function StaleNote({ message }: { message: string }) {
	return (
		<p role="status" className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300">
			<AlertTriangle className="h-3.5 w-3.5" aria-hidden />
			{getMessage().COMMAND_VIEW_STALE(message)}
		</p>
	);
}

function ProjectNotes({ projects }: { projects: CommandProjectStatus[] }) {
	const m = getMessage();
	const unavailable = projects.filter((p) => p.status === "unavailable").map((p) => p.projectName);
	const partial = projects.filter((p) => p.status === "ok" && p.partial).map((p) => p.projectName);
	const restricted = projects.filter((p) => p.restricted.length);
	if (!unavailable.length && !partial.length && !restricted.length) return null;
	return (
		<ul className="flex flex-col gap-0.5 text-xs text-stone-500 dark:text-stone-400">
			{unavailable.length ? <li>{m.COMMAND_VIEW_UNAVAILABLE(unavailable.join(", "))}</li> : null}
			{partial.length ? <li>{m.COMMAND_VIEW_PARTIAL(partial.join(", "))}</li> : null}
			{restricted.map((p) => (
				<li key={p.projectId}>{m.COMMAND_VIEW_RESTRICTED(p.projectName, sectionLabels(p.restricted, m.COMMAND_VIEW_SECTION_LABELS))}</li>
			))}
		</ul>
	);
}

/** SHIELD: Command center — every app and agent, worst first, with view chips; a row opens its side panel. */
function AppsSection({
	poll,
	rows,
	view,
	onView,
	filters,
	onSelect,
}: {
	poll: CommandPoll<CommandOverview>;
	rows: CommandAppRow[];
	view: CommandAppView;
	onView: (view: CommandAppView) => void;
	filters: CommandFilters;
	onSelect: (row: CommandAppRow) => void;
}) {
	const m = getMessage();
	const data = poll.data;
	if (!data) {
		if (poll.status === "error") return <ErrorState message={poll.error || m.COMMAND_ERROR_LOAD_FAILED} onRetry={poll.refresh} />;
		return <Loading />;
	}
	const shown = filterAppRows(rows, view, filters);
	return (
		<div className="flex flex-col gap-3">
			{poll.status === "error" && poll.error ? <StaleNote message={poll.error} /> : null}
			<AppViewChips view={view} counts={appViewCounts(rows, filters)} onChange={onView} />
			{!rows.length ? <Empty text={m.COMMAND_VIEW_EMPTY_APPS} /> : !shown.length ? <Empty text={m.COMMAND_VIEW_EMPTY_FILTERED} /> : <AppsGrid rows={shown} onSelect={onSelect} />}
			{data.appsTruncated ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_APPS_TRUNCATED}</p> : null}
			{data.alertsTruncated ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_ALERTS_TRUNCATED}</p> : null}
		</div>
	);
}

function Feed({ items, onSelect }: { items: CommandFeedItem[]; onSelect: (item: CommandFeedItem) => void }) {
	const m = getMessage();
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<Table className="text-xs">
				<TableHeader>
					<TableRow>
						<TableHead>{m.COMMAND_VIEW_COL_TIME}</TableHead>
						<TableHead>{m.COMMAND_VIEW_COL_SEVERITY}</TableHead>
						<TableHead>{m.COMMAND_VIEW_COL_TYPE}</TableHead>
						<TableHead>{m.COMMAND_VIEW_COL_EVENT}</TableHead>
						<TableHead>{m.COMMAND_VIEW_COL_APP}</TableHead>
						<TableHead>{m.COMMAND_VIEW_COL_PROJECT}</TableHead>
						<TableHead>{m.COMMAND_VIEW_COL_ENVIRONMENT}</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{items.map((item) => (
						<TableRow key={item.id} data-testid="command-feed-row" className="cursor-pointer" onClick={() => onSelect(item)}>
							<TableCell className="whitespace-nowrap tabular-nums">{when(item.at)}</TableCell>
							<TableCell>
								<SeverityBadge severity={item.severity} />
							</TableCell>
							<TableCell className="whitespace-nowrap">{m.COMMAND_VIEW_FEED_TYPE_LABELS[item.type] ?? item.type}</TableCell>
							<TableCell>
								<button
									type="button"
									onClick={(e) => {
										e.stopPropagation();
										onSelect(item);
									}}
									aria-label={m.COMMAND_VIEW_OPEN_EVENT_PANEL(item.title)}
									className={LINK}
								>
									{item.title}
								</button>
							</TableCell>
							<TableCell>{item.app || m.COMMAND_VIEW_NO_APP}</TableCell>
							<TableCell>{item.projectName}</TableCell>
							<TableCell>{item.environment}</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}

function tile<T>(value: TileValue<T> | { state: "notPerApp" }, show: (v: T) => { value: string; hint: string }) {
	const m = getMessage();
	if (value.state === "shown") return show(value.value);
	if (value.state === "notPerApp") return { value: "—", hint: m.COMMAND_VIEW_TILE_NOT_PER_APP };
	if (value.state === "unknown") return { value: "—", hint: m.COMMAND_VIEW_TILE_APP_UNKNOWN };
	return { value: m.COMMAND_VIEW_NOT_SHOWN, hint: m.COMMAND_VIEW_PART_HIDDEN };
}

/** The security tiles, for every app or the chosen one. */
function SecurityTiles({ data, app, rows, onShowUnprotected }: { data: CommandSecurity; app: string; rows: CommandAppRow[]; onShowUnprotected: () => void }) {
	const m = getMessage();
	// SHIELD: Command center — apps with protection data, and those with neither runtime protection nor the AI guard on.
	const known = rows.filter((r) => r.protection && (app === ALL_APPS || r.key === app));
	const unprotected = known.filter((r) => r.unprotected).length;
	const tiles = securityTilesFor(data, app);
	const rasp = tile(tiles.rasp, (v) => ({ value: count(v.events), hint: m.COMMAND_VIEW_TILE_RASP_HINT(v.blocked, v.monitored) }));
	const guard = tile(tiles.guard, (v) => ({ value: count(v.blocked), hint: m.COMMAND_VIEW_TILE_GUARD_HINT(v.redacted, v.warned) }));
	const ai = tile(tiles.aiSecurity, (v) => ({ value: count(v.events), hint: m.COMMAND_VIEW_TILE_AI_SECURITY_HINT(v.enforced) }));
	const analyst = tile(tiles.analyst, (v) => ({ value: count(v.open), hint: m.COMMAND_VIEW_TILE_ANALYST_HINT(v.critical, v.warning) }));
	return (
		<div className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-testid="command-security-tiles">
			<ValueTile href="/compliance/rasp-decisions" label={m.COMMAND_VIEW_TILE_RASP} value={rasp.value} hint={rasp.hint} />
			<ValueTile href="/compliance/data-protection" label={m.COMMAND_VIEW_TILE_GUARD} value={guard.value} hint={guard.hint} />
			<ValueTile href="/agents" label={m.COMMAND_VIEW_TILE_AI_SECURITY} value={ai.value} hint={ai.hint} />
			<ValueTile href="/analyst/findings" label={m.COMMAND_VIEW_TILE_ANALYST} value={analyst.value} hint={analyst.hint} />
			{data.protection ? (
				<ValueTile
					onClick={onShowUnprotected}
					label={m.COMMAND_VIEW_TILE_UNPROTECTED}
					value={count(unprotected)}
					hint={m.COMMAND_VIEW_TILE_UNPROTECTED_HINT(known.length)}
					tone={unprotected ? "text-rose-700 dark:text-rose-300" : undefined}
				/>
			) : null}
		</div>
	);
}

function RaspDetail({ data, app }: { data: CommandSecurity; app: string }) {
	const m = getMessage();
	const rasp = data.rasp;
	if (!rasp) return <Empty text={m.COMMAND_VIEW_PART_HIDDEN} />;
	if (!rasp.events) return <Empty text={m.COMMAND_VIEW_EMPTY_RASP} />;
	const routes = filterRefs(rasp.topRoutes, app);
	return (
		<div className="grid gap-4 lg:grid-cols-2">
			<div className="flex flex-col gap-2">
				<h3 className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_SECTION_RASP_ATTACKS}</h3>
				<div className={`h-56 w-full ${CHART_VARS}`}>
					<ResponsiveContainer width="100%" height="100%">
						{/* noDrill: runtime protection attacks by type; their events are Security's page, not linked from here. */}
						<BarChart data={rasp.byAttack} layout="vertical" margin={{ left: 8, right: 8 }}>
							<CartesianGrid strokeDasharray="3 3" horizontal={false} className="stroke-stone-200 dark:stroke-stone-800" />
							<XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} />
							<YAxis type="category" dataKey="label" width={120} tick={{ fontSize: 11 }} />
							<Tooltip />
							<Legend wrapperStyle={{ fontSize: 11 }} />
							<Bar dataKey="blocked" name={m.COMMAND_VIEW_COL_BLOCKED} stackId="a" fill="var(--cmd-blocked)" />
							<Bar dataKey="monitored" name={m.COMMAND_VIEW_COL_MONITORED} stackId="a" fill="var(--cmd-monitored)" />
						</BarChart>
					</ResponsiveContainer>
				</div>
			</div>
			<div className="flex flex-col gap-2">
				<h3 className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_SECTION_RASP_ROUTES}</h3>
				{!routes.length ? (
					<Empty text={m.COMMAND_VIEW_EMPTY_FILTERED} />
				) : (
					<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
						<Table className="text-xs">
							<TableHeader>
								<TableRow>
									<TableHead>{m.COMMAND_VIEW_COL_ROUTE}</TableHead>
									<TableHead>{m.COMMAND_VIEW_COL_APP}</TableHead>
									<TableHead className={NUM}>{m.COMMAND_VIEW_COL_EVENTS}</TableHead>
									<TableHead className={NUM}>{m.COMMAND_VIEW_COL_BLOCKED}</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{routes.map((r) => (
									<TableRow key={`${r.projectId}:${r.app}:${r.method}:${r.route}`}>
										<TableCell className="font-mono">{`${r.method} ${r.route}`}</TableCell>
										<TableCell>{r.app || m.COMMAND_VIEW_NO_APP}</TableCell>
										<TableCell className={NUM}>{count(r.events)}</TableCell>
										<TableCell className={NUM}>{count(r.blocked)}</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</div>
				)}
			</div>
		</div>
	);
}

function SecurityPart({
	poll,
	filters,
	rows,
	onSelect,
	onShowUnprotected,
}: {
	poll: CommandPoll<CommandSecurity>;
	filters: CommandFilters;
	rows: CommandAppRow[];
	onSelect: (item: CommandFeedItem) => void;
	onShowUnprotected: () => void;
}) {
	const m = getMessage();
	const data = poll.data;
	if (poll.status === "denied") return <Empty text={poll.error || m.COMMAND_VIEW_PART_HIDDEN} />;
	if (!data) {
		if (poll.status === "error") return <ErrorState message={poll.error || m.COMMAND_ERROR_LOAD_FAILED} onRetry={poll.refresh} />;
		return <Loading />;
	}
	const feed = filterFeed(data.feed, filters);
	return (
		<div className="flex flex-col gap-4">
			{poll.status === "error" && poll.error ? <StaleNote message={poll.error} /> : null}
			<SecurityTiles data={data} app={filters.app} rows={rows} onShowUnprotected={onShowUnprotected} />
			<Panel title={m.COMMAND_VIEW_SECTION_FEED}>
				{!data.feed.length ? <Empty text={m.COMMAND_VIEW_EMPTY_FEED} /> : !feed.length ? <Empty text={m.COMMAND_VIEW_EMPTY_FILTERED} /> : <Feed items={feed} onSelect={onSelect} />}
			</Panel>
			<Panel title={m.COMMAND_VIEW_SECTION_THREATS} actions={<ShieldAlert className="h-4 w-4 text-stone-400" aria-hidden />}>
				<ThreatMap security={data} />
			</Panel>
			<Panel title={m.COMMAND_VIEW_SECTION_RASP}>
				<RaspDetail data={data} app={filters.app} />
			</Panel>
			<ProjectNotes projects={data.projects} />
		</div>
	);
}

/** Security is its own poll, mounted only where the plan holds the module. */
function SecurityPoll({
	url,
	resetKey,
	filters,
	rows,
	onSelect,
	onShowUnprotected,
	onData,
}: {
	url: string;
	resetKey: string | null;
	filters: CommandFilters;
	rows: CommandAppRow[];
	onSelect: (item: CommandFeedItem) => void;
	onShowUnprotected: () => void;
	onData: (data: CommandSecurity | null) => void;
}) {
	const poll = useCommandPoll<CommandSecurity>(url, resetKey);
	useEffect(() => onData(poll.data), [poll.data, onData]);
	if (poll.status === "locked") {
		// The server said the plan lacks it although the client snapshot did not: the same teaser.
		return <ModuleTeaser module="security" what="command_security" />;
	}
	return <SecurityPart poll={poll} filters={filters} rows={rows} onSelect={onSelect} onShowUnprotected={onShowUnprotected} />;
}

/**
 * SHIELD: Command center — who talks to what: the live connections as a flow,
 * app or agent -> kind -> target, weighted by calls. A box or band filters
 * the connections list under it; a row there opens the app's own page.
 */
function LiveFlow({
	graph,
	selection,
	onSelect,
	scope,
	partial,
}: {
	graph: FlowGraph;
	selection: FlowSelection | null;
	onSelect: (selection: FlowSelection | null) => void;
	scope: string;
	partial: boolean;
}) {
	const m = getMessage();
	const format = { value: (n: number) => m.COMMAND_VIEW_FLOW_CALLS(n.toLocaleString()), flagged: (n: number) => m.COMMAND_VIEW_FLOW_ERRORS(n.toLocaleString()) };
	return (
		<ChartFrame
			title={m.COMMAND_VIEW_FLOW_TITLE}
			measure={m.COMMAND_VIEW_FLOW_MEASURE}
			period={m.COMMAND_VIEW_FLOW_WINDOW}
			scope={scope}
			state={graph.links.length ? "ready" : "empty"}
			empty={m.COMMAND_VIEW_EMPTY_FILTERED}
			partial={partial}
			hint={m.CHART_FLOW_HINT}
			table={<FlowTable graph={graph} selection={selection} onSelect={onSelect} format={format} valueHeader={m.COMMAND_VIEW_COL_CALLS} flaggedHeader={m.COMMAND_VIEW_COL_ERRORS} />}
		>
			<FlowSankey graph={graph} title={m.COMMAND_VIEW_FLOW_TITLE} selection={selection} onSelect={onSelect} format={format} />
		</ChartFrame>
	);
}

/** Live connections: its own poll, with a fixed window; the app filter narrows it here. */
function LivePart({ url, resetKey, app, scope, onOpen }: { url: string | null; resetKey: string | null; app: string; scope: string; onOpen: CommandOpen }) {
	const m = getMessage();
	const heldHref = useHeldHref();
	const poll = useCommandPoll<CommandLive>(url, resetKey);
	const data = poll.data;
	// SHIELD: Command center — what the flow selected; a new scope starts it over.
	const [selection, setSelection] = useState<FlowSelection | null>(null);
	useEffect(() => setSelection(null), [url, resetKey, app]);
	const scoped = useMemo(() => (data ? filterLive(data.connections, app) : []), [data, app]);
	const graph = useMemo(() => liveFlow(scoped, m.COMMAND_VIEW_LIVE_KIND_LABELS, m.CHART_FLOW_OTHER), [scoped, m]);
	const chips = selection ? selectionLabels(graph, selection) : null;
	// A selection the refreshed graph no longer holds is cleared rather than filtering to nothing.
	useEffect(() => {
		if (selection && !chips) setSelection(null);
	}, [selection, chips]);
	let body: React.ReactNode;
	if (poll.status === "denied") body = <Empty text={poll.error || m.COMMAND_VIEW_PART_HIDDEN} />;
	else if (!data) body = poll.status === "error" ? <ErrorState message={poll.error || m.COMMAND_ERROR_LOAD_FAILED} onRetry={poll.refresh} /> : <Loading />;
	else if (!data.visible) body = <Empty text={m.COMMAND_VIEW_PART_HIDDEN} />;
	else {
		const rows = filterLiveByFlow(scoped, graph, selection);
		body = (
			<div className="flex flex-col gap-3">
				{poll.status === "error" && poll.error ? <StaleNote message={poll.error} /> : null}
				<p className={MUTED}>{m.COMMAND_VIEW_LIVE_TOTALS(data.totals)}</p>
				{data.connections.length ? (
					<LiveFlow
						graph={graph}
						selection={selection}
						onSelect={setSelection}
						scope={scope}
						partial={data.totalsCapped || data.connectionsTruncated || data.projects.some((p) => p.status === "unavailable")}
					/>
				) : null}
				{selection && chips ? (
					<div className="flex flex-wrap items-center gap-2">
						<ActiveFilters filters={[{ id: "flow", label: chips.join(" → "), onClear: () => setSelection(null) }]} />
						<span className="text-xs text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_FLOW_SHOWING(rows.length, scoped.length)}</span>
					</div>
				) : null}
				{!data.connections.length ? (
					<Empty text={m.COMMAND_VIEW_EMPTY_LIVE} />
				) : !rows.length ? (
					<Empty text={m.COMMAND_VIEW_EMPTY_FILTERED} />
				) : (
					<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
						<Table className="text-xs">
							<TableHeader>
								<TableRow>
									<TableHead>{m.COMMAND_VIEW_COL_APP}</TableHead>
									<TableHead>{m.COMMAND_VIEW_COL_TARGET}</TableHead>
									<TableHead>{m.COMMAND_VIEW_COL_TYPE}</TableHead>
									<TableHead>{m.COMMAND_VIEW_COL_PROJECT}</TableHead>
									<TableHead>{m.COMMAND_VIEW_COL_ENVIRONMENT}</TableHead>
									<TableHead className={NUM}>{m.COMMAND_VIEW_COL_CALLS}</TableHead>
									<TableHead className={NUM}>{m.COMMAND_VIEW_COL_ERRORS}</TableHead>
									<TableHead>{m.COMMAND_VIEW_COL_LAST_SEEN}</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{rows.map((c) => (
									<TableRow key={c.id} data-testid="command-live-row">
										<TableCell className="font-medium">
											<button
												type="button"
												className={LINK}
												aria-label={m.COMMAND_VIEW_OPEN_AGENT(c.app, c.projectName)}
												onClick={() => onOpen({ projectId: c.projectId, environment: c.environment, databaseConfigId: c.databaseConfigId }, agentPath(c.agentKey))}
											>
												{c.app}
											</button>
										</TableCell>
										<TableCell className="font-mono">{c.target}</TableCell>
										<TableCell>{m.COMMAND_VIEW_LIVE_KIND_LABELS[c.kind] ?? c.kind}</TableCell>
										<TableCell>{c.projectName}</TableCell>
										<TableCell>{c.environment}</TableCell>
										<TableCell className={NUM}>{count(c.calls)}</TableCell>
										<TableCell className={NUM}>{count(c.errors)}</TableCell>
										<TableCell className="whitespace-nowrap tabular-nums">{c.lastSeenAt ? when(c.lastSeenAt) : "—"}</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</div>
				)}
				{data.totalsCapped ? (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_LIVE_CAPPED}</p>
				) : data.connectionsTruncated ? (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_LIVE_TRUNCATED}</p>
				) : null}
				<ProjectNotes projects={data.projects} />
			</div>
		);
	}
	return (
		<Panel
			title={m.COMMAND_VIEW_SECTION_LIVE}
			actions={
				heldHref(OUTBOUND_LIVE_HREF) ? (
					<Link href={heldHref(OUTBOUND_LIVE_HREF)!} className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
						<Network className="h-3.5 w-3.5" aria-hidden />
						{m.COMMAND_VIEW_LIVE_MAP_LINK}
					</Link>
				) : null
			}
		>
			<div className="flex flex-col gap-2">
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_LIVE_WINDOW_NOTE}</p>
				{body}
			</div>
		</Panel>
	);
}

/** Recent logs: its own poll; severity is applied on the server, the app filter here. */
function LogsPart({
	url,
	resetKey,
	app,
	severity,
	onOpen,
}: {
	url: string | null;
	resetKey: string | null;
	app: string;
	severity: CommandSeverityFilter;
	onOpen: CommandOpen;
}) {
	const m = getMessage();
	const poll = useCommandPoll<CommandLogs>(url, resetKey);
	const data = poll.data;
	let body: React.ReactNode;
	if (poll.status === "denied") body = <Empty text={poll.error || m.COMMAND_VIEW_PART_HIDDEN} />;
	else if (!data) body = poll.status === "error" ? <ErrorState message={poll.error || m.COMMAND_ERROR_LOAD_FAILED} onRetry={poll.refresh} /> : <Loading />;
	else if (!data.visible) body = <Empty text={m.COMMAND_VIEW_PART_HIDDEN} />;
	else {
		const items = filterLogs(data.items, app);
		body = (
			<div className="flex flex-col gap-2">
				{poll.status === "error" && poll.error ? <StaleNote message={poll.error} /> : null}
				{!data.items.length ? (
					<Empty text={m.COMMAND_VIEW_EMPTY_LOGS} />
				) : !items.length ? (
					<Empty text={m.COMMAND_VIEW_EMPTY_FILTERED} />
				) : (
					<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
						<Table className="text-xs">
							<TableHeader>
								<TableRow>
									<TableHead>{m.COMMAND_VIEW_COL_TIME}</TableHead>
									<TableHead>{m.COMMAND_VIEW_COL_SEVERITY}</TableHead>
									<TableHead>{m.COMMAND_VIEW_COL_LEVEL}</TableHead>
									<TableHead>{m.COMMAND_VIEW_COL_MESSAGE}</TableHead>
									<TableHead>{m.COMMAND_VIEW_COL_APP}</TableHead>
									<TableHead>{m.COMMAND_VIEW_COL_PROJECT}</TableHead>
									<TableHead>{m.COMMAND_VIEW_COL_ENVIRONMENT}</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{items.map((item) => (
									<TableRow key={item.id} data-testid="command-log-row">
										<TableCell className="whitespace-nowrap tabular-nums">{when(item.at)}</TableCell>
										<TableCell>
											<SeverityBadge severity={item.severity} />
										</TableCell>
										<TableCell className="whitespace-nowrap">{item.level || "—"}</TableCell>
										<TableCell className="max-w-md">
											<button
												type="button"
												className={`${LINK} line-clamp-2 break-all`}
												aria-label={m.COMMAND_VIEW_OPEN_LOG(item.projectName)}
												onClick={() => onOpen({ projectId: item.projectId, environment: item.environment, databaseConfigId: item.databaseConfigId }, item.link)}
											>
												{item.message || m.COMMAND_VIEW_NO_MESSAGE}
											</button>
										</TableCell>
										<TableCell>{item.app || m.COMMAND_VIEW_NO_APP}</TableCell>
										<TableCell>{item.projectName}</TableCell>
										<TableCell>{item.environment}</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</div>
				)}
				{data.truncated ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_LOGS_TRUNCATED}</p> : null}
				<ProjectNotes projects={data.projects} />
			</div>
		);
	}
	return (
		<Panel title={m.COMMAND_VIEW_SECTION_LOGS} actions={<ScrollText className="h-4 w-4 text-stone-400" aria-hidden />}>
			<div className="flex flex-col gap-2">
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_LOGS_NOTE(m.COMMAND_VIEW_LOG_SEVERITY_LABELS[severity])}</p>
				{body}
			</div>
		</Panel>
	);
}

/** SHIELD: workspace isolation — the workspaces the person holds (given by role and groups, open on the plan). */
export function useHeldWorkspaces(): WorkspaceId[] {
	const access = useModuleAccess();
	const roleView = access.roleView ?? (access.auditor ? "auditor" : null);
	return useMemo(() => heldWorkspaces(availableWorkspaces({ holds: (module) => access.holds(module), roleView, granted: access.workspaces })), [access, roleView]);
}

const HeldWorkspaces = createContext<readonly WorkspaceId[] | null>(null);

/** A link from the command view: null when its page is in a workspace the person does not hold. */
function useHeldHref() {
	const held = useContext(HeldWorkspaces);
	return (href: string) => (held ? hrefForHolder(held, href) : href);
}

const HealthTiles = ({ totals, app }: { totals: CommandOverviewTotals | null; app: string }) => {
	const m = getMessage();
	const heldHref = useHeldHref();
	const t = totals;
	return (
		<div className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-testid="command-health-tiles">
			<ValueTile href={heldHref("/agents") ?? undefined} label={m.COMMAND_VIEW_TILE_APPS} value={count(t?.apps)} />
			<ValueTile href={heldHref("/alerts/incidents") ?? undefined} label={m.COMMAND_VIEW_TILE_INCIDENTS} value={count(t?.openIncidents)} tone={t?.openIncidents ? "text-rose-700 dark:text-rose-300" : undefined} />
			<ValueTile
				href={heldHref("/alerts") ?? undefined}
				label={m.COMMAND_VIEW_TILE_ALERTS}
				value={count(t?.firingAlerts)}
				hint={app === ALL_APPS && t?.organisationAlerts ? m.COMMAND_VIEW_TILE_ALERTS_HINT(t.organisationAlerts) : undefined}
				tone={t?.firingAlerts ? "text-amber-700 dark:text-amber-300" : undefined}
			/>
			<ValueTile
				href={heldHref("/telemetry/uptime") ?? undefined}
				label={m.COMMAND_VIEW_TILE_DOWN}
				value={count(t?.appsDown)}
				hint={t ? m.COMMAND_VIEW_TILE_DOWN_HINT(t.monitorsDown) : undefined}
				tone={t?.appsDown ? "text-rose-700 dark:text-rose-300" : undefined}
			/>
			<ValueTile href={heldHref("/telemetry/issues") ?? undefined} label={m.COMMAND_VIEW_TILE_ISSUES} value={count(t?.newIssues)} hint={t ? m.COMMAND_VIEW_TILE_ISSUES_HINT(t.openIssues) : undefined} />
		</div>
	);
};

/** Everything that reads: mounted only past the page gate, so a refused role sends nothing. */
function CommandViewBody() {
	const m = getMessage();
	const router = useRouter();
	// SHIELD: workspace isolation — sections and links of workspaces the person does not hold are left out.
	const held = useHeldWorkspaces();
	const holdsSecurity = held.includes("security");
	const organisation = useRootStore(getCurrentOrganisation);
	const currentProject = useRootStore(getCurrentProject);
	const organisationId = organisation?.id ?? null;
	const [range, setRange] = useState<CommandWindow>(DEFAULT_COMMAND_WINDOW);
	const [projectId, setProjectId] = useState<string | null>(null);
	const [app, setApp] = useState<string>(ALL_APPS);
	const [severity, setSeverity] = useState<CommandSeverityFilter>("all");
	const [security, setSecurity] = useState<CommandSecurity | null>(null);
	const [allProjects, setAllProjects] = useState<CommandProjectStatus[]>([]);
	// SHIELD: Command center — the grid's view and what the side panel shows.
	const [view, setView] = useState<CommandAppView>("all");
	const [selectedApp, setSelectedApp] = useState<string | null>(null);
	const [selectedEvent, setSelectedEvent] = useState<CommandFeedItem | null>(null);

	// Projects and apps belong to one organization: a switch starts the filters over.
	useEffect(() => {
		setProjectId(null);
		setApp(ALL_APPS);
		setSecurity(null);
		setAllProjects([]);
		setView("all");
		setSelectedApp(null);
		setSelectedEvent(null);
	}, [organisationId]);

	const overviewUrl = organisationId ? commandPath("overview", range, projectId) : null;
	const securityUrl = organisationId && holdsSecurity ? commandPath("security", range, projectId) : null;
	const liveUrl = organisationId ? commandLivePath(projectId) : null;
	const logsUrl = organisationId ? commandPath("logs", range, projectId, severity) : null;
	const behaviorUrl = organisationId ? commandPath("behavior", range, projectId) : null;
	const overview = useCommandPoll<CommandOverview>(overviewUrl, organisationId);
	const filters = useMemo<CommandFilters>(() => ({ app, severity }), [app, severity]);
	const appOptions = useMemo(() => commandAppOptions(overview.data, security), [overview.data, security]);
const rows = useMemo(() => commandAppRows(overview.data, security), [overview.data, security]);
// The panel follows the row as the polls refresh it.
const selectedRow = selectedApp ? rows.find((r) => r.key === selectedApp) ?? null : null;
const showUnprotected = () => {
	setView("unprotected");
	document.getElementById("command-apps")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
};
	// The project filter lists every project, from the last answer for all of
	// them: a filtered answer names only the chosen one.
	useEffect(() => {
		if (projectId === null && overview.data) setAllProjects(overview.data.projects);
	}, [projectId, overview.data]);
	// SHIELD: React 19 — read straight from the answer while it covers every
	// project, so the filter is complete from the first render with data.
	const projectOptions = projectId === null && overview.data ? overview.data.projects : allProjects;
	// SHIELD: investigation charts — the scope a chart caption names: the project filter, then the app.
	const appOption = app === ALL_APPS ? null : appOptions.find((o) => o.key === app) ?? null;
	const scopeLabel = m.COMMAND_VIEW_FLOW_SCOPE(
		projectOptions.find((p) => p.projectId === projectId)?.projectName ?? m.COMMAND_VIEW_ALL_PROJECTS,
		appOption ? appOption.app || m.COMMAND_VIEW_NO_APP : null,
	);

	// An app filter that no longer names an app (another project or window) falls back to all.
	useEffect(() => {
		if (app !== ALL_APPS && (overview.data || security) && !appOptions.some((o) => o.key === app)) setApp(ALL_APPS);
	}, [app, appOptions, overview.data, security]);

	// Its project and environment first, so the link reads the database the row came from.
	const open: CommandOpen = (target, path) => {
		const href = hrefForHolder(held, path);
		if (href) void openInProjectEnvironment(target, () => router.push(href));
	};
	const openItem = (item: CommandFeedItem) => open({ projectId: item.projectId, environment: item.environment, databaseConfigId: item.databaseConfigId }, item.link);

	const refreshing = overview.refreshing;
	const totals = overviewTotalsFor(overview.data, app);
	const denied = overview.status === "denied";
	const noProjects = overview.status === "ready" && overview.data && !overview.data.projects.length;

	return (
		<HeldWorkspaces.Provider value={held}>
			{/* SHIELD: Use grid tracks so shared full-width selects stay compact on wide screens. */}
			<div
				role="group"
				aria-label={m.COMMAND_VIEW_FILTERS_LABEL}
				className="grid shrink-0 grid-cols-1 items-center gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800 sm:grid-cols-2 xl:grid-cols-[9rem_12rem_minmax(12rem,1fr)_11rem_auto]"
			>
				<select aria-label={m.COMMAND_VIEW_WINDOW} className={cn(SELECT_CLASSES, "min-w-0")} value={range} onChange={(e) => isCommandWindow(e.target.value) && setRange(e.target.value)}>
					{(Object.keys(COMMAND_WINDOWS) as CommandWindow[]).map((w) => (
						<option key={w} value={w}>
							{m.COMMAND_VIEW_WINDOW_LABELS[w]}
						</option>
					))}
				</select>
				<select
					aria-label={m.COMMAND_VIEW_PROJECT}
					className={cn(SELECT_CLASSES, "min-w-0")}
					value={projectId ?? ""}
					disabled={!projectOptions.length && projectId === null}
					onChange={(e) => setProjectId(e.target.value || null)}
				>
					<option value="">{m.COMMAND_VIEW_ALL_PROJECTS}</option>
					{projectOptions.map((p) => (
						<option key={p.projectId} value={p.projectId}>
							{p.projectId === currentProject?.id ? m.COMMAND_VIEW_CURRENT_PROJECT(p.projectName) : p.projectName}
						</option>
					))}
				</select>
				<select aria-label={m.COMMAND_VIEW_APP} className={cn(SELECT_CLASSES, "min-w-0")} value={app} disabled={!appOptions.length} onChange={(e) => setApp(e.target.value)}>
					<option value={ALL_APPS}>{m.COMMAND_VIEW_ALL_APPS}</option>
					{appOptions.map((o) => (
						<option key={o.key} value={o.key}>
							{m.COMMAND_VIEW_APP_OPTION(o.app || m.COMMAND_VIEW_NO_APP, o.projectName)}
						</option>
					))}
				</select>
				<select
					aria-label={m.COMMAND_VIEW_SEVERITY}
					className={cn(SELECT_CLASSES, "min-w-0")}
					value={severity}
					onChange={(e) => isCommandSeverityFilter(e.target.value) && setSeverity(e.target.value)}
				>
					{COMMAND_SEVERITY_FILTERS.map((s) => (
						<option key={s} value={s}>
							{m.COMMAND_VIEW_SEVERITY_FILTER_LABELS[s]}
						</option>
					))}
				</select>
				<div className="col-span-full flex min-w-0 items-center justify-end gap-3 whitespace-nowrap text-xs text-stone-500 dark:text-stone-400 xl:col-span-1">
					{refreshing && overview.data ? (
						<span role="status" className="flex items-center gap-1.5">
							<Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
							{m.COMMAND_VIEW_UPDATING}
						</span>
					) : overview.updatedAt ? (
						<span title={m.COMMAND_VIEW_AUTO_REFRESH}>{m.COMMAND_VIEW_UPDATED(clock(overview.updatedAt))}</span>
					) : null}
					<Button size="sm" variant="outline" onClick={overview.refresh} disabled={!overviewUrl || refreshing}>
						<RefreshCw className="mr-1 h-3.5 w-3.5" aria-hidden />
						{m.COMMAND_VIEW_REFRESH}
					</Button>
				</div>
			</div>
			<div className="flex-1 overflow-y-auto p-4">
				{denied ? (
					<div role="alert" className="flex max-w-2xl flex-col gap-1 rounded-md border border-stone-200 bg-white p-4 text-sm dark:border-stone-800 dark:bg-stone-900">
						<span className="font-medium text-stone-900 dark:text-stone-100">{m.COMMAND_VIEW_DENIED_TITLE}</span>
						<span className="text-stone-600 dark:text-stone-300">{overview.error}</span>
					</div>
				) : noProjects ? (
					<Empty text={m.COMMAND_VIEW_NO_PROJECTS} />
				) : (
					<div className="flex flex-col gap-4">
						<HealthTiles totals={totals} app={app} />
						<div id="command-apps" className="scroll-mt-4">
							<Panel title={m.COMMAND_VIEW_SECTION_APPS_AGENTS} actions={<Activity className="h-4 w-4 text-stone-400" aria-hidden />}>
								<AppsSection poll={overview} rows={rows} view={view} onView={setView} filters={filters} onSelect={(row) => setSelectedApp(row.key)} />
							</Panel>
						</div>
						{overview.data ? <ProjectNotes projects={overview.data.projects} /> : null}
						{holdsSecurity ? <h2 className="pt-2 text-sm font-semibold text-stone-900 dark:text-stone-100">{m.COMMAND_VIEW_SECTION_SECURITY}</h2> : null}
						{securityUrl ? (
							<CrossModulePanel api={SECURITY_API} method="GET" what="command_security">
								<SecurityPoll
									url={securityUrl}
									resetKey={organisationId}
									filters={filters}
									rows={rows}
									onSelect={setSelectedEvent}
									onShowUnprotected={showUnprotected}
									onData={setSecurity}
								/>
							</CrossModulePanel>
						) : null}
						<LivePart url={liveUrl} resetKey={organisationId} app={app} scope={scopeLabel} onOpen={open} />
						<BehaviorPart url={behaviorUrl} resetKey={organisationId} filters={filters} onOpen={open} />
						<LogsPart url={logsUrl} resetKey={organisationId} app={app} severity={severity} onOpen={open} />
						<AppPanel
							row={selectedRow}
							security={security}
							onClose={() => setSelectedApp(null)}
							onOpen={open}
							onOpenItem={(item) => {
								setSelectedApp(null);
								openItem(item);
							}}
						/>
						<EventPanel item={selectedEvent} onClose={() => setSelectedEvent(null)} onOpenItem={openItem} onOpen={open} />
					</div>
				)}
			</div>
		</HeldWorkspaces.Provider>
	);
}

type GateState = { status: "checking" } | { status: "allowed" } | { status: "denied"; message: string };

/**
 * The page gate: asks /api/command/access — the summaries' own gate — before
 * anything that reads is mounted, again whenever the organization changes. A
 * refusal (401, 402, 403) shows at once and nothing else is asked; a network
 * error lets the page through, where every summary route still checks.
 */
function CommandPageGate({ children }: { children: React.ReactNode }) {
	const m = getMessage();
	const organisation = useRootStore(getCurrentOrganisation);
	const organisationId = organisation?.id ?? null;
	const [gate, setGate] = useState<GateState>({ status: "checking" });
	useEffect(() => {
		let live = true;
		setGate({ status: "checking" });
		if (!organisationId) return;
		(async () => {
			try {
				const response = await fetch("/api/command/access", { method: "GET", headers: getRequestHeaders(), cache: "no-store" });
				let body: { err?: string } = {};
				try {
					body = (await response.json()) as { err?: string };
				} catch {
					body = {};
				}
				if (!live) return;
				if (response.status === 401 || response.status === 402 || response.status === 403) {
					setGate({ status: "denied", message: body.err || m.COMMAND_ERROR_LOAD_FAILED });
					return;
				}
				setGate({ status: "allowed" });
			} catch {
				if (live) setGate({ status: "allowed" });
			}
		})();
		return () => {
			live = false;
		};
	}, [organisationId, m]);
	if (!organisationId) return null;
	if (gate.status === "checking") {
		return (
			<div className="p-4">
				<Loading />
			</div>
		);
	}
	if (gate.status === "denied") {
		return (
			<div className="p-4">
				<div role="alert" className="flex max-w-2xl flex-col gap-1 rounded-md border border-stone-200 bg-white p-4 text-sm dark:border-stone-800 dark:bg-stone-900">
					<span className="font-medium text-stone-900 dark:text-stone-100">{m.COMMAND_VIEW_DENIED_TITLE}</span>
					<span className="text-stone-600 dark:text-stone-300">{gate.message}</span>
				</div>
			</div>
		);
	}
	return <>{children}</>;
}

export default function CommandViewPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.NAV_GROUP_MONITOR}
				title={m.COMMAND_VIEW_TITLE}
				description={m.COMMAND_VIEW_PURPOSE}
				icon={<Radar className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<FeatureAccess access="command.read">
				<CommandPageGate>
					<CommandViewBody />
				</CommandPageGate>
			</FeatureAccess>
		</div>
	);
}
