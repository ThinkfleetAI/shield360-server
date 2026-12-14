"use client";

/**
 * SHIELD: live connection map — the detail part of the side panel: for one
 * node (or link), over the last 15 minutes, why it was flagged (in one
 * sentence and as chips), what the traffic is (routes, paths, methods, status
 * codes, clients, countries, network owners, client types), its newest
 * requests with a link to each trace and to the app's log lines (by Edge's
 * request id), which app answered (its own server span in the same trace),
 * an Edge instance's sampled firewall flows, and what happened next in the
 * app (runtime protection findings, protection status, agent calls). One read
 * (/api/security/live/detail), kept 15 s per node on the server. Full client
 * addresses only reach viewers who may see them; the server decides.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { BarList, Note, SubHeading } from "@/components/(playground)/command-center/frame/parts";
import getMessage from "@/constants/messages";
import type { DetailFacet, DetailRequest, LiveDetail } from "@/lib/security/live/detail";
import { actorInvestigationHref, wafClientHref } from "@/lib/security/drill/record-links";
import { RASP_ATTACKS_PATH, WAF_EVENTS_PATH } from "@/lib/security/waf-rasp-links";
import { SLV_API, SLV_OTHER, type ClientGrouping, type LiveMapView, type LiveNodeKind } from "@/lib/security/live/shared";
import { frameEventsHref, type ReplayWindow } from "@/lib/security/live/replay";
import { runtimeTraceHref } from "@/lib/security/runtime-events/shared";
import { edgeRequestLogsHref, LOGS_TRACES_PATH } from "@/lib/platform/logs/links";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import { RecordLink } from "./attack-stream";
import type { GraphSelection } from "./connection-graph";
import LiveFlows from "./live-flows";

type DetailState = { status: "idle" | "loading" | "ready" | "error"; data: LiveDetail | null; error: string | null };

/** The node ids a selection narrows to: one node, or both ends of a link. Null for "others". */
export function detailIds(selection: GraphSelection | null, view: LiveMapView | null): string[] | null {
	if (!selection || !view) return null;
	if (selection.type === "node") return selection.id.endsWith(`:${SLV_OTHER}`) ? null : [selection.id];
	const e = view.edges.find((x) => x.id === selection.id);
	if (!e || e.from.endsWith(`:${SLV_OTHER}`) || e.to.endsWith(`:${SLV_OTHER}`)) return null;
	return [e.from, e.to];
}

function useDetail(ids: string[] | null, group: ClientGrouping, range?: ReplayWindow | null): DetailState & { retry: () => void } {
	const m = getMessage();
	const [state, setState] = useState<DetailState>({ status: "idle", data: null, error: null });
	const [nonce, setNonce] = useState(0);
	// SHIELD: live map replay — a paused frame's exact range is part of what is read.
	const key = ids ? `${ids.join(">")}${range ? `|${range.from}-${range.to}` : ""}` : null;
	useEffect(() => {
		if (!key || !ids) {
			setState({ status: "idle", data: null, error: null });
			return;
		}
		let live = true;
		setState({ status: "loading", data: null, error: null });
		const params = new URLSearchParams({ node: ids[0], group });
		if (ids[1]) params.set("to", ids[1]);
		if (range) {
			params.set("from", new Date(range.from).toISOString());
			params.set("until", new Date(range.to).toISOString());
		}
		fetch(`${SLV_API}/detail?${params.toString()}`, { headers: getRequestHeaders(), cache: "no-store" })
			.then(async (r) => {
				const body = (await r.json().catch(() => ({}))) as { data?: LiveDetail; err?: string };
				if (!live) return;
				if (!r.ok || !body.data) setState({ status: "error", data: null, error: body.err ?? m.SLV_D_FAILED });
				else setState({ status: "ready", data: body.data, error: null });
			})
			.catch(() => live && setState({ status: "error", data: null, error: m.SLV_D_FAILED }));
		return () => {
			live = false;
		};
	}, [key, group, nonce]); // eslint-disable-line react-hooks/exhaustive-deps
	return { ...state, retry: () => setNonce((n) => n + 1) };
}

const ruleLabel = (rule: string) => getMessage().EDGE_REPORT_RULE_LABELS[rule] ?? rule;
const wafAttackLabel = (a: string) => getMessage().RUNTIME_WAF_ATTACK_LABELS[a] ?? a;
const raspAttackLabel = (a: string) => getMessage().RASP_ATTACK_LABELS[a] ?? a;
const kindLabel = (k: string) => getMessage().SCC_CLIENT_KINDS[k] ?? k;

/** SHIELD: drill-down — the request fields a facet narrows the newest-requests table by. */
export type FacetField = "route" | "attack" | "wafRule" | "path" | "method" | "status" | "client" | "country" | "kind" | "userAgent";

/** Whether one of the newest requests has a facet's value. Pure. */
export function requestMatches(r: DetailRequest, field: FacetField, value: string): boolean {
	if (field === "route") return r.route === (value.split("\u0001")[0] || value);
	if (field === "attack") return r.attacks.includes(value);
	if (field === "wafRule") return r.wafRules.includes(value);
	if (field === "status") return String(r.status) === value;
	return String(r[field] ?? "") === value;
}

function Facets({
	title,
	items,
	label = (v) => v,
	detail,
	onPick,
}: {
	title: string;
	items: DetailFacet[];
	label?: (v: string) => string;
	detail?: (f: DetailFacet) => string | undefined;
	onPick?: (value: string, title: string) => void;
}) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-1">
			<SubHeading>{title}</SubHeading>
			<BarList
				empty={m.SLV_D_NONE}
				items={items.map((f) => ({
					key: f.value,
					label: label(f.value),
					value: f.requests,
					detail: detail?.(f) ?? (f.blocked ? m.SLV_D_DENIED_COUNT(f.blocked) : undefined),
					tone: f.attacks ? "danger" : f.blocked ? "info" : "neutral",
				}))}
				onPick={onPick ? (item) => onPick(item.key, title) : undefined}
			/>
		</div>
	);
}

function FlowList({ title, items }: { title: string; items: { value: string; flows: number; denied: number }[] }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-1">
			<SubHeading>{title}</SubHeading>
			{/* noDrill: sampled firewall flows are counted per source or port; the instance keeps no finer record. */}
			<BarList
				empty={m.SLV_D_NONE}
				items={items.map((f) => ({ key: f.value, label: f.value, value: f.denied || f.flows, detail: m.SLV_D_DENIED_COUNT(f.denied), tone: f.denied ? "danger" : "neutral" }))}
			/>
		</div>
	);
}

/** The app's log lines for one Edge request, by the request id the SDKs put on every record. */
function RequestLogsLink({ requestId, at }: { requestId: string; at: string }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	const href = ((logs) => (logs ? inWorkspace(logs) : null))(edgeRequestLogsHref({ requestId, around: at }));
	if (!href) return null;
	return (
		<Link href={href} title={m.SLV_D_LOGS_BY_REQUEST_HINT(requestId)} className="font-medium text-brand-secondary hover:underline">
			{m.SLV_D_LOGS_BY_REQUEST}
		</Link>
	);
}

/** The one-sentence "why", from the detail. Exported for the table and tests. */
export function whySentence(d: LiveDetail): string {
	const m = getMessage();
	const e = d.edge;
	if (!e) return "";
	const flaggedRules = e.rules.filter((r) => r.value).slice(0, 3);
	const kinds = e.kinds.filter((k) => m.SLV_D_CLIENT_KIND_REASON[k.value]);
	if (!flaggedRules.length && !e.wafAttacks.length && !kinds.length && !e.totals.blocked && !e.totals.attacks) return m.SLV_D_WHY_CLEAN(e.totals.requests);
	const rules = [
		...e.wafAttacks.slice(0, 2).map((a) => m.SLV_D_WAF_ATTACK(wafAttackLabel(a.value))),
		...e.wafRules.slice(0, 2).map((r) => `WAF rule ${r.value}`),
		...flaggedRules.filter((r) => !r.value.startsWith("waf.")).map((r) => ruleLabel(r.value)),
	];
	return m.SLV_D_WHY({
		requests: e.totals.requests,
		paths: e.paths.slice(0, 3).map((p) => p.value),
		rules,
		kind: kinds.length ? m.SLV_D_CLIENT_KIND_REASON[kinds[0].value] : "",
		blocked: e.totals.blocked,
		through: e.totals.attacks,
	});
}

export default function LiveDetailSection({
	selection,
	view,
	group,
	kind,
	range = null,
}: {
	selection: GraphSelection | null;
	view: LiveMapView | null;
	group: ClientGrouping;
	kind: LiveNodeKind | "link" | null;
	/** SHIELD: live map replay — the paused frame's exact range; the detail and its links cover only that moment. */
	range?: ReplayWindow | null;
}) {
	const m = getMessage();
	const ids = useMemo(() => detailIds(selection, view), [selection, view]);
	const detail = useDetail(ids, group, range);
	const inWorkspace = useWorkspaceHref();
	const router = useRouter();
	// SHIELD: drill-down — a facet row narrows the newest requests to the ones with its value.
	const [narrow, setNarrow] = useState<{ field: FacetField; value: string; title: string } | null>(null);
	const [callFilter, setCallFilter] = useState<{ tool?: string; reason?: string } | null>(null);
	const idsKey = ids ? ids.join(">") : "";
	useEffect(() => {
		setNarrow(null);
		setCallFilter(null);
	}, [idsKey]);
	const pick = (field: FacetField) => (value: string, title: string) => setNarrow((cur) => (cur && cur.field === field && cur.value === value ? null : { field, value, title }));
	if (!ids) return null;
	if (detail.status === "loading" || detail.status === "idle") return <Note>{range ? m.SLV_REPLAY_D_LOADING : m.SLV_D_LOADING}</Note>;
	if (detail.status === "error" || !detail.data)
		return (
			<div className="flex items-center gap-2">
				<Note>{detail.error ?? m.SLV_D_FAILED}</Note>
				<Button size="xs" color="secondary" onPress={detail.retry}>
					{m.SLV_D_RETRY}
				</Button>
			</div>
		);
	const d = detail.data;
	const e = d.edge;
	const appLike = kind === "app" || kind === "route";
	const recent = e ? (narrow ? e.recent.filter((r) => requestMatches(r, narrow.field, narrow.value)) : e.recent) : [];
	const momentHref = range && ids ? ((h) => (h ? inWorkspace(h) : null))(frameEventsHref(ids, group, range)) : null;
	return (
		<div className="flex flex-col gap-4">
			{range ? (
				<p className="flex flex-wrap items-center gap-2 text-xs text-secondary">
					<span>{m.SLV_REPLAY_DETAIL_SCOPE(formatDateTime(new Date(range.from).toISOString()), formatDateTime(new Date(range.to).toISOString()))}</span>
					{momentHref ? (
						<Link href={momentHref} className="font-medium text-brand-secondary hover:underline">
							{m.SLV_REPLAY_OPEN_MOMENT}
						</Link>
					) : null}
				</p>
			) : null}
			{e ? (
				<div className="flex flex-col gap-2">
					<SubHeading>{m.SLV_D_WHY_TITLE}</SubHeading>
					<p className="text-sm text-secondary">{whySentence(d)}</p>
					{d.reasons.length ? (
						<ul className="flex flex-wrap gap-1" aria-label={m.SLV_D_WHY_TITLE}>
							{d.reasons.map((r) => {
								const label =
									r.kind === "client_kind" ? kindLabel(r.key) : r.key.startsWith("attack:") ? wafAttackLabel(r.key.slice("attack:".length)) : ruleLabel(r.key);
								return (
									<li key={`${r.kind}:${r.key}`}>
										<Badge type="pill-color" size="sm" color={r.kind === "waf" ? "error" : r.kind === "client_kind" || r.kind === "decoy" ? "warning" : "gray"}>
											{m.SLV_D_REASON(m.SLV_D_REASON_KIND[r.kind] ?? r.kind, label, r.count)}
										</Badge>
									</li>
								);
							})}
						</ul>
					) : null}
				</div>
			) : null}

			{e ? (
				<div className="flex flex-col gap-3">
					<SubHeading>{m.SLV_D_TRAFFIC}</SubHeading>
					<p className="text-sm text-secondary">
						{m.SLV_D_MIX({
							requests: e.totals.requests,
							allowed: Math.max(0, e.totals.requests - e.totals.blocked),
							challenged: e.totals.challenged,
							blocked: Math.max(0, e.totals.blocked - e.totals.challenged),
							flagged: e.totals.flagged,
						})}
					</p>
					<Facets
						title={appLike ? m.SLV_D_ROUTES_APP : m.SLV_D_ROUTES}
						items={e.routes}
						onPick={pick("route")}
						label={(v) => v.split("\u0001")[0] || v}
						detail={(f) => {
							const app = f.value.split("\u0001")[1] ?? "";
							return m.SLV_D_ROUTE_DETAIL(app, f.errors, f.p95Ms);
						}}
					/>
					{e.wafAttacks.length ? <Facets title={m.SLV_D_ATTACKS_EDGE} items={e.wafAttacks} label={wafAttackLabel} onPick={pick("attack")} /> : null}
					{e.wafRules.length ? <Facets title={m.SLV_D_WAF_RULES} items={e.wafRules} onPick={pick("wafRule")} /> : null}
					<Facets title={m.SLV_D_PATHS} items={e.paths} onPick={pick("path")} />
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<Facets title={m.SLV_D_METHODS} items={e.methods} onPick={pick("method")} />
						<Facets title={m.SLV_D_STATUSES} items={e.statuses} onPick={pick("status")} />
					</div>
					{kind !== "client" ? <Facets title={m.SLV_D_CLIENTS} items={e.networks} onPick={(v) => router.push(wafClientHref(v, "24h"))} /> : null}
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<Facets title={m.SLV_D_COUNTRIES} items={e.countries} onPick={pick("country")} />
						<Facets title={m.SLV_D_OWNERS} items={e.owners} />
					</div>
					<Facets title={m.SLV_D_KINDS} items={e.kinds} label={kindLabel} onPick={pick("kind")} />
					{e.userAgents.length ? <Facets title={m.SLV_D_USER_AGENTS} items={e.userAgents} onPick={pick("userAgent")} /> : null}
					{e.sizes ? <p className="text-xs text-secondary">{m.SLV_D_SIZES(e.sizes)}</p> : null}
					{e.bots.length ? <Facets title={m.SLV_D_BOTS} items={e.bots} /> : null}
					{kind === "edge" || kind === "link" ? <Facets title={m.SLV_D_INSTANCES} items={e.instances} onPick={(v) => router.push(`${WAF_EVENTS_PATH}?${new URLSearchParams({ instance: v }).toString()}`)} /> : null}
					{e.modes.length ? (
						<div className="flex flex-col gap-1">
							<SubHeading>{m.SLV_D_MODES}</SubHeading>
							<ul className="text-xs text-secondary">
								{e.modes.map((x) => (
									<li key={`${x.route}:${x.mode}`}>{m.SLV_D_MODE(x.route, x.mode)}</li>
								))}
							</ul>
						</div>
					) : null}

					<div className="flex flex-col gap-1">
						<SubHeading>{m.SLV_D_RECENT}</SubHeading>
						{narrow ? (
							<div className="flex flex-wrap items-center gap-2 text-xs text-secondary">
								<span>{m.DRILL_NARROWED_TO(narrow.title, narrow.field === "kind" ? kindLabel(narrow.value) : narrow.field === "attack" ? wafAttackLabel(narrow.value) : narrow.value.split("\u0001")[0] || narrow.value)}</span>
								<Button size="xs" color="secondary" onPress={() => setNarrow(null)}>
									{m.DRILL_CLEAR}
								</Button>
							</div>
						) : null}
						{recent.length ? (
							<div className="overflow-x-auto">
								<table className="w-full text-xs">
									<thead>
										<tr className="text-left text-tertiary">
											<th className="py-1 font-medium">{m.SLV_D_COL_TIME}</th>
											<th className="py-1 font-medium">{m.SLV_D_COL_REQUEST}</th>
											<th className="py-1 font-medium">{m.SLV_D_COL_STATUS}</th>
											<th className="py-1 font-medium">{m.SLV_D_COL_DECISION}</th>
											<th className="py-1 font-medium">{m.SLV_D_COL_RULES}</th>
											<th className="py-1" />
										</tr>
									</thead>
									<tbody>
										{recent.map((r) => {
											const href = ((h) => (h ? inWorkspace(h) : null))(runtimeTraceHref({ traceId: r.traceId, spanId: r.spanId }));
											return (
												<tr key={`${r.traceId}:${r.at}`} className="border-t border-secondary align-top">
													<td className="py-1 whitespace-nowrap">{formatDateTime(r.at)}</td>
													<td className="py-1 font-mono break-all">
														{r.method} {r.path || "/"}
														<div className="font-sans text-quaternary">{[r.route, r.client, r.country, m.SLV_D_REQUEST_SIZES(r.reqBytes, r.respBytes)].filter(Boolean).join(" · ")}</div>
														{r.appSpan ? <div className="font-sans text-quaternary">{m.SLV_D_APP_SPAN(r.appSpan.service, r.appSpan.status, r.appSpan.ms)}</div> : null}
														{r.userAgent ? (
															<div className="truncate font-sans text-quaternary" title={r.userAgent}>
																{r.userAgent}
															</div>
														) : null}
													</td>
													<td className="py-1 tabular-nums">{r.status || ""}</td>
													<td className="py-1">{m.SLV_D_DECISIONS[r.decision] ?? r.decision}</td>
													<td className="py-1">{[...r.attacks.map(wafAttackLabel), ...r.wafRules, ...r.rules.filter((x) => !x.startsWith("waf.")).map(ruleLabel)].join(", ")}</td>
													<td className="flex flex-col gap-0.5 py-1">
														{href ? (
															<Link href={href} className="font-medium text-brand-secondary hover:underline">
																{m.SLV_D_OPEN_TRACE}
															</Link>
														) : null}
														<RecordLink row={{ id: `edge:${r.traceId}:${r.at}`, at: r.at, app: r.app, traceId: r.traceId }} />
														<RequestLogsLink requestId={r.requestId} at={r.at} />
													</td>
												</tr>
											);
										})}
									</tbody>
								</table>
							</div>
						) : (
							<Note>{m.SLV_D_RECENT_EMPTY}</Note>
						)}
					</div>
				</div>
			) : null}

			{d.app && e ? (
				<div className="flex flex-col gap-1">
					<SubHeading>{m.SLV_D_APP}</SubHeading>
					{d.app.state === "failed" ? (
						<Note>{m.SLV_D_FAILED}</Note>
					) : (
						<>
							<p className="text-xs text-secondary">{m.SLV_D_APP_SUMMARY(d.app.traced, d.app.of)}</p>
							{d.app.services.length ? (
								<BarList
									empty={m.SLV_D_NONE}
									items={d.app.services.map((x) => ({ key: x.service, label: x.service, value: x.requests, detail: m.SLV_D_APP_DETAIL(x.errors, x.p95Ms, x.routes), tone: x.errors ? "danger" : "neutral" }))}
									onPick={(item) => {
										const href = inWorkspace(`${LOGS_TRACES_PATH}?${new URLSearchParams({ services: item.key }).toString()}`);
										if (href) router.push(href);
									}}
								/>
							) : null}
						</>
					)}
				</div>
			) : null}

			{d.firewall ? (
				<div className="flex flex-col gap-2">
					<SubHeading>{m.SLV_D_FIREWALL}</SubHeading>
					{d.firewall.state === "failed" ? (
						<Note>{m.SLV_D_FAILED}</Note>
					) : d.firewall.flows ? (
						<>
							<p className="text-xs text-secondary">{m.SLV_D_FIREWALL_SUMMARY(d.firewall.flows, d.firewall.denied)}</p>
							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
								<FlowList title={m.SLV_D_FIREWALL_SOURCES} items={d.firewall.sources} />
								<FlowList title={m.SLV_D_FIREWALL_PORTS} items={d.firewall.ports} />
							</div>
						</>
					) : (
						<Note>{m.SLV_D_FIREWALL_EMPTY}</Note>
					)}
				</div>
			) : null}

			{/* SHIELD: network flows — an Edge instance's sampled IDS and DNS records, each row opening its events. */}
			{d.flows ? (
				<LiveFlows
					flows={d.flows}
					instance={ids.find((id) => id.startsWith("edge:"))?.slice(5)}
					span={range ? { from: range.from, to: range.to } : { from: Date.now() - d.windowSeconds * 1000, to: Date.now() }}
				/>
			) : null}

			{d.rasp ? (
				<div className="flex flex-col gap-1">
					<SubHeading>{e ? m.SLV_D_NEXT : m.SLV_D_ATTACKS_APP}</SubHeading>
					{d.rasp.byTrace ? <Note>{m.SLV_D_NEXT_BY_TRACE}</Note> : null}
					{d.rasp.rows.length ? (
						<ul className="flex flex-col gap-1 text-xs text-secondary">
							{d.rasp.rows.map((r) => (
								<li key={`${r.attack}:${r.route}:${r.app}:${r.dest}`}>
									<Link href={`${RASP_ATTACKS_PATH}?${new URLSearchParams(Object.entries({ app: r.app, attack: r.attack }).filter(([, v]) => v)).toString()}`} className="hover:underline">
										{m.SLV_D_RASP_ROW(raspAttackLabel(r.attack), [r.app, r.route, r.dest].filter(Boolean).join(" · "), r.blocked, r.monitored)}
									</Link>
								</li>
							))}
						</ul>
					) : (
						<Note>{d.rasp.byTrace ? m.SLV_D_NEXT_EMPTY_TRACE : m.SLV_D_RASP_EMPTY}</Note>
					)}
					{d.rasp.byClass.length ? (
						<>
							<SubHeading>{m.SLV_D_REACHED}</SubHeading>
							{/* noDrill: a sum of the findings listed just above, by kind of sink; each finding opens its events. */}
							<BarList
								empty={m.SLV_D_NONE}
								items={d.rasp.byClass.map((c) => ({
									key: c.sinkClass,
									label: m.SLV_SINK_LABELS[c.sinkClass] ?? c.sinkClass,
									value: c.blocked + c.monitored,
									detail: m.SLV_D_DENIED_COUNT(c.blocked),
									tone: c.monitored ? "danger" : "info",
								}))}
							/>
						</>
					) : null}
				</div>
			) : null}

			{d.protection ? (
				<div className="flex flex-col gap-1">
					<SubHeading>{m.SLV_D_PROTECTION}</SubHeading>
					<p className="text-sm text-secondary">{d.protection.state === "saved" ? m.SLV_D_PROTECTION_SAVED(d.protection.enabled, d.protection.mode, d.protection.killSwitch) : m.SLV_D_PROTECTION_NONE}</p>
				</div>
			) : null}

			{d.agents ? (
				<div className="flex flex-col gap-2">
					<SubHeading>{m.SLV_D_AGENTS}</SubHeading>
					<p className="text-sm text-secondary">{m.SLV_D_AGENTS_SUMMARY(d.agents.calls, d.agents.denied, d.agents.waiting, d.agents.failed)}</p>
					<BarList
						empty={m.SLV_D_NONE}
						items={d.agents.tools.map((t) => ({ key: `t:${t.value}`, label: t.value, value: t.calls, detail: t.denied ? m.SLV_D_DENIED_COUNT(t.denied) : undefined }))}
						onPick={(item) => setCallFilter((cur) => (cur?.tool === item.key.slice(2) ? null : { tool: item.key.slice(2) }))}
					/>
					{kind === "tool" || kind === "gateway" ? (
						<BarList
							empty={m.SLV_D_NONE}
							items={d.agents.agents.map((t) => ({ key: `a:${t.value}`, label: t.value, value: t.calls, onClick: t.id ? () => router.push(actorInvestigationHref("agent", t.id!)) : undefined }))}
						/>
					) : null}
					{d.agents.reasons.length ? (
						<>
							<SubHeading>{m.SLV_D_DENY_REASONS}</SubHeading>
							<BarList empty={m.SLV_D_NONE} items={d.agents.reasons.map((r) => ({ key: r.value, label: r.value, value: r.count }))} onPick={(item) => setCallFilter((cur) => (cur?.reason === item.key ? null : { reason: item.key }))} />
						</>
					) : null}
					{d.agents.recent?.length ? (
						<>
							<SubHeading>{m.DRILL_RECENT_CALLS}</SubHeading>
							{callFilter ? (
								<div className="flex flex-wrap items-center gap-2 text-xs text-secondary">
									<span>{m.DRILL_NARROWED_TO(callFilter.tool ? m.DRILL_TOOL : m.SLV_D_DENY_REASONS, callFilter.tool ?? callFilter.reason ?? "")}</span>
									<Button size="xs" color="secondary" onPress={() => setCallFilter(null)}>
										{m.DRILL_CLEAR}
									</Button>
								</div>
							) : null}
							<ul className="flex flex-col gap-0.5 text-xs text-secondary">
								{d.agents.recent
									.filter((c) => !callFilter || (callFilter.tool ? c.tool === callFilter.tool : c.reasons.includes(callFilter.reason ?? "")))
									.map((c) => (
										<li key={c.id || `${c.at}:${c.tool}`}>
											<Link href={actorInvestigationHref("agent", c.agentId)} className="hover:underline">
												{m.DRILL_AGENT_CALL(c.at ? formatDateTime(c.at) : "", c.agent, c.tool, c.status)}
											</Link>
										</li>
									))}
							</ul>
						</>
					) : null}
				</div>
			) : null}

			{d.notes.length ? (
				<ul className="flex flex-col gap-0.5 text-[11px] text-quaternary">
					{d.notes.map((n) => (
						<li key={n}>{m.SLV_D_NOTES[n] ?? n}</li>
					))}
				</ul>
			) : null}
		</div>
	);
}
