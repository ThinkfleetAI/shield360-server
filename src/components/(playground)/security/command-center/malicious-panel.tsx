"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Note, SubHeading } from "@/components/(playground)/command-center/frame/parts";
import { useDemoReadOnly } from "@/components/(playground)/demo/demo-read-only";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import getMessage from "@/constants/messages";
import { TACTICS } from "@/lib/platform/analyst/case-investigation/attack-story/mitre";
import {
	mitreTacticUrl,
	sccDetailUrl,
	type SccAttackDecision,
	type SccAttackDetail,
	type SccAttackGroup,
	type SccDetailTarget,
	type SccDetectionList,
	type SccDetectionRow,
	type SccEvidenceRow,
	type SccFindingDetail,
	type SccRaspAttackGroup,
} from "@/lib/platform/security-command/detail-shared";
import type { SccWindow } from "@/lib/platform/security-command/shared";
import { RASP_ATTACKS_PATH, WAF_EVENTS_PATH } from "@/lib/security/waf-rasp-links";
import { getRequestHeaders } from "@/utils/api";
import { cx } from "@/utils/cx";
import { formatDateTime } from "@/utils/date";
import { ago, compact } from "./format";
import { ClientActions, TtlPicker, type RespondProps } from "./respond";

// SHIELD: Security command center — the drill-downs of question 4, "Is
// anything malicious?", in one side panel (the client panel's pattern):
//
//   a tactic bar or an attack chip   the events behind it in the window, by
//                                    client, with Block / Challenge / Open
//                                    case / Build attack story per client
//   a severity chip                  the open detections of that severity,
//                                    a page at a time, each opening ...
//   a detection                      what happened, MITRE, timeline, evidence
//                                    (rule names, never request values), the
//                                    AI investigation, the related case, and
//                                    the actions
//
// Presentation only: one read per panel (/api/security/command-center/detail),
// which decides what this person may see; every action goes through its own
// route, which checks again. Nothing here leaves the Security workspace.

const DECISION_COLOR: Record<SccAttackDecision, "error" | "warning" | "gray"> = { blocked: "error", challenged: "warning", allowed: "gray" };
const SEVERITY_COLOR: Record<string, "error" | "warning" | "gray"> = { critical: "error", warning: "warning", info: "gray" };
const SEVERITY_DOT: Record<string, string> = { critical: "bg-fg-error-secondary", warning: "bg-fg-warning-secondary", info: "bg-fg-quaternary" };
const LINK = "text-xs font-medium text-brand-secondary hover:underline";
const ROW_BUTTON = "flex w-full flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left hover:bg-bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

type Load<T> = { state: "loading" } | { state: "error"; err: string } | { state: "ok"; data: T };

/** One read; `key` changes ask again. */
function useDetail<T>(url: string | null, key: number): Load<T> {
	const m = getMessage();
	const [load, setLoad] = useState<Load<T>>({ state: "loading" });
	useEffect(() => {
		if (!url) return;
		let live = true;
		setLoad({ state: "loading" });
		fetch(url, { headers: getRequestHeaders(), cache: "no-store" })
			.then(async (r) => {
				const body = (await r.json().catch(() => ({}))) as { data?: T; err?: string };
				if (!live) return;
				setLoad(r.ok && body.data ? { state: "ok", data: body.data } : { state: "error", err: typeof body.err === "string" ? body.err : m.SCC_DETAIL_FAILED });
			})
			.catch(() => live && setLoad({ state: "error", err: m.SCC_DETAIL_FAILED }));
		return () => {
			live = false;
		};
	}, [url, key, m]);
	return load;
}

function Loading() {
	return (
		<div className="flex flex-col gap-2" aria-busy>
			{Array.from({ length: 4 }, (_, i) => (
				<div key={i} className="h-14 animate-pulse rounded-lg bg-bg-tertiary" />
			))}
		</div>
	);
}

function Failed({ err, onRetry }: { err: string; onRetry: () => void }) {
	const m = getMessage();
	return (
		<div role="alert" className="flex items-center gap-2 rounded-lg bg-error-primary px-3 py-2 text-xs text-error-primary">
			<span>{err}</span>
			<Button size="xs" color="secondary" onPress={onRetry}>
				{m.SCC_RETRY}
			</Button>
		</div>
	);
}

/** SHIELD: drill-down — with `href`, the figure opens the events (or the list) it counts. */
function Stat({ label, value, href }: { label: string; value: number; href?: string }) {
	const body = (
		<>
			<dt className="text-[11px] text-tertiary">{label}</dt>
			<dd className="text-lg font-semibold tabular-nums text-text-primary">{value.toLocaleString()}</dd>
		</>
	);
	if (!href) return <div className="rounded-lg bg-bg-secondary p-2">{body}</div>;
	return (
		<Link href={href} className="rounded-lg bg-bg-secondary p-2 hover:ring-1 hover:ring-border-primary">
			{body}
		</Link>
	);
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex flex-col">
			<dt className="text-[11px] text-tertiary">{label}</dt>
			<dd className="break-words text-xs text-secondary">{children}</dd>
		</div>
	);
}

const span = (first: string | null, last: string | null) => getMessage().SCC_PANEL_SEEN_LINE(first ? formatDateTime(first) : "", last ? formatDateTime(last) : "");

// ------------------------------------------------------------------ tactic / attack

function AttackGroupCard({ group, props, canAct, canCases }: { group: SccAttackGroup; props: RespondProps; canAct: boolean; canCases: boolean }) {
	const m = getMessage();
	return (
		<li className="flex flex-col gap-2 rounded-lg p-2 ring-1 ring-border-secondary">
			<div className="flex flex-wrap items-center gap-1.5">
				<span className="font-mono text-xs font-semibold text-text-primary">{group.client}</span>
				<span className="text-[11px] text-quaternary">{m.SCC_CLIENT_KINDS[group.kind] ?? group.kind}</span>
				{group.masked ? <Badge type="color" size="sm" color="gray">{m.SCC_DETAIL_MASKED}</Badge> : null}
				{group.active ? (
					<Badge type="pill-color" size="sm" color={group.active.outcome === "blocked" ? "error" : "warning"}>
						{m.SCC_IN_FORCE(m.SCC_OUTCOME_LABELS[group.active.outcome], group.active.expiresAt ? formatDateTime(group.active.expiresAt) : "")}
					</Badge>
				) : null}
				<span className="ml-auto text-[11px] tabular-nums text-quaternary">{m.SCC_DETAIL_EVENTS(group.events)}</span>
			</div>
			<p className="text-[11px] text-tertiary">
				{m.SCC_DETAIL_DECISIONS(group.blocked, group.challenged, group.allowed)} · {span(group.first, group.last)}
			</p>
			{group.rows.length ? (
				<table className="w-full table-fixed text-left text-[11px]">
					<caption className="sr-only">{m.SCC_DETAIL_ROWS_CAPTION(group.client)}</caption>
					<thead className="text-quaternary">
						<tr>
							<th scope="col" className="w-16 font-medium">{m.SCC_DETAIL_COL_TIME}</th>
							<th scope="col" className="font-medium">{m.SCC_DETAIL_COL_WHERE}</th>
							<th scope="col" className="font-medium">{m.SCC_DETAIL_COL_RULE}</th>
							<th scope="col" className="w-20 font-medium">{m.SCC_DETAIL_COL_DECISION}</th>
							<th scope="col" className="w-10 text-right font-medium">{m.SCC_DETAIL_COL_COUNT}</th>
						</tr>
					</thead>
					<tbody className="text-secondary">
						{group.rows.map((r) => (
							<tr key={`${r.app}|${r.route}|${r.rule}|${r.decision}`} className="border-t border-border-secondary align-top">
								<td className="py-1 tabular-nums text-quaternary">{ago(r.last, props.now)}</td>
								<td className="truncate py-1" title={`${r.app} ${r.route}`}>
									{r.app || m.SCC_UNKNOWN_APP} · {r.route || m.SCC_ANY_ROUTE}
								</td>
								<td className="truncate py-1 font-mono" title={[r.rule, ...r.ruleIds].join(" ")}>
									{r.rule}
									{r.ruleIds.length ? <span className="text-quaternary"> {r.ruleIds.join(", ")}</span> : null}
								</td>
								<td className="py-1">
									<Badge type="color" size="sm" color={DECISION_COLOR[r.decision]}>
										{m.SCC_DETAIL_DECISION_LABELS[r.decision]}
									</Badge>
								</td>
								<td className="py-1 text-right tabular-nums">{compact.format(r.events)}</td>
							</tr>
						))}
					</tbody>
				</table>
			) : null}
			<ClientActions client={group} actions={props.actions} can={{ act: canAct, cases: canCases }} ttl={props.ttl} />
		</li>
	);
}

function RaspGroupCard({ group, now }: { group: SccRaspAttackGroup; now: number }) {
	const m = getMessage();
	return (
		<li className="flex flex-col gap-1 rounded-lg p-2 ring-1 ring-border-secondary">
			<div className="flex flex-wrap items-center gap-1.5">
				<span className="text-xs font-semibold text-text-primary">{m.SCC_DETAIL_RASP_IN(group.app || m.SCC_UNKNOWN_APP)}</span>
				<span className="ml-auto text-[11px] tabular-nums text-quaternary">{m.SCC_DETAIL_EVENTS(group.events)}</span>
			</div>
			<p className="text-[11px] text-tertiary">
				{m.SCC_DETAIL_DECISIONS(group.blocked, 0, group.allowed)} · {span(group.first, group.last)}
			</p>
			<ul className="flex flex-col">
				{group.rows.map((r) => (
					<li key={`${r.attack}|${r.route}|${r.rule}|${r.decision}`} className="flex items-center gap-2 border-t border-border-secondary py-1 text-[11px] text-secondary">
						<span className="w-16 shrink-0 tabular-nums text-quaternary">{ago(r.last, now)}</span>
						<span className="min-w-0 flex-1 truncate">
							{r.attack} · {r.route || m.SCC_ANY_ROUTE} <span className="font-mono text-quaternary">{r.rule}</span>
						</span>
						<Badge type="color" size="sm" color={DECISION_COLOR[r.decision]}>
							{r.decision === "allowed" ? m.SCC_RASP_REACHED : m.SCC_DETAIL_DECISION_LABELS[r.decision]}
						</Badge>
						<span className="w-10 shrink-0 text-right tabular-nums">{compact.format(r.events)}</span>
					</li>
				))}
			</ul>
		</li>
	);
}

/** SHIELD: drill-down — the Edge events of the panel's attack and window (a tactic spans attacks: the whole window). */
export function attackEventsHref(d: Pick<SccAttackDetail, "attack" | "from" | "to">, decision?: string): string {
	const q = new URLSearchParams({ ...(d.attack ? { attack: d.attack } : {}), ...(decision ? { decision } : {}), from: d.from, to: d.to });
	return `${WAF_EVENTS_PATH}?${q.toString()}`;
}

function AttackView({ target, window, props }: { target: Extract<SccDetailTarget, { kind: "tactic" | "attack" }>; window: SccWindow; props: RespondProps }) {
	const m = getMessage();
	const [page, setPage] = useState(0);
	const [key, setKey] = useState(0);
	const load = useDetail<SccAttackDetail>(sccDetailUrl(target, window, { page }), key);
	const tactic = target.kind === "tactic" ? target.tactic : load.state === "ok" ? load.data.tactic : null;
	const d = load.state === "ok" ? load.data : null;
	const totals = d ? [...d.groups, ...d.rasp].reduce((s, g) => ({ events: s.events + g.events, blocked: s.blocked + g.blocked, allowed: s.allowed + g.allowed }), { events: 0, blocked: 0, allowed: 0 }) : null;
	return (
		<div className="flex flex-col gap-4">
			<SheetHeader>
				<SheetTitle className="text-base">{target.kind === "tactic" ? `${TACTICS[target.tactic]} (${target.tactic})` : m.SCC_DETAIL_ATTACK_TITLE(target.attack)}</SheetTitle>
				<SheetDescription>{m.SCC_DETAIL_ATTACK_SUBTITLE(m.SCC_WINDOW_OPTIONS[window])}</SheetDescription>
			</SheetHeader>
			{tactic ? (
				<div className="flex flex-col gap-1">
					<SubHeading>{m.SCC_DETAIL_MITRE}</SubHeading>
					{target.kind === "attack" ? <Note>{m.SCC_DETAIL_FILED_UNDER(`${TACTICS[tactic]} (${tactic})`)}</Note> : null}
					<Note>{m.SCC_TACTIC_DESCRIPTIONS[tactic]}</Note>
					<a href={mitreTacticUrl(tactic)} target="_blank" rel="noopener noreferrer" className={cx(LINK, "inline-flex w-fit items-center gap-1")}>
						{m.SCC_DETAIL_MITRE_LINK(tactic)}
						<ExternalLink className="size-3" aria-hidden />
					</a>
				</div>
			) : null}
			{load.state === "loading" ? <Loading /> : null}
			{load.state === "error" ? <Failed err={load.err} onRetry={() => setKey((k) => k + 1)} /> : null}
			{d && totals ? (
				<>
					<dl className="grid grid-cols-3 gap-2">
						<Stat label={m.SCC_DETAIL_CLIENTS} value={d.groups.length} href="#scc-detail-by-client" />
						<Stat label={m.SCC_PANEL_EVENTS} value={totals.events} href={attackEventsHref(d)} />
						<Stat label={m.SCC_DECISION_LABELS.blocked} value={totals.blocked} href={attackEventsHref(d, "blocked")} />
					</dl>
					<p className="text-[11px] text-quaternary">{m.SCC_DETAIL_WINDOW_LINE(formatDateTime(d.from), formatDateTime(d.to))}</p>
					{d.failed.edge || d.failed.rasp ? <Note tone="danger">{m.SCC_PART_FAILED}</Note> : null}
					{d.can.act ? <TtlPicker ttl={props.ttl} onTtl={props.onTtl} /> : null}
					<div className="flex flex-col gap-2">
						<span id="scc-detail-by-client">
							<SubHeading>{m.SCC_DETAIL_BY_CLIENT}</SubHeading>
						</span>
						{d.groups.length ? (
							<ul className="flex flex-col gap-2">
								{d.groups.map((g) => (
									<AttackGroupCard key={g.client} group={g} props={props} canAct={d.can.act} canCases={d.can.cases} />
								))}
							</ul>
						) : (
							<Note>{m.SCC_DETAIL_NO_EDGE}</Note>
						)}
						{page > 0 || d.hasMore ? (
							<div className="flex items-center gap-2">
								<Button size="xs" color="secondary" isDisabled={page === 0} onPress={() => setPage((p) => Math.max(0, p - 1))}>
									{m.SCC_DETAIL_NEWER}
								</Button>
								<span className="text-[11px] text-quaternary">{m.SCC_DETAIL_PAGE(page + 1)}</span>
								<Button size="xs" color="secondary" isDisabled={!d.hasMore} onPress={() => setPage((p) => p + 1)}>
									{m.SCC_DETAIL_OLDER}
								</Button>
							</div>
						) : null}
					</div>
					{d.rasp.length ? (
						<div className="flex flex-col gap-2">
							<SubHeading>{m.SCC_DETAIL_IN_APPS}</SubHeading>
							<ul className="flex flex-col gap-2">
								{d.rasp.map((g) => (
									<RaspGroupCard key={g.app} group={g} now={props.now} />
								))}
							</ul>
							<Note>{m.SCC_DETAIL_RASP_NOTE}</Note>
							<Link href={RASP_ATTACKS_PATH} className={LINK}>
								{m.SCC_DETAIL_RASP_LINK}
							</Link>
						</div>
					) : null}
				</>
			) : null}
		</div>
	);
}

// ------------------------------------------------------------------ severity

function DetectionRowButton({ row, now, onOpen }: { row: SccDetectionRow; now: number; onOpen: (t: SccDetailTarget) => void }) {
	const m = getMessage();
	const where = [row.app, row.rule].filter(Boolean).join(" · ");
	return (
		<button type="button" className={ROW_BUTTON} onClick={() => onOpen({ kind: "finding", id: row.id, title: row.title })}>
			<span className="flex items-center gap-1.5">
				<span className={cx("size-1.5 shrink-0 rounded-full", SEVERITY_DOT[row.severity])} aria-hidden />
				<span className="min-w-0 flex-1 truncate text-xs text-text-primary">{row.title}</span>
				{row.count ? <span className="shrink-0 text-[11px] tabular-nums text-quaternary">{m.SCC_DETAIL_ATTEMPTS(row.count)}</span> : null}
			</span>
			<span className="flex items-center gap-1.5 pl-3 text-[11px] text-tertiary">
				{where ? <span className="min-w-0 truncate">{where}</span> : null}
				<span className="ml-auto shrink-0 tabular-nums">{m.SCC_DETAIL_FIRST_LAST(ago(row.first ?? row.createdAt, now), ago(row.last ?? row.createdAt, now))}</span>
			</span>
		</button>
	);
}

function SeverityView({ target, now, onOpen }: { target: Extract<SccDetailTarget, { kind: "severity" }>; now: number; onOpen: (t: SccDetailTarget) => void }) {
	const m = getMessage();
	const [key, setKey] = useState(0);
	const first = useDetail<SccDetectionList>(sccDetailUrl(target, "1h"), key);
	const [more, setMore] = useState<{ rows: SccDetectionRow[]; cursor: string | null; loading: boolean; err: string | null }>({ rows: [], cursor: null, loading: false, err: null });
	useEffect(() => setMore({ rows: [], cursor: null, loading: false, err: null }), [target, key]);
	const cursor = more.cursor ?? (first.state === "ok" ? first.data.nextCursor : null);
	const exhausted = more.rows.length > 0 && more.cursor === null;
	const loadMore = async () => {
		if (!cursor) return;
		setMore((s) => ({ ...s, loading: true, err: null }));
		try {
			const r = await fetch(sccDetailUrl(target, "1h", { cursor }), { headers: getRequestHeaders(), cache: "no-store" });
			const body = (await r.json().catch(() => ({}))) as { data?: SccDetectionList; err?: string };
			if (!r.ok || !body.data) throw new Error(body.err ?? m.SCC_DETAIL_FAILED);
			const page = body.data;
			setMore((s) => ({ rows: [...s.rows, ...page.rows], cursor: page.nextCursor, loading: false, err: null }));
		} catch (err) {
			setMore((s) => ({ ...s, loading: false, err: err instanceof Error ? err.message : m.SCC_DETAIL_FAILED }));
		}
	};
	const label = m.SCC_SEVERITY_LABELS[target.severity];
	return (
		<div className="flex flex-col gap-4">
			<SheetHeader>
				<SheetTitle className="text-base">{m.SCC_DETAIL_SEVERITY_TITLE(label)}</SheetTitle>
				<SheetDescription>{first.state === "ok" ? m.SCC_DETAIL_SEVERITY_SUBTITLE(first.data.total) : m.SCC_DETAIL_SEVERITY_SUBTITLE_LOADING}</SheetDescription>
			</SheetHeader>
			{first.state === "loading" ? <Loading /> : null}
			{first.state === "error" ? <Failed err={first.err} onRetry={() => setKey((k) => k + 1)} /> : null}
			{first.state === "ok" ? (
				first.data.rows.length ? (
					<ul className="flex flex-col gap-0.5">
						{[...first.data.rows, ...more.rows].map((row) => (
							<li key={row.id}>
								<DetectionRowButton row={row} now={now} onOpen={onOpen} />
							</li>
						))}
					</ul>
				) : (
					<Note>{m.SCC_DETAIL_SEVERITY_EMPTY(label)}</Note>
				)
			) : null}
			{more.err ? <Note tone="danger">{more.err}</Note> : null}
			{first.state === "ok" && cursor && !exhausted ? (
				<Button size="xs" color="secondary" className="w-fit" isLoading={more.loading} onPress={() => void loadMore()}>
					{m.SCC_DETAIL_LOAD_MORE}
				</Button>
			) : null}
		</div>
	);
}

// ------------------------------------------------------------------ one detection

function EvidenceItem({ row }: { row: SccEvidenceRow }) {
	const m = getMessage();
	const when = row.at ? formatDateTime(row.at, { dateStyle: "short", timeStyle: "medium" }) : "";
	if (row.source === "edge") {
		return (
			<li className="flex flex-col gap-0.5 border-t border-border-secondary py-1.5 text-[11px] first:border-0">
				<span className="flex flex-wrap items-center gap-1.5">
					<Badge type="color" size="sm" color="brand">{m.SCC_DETAIL_SOURCE_EDGE}</Badge>
					<Badge type="color" size="sm" color={DECISION_COLOR[row.decision]}>{m.SCC_DETAIL_DECISION_LABELS[row.decision]}</Badge>
					<span className="tabular-nums text-quaternary">{when}</span>
					{row.client ? <span className="font-mono text-secondary">{row.client}</span> : null}
				</span>
				<span className="text-secondary">
					{[row.method, row.app, row.route].filter(Boolean).join(" ")}
					{row.status ? ` → ${row.status}` : ""}
				</span>
				<span className="font-mono text-tertiary">{[row.rule, ...row.ruleIds, ...row.attacks].filter(Boolean).join(" · ")}</span>
				{row.targets.length ? <span className="text-tertiary">{m.SCC_DETAIL_MATCHED_INPUTS(row.targets.join(", "))}</span> : null}
			</li>
		);
	}
	if (row.source === "rasp") {
		return (
			<li className="flex flex-col gap-0.5 border-t border-border-secondary py-1.5 text-[11px] first:border-0">
				<span className="flex flex-wrap items-center gap-1.5">
					<Badge type="color" size="sm" color="brand">{m.SCC_DETAIL_SOURCE_RASP}</Badge>
					<Badge type="color" size="sm" color={DECISION_COLOR[row.decision]}>{row.decision === "allowed" ? m.SCC_RASP_REACHED : m.SCC_DETAIL_DECISION_LABELS[row.decision]}</Badge>
					<span className="tabular-nums text-quaternary">{when}</span>
					{row.events > 1 ? <span className="text-quaternary">{m.SCC_DETAIL_ATTEMPTS(row.events)}</span> : null}
				</span>
				<span className="text-secondary">{[row.method, row.app, row.route].filter(Boolean).join(" ")}</span>
				<span className="font-mono text-tertiary">{[row.attack, row.rule, row.sink].filter(Boolean).join(" · ")}</span>
			</li>
		);
	}
	return (
		<li className="flex flex-col gap-0.5 border-t border-border-secondary py-1.5 text-[11px] first:border-0">
			<span className="flex flex-wrap items-center gap-1.5">
				<Badge type="color" size="sm" color="brand">{m.SCC_DETAIL_SOURCE_GUARD}</Badge>
				{row.action ? <Badge type="color" size="sm" color="warning">{m.SCC_GUARD_OUTCOMES[row.action] ?? row.action}</Badge> : null}
				<span className="tabular-nums text-quaternary">{when}</span>
			</span>
			{row.kinds.length ? <span className="font-mono text-tertiary">{m.SCC_DETAIL_PATTERNS(row.kinds.join(", "))}</span> : null}
			{row.via || row.tool || row.client ? <span className="text-secondary">{[row.via, row.tool, row.client].filter(Boolean).join(" · ")}</span> : null}
		</li>
	);
}

function Timeline({ points }: { points: SccFindingDetail["timeline"] }) {
	const m = getMessage();
	const max = Math.max(1, ...points.map((p) => p.blocked + p.allowed));
	return (
		<div className="flex h-12 items-end gap-px" role="img" aria-label={m.SCC_DETAIL_TIMELINE_LABEL(points.reduce((s, p) => s + p.blocked + p.allowed, 0))}>
			{points.map((p) => (
				<div key={p.at} className="flex min-w-0 flex-1 flex-col justify-end" title={`${formatDateTime(p.at)}: ${p.blocked + p.allowed}`}>
					<div className="w-full bg-fg-warning-secondary" style={{ height: `${(p.allowed / max) * 100}%` }} />
					<div className="w-full bg-fg-error-secondary" style={{ height: `${(p.blocked / max) * 100}%` }} />
				</div>
			))}
		</div>
	);
}

function FindingView({ target, props, onChanged }: { target: Extract<SccDetailTarget, { kind: "finding" }>; props: RespondProps; onChanged: () => void }) {
	const m = getMessage();
	const demo = useDemoReadOnly();
	const [key, setKey] = useState(0);
	const load = useDetail<SccFindingDetail>(sccDetailUrl(target, "1h"), key);
	const reload = () => setKey((k) => k + 1);
	const busy = props.actions.busy;
	const off = demo || !!busy;
	const d = load.state === "ok" ? load.data : null;
	const after = (ok: boolean) => {
		if (!ok) return;
		reload();
		onChanged();
	};
	return (
		<div className="flex flex-col gap-4">
			<SheetHeader>
				<SheetTitle className="text-base">{d?.finding.title ?? target.title}</SheetTitle>
				<SheetDescription>{d ? m.SCC_DETAIL_FINDING_SUBTITLE(m.SCC_SEVERITY_LABELS[d.finding.severity], m.SCC_DETAIL_STATUS[d.finding.status] ?? d.finding.status, formatDateTime(d.finding.createdAt)) : m.SCC_DETAIL_SEVERITY_SUBTITLE_LOADING}</SheetDescription>
			</SheetHeader>
			{load.state === "loading" ? <Loading /> : null}
			{load.state === "error" ? <Failed err={load.err} onRetry={reload} /> : null}
			{d ? (
				<>
					<div className="flex flex-wrap items-center gap-1">
						<Badge type="pill-color" size="sm" color={SEVERITY_COLOR[d.finding.severity] ?? "gray"}>
							{m.SCC_SEVERITY_LABELS[d.finding.severity]}
						</Badge>
						<Badge type="pill-color" size="sm" color="gray">
							{m.SCC_DETAIL_STATUS[d.finding.status] ?? d.finding.status}
						</Badge>
						{d.finding.feedback === "noise" ? (
							<Badge type="pill-color" size="sm" color="gray">
								{m.SCC_DETAIL_FALSE_POSITIVE_BADGE}
							</Badge>
						) : null}
					</div>

					<div className="flex flex-col gap-1">
						<SubHeading>{d.finding.investigated ? m.SCC_DETAIL_AI_SUMMARY : m.SCC_DETAIL_WHAT_HAPPENED}</SubHeading>
						<p className="whitespace-pre-line text-xs text-secondary">{d.finding.summary || m.SCC_DETAIL_NO_SUMMARY}</p>
						{d.finding.investigated ? <Note>{m.SCC_DETAIL_AI_NOTE(m.SCC_DETAIL_CONFIDENCE[d.finding.confidence] ?? d.finding.confidence)}</Note> : null}
						{d.can.investigate && d.alert ? (
							<Button size="xs" color="secondary" className="w-fit" isDisabled={off} isLoading={busy === `investigate:${d.alert.id}`} onPress={() => void props.actions.investigate(d.alert!.id).then(after)}>
								{m.SCC_DETAIL_INVESTIGATE}
							</Button>
						) : null}
					</div>

					<dl className="grid grid-cols-2 gap-2">
						<Fact label={m.SCC_DETAIL_MITRE}>
							{d.tactic ? (
								<a href={mitreTacticUrl(d.tactic.id)} target="_blank" rel="noopener noreferrer" className={cx(LINK, "inline-flex items-center gap-1")}>
									{`${d.tactic.name} (${d.tactic.id})`}
									<ExternalLink className="size-3" aria-hidden />
								</a>
							) : (
								m.SCC_PANEL_NO_TACTIC
							)}
						</Fact>
						<Fact label={m.SCC_DETAIL_AFFECTED}>{d.alert ? [d.alert.app || m.SCC_UNKNOWN_APP, d.alert.route].filter(Boolean).join(" · ") : m.SCC_PANEL_NONE}</Fact>
						<Fact label={m.SCC_DETAIL_COL_RULE}>{d.alert ? <span className="font-mono">{[d.alert.attack, d.alert.rule].filter(Boolean).join(" · ") || m.SCC_PANEL_NONE}</span> : m.SCC_PANEL_NONE}</Fact>
						<Fact label={m.SCC_DETAIL_COL_DECISION}>{d.alert?.decision ? (m.SCC_GUARD_OUTCOMES[d.alert.decision] ?? m.SCC_OUTCOME_LABELS[d.alert.decision] ?? d.alert.decision) : m.SCC_PANEL_NONE}</Fact>
					</dl>

					<div className="flex flex-col gap-1">
						<SubHeading>{m.SCC_DETAIL_TIMELINE}</SubHeading>
						{d.alert ? <Note>{m.SCC_DETAIL_TIMELINE_LINE(formatDateTime(d.alert.firstSeen), formatDateTime(d.alert.lastSeen), d.alert.attempts)}</Note> : <Note>{span(d.finding.createdAt, null)}</Note>}
						{d.timeline.length ? <Timeline points={d.timeline} /> : null}
					</div>

					<div className="flex flex-col gap-1">
						<SubHeading>{m.SCC_DETAIL_SOURCE}</SubHeading>
						{d.sources.length ? (
							<ul className="flex flex-col gap-2">
								{d.sources.map((s) => (
									<li key={s.client} className="flex flex-col gap-1 rounded-lg p-2 ring-1 ring-border-secondary">
										<span className="flex flex-wrap items-center gap-1.5 text-xs">
											<span className="font-mono font-semibold text-text-primary">{s.client}</span>
											<span className="text-[11px] text-quaternary">{m.SCC_CLIENT_KINDS[s.kind] ?? s.kind}</span>
											{s.masked ? <Badge type="color" size="sm" color="gray">{m.SCC_DETAIL_MASKED}</Badge> : null}
											<span className="ml-auto text-[11px] tabular-nums text-quaternary">{m.SCC_DETAIL_EVENTS(s.events)}</span>
										</span>
										<ClientActions client={s} actions={props.actions} can={{ act: d.can.act, cases: false }} ttl={props.ttl} />
									</li>
								))}
							</ul>
						) : null}
						{d.subjects.length ? <Note>{m.SCC_DETAIL_SUBJECTS(d.subjects.map((s) => s.alias).join(", "))}</Note> : null}
						{!d.sources.length && !d.subjects.length ? <Note>{m.SCC_DETAIL_NO_SOURCE}</Note> : null}
					</div>

					<div className="flex flex-col gap-1">
						<SubHeading>{m.SCC_DETAIL_EVIDENCE}</SubHeading>
						{d.evidence.length ? (
							<ul className="flex flex-col">
								{d.evidence.map((e, i) => (
									<EvidenceItem key={`${e.source}:${e.at}:${i}`} row={e} />
								))}
							</ul>
						) : (
							<Note>{m.SCC_DETAIL_NO_EVIDENCE}</Note>
						)}
						{d.failed ? <Note tone="danger">{m.SCC_PART_FAILED}</Note> : null}
						<Note>{m.SCC_DETAIL_EVIDENCE_NOTE}</Note>
					</div>

					<div className="flex flex-col gap-1">
						<SubHeading>{m.SCC_DETAIL_CASE}</SubHeading>
						{d.relatedCase ? (
							<Link href={`/cases?case=${encodeURIComponent(d.relatedCase.id)}`} className={LINK}>
								{m.SCC_DETAIL_CASE_LINK(d.relatedCase.title, m.SCC_CASE_SEVERITY[d.relatedCase.severity] ?? d.relatedCase.severity)}
							</Link>
						) : (
							<Note>{m.SCC_DETAIL_NO_CASE}</Note>
						)}
					</div>

					{d.can.act && d.sources.length ? <TtlPicker ttl={props.ttl} onTtl={props.onTtl} /> : null}
					<div className="flex flex-wrap items-center gap-1" role="group" aria-label={m.SCC_DETAIL_ACTIONS}>
						{d.can.cases ? (
							<>
								<Button size="xs" color="secondary" isDisabled={off} isLoading={busy === `story:${d.finding.id}`} onPress={() => void props.actions.findingCase(d.finding.id, true, d.relatedCase?.id ?? null)}>
									{m.SCC_BUILD_STORY}
								</Button>
								{d.relatedCase ? null : (
									<Button size="xs" color="tertiary" isDisabled={off} isLoading={busy === `case:${d.finding.id}`} onPress={() => void props.actions.findingCase(d.finding.id, false, null)}>
										{m.SCC_OPEN_CASE}
									</Button>
								)}
							</>
						) : null}
						{d.can.triage && d.finding.status === "new" ? (
							<Button size="xs" color="tertiary" isDisabled={off} isLoading={busy === `acknowledge:${d.finding.id}`} onPress={() => void props.actions.triage(d.finding.id, "acknowledge").then(after)}>
								{m.SCC_DETAIL_ACKNOWLEDGE}
							</Button>
						) : null}
						{d.can.triage && d.finding.status !== "dismissed" ? (
							<Button size="xs" color="tertiary" isDisabled={off} isLoading={busy === `false_positive:${d.finding.id}`} onPress={() => void props.actions.triage(d.finding.id, "false_positive").then(after)}>
								{m.SCC_DETAIL_FALSE_POSITIVE}
							</Button>
						) : null}
					</div>
				</>
			) : null}
		</div>
	);
}

// ------------------------------------------------------------------ the panel

/**
 * The side panel. `stack`: what is open, the last on top (a severity list,
 * then a detection opened from it); Back returns to the one below. Closing
 * (Esc, the close button, outside) puts focus back on what opened it.
 */
export default function MaliciousPanel({
	stack,
	window,
	props,
	onOpen,
	onBack,
	onClose,
	onChanged,
	returnFocus,
}: {
	stack: SccDetailTarget[];
	window: SccWindow;
	props: RespondProps;
	onOpen: (target: SccDetailTarget) => void;
	onBack: () => void;
	onClose: () => void;
	onChanged: () => void;
	returnFocus: () => void;
}) {
	const m = getMessage();
	const top = stack[stack.length - 1] ?? null;
	const scroller = useRef<HTMLDivElement>(null);
	useEffect(() => {
		scroller.current?.scrollTo?.({ top: 0 });
	}, [top]);
	const onCloseAutoFocus = useCallback(
		(event: Event) => {
			event.preventDefault();
			returnFocus();
		},
		[returnFocus]
	);
	return (
		<Sheet open={!!top} onOpenChange={(open) => (!open ? onClose() : undefined)}>
			<SheetContent ref={scroller} className="w-full overflow-y-auto sm:max-w-xl" onCloseAutoFocus={onCloseAutoFocus}>
				{top ? (
					<div className="flex flex-col gap-3">
						{stack.length > 1 ? (
							<Button size="xs" color="link-gray" className="w-fit" iconLeading={ArrowLeft} onPress={onBack}>
								{m.SCC_DETAIL_BACK}
							</Button>
						) : null}
						{top.kind === "tactic" || top.kind === "attack" ? <AttackView key={JSON.stringify(top)} target={top} window={window} props={props} /> : null}
						{top.kind === "severity" ? <SeverityView key={top.severity} target={top} now={props.now} onOpen={onOpen} /> : null}
						{top.kind === "finding" ? <FindingView key={top.id} target={top} props={props} onChanged={onChanged} /> : null}
					</div>
				) : null}
			</SheetContent>
		</Sheet>
	);
}
