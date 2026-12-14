"use client";

/**
 * SHIELD: Command center — every app and agent in one grid, with its health,
 * attacks and protection, and a side panel with the details and what to do
 * next. Presentation only: the rows come from the two summaries, which the
 * server already narrowed to what the caller may see.
 */

import Link from "next/link";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import type { CommandFeedItem, CommandSecurity } from "@/lib/command/shared";
import { agentPath, COMMAND_APP_VIEWS, filterRefs, type CommandAppRow, type CommandAppView } from "@/lib/command/view";
import { cn } from "@/lib/utils";
import { count, Empty, GuardBadge, LINK, MUTED, NUM, RuntimeBadge, SeverityBadge, when, type CommandOpen } from "./command-parts";
import { vulnerabilitiesHref } from "@/lib/security/vulnerabilities/links";

const RUNTIME_SETUP_DOCS = "https://docs.shield360.ai/latest/shield360/runtime-protection#turn-it-on";

export function AppViewChips({ view, counts, onChange }: { view: CommandAppView; counts: Record<CommandAppView, number>; onChange: (view: CommandAppView) => void }) {
	const m = getMessage();
	return (
		<div role="group" aria-label={m.COMMAND_VIEW_APP_VIEWS_LABEL} className="flex flex-wrap gap-1.5">
			{COMMAND_APP_VIEWS.map((v) => (
				<button
					key={v}
					type="button"
					aria-pressed={v === view}
					onClick={() => onChange(v)}
					className={cn(
						"rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-stone-950 dark:focus-visible:ring-stone-300",
						v === view
							? "border-stone-900 bg-stone-900 text-white dark:border-white dark:bg-white dark:text-stone-950"
							: "border-stone-200 text-stone-600 hover:bg-stone-100 dark:border-stone-800 dark:text-stone-300 dark:hover:bg-stone-800",
					)}
				>
					{m.COMMAND_VIEW_APP_VIEW_LABELS[v]} <span className="tabular-nums opacity-70">{counts[v].toLocaleString()}</span>
				</button>
			))}
		</div>
	);
}

export function AppsGrid({ rows, onSelect }: { rows: CommandAppRow[]; onSelect: (row: CommandAppRow) => void }) {
	const m = getMessage();
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<Table className="text-xs">
				<TableHeader>
					<TableRow>
						<TableHead>{m.COMMAND_VIEW_COL_APP}</TableHead>
						<TableHead>{m.COMMAND_VIEW_COL_PROJECT}</TableHead>
						<TableHead>{m.COMMAND_VIEW_COL_STATUS}</TableHead>
						<TableHead>{m.COMMAND_VIEW_COL_PROTECTION}</TableHead>
						<TableHead>{m.COMMAND_VIEW_COL_GUARD}</TableHead>
						<TableHead>{m.COMMAND_VIEW_COL_ATTACKS}</TableHead>
						<TableHead className={NUM}>{m.COMMAND_VIEW_COL_INCIDENTS}</TableHead>
						<TableHead className={NUM}>{m.COMMAND_VIEW_COL_ALERTS}</TableHead>
						<TableHead>{m.COMMAND_VIEW_COL_UPTIME}</TableHead>
						<TableHead className={NUM}>{m.COMMAND_VIEW_COL_ISSUES}</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{rows.map((r) => {
						const name = r.app || m.COMMAND_VIEW_NO_APP;
						const rasp = r.security?.rasp;
						return (
							<TableRow key={r.key} data-testid="command-app-row" className="cursor-pointer" onClick={() => onSelect(r)}>
								<TableCell className="font-medium">
									<button
										type="button"
										className={LINK}
										aria-label={m.COMMAND_VIEW_OPEN_APP_PANEL(name)}
										onClick={(e) => {
											e.stopPropagation();
											onSelect(r);
										}}
										data-testid="command-app-link"
									>
										{name}
									</button>
								</TableCell>
								<TableCell>{r.projectName}</TableCell>
								<TableCell>
									<SeverityBadge severity={r.severity} />
								</TableCell>
								<TableCell>{r.protection ? <RuntimeBadge status={r.protection.runtime} /> : <span title={m.COMMAND_VIEW_PROTECTION_UNKNOWN}>—</span>}</TableCell>
								<TableCell>{r.protection ? <GuardBadge status={r.protection.guard} /> : <span title={m.COMMAND_VIEW_PROTECTION_UNKNOWN}>—</span>}</TableCell>
								<TableCell className="whitespace-nowrap tabular-nums">{rasp && rasp.events ? m.COMMAND_VIEW_ATTACKS_CELL(rasp.blocked, rasp.monitored) : "—"}</TableCell>
								<TableCell className={NUM}>{count(r.health?.openIncidents)}</TableCell>
								<TableCell className={NUM}>{count(r.health?.firingAlerts)}</TableCell>
								<TableCell>{r.health?.uptime ? m.COMMAND_VIEW_UPTIME_LABELS[r.health.uptime] : "—"}</TableCell>
								<TableCell className={NUM}>{count(r.health?.openIssues)}</TableCell>
							</TableRow>
						);
					})}
				</TableBody>
			</Table>
		</div>
	);
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="flex items-baseline justify-between gap-3 py-1 text-sm">
			<dt className="text-stone-500 dark:text-stone-400">{label}</dt>
			<dd className="text-right font-medium tabular-nums text-stone-900 dark:text-stone-100">{children}</dd>
		</div>
	);
}

function PanelSection({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<section className="flex flex-col gap-1 border-t border-stone-200 pt-3 dark:border-stone-800">
			<h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{title}</h3>
			{children}
		</section>
	);
}

/** The app's side panel: what is wrong, why, and the next step, without leaving the page. */
export function AppPanel({
	row,
	security,
	onClose,
	onOpen,
	onOpenItem,
}: {
	row: CommandAppRow | null;
	security: CommandSecurity | null;
	onClose: () => void;
	onOpen: CommandOpen;
	onOpenItem: (item: CommandFeedItem) => void;
}) {
	const m = getMessage();
	const agent = row?.health?.agent ?? null;
	const target = agent ? { projectId: row!.projectId, environment: agent.environment, databaseConfigId: agent.databaseConfigId } : null;
	const routes = row && security?.rasp ? filterRefs(security.rasp.topRoutes, row.key).slice(0, 5) : [];
	const events = row && security ? security.feed.filter((item) => item.projectId === row.projectId && item.app === row.app).slice(0, 5) : [];
	const h = row?.health;
	const s = row?.security;
	const p = row?.protection;
	return (
		<Sheet open={Boolean(row)} onOpenChange={(open) => !open && onClose()}>
			<SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg" data-testid="command-app-panel">
				{row ? (
					<div className="flex flex-col gap-4">
						<SheetHeader>
							<SheetTitle className="flex flex-wrap items-center gap-2">
								{row.app || m.COMMAND_VIEW_NO_APP}
								<SeverityBadge severity={row.severity} />
							</SheetTitle>
							<SheetDescription>{row.projectName}</SheetDescription>
						</SheetHeader>

						<PanelSection title={m.COMMAND_VIEW_PANEL_PROTECTION}>
							{p ? (
								<div className="flex flex-col gap-3 text-sm">
									<div className="flex flex-col gap-1">
										<div className="flex items-center justify-between gap-2">
											<span className="text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_COL_PROTECTION}</span>
											<RuntimeBadge status={p.runtime} />
										</div>
										<p className={MUTED}>{m.COMMAND_VIEW_RUNTIME_ADVICE[p.runtime]}</p>
										{p.runtimeLastSeen ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_PANEL_LAST_SEEN(when(p.runtimeLastSeen))}</p> : null}
									</div>
									<div className="flex flex-col gap-1">
										<div className="flex items-center justify-between gap-2">
											<span className="text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_COL_GUARD}</span>
											<GuardBadge status={p.guard} />
										</div>
										<p className={MUTED}>{m.COMMAND_VIEW_GUARD_ADVICE[p.guard]}</p>
										{p.guardLastSeen ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.COMMAND_VIEW_PANEL_LAST_SEEN(when(p.guardLastSeen))}</p> : null}
									</div>
								</div>
							) : (
								<Empty text={m.COMMAND_VIEW_PROTECTION_UNKNOWN} />
							)}
						</PanelSection>

						<PanelSection title={m.COMMAND_VIEW_PANEL_SECURITY}>
							{s && (s.rasp?.events || s.guard?.events || s.aiSecurity?.events) ? (
								<dl>
									{s.rasp ? <Fact label={m.COMMAND_VIEW_PANEL_RASP}>{m.COMMAND_VIEW_ATTACKS_CELL(s.rasp.blocked, s.rasp.monitored)}</Fact> : null}
									{s.guard ? <Fact label={m.COMMAND_VIEW_PANEL_GUARD}>{m.COMMAND_VIEW_PANEL_GUARD_VALUE(s.guard.blocked, s.guard.redacted, s.guard.warned)}</Fact> : null}
									{s.aiSecurity ? <Fact label={m.COMMAND_VIEW_PANEL_AI_SECURITY}>{m.COMMAND_VIEW_PANEL_AI_SECURITY_VALUE(s.aiSecurity.events, s.aiSecurity.enforced)}</Fact> : null}
								</dl>
							) : (
								<Empty text={m.COMMAND_VIEW_PANEL_NO_SECURITY} />
							)}
						</PanelSection>

						{routes.length ? (
							<PanelSection title={m.COMMAND_VIEW_PANEL_ROUTES}>
								<ul className="flex flex-col gap-1 text-sm">
									{routes.map((r) => (
										<li key={`${r.method} ${r.route}`} className="flex items-baseline justify-between gap-3">
											<span className="truncate font-mono text-xs">{`${r.method} ${r.route}`}</span>
											<span className="tabular-nums text-stone-500 dark:text-stone-400">{count(r.events)}</span>
										</li>
									))}
								</ul>
							</PanelSection>
						) : null}

						<PanelSection title={m.COMMAND_VIEW_PANEL_EVENTS}>
							{events.length ? (
								<ul className="flex flex-col gap-1.5">
									{events.map((item) => (
										<li key={item.id} className="flex items-start justify-between gap-2 text-sm">
											<button type="button" className={LINK} onClick={() => onOpenItem(item)} aria-label={m.COMMAND_VIEW_OPEN_EVENT(item.title, item.projectName)}>
												{item.title}
											</button>
											<span className="shrink-0 text-xs tabular-nums text-stone-500 dark:text-stone-400">{when(item.at)}</span>
										</li>
									))}
								</ul>
							) : (
								<Empty text={m.COMMAND_VIEW_PANEL_NO_EVENTS} />
							)}
						</PanelSection>

						<PanelSection title={m.COMMAND_VIEW_PANEL_HEALTH}>
							{h ? (
								<dl>
									<Fact label={m.COMMAND_VIEW_COL_INCIDENTS}>{count(h.openIncidents)}</Fact>
									<Fact label={m.COMMAND_VIEW_COL_ALERTS}>{count(h.firingAlerts)}</Fact>
									<Fact label={m.COMMAND_VIEW_COL_UPTIME}>{h.uptime ? m.COMMAND_VIEW_UPTIME_LABELS[h.uptime] : "—"}</Fact>
									<Fact label={m.COMMAND_VIEW_COL_ISSUES}>{count(h.openIssues)}</Fact>
									<Fact label={m.COMMAND_VIEW_COL_NEW_ISSUES}>{count(h.newIssues)}</Fact>
									<Fact label={m.COMMAND_VIEW_COL_INFRASTRUCTURE}>{h.infrastructure ? m.COMMAND_VIEW_INFRASTRUCTURE_LABELS[h.infrastructure] : "—"}</Fact>
								</dl>
							) : (
								<Empty text={m.COMMAND_VIEW_PANEL_NO_HEALTH} />
							)}
						</PanelSection>

						<PanelSection title={m.COMMAND_VIEW_PANEL_NEXT}>
							<div className="flex flex-wrap gap-2 pt-1">
								{agent && target ? (
									<Button size="sm" onClick={() => onOpen(target, agentPath(agent.agentKey))}>
										{m.COMMAND_VIEW_ACTION_OPEN_APP}
									</Button>
								) : null}
								{row.needsDecision ? (
									target ? (
										<Button size="sm" variant="outline" onClick={() => onOpen(target, "/compliance/rasp-decisions")}>
											{m.COMMAND_VIEW_ACTION_DECISIONS}
										</Button>
									) : (
										<Button size="sm" variant="outline" asChild>
											<Link href="/compliance/rasp-decisions">{m.COMMAND_VIEW_ACTION_DECISIONS}</Link>
										</Button>
									)
								) : null}
								{p && p.runtime !== "not_reporting" && p.runtime !== "off" ? (
									target ? (
										<Button size="sm" variant="outline" onClick={() => onOpen(target, vulnerabilitiesHref("code", {}, "runtime"))}>
											{m.COMMAND_VIEW_ACTION_VULNERABILITIES}
										</Button>
									) : null
								) : p ? (
									<Button size="sm" variant="outline" asChild>
										<a href={RUNTIME_SETUP_DOCS} target="_blank" rel="noreferrer">
											{m.COMMAND_VIEW_ACTION_SETUP}
										</a>
									</Button>
								) : null}
							</div>
						</PanelSection>
					</div>
				) : null}
			</SheetContent>
		</Sheet>
	);
}

/** A security event's side panel: what kind of event it is, where, and the way in. */
export function EventPanel({ item, onClose, onOpenItem, onOpen }: { item: CommandFeedItem | null; onClose: () => void; onOpenItem: (item: CommandFeedItem) => void; onOpen: CommandOpen }) {
	const m = getMessage();
	return (
		<Sheet open={Boolean(item)} onOpenChange={(open) => !open && onClose()}>
			<SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg" data-testid="command-event-panel">
				{item ? (
					<div className="flex flex-col gap-4">
						<SheetHeader>
							<SheetTitle className="flex flex-wrap items-center gap-2">
								{item.title}
								<SeverityBadge severity={item.severity} />
							</SheetTitle>
							<SheetDescription>{m.COMMAND_VIEW_EVENT_ADVICE[item.type]}</SheetDescription>
						</SheetHeader>
						<dl className="border-t border-stone-200 pt-3 dark:border-stone-800">
							<Fact label={m.COMMAND_VIEW_PANEL_TYPE}>{m.COMMAND_VIEW_FEED_TYPE_LABELS[item.type] ?? item.type}</Fact>
							<Fact label={m.COMMAND_VIEW_PANEL_WHEN}>{when(item.at)}</Fact>
							<Fact label={m.COMMAND_VIEW_PANEL_WHERE}>{m.COMMAND_VIEW_PANEL_WHERE_VALUE(item.app || m.COMMAND_VIEW_NO_APP, item.projectName, item.environment)}</Fact>
						</dl>
						<div className="flex flex-wrap gap-2">
							<Button size="sm" onClick={() => onOpenItem(item)}>
								{m.COMMAND_VIEW_ACTION_OPEN_EVENT}
							</Button>
							{item.type === "rasp" ? (
								<Button
									size="sm"
									variant="outline"
									onClick={() => onOpen({ projectId: item.projectId, environment: item.environment, databaseConfigId: item.databaseConfigId }, "/compliance/rasp-decisions")}
								>
									{m.COMMAND_VIEW_ACTION_DECISIONS}
								</Button>
							) : null}
						</div>
					</div>
				) : null}
			</SheetContent>
		</Sheet>
	);
}
