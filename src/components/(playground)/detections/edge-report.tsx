"use client";

/**
 * SHIELD: the Shield360 Edge report on Detections → Runtime events: summary
 * counts, top rules (named from the rule set), attack types, routes and
 * apps, client networks, hosts and paths, the events table and a side panel
 * that explains each decision. Every count is over the page's filters and
 * range. Presentation only: the route decides who may read the events.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { MUTED, when } from "@/components/(playground)/command/command-parts";
import EdgeBlockButton from "@/components/(playground)/detections/edge-block-button";
import EdgeRuleActions from "@/components/(playground)/detections/edge-rule-actions";
import { Button } from "@/components/ui/button";
import { SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import { appTracesHref } from "@/lib/platform/spend/app-cost-shared";
import { runtimeTraceHref, type EdgeInsights, type RuntimeSummary, type WafEventRow } from "@/lib/security/runtime-events/shared";
import { cn } from "@/lib/utils";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
// SHIELD: security drill-down — the client opens its actor view; a request without a span opens its trace's logs.
import { traceLogsHref } from "@/lib/platform/logs/links";
import { actorInvestigationHref } from "@/lib/security/drill/record-links";
// SHIELD: inline enrichment links — a public client address at VirusTotal and AbuseIPDB.
import IndicatorLinks from "@/components/common/indicator-links";

export const BADGE = "inline-flex whitespace-nowrap rounded-sm border px-1.5 py-0.5 text-[11px] font-medium";
export const TONE = {
	rose: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300",
	amber: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300",
	emerald: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300",
	sky: "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-300",
	stone: "border-stone-200 bg-stone-50 text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300",
};

export function decisionTone(decision: string): string {
	return decision === "monitored" ? TONE.rose : decision === "blocked" ? TONE.emerald : TONE.amber;
}

const SEVERITY_TONE: Record<string, string> = { critical: TONE.rose, error: TONE.amber, warning: TONE.amber, notice: TONE.stone };

// ── Rule names ───────────────────────────────────────────────────────

export type RuleInfo = { msg: string; severity?: string; category?: string; paranoia?: number; file: string };
export type RuleCatalog = Record<string, RuleInfo>;

/** The rule set catalogue (crs-rules.json), loaded once, after first paint. */
let catalogPromise: Promise<RuleCatalog> | null = null;
export function useRuleCatalog(): RuleCatalog {
	const [catalog, setCatalog] = useState<RuleCatalog>({});
	useEffect(() => {
		catalogPromise ??= import("@/lib/security/runtime-events/crs-rules.json").then((mod) => (mod.default?.rules ?? {}) as RuleCatalog);
		let live = true;
		void catalogPromise.then((c) => live && setCatalog(c)).catch(() => undefined);
		return () => {
			live = false;
		};
	}, []);
	return catalog;
}

/** A rule's name without the rule set's macro tail ("(Total Score: %{...})"). */
export function ruleName(catalog: RuleCatalog, id: string): string {
	const msg = catalog[id]?.msg;
	return msg ? msg.replace(/\s*\(?[^()]*%\{[^}]*\}[^()]*\)?/g, "").trim() : "";
}

const attackLabel = (a: string) => getMessage().RUNTIME_WAF_ATTACK_LABELS[a] ?? a;
const ruleLabel = (rule: string) => getMessage().EDGE_REPORT_RULE_LABELS[rule] ?? rule;

export type EdgeFilter = { key: "category" | "decision" | "attack" | "route" | "app" | "host" | "client" | "rule" | "path" | "kind" | "country" | "name" | "inside"; value: string };

// ── Summary counts ───────────────────────────────────────────────────

function Kpi({ label, value, hint, tone, onClick }: { label: string; value: number; hint: string; tone?: string; onClick?: () => void }) {
	const body = (
		<>
			<span className="text-xs text-stone-500 dark:text-stone-400">{label}</span>
			<span className={cn("text-xl font-semibold tabular-nums", tone)}>{value.toLocaleString()}</span>
		</>
	);
	const cls = "flex min-w-34 flex-1 flex-col gap-0.5 rounded-md border border-stone-200 px-3 py-2 text-left dark:border-stone-800";
	return onClick ? (
		<button type="button" title={hint} onClick={onClick} className={cn(cls, "hover:bg-stone-50 dark:hover:bg-stone-900")}>
			{body}
		</button>
	) : (
		<div title={hint} className={cls}>
			{body}
		</div>
	);
}

const scrollToList = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

export function EdgeKpis({ summary, insights, onFilter }: { summary: RuntimeSummary; insights?: EdgeInsights; onFilter: (f: EdgeFilter) => void }) {
	const m = getMessage();
	const by = (k: string) => summary.byKey.find((x) => x.key === k)?.count ?? 0;
	const h = m.EDGE_REPORT_KPI_HINTS;
	return (
		<section aria-label={m.EDGE_REPORT_KPIS} className="flex flex-wrap gap-2">
			{/* SHIELD: drill-down — every KPI opens what it counts: all events, or the list behind a distinct count (#32). */}
			<Kpi label={m.EDGE_REPORT_KPI_EVENTS} value={summary.total} hint={h.events} onClick={() => onFilter({ key: "decision", value: "" })} />
			<Kpi label={m.EDGE_REPORT_KPI_BLOCKED} value={by("blocked")} hint={h.blocked} tone="text-emerald-700 dark:text-emerald-400" onClick={() => onFilter({ key: "decision", value: "blocked" })} />
			<Kpi label={m.EDGE_REPORT_KPI_LET_THROUGH} value={by("monitored")} hint={h.monitored} tone="text-rose-700 dark:text-rose-400" onClick={() => onFilter({ key: "decision", value: "monitored" })} />
			{insights ? <Kpi label={m.EDGE_REPORT_KPI_WOULD_BLOCK} value={insights.wouldBlock} hint={h.wouldBlock} onClick={() => onFilter({ key: "category", value: "waf" })} /> : null}
			<Kpi label={m.EDGE_REPORT_KPI_FAILED} value={by("failed")} hint={h.failed} tone="text-amber-700 dark:text-amber-400" onClick={() => onFilter({ key: "decision", value: "failed" })} />
			{insights ? <Kpi label={m.EDGE_REPORT_KPI_CLIENTS} value={insights.distinctClients} hint={h.clients} onClick={() => scrollToList("edge-top-clients")} /> : null}
			{insights ? <Kpi label={m.EDGE_REPORT_KPI_APPS} value={insights.distinctApps} hint={h.apps} onClick={() => scrollToList("edge-top-routes")} /> : null}
		</section>
	);
}

// ── Top lists ────────────────────────────────────────────────────────

function Bar({ value, max }: { value: number; max: number }) {
	return (
		<span aria-hidden className="block h-1 rounded-sm bg-stone-100 dark:bg-stone-800">
			<span className="block h-1 rounded-sm bg-rose-400 dark:bg-rose-500" style={{ width: `${max ? Math.max(2, (value / max) * 100) : 0}%` }} />
		</span>
	);
}

function TopList({
	title,
	items,
	onPick,
	id,
}: {
	id?: string;
	title: string;
	items: { key: string; label: React.ReactNode; sub?: React.ReactNode; count: number; pick?: EdgeFilter }[];
	onPick: (f: EdgeFilter) => void;
}) {
	const m = getMessage();
	const max = Math.max(0, ...items.map((i) => i.count));
	return (
		<section id={id} aria-label={title} className="flex min-w-0 flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
			<h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{title}</h3>
			{items.length === 0 ? (
				<p className={MUTED}>{m.EDGE_REPORT_NONE}</p>
			) : (
				<ul className="flex flex-col gap-1.5">
					{items.map((i) => (
						<li key={i.key} className="min-w-0">
							<div className="flex items-baseline justify-between gap-2 text-xs">
								{i.pick ? (
									<button
										type="button"
										className="min-w-0 truncate text-left font-medium text-sky-700 hover:underline dark:text-sky-400"
										title={m.EDGE_REPORT_FILTER_BY(String(i.pick.value))}
										onClick={() => i.pick && onPick(i.pick)}
									>
										{i.label}
									</button>
								) : (
									<span className="min-w-0 truncate font-medium">{i.label}</span>
								)}
								<span className="shrink-0 tabular-nums text-stone-600 dark:text-stone-300">{i.count.toLocaleString()}</span>
							</div>
							{i.sub ? <div className="truncate text-[11px] text-stone-500 dark:text-stone-400">{i.sub}</div> : null}
							<Bar value={i.count} max={max} />
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

export function EdgeInsightsGrid({ insights, attacks, catalog, onFilter }: { insights: EdgeInsights; attacks: RuntimeSummary["top"]; catalog: RuleCatalog; onFilter: (f: EdgeFilter) => void }) {
	const m = getMessage();
	return (
		<div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
			<TopList
				title={m.EDGE_REPORT_TOP_RULES}
				onPick={onFilter}
				items={insights.rules.map((r) => ({
					key: r.value,
					label: (
						<>
							<span className="font-mono">{r.value}</span> {ruleName(catalog, r.value) || m.EDGE_REPORT_UNKNOWN_RULE}
						</>
					),
					sub: [catalog[r.value]?.severity && m.EDGE_REPORT_SEVERITY_LABELS[catalog[r.value].severity!], catalog[r.value]?.category && attackLabel(catalog[r.value].category!)]
						.filter(Boolean)
						.join(" · "),
					count: r.count,
					pick: { key: "rule", value: r.value },
				}))}
			/>
			<TopList
				title={m.EDGE_REPORT_TOP_ATTACKS}
				onPick={onFilter}
				items={attacks.map((a) => ({ key: a.value, label: attackLabel(a.value), count: a.count, pick: { key: "attack", value: a.value } }))}
			/>
			<TopList
				id="edge-top-routes"
				title={m.EDGE_REPORT_TOP_ROUTES}
				onPick={onFilter}
				items={insights.routes.map((r) => ({
					key: `${r.route}:${r.app}`,
					label: r.route || "—",
					sub: `${r.app || "—"} · ${m.EDGE_REPORT_COL_BLOCKED} ${r.blocked.toLocaleString()} · ${m.EDGE_REPORT_COL_LET_THROUGH} ${r.monitored.toLocaleString()}`,
					count: r.count,
					pick: r.route ? { key: "route", value: r.route } : undefined,
				}))}
			/>
			<TopList
				id="edge-top-clients"
				title={m.EDGE_REPORT_TOP_CLIENTS}
				onPick={onFilter}
				items={insights.clients.map((c) => ({
					key: c.network,
					label: <span className="font-mono">{c.network}</span>,
					sub: [m.EDGE_REPORT_KIND_LABELS[c.kind] ?? c.kind, `${m.EDGE_REPORT_COL_BLOCKED} ${c.blocked.toLocaleString()}`, `${m.EDGE_REPORT_COL_RULES} ${c.rules}`, c.last && `${m.EDGE_REPORT_COL_LAST} ${when(c.last)}`]
						.filter(Boolean)
						.join(" · "),
					count: c.count,
					pick: { key: "client", value: c.network },
				}))}
			/>
			<TopList
				title={m.EDGE_REPORT_TOP_CATEGORIES}
				onPick={onFilter}
				items={insights.byCategory.map((c) => ({ key: c.value, label: m.EDGE_REPORT_CATEGORY_LABELS[c.value] ?? c.value, count: c.count, pick: { key: "category", value: c.value } }))}
			/>
			<TopList title={m.EDGE_REPORT_TOP_HOSTS} onPick={onFilter} items={insights.hosts.map((h) => ({ key: h.value, label: h.value, count: h.count, pick: { key: "host", value: h.value } }))} />
			<TopList
				title={m.EDGE_REPORT_TOP_PATHS}
				onPick={onFilter}
				items={insights.paths.map((p) => ({ key: p.value, label: <span className="font-mono">{p.value}</span>, count: p.count, pick: { key: "path", value: p.value } }))}
			/>
			<TopList title={m.EDGE_REPORT_TOP_KINDS} onPick={onFilter} items={insights.clientKinds.map((k) => ({ key: k.value, label: m.EDGE_REPORT_KIND_LABELS[k.value] ?? k.value, count: k.count, pick: { key: "kind", value: k.value } }))} />
		</div>
	);
}

// ── Events table ─────────────────────────────────────────────────────

const what = (r: WafEventRow) => (r.rule ? ruleLabel(r.rule) : getMessage().RUNTIME_WAF_DECISION_LABELS[r.decision]);

/** SHIELD: network events — what an IDS, DNS filter or network firewall event says in one line (signature, severity, direction; name, list; protocol and port). Null for request events. */
export function networkSummary(r: WafEventRow): string | null {
	const m = getMessage();
	const dir = r.direction ? (m.EDGE_NET_DIRECTION_LABELS[r.direction] ?? r.direction) : "";
	const port = r.outsidePort ? `${r.protocol || "?"}/${r.outsidePort}` : r.protocol;
	if (r.category === "ids") {
		const sev = r.idsSeverity ? (m.EDGE_IDS_SEVERITY_LABELS[String(r.idsSeverity)] ?? String(r.idsSeverity)) : "";
		return [r.idsSignature || r.peerName, sev, dir, r.idsSignature ? "" : port].filter(Boolean).join(" · ") || null;
	}
	if (r.category === "dns") return [r.dnsName, r.dnsList, r.dnsType].filter(Boolean).join(" · ") || null;
	if (r.category === "netfw") return [port, dir, r.netfwRule].filter(Boolean).join(" · ") || null;
	return null;
}

export function EdgeTable({ rows, catalog, onSelect }: { rows: WafEventRow[]; catalog: RuleCatalog; onSelect: (i: number) => void }) {
	const m = getMessage();
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<Table className="text-xs">
				<TableHeader>
					<TableRow>
						<TableHead>{m.DETECTIONS_COL_WHEN}</TableHead>
						<TableHead>{m.RUNTIME_COL_DECISION}</TableHead>
						<TableHead>{m.EDGE_REPORT_COL_WHAT}</TableHead>
						<TableHead>{m.RUNTIME_FACT_ATTACKS}</TableHead>
						<TableHead>{m.EDGE_REPORT_COL_WHERE}</TableHead>
						<TableHead>{m.RUNTIME_COL_ROUTE}</TableHead>
						<TableHead>{m.EDGE_REPORT_COL_CLIENT}</TableHead>
						<TableHead className="text-right">{m.EDGE_REPORT_COL_SCORE}</TableHead>
						<TableHead>{m.RUNTIME_FACT_RULES}</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{rows.map((r, i) => (
						<TableRow key={`${r.time}:${r.spanId}:${i}`} data-testid="runtime-event-row" className="cursor-pointer" onClick={() => onSelect(i)}>
							<TableCell className="whitespace-nowrap tabular-nums">
								<button type="button" className="text-left font-medium text-sky-700 hover:underline dark:text-sky-400" aria-label={m.RUNTIME_OPEN_EVENT} onClick={(e) => (e.stopPropagation(), onSelect(i))}>
									{r.time ? when(r.time) : "—"}
								</button>
							</TableCell>
							<TableCell>
								<span className={`${BADGE} ${decisionTone(r.decision)}`}>{m.RUNTIME_WAF_DECISION_LABELS[r.decision]}</span>
							</TableCell>
							<TableCell className="whitespace-nowrap">{what(r)}</TableCell>
							<TableCell>{r.attacks.map(attackLabel).join(", ") || "—"}</TableCell>
							{/* SHIELD: network events — the signature or DNS name where a request event has its host and path. */}
							<TableCell className="max-w-56 truncate" title={networkSummary(r) ?? [r.serverAddress, r.path].filter(Boolean).join("")}>
								{networkSummary(r) ?? ([r.method, r.serverAddress, r.path].filter(Boolean).join(" ") || "—")}
							</TableCell>
							<TableCell className="whitespace-nowrap">{[r.route, r.app && r.app !== r.route ? `(${r.app})` : ""].filter(Boolean).join(" ") || "—"}</TableCell>
							<TableCell className="whitespace-nowrap font-mono">
								{r.clientIp || r.clientNetwork || r.insideAddress || "—"}
								{r.clientKind ? <span className="ml-1 font-sans text-stone-500">{m.EDGE_REPORT_KIND_LABELS[r.clientKind] ?? r.clientKind}</span> : null}
							</TableCell>
							<TableCell className="text-right tabular-nums">{r.score ? (r.threshold ? `${r.score}/${r.threshold}` : r.score) : "—"}</TableCell>
							<TableCell className="max-w-[16rem] truncate font-mono" title={r.ruleIds.map((id) => `${id} ${ruleName(catalog, id)}`).join("\n")}>
								{r.blockingRule || r.ruleIds.slice(0, 4).join(", ") || "—"}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}

// ── Side panel ───────────────────────────────────────────────────────

function Section({ title, facts }: { title: string; facts: [string, React.ReactNode][] }) {
	const shown = facts.filter(([, v]) => v !== "" && v !== null && v !== undefined && v !== false);
	if (!shown.length) return null;
	return (
		<section className="border-t border-stone-200 pt-3 dark:border-stone-800">
			<h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{title}</h3>
			<dl>
				{shown.map(([label, value]) => (
					<div key={label} className="flex items-baseline justify-between gap-3 py-1 text-sm">
						<dt className="text-stone-500 dark:text-stone-400">{label}</dt>
						<dd className="break-all text-right font-medium text-stone-900 dark:text-stone-100">{value}</dd>
					</div>
				))}
			</dl>
		</section>
	);
}

export function EdgePanel({ row, catalog, onFilter, inPage = false }: { row: WafEventRow; catalog: RuleCatalog; onFilter: (f: EdgeFilter) => void; inPage?: boolean }) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	const trace = inWorkspace(runtimeTraceHref(row) ?? "");
	const logs = !trace && row.traceId ? inWorkspace(traceLogsHref({ traceId: row.traceId, around: row.time || null })) : null;
	const advice = (row.rule && m.EDGE_REPORT_RULE_ADVICE[row.rule]) || m.RUNTIME_WAF_DECISION_ADVICE[row.decision];
	const category = row.category || "waf";
	const client = row.clientIp || row.clientNetwork;
	return (
		<div className="flex flex-col gap-4">
			{/* SHIELD: security event page — the same details on the event's own page, where the page carries the title. */}
			{inPage ? (
				<p className="text-sm text-stone-700 dark:text-stone-300">{advice}</p>
			) : (
				<SheetHeader>
					<SheetTitle className="flex flex-wrap items-center gap-2">
						{m.EDGE_PANEL_TITLE(what(row), row.route || "—")}
						<span className={`${BADGE} ${decisionTone(row.decision)}`}>{m.RUNTIME_WAF_DECISION_LABELS[row.decision]}</span>
						<span className={`${BADGE} ${TONE.sky}`}>{m.EDGE_REPORT_CATEGORY_LABELS[category] ?? category}</span>
					</SheetTitle>
					<SheetDescription>{advice}</SheetDescription>
				</SheetHeader>
			)}
			<Section
				title={m.EDGE_PANEL_SECTION_DECISION}
				facts={[
					[m.DETECTIONS_FACT_WHEN, row.time ? when(row.time) : ""],
					[m.RUNTIME_FACT_MODE, row.mode ? m.RUNTIME_WAF_MODE_LABELS[row.mode] ?? row.mode : ""],
					[m.EDGE_PANEL_SCORE, row.score ? <span title={m.EDGE_PANEL_SCORE_HINT}>{m.EDGE_PANEL_SCORE_VALUE(row.score, row.threshold)}</span> : ""],
					[m.EDGE_PANEL_PARANOIA, row.paranoia ? String(row.paranoia) : ""],
					[m.RUNTIME_FACT_ATTACKS, row.attacks.map(attackLabel).join(", ")],
					[m.EDGE_PANEL_BLOCKING, row.blockingRule ? `${row.blockingRule} ${ruleName(catalog, row.blockingRule)}`.trim() : ""],
					[m.EDGE_PANEL_FEED, row.feed],
					[m.EDGE_PANEL_RATE_RULE, row.rateLimitRule],
					[m.EDGE_PANEL_DECOY, row.decoy],
					// SHIELD: AI attack agents — why Edge marked the client, the signals and the response.
					[m.EDGE_PANEL_AGENT_REASON, row.agentReason ? (m.EDGE_AGENT_REASON_LABELS[row.agentReason] ?? row.agentReason) : ""],
					[m.EDGE_PANEL_AGENT_SIGNALS, row.agentSignals?.length ? <span className="font-mono text-xs">{row.agentSignals.join(", ")}</span> : ""],
					[m.EDGE_PANEL_AGENT_ACTION, row.agentAction ? (m.EDGE_AGENT_ACTION_LABELS[row.agentAction] ?? row.agentAction) : ""],
					[m.EDGE_PANEL_OPENAPI, row.openapiReason ? m.EDGE_PANEL_OPENAPI_VALUE(row.openapiReason, row.openapiParameter, row.openapiOperation) : ""],
				]}
			/>
			<Section
				title={m.EDGE_PANEL_SECTION_REQUEST}
				facts={[
					[m.EDGE_PANEL_METHOD, row.method],
					[m.RUNTIME_FACT_HOST, row.serverAddress],
					[m.EDGE_PANEL_PATH, row.path],
					[m.RUNTIME_FACT_STATUS, row.statusCode ? String(row.statusCode) : ""],
					[m.RUNTIME_FACT_REQUEST_ID, row.requestId ? <span className="font-mono text-xs">{row.requestId}</span> : ""],
					[m.EDGE_PANEL_TARGETS, row.targets?.length ? <span className="font-mono text-xs" title={m.EDGE_PANEL_TARGETS_HINT}>{row.targets.join(", ")}</span> : ""],
				]}
			/>
			{/* SHIELD: network events — intrusion detection, the DNS filter and the network firewall. */}
			<Section
				title={m.EDGE_PANEL_SECTION_NETWORK}
				facts={[
					[m.EDGE_PANEL_IDS_SIGNATURE, row.idsSignature],
					[m.EDGE_PANEL_IDS_SID, row.idsSid ? <span className="font-mono text-xs">{row.idsSid}</span> : ""],
					[m.EDGE_PANEL_IDS_CATEGORY, row.idsCategory],
					[m.EDGE_PANEL_IDS_SEVERITY, row.idsSeverity ? (m.EDGE_IDS_SEVERITY_LABELS[String(row.idsSeverity)] ?? String(row.idsSeverity)) : ""],
					[m.EDGE_PANEL_DNS_NAME, row.dnsName ? <span className="font-mono text-xs">{row.dnsName}</span> : ""],
					[m.EDGE_PANEL_DNS_TYPE, row.dnsType],
					[m.EDGE_PANEL_DNS_LIST, row.dnsList],
					[m.EDGE_PANEL_DNS_VIA, row.dnsVia ? (m.EDGE_DNS_VIA_LABELS[row.dnsVia] ?? row.dnsVia) : ""],
					[m.EDGE_PANEL_DNS_DECISION, row.category === "dns" ? m.RUNTIME_WAF_DECISION_LABELS[row.decision] : ""],
					[m.EDGE_PANEL_DNS_TRANSPORT, row.dnsTransport],
					[m.EDGE_PANEL_DIRECTION, row.direction ? (m.EDGE_NET_DIRECTION_LABELS[row.direction] ?? row.direction) : ""],
					[m.EDGE_PANEL_INSIDE, row.insideAddress ? <span className="font-mono text-xs">{row.insideAddress}</span> : ""],
					[m.EDGE_PANEL_INSIDE_PORT, row.insidePort ? String(row.insidePort) : ""],
					[m.EDGE_PANEL_PEER_NAME, row.peerName ? <span className="font-mono text-xs">{row.peerName}</span> : ""],
					[m.EDGE_PANEL_OUTSIDE_PORT, row.outsidePort ? String(row.outsidePort) : ""],
					[m.EDGE_PANEL_PROTOCOL, row.protocol],
					[m.EDGE_PANEL_NETFW_RULE, row.netfwRule],
				]}
			/>
			<Section
				title={m.EDGE_PANEL_SECTION_CLIENT}
				facts={[
					[
						m.EDGE_PANEL_CLIENT_IP,
						row.clientIp ? (
							<span className="inline-flex flex-wrap items-center gap-2">
								{row.clientIp}
								<IndicatorLinks value={row.clientIp} kinds={["ipv4", "ipv6"]} />
							</span>
						) : (
							""
						),
					],
					[m.EDGE_PANEL_CLIENT_NETWORK, row.clientNetwork],
					[m.EDGE_PANEL_CLIENT_KIND, row.clientKind ? m.EDGE_REPORT_KIND_LABELS[row.clientKind] ?? row.clientKind : ""],
					[m.EDGE_PANEL_ALLOWLISTED, row.allowlisted ? "✓" : ""],
				]}
			/>
			{client ? (
				<div className="flex flex-wrap items-center gap-2">
					<EdgeBlockButton key={client} address={client} />
					<Button size="sm" variant="outline" asChild>
						<Link href={row.clientIp ? actorInvestigationHref("ip", row.clientIp) : actorInvestigationHref("network", row.clientNetwork)}>{m.SECDRILL_OPEN_ACTOR}</Link>
					</Button>
				</div>
			) : null}
			<EdgeRuleActions key={`${row.traceId}-${row.spanId}-${row.rule}`} row={row} />
			{row.ruleIds?.length ? (
				<section className="border-t border-stone-200 pt-3 dark:border-stone-800">
					<h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.EDGE_PANEL_SECTION_RULES}</h3>
					<table className="w-full text-xs">
						<thead>
							<tr className="text-left text-stone-500 dark:text-stone-400">
								<th className="py-1 pr-2 font-medium">{m.EDGE_PANEL_RULE_COLUMNS.id}</th>
								<th className="py-1 pr-2 font-medium">{m.EDGE_PANEL_RULE_COLUMNS.name}</th>
								<th className="py-1 pr-2 font-medium">{m.EDGE_PANEL_RULE_COLUMNS.severity}</th>
								<th className="py-1 font-medium">{m.EDGE_PANEL_RULE_COLUMNS.paranoia}</th>
							</tr>
						</thead>
						<tbody>
							{row.ruleIds.map((id) => {
								const info = catalog[id];
								return (
									<tr key={id} className="border-t border-stone-100 align-top dark:border-stone-800">
										<td className="py-1 pr-2">
											<button type="button" className="font-mono text-sky-700 hover:underline dark:text-sky-400" title={m.EDGE_PANEL_FILTER_RULE(id)} onClick={() => onFilter({ key: "rule", value: id })}>
												{id}
											</button>
										</td>
										<td className="py-1 pr-2">{ruleName(catalog, id) || m.EDGE_REPORT_UNKNOWN_RULE}</td>
										<td className="py-1 pr-2">
											{info?.severity ? <span className={`${BADGE} ${SEVERITY_TONE[info.severity] ?? TONE.stone}`}>{m.EDGE_REPORT_SEVERITY_LABELS[info.severity] ?? info.severity}</span> : "—"}
										</td>
										<td className="py-1 tabular-nums">{info?.paranoia ?? "—"}</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</section>
			) : null}
			<Section
				title={m.EDGE_PANEL_SECTION_WHERE}
				facts={[
					[m.RUNTIME_COL_ROUTE, row.route],
					[m.DETECTIONS_FACT_APP, row.app],
					[m.RUNTIME_FACT_SERVICE, row.service],
					[m.RUNTIME_FACT_HOST, row.host],
					[m.RUNTIME_FACT_POD, [row.namespace, row.pod].filter(Boolean).join("/")],
				]}
			/>
			<p className={MUTED}>{m.EDGE_PANEL_NO_VALUES}</p>
			<div className="flex flex-wrap gap-2">
				{trace && !inPage ? (
					<Button size="sm" asChild>
						<Link href={trace}>{m.RUNTIME_OPEN_TRACE}</Link>
					</Button>
				) : null}
				{logs && !inPage ? (
					<Button size="sm" asChild>
						<Link href={logs}>{m.RUNTIME_OPEN_LOGS}</Link>
					</Button>
				) : null}
				{row.app ? (
					<Button size="sm" variant="outline" asChild>
						<Link href={inWorkspace(appTracesHref(row.app)) ?? ""}>{m.RUNTIME_OPEN_APP}</Link>
					</Button>
				) : null}
				{client ? (
					<Button size="sm" variant="outline" onClick={() => onFilter({ key: "client", value: client })}>
						{m.EDGE_PANEL_FILTER_CLIENT}
					</Button>
				) : null}
			</div>
		</div>
	);
}

// ── Export ───────────────────────────────────────────────────────────

const CSV_COLUMNS: [string, (r: WafEventRow, c: RuleCatalog) => string][] = [
	["time", (r) => r.time],
	["category", (r) => r.category],
	["rule", (r) => r.rule],
	["decision", (r) => r.decision],
	["mode", (r) => r.mode],
	["attacks", (r) => r.attacks.join(" ")],
	["rule_ids", (r) => r.ruleIds.join(" ")],
	["rule_names", (r, c) => r.ruleIds.map((id) => ruleName(c, id)).filter(Boolean).join(" | ")],
	["blocking_rule", (r) => r.blockingRule],
	["score", (r) => (r.score ? String(r.score) : "")],
	["threshold", (r) => (r.threshold ? String(r.threshold) : "")],
	["paranoia", (r) => (r.paranoia ? String(r.paranoia) : "")],
	["targets", (r) => (r.targets ?? []).join(" ")],
	["method", (r) => r.method],
	["host", (r) => r.serverAddress],
	["path", (r) => r.path],
	["status", (r) => (r.statusCode ? String(r.statusCode) : "")],
	["route", (r) => r.route],
	["app", (r) => r.app],
	["client_network", (r) => r.clientNetwork],
	["client_ip", (r) => r.clientIp],
	["client_kind", (r) => r.clientKind],
	["allowlisted", (r) => (r.allowlisted ? "true" : "")],
	["feed", (r) => r.feed],
	["rate_limit_rule", (r) => r.rateLimitRule],
	["decoy", (r) => r.decoy],
	["openapi", (r) => [r.openapiReason, r.openapiParameter, r.openapiOperation].filter(Boolean).join(" ")],
	["request_id", (r) => r.requestId],
	["trace_id", (r) => r.traceId],
	["edge_pod", (r) => [r.namespace, r.pod].filter(Boolean).join("/")],
];

/** CSV, with cells that could start a spreadsheet formula neutralised. */
export function edgeEventsCsv(rows: WafEventRow[], catalog: RuleCatalog): string {
	const cell = (v: string) => {
		const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
		return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
	};
	return [CSV_COLUMNS.map(([h]) => h).join(","), ...rows.map((r) => CSV_COLUMNS.map(([, f]) => cell(f(r, catalog))).join(","))].join("\n");
}

export function ExportButton({ rows, catalog }: { rows: WafEventRow[]; catalog: RuleCatalog }) {
	const m = getMessage();
	const download = () => {
		const blob = new Blob([edgeEventsCsv(rows, catalog)], { type: "text/csv;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `shield360-edge-events-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;
		a.click();
		URL.revokeObjectURL(url);
	};
	return (
		<Button size="sm" variant="outline" onClick={download} disabled={!rows.length} title={m.EDGE_REPORT_EXPORT_HINT(rows.length)}>
			<Download className="mr-1 h-3.5 w-3.5" aria-hidden />
			{m.EDGE_REPORT_EXPORT}
		</Button>
	);
}
