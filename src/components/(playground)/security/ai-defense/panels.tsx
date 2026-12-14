"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { BarList, Note, QuestionSection, SplitBar, StatTile, SubHeading, SURFACE, type Tone } from "@/components/(playground)/command-center/frame/parts";
import { ago, usd } from "@/components/(playground)/security/command-center/format";
import getMessage from "@/constants/messages";
import { AID_LINKS, type AidAgent, type AidAttention, type AidPart, type AidQueueItem, type AidSnapshot, type ProtectionState } from "@/lib/platform/ai-defense/shared";
import type { AidActions } from "./use-aid-actions";

// SHIELD: AI Defense command center — the pieces of the page. Presentation
// only: the route decides what the person may see and do, and every action
// goes through its own route (use-aid-actions.ts). Every figure says its
// measure and window; every layer says honestly whether it enforces.

type BadgeColor = "gray" | "error" | "warning" | "success" | "brand";
const SEVERITY_COLOR: Record<AidAttention["severity"], BadgeColor> = { critical: "error", high: "error", medium: "warning", low: "gray" };
const STATE_COLOR: Record<ProtectionState, BadgeColor> = { active: "success", monitor: "warning", off: "error", not_installed: "gray" };

/** Why a part shows nothing: the role, a failed read, or a producer that does not exist yet. */
export function PartState({ part }: { part: AidPart<unknown> }) {
	const m = getMessage();
	if (part.state === "denied") return <Note>{m.AID_DENIED_SHORT}</Note>;
	if (part.state === "failed") return <Note tone="danger">{m.AID_FAILED_SHORT}</Note>;
	if (part.state === "unavailable") return <Note>{m.AID_NOT_YET}</Note>;
	return null;
}

// ---------------------------------------------------------------- needs attention

export function AttentionList({ items }: { items: AidAttention[] }) {
	const m = getMessage();
	return (
		<section aria-labelledby="aid-attention-heading" className={`${SURFACE} flex flex-col gap-2 p-3`}>
			<h2 id="aid-attention-heading" className="text-sm font-semibold text-text-primary">
				{m.AID_ATTENTION_TITLE}
			</h2>
			{items.length ? (
				<ol className="flex flex-col divide-y divide-border-secondary">
					{items.map((item) => (
						<li key={item.id} className="flex flex-wrap items-center gap-2 py-2 first:pt-0 last:pb-0">
							<Badge type="pill-color" size="sm" color={SEVERITY_COLOR[item.severity]}>
								{m.AID_ATTENTION_SEVERITY[item.severity]}
							</Badge>
							<span className="text-[11px] uppercase tracking-wide text-quaternary">{m.AID_ATTENTION_KIND[item.kind]}</span>
							<p className="min-w-0 flex-1 text-sm text-secondary">{item.text}</p>
							{item.action ? (
								<Button size="xs" color={item.severity === "critical" || item.severity === "high" ? "primary" : "secondary"} href={item.action.href}>
									{item.action.label}
								</Button>
							) : null}
						</li>
					))}
				</ol>
			) : (
				<Note>{m.AID_ATTENTION_NONE}</Note>
			)}
		</section>
	);
}

// ---------------------------------------------------------------- status

export function StatusRow({ status }: { status: AidSnapshot["status"] }) {
	const m = getMessage();
	const { edge, rasp, gateway, defend } = status;
	// A layer the role does not reach is left out (null), never shown as "not installed".
	const cells = [
		edge && { key: "edge", state: edge.state, detail: edge.instances ? m.AID_STATUS_EDGE(edge.instances, edge.unhealthy) : "" },
		rasp && { key: "rasp", state: rasp.state, detail: rasp.state === "not_installed" ? "" : m.AID_STATUS_RASP(rasp.active, rasp.monitor, rasp.off) },
		gateway && { key: "gateway", state: gateway.state, detail: gateway.state === "not_installed" ? "" : m.AID_STATUS_GATEWAY(gateway.mode) },
		defend && { key: "defend", state: defend.state, detail: m.AID_STATUS_DEFEND },
	].filter((c): c is { key: string; state: ProtectionState; detail: string } => !!c);
	if (!cells.length) return null;
	return (
		<ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4" aria-label={m.AID_STATUS_TITLE}>
			{cells.map((c) => (
				<li key={c.key} className={`${SURFACE} flex min-w-0 flex-col gap-1 px-3 py-2`}>
					<div className="flex items-center justify-between gap-2">
						<span className="truncate text-xs font-medium text-tertiary">{m.AID_STATUS_LAYER[c.key]}</span>
						<Badge type="pill-color" size="sm" color={STATE_COLOR[c.state]}>
							{m.AID_STATUS_STATE[c.state]}
						</Badge>
					</div>
					{c.detail ? <span className="truncate text-xs text-quaternary">{c.detail}</span> : null}
				</li>
			))}
		</ul>
	);
}

// ---------------------------------------------------------------- strip

const jump = (id: string) => () => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

export function Strip({ data, loading }: { data: AidSnapshot | null; loading: boolean }) {
	const m = getMessage();
	const s = data?.strip;
	const hidden = (v: number | null | undefined) => (data && v === null ? m.AID_DENIED_SHORT : null);
	const triage = data?.incidents.state === "ok" ? data.incidents.data.awaitingTriage : 0;
	return (
		<div className="grid grid-cols-2 gap-2 xl:grid-cols-4" role="group" aria-label={m.AID_STRIP_LABEL}>
			<StatTile label={m.AID_TILE_INCIDENTS} loading={loading} unavailable={hidden(s?.activeIncidents)} value={(s?.activeIncidents ?? 0).toLocaleString()} tone={(s?.activeIncidents ?? 0) > 0 ? "danger" : "neutral"} hint={m.AID_TILE_INCIDENTS_HINT(triage)} onClick={jump("aid-incidents")} />
			<StatTile label={m.AID_TILE_CONTAINED} loading={loading} unavailable={hidden(s?.agentsContained)} value={(s?.agentsContained ?? 0).toLocaleString()} tone={(s?.agentsContained ?? 0) > 0 ? "warning" : "neutral"} hint={m.AID_TILE_CONTAINED_HINT} onClick={jump("aid-roster")} />
			<StatTile label={m.AID_TILE_STOPPED} loading={loading} unavailable={hidden(s?.aiAttackersStopped)} value={(s?.aiAttackersStopped ?? 0).toLocaleString()} tone={(s?.aiAttackersStopped ?? 0) > 0 ? "good" : "neutral"} hint={m.AID_TILE_STOPPED_HINT} onClick={jump("aid-attackers")} />
			<StatTile label={m.AID_TILE_SPEND} loading={loading} unavailable={hidden(s?.spendAtRisk)} value={usd.format(s?.spendAtRisk ?? 0)} tone={(s?.spendAtRisk ?? 0) > 0 ? "warning" : "neutral"} hint={m.AID_TILE_SPEND_HINT} onClick={jump("aid-roster")} />
		</div>
	);
}

// ---------------------------------------------------------------- AI attacking you

const CLIENT_TONE: Record<string, Tone> = { human: "good", verified_agent: "info", unverified_automation: "warning", suspected_ai_agent: "danger", unclassified: "neutral" };

export function AttackersSection({ data, onOpenOperator }: { data: AidSnapshot; onOpenOperator: (id: string) => void }) {
	const m = getMessage();
	// SHIELD: security drill-down — each attack, decision and catch opens the events behind it.
	const router = useRouter();
	const part = data.attackers;
	if (part.state === "denied") return null;
	const a = part.state === "ok" ? part.data : null;
	const counts = a?.clientTypes.counts;
	const total = counts ? Object.values(counts).reduce<number>((s, v) => s + (v ?? 0), 0) : 0;
	return (
		<QuestionSection id="aid-attackers" index={1} question={m.AID_ATTACKERS_TITLE} answer={a ? m.AID_ATTACKERS_ANSWER(total) : undefined} className="lg:col-span-2">
			{!a ? (
				<PartState part={part} />
			) : (
				<div className="grid grid-cols-1 gap-4 md:grid-cols-2">
					<div className="flex flex-col gap-1.5">
						<SubHeading>{m.AID_CLIENT_TYPES}</SubHeading>
						<SplitBar
							parts={(["human", "verified_agent", "unverified_automation", "suspected_ai_agent", "unclassified"] as const).map((k) => ({ key: k, label: m.AID_CLIENT_TYPE_LABELS[k], value: counts?.[k] ?? 0, tone: CLIENT_TONE[k] }))}
							empty={m.AID_ATTACKS_NONE}
							onPick={(k) => router.push(clientTypeHref(k))}
						/>
						<Note>{a.clientTypes.source === "defend" ? m.AID_CLIENT_TYPES_DEFEND : m.AID_CLIENT_TYPES_DERIVED}</Note>
					</div>
					<div className="flex flex-col gap-1.5">
						<SubHeading>{m.AID_DECISIONS}</SubHeading>
						<Figures
							rows={[
								[m.AID_DECISION_BLOCKED, a.decisions.blocked, "/security/waf?decision=blocked"],
								[m.AID_DECISION_CHALLENGED, a.decisions.challenged],
								[m.AID_DECISION_MONITORED, a.decisions.monitored, "/security/waf?decision=monitored"],
								[m.AID_DECISION_FAKE_CRAWLER, a.decisions.fakeCrawlers, AID_LINKS.wafCategory("bots")],
								[m.AID_DECISION_INBOUND_DENIED, a.decisions.inboundDenied, AID_LINKS.inbound],
							]}
						/>
					</div>
					<div className="flex flex-col gap-1.5">
						<SubHeading>{m.AID_TRAPS}</SubHeading>
						<Figures
							rows={[
								[m.AID_TRAP_EDGE, a.traps.edgeDecoy, AID_LINKS.wafCategory("decoy")],
								[m.AID_TRAP_RASP, a.traps.raspDecoy, AID_LINKS.raspAttacks],
								// SHIELD: dynamic honeypots — actors caught by Edge's crumbs and decoys, and those seen from more than one address.
								...(a.traps.honeypots
									? ([
											[m.HP_AID_ACTORS, a.traps.honeypots.actors, AID_LINKS.honeypots],
											[m.HP_AID_LINKED, a.traps.honeypots.linkedActors, AID_LINKS.honeypots],
											[m.HP_AID_TRIPWIRES, a.traps.honeypots.tripwires, AID_LINKS.honeypots],
											// SHIELD: honeypot controls — simulated hits, marked as a test (they blocked nothing).
											...(a.traps.honeypots.tests ? [[m.HPC_AID_TESTS, a.traps.honeypots.tests, AID_LINKS.honeypots]] : []),
										] as [string, number, string][])
									: []),
								...(a.traps.defend
									? ([
											// SHIELD: security drill-down — Defend's trap hits are listed, each with its client, in Rules → Protection settings → layers.
											[m.AID_TRAP_TRIPWIRES, a.traps.defend.llmTripwires, AID_LINKS.defendEvents],
											[m.AID_TRAP_MCP, a.traps.defend.fakeMcpTools, AID_LINKS.defendEvents],
											[m.AID_TRAP_TARPIT, a.traps.defend.tarpit, AID_LINKS.defendEvents],
										] as [string, number, string][])
									: []),
							]}
						/>
						{!a.traps.defend ? <Note>{m.AID_TRAPS_DEFEND_PENDING}</Note> : null}
					</div>
					{/* SHIELD: host agent — caught on host. */}
					{a.host !== undefined ? (
						<div className="flex flex-col gap-1.5">
							<SubHeading>{m.HA_AID_TITLE}</SubHeading>
							{a.host === null ? (
								<Note>{m.HA_AID_FAILED}</Note>
							) : (
								<>
									<Figures
										rows={[
											[m.HA_AID_DETECTIONS, a.host.detections, AID_LINKS.hosts],
											[m.HA_AID_CRITICAL, a.host.critical, AID_LINKS.hosts],
											[m.HA_AID_ACTED, a.host.acted, AID_LINKS.hosts],
										]}
									/>
									<Note>{a.host.hosts ? m.HA_AID_HOSTS(a.host.hosts) : m.HA_AID_NO_HOSTS}</Note>
								</>
							)}
						</div>
					) : null}
					<div className="flex flex-col gap-1.5">
						<SubHeading>{m.AID_ATTACKS}</SubHeading>
						<BarList
							items={[
								...a.attacks.waf.map((c) => ({ key: `waf:${c.value}`, label: c.value, value: c.count, detail: m.AID_ATTACKS_WAF, tone: "danger" as Tone, onClick: () => router.push(`/security/waf?${new URLSearchParams({ attack: c.value }).toString()}`) })),
								...a.attacks.rasp.map((c) => ({ key: `rasp:${c.value}`, label: c.value, value: c.count, detail: m.AID_ATTACKS_RASP, tone: "warning" as Tone, onClick: () => router.push(`/security/rasp?${new URLSearchParams({ attack: c.value }).toString()}`) })),
							]
								.sort((x, y) => y.value - x.value)
								.slice(0, 10)}
							empty={m.AID_ATTACKS_NONE}
						/>
						{/* SHIELD: protection triangle — where attacks were caught. */}
						{a.attacks.caught && a.attacks.caught.edgeOnly + a.attacks.caught.appOnly + a.attacks.caught.both > 0 ? (
							<Figures
								rows={[
									[m.TRI_CAUGHT_EDGE, a.attacks.caught.edgeOnly, "/security/waf?decision=blocked"],
									[m.TRI_CAUGHT_APP, a.attacks.caught.appOnly, AID_LINKS.raspAttacks],
									[m.TRI_CAUGHT_BOTH, a.attacks.caught.both],
								]}
							/>
						) : null}
					</div>
					{a.operators ? (
						<div className="flex flex-col gap-1.5 md:col-span-2">
							<SubHeading>{m.AID_OPERATORS}</SubHeading>
							<BarList
								items={a.operators.map((o) => ({ key: o.id, label: o.domain ? `${o.name} (${o.domain})` : o.name, value: o.verified + o.denied, detail: m.AID_OPERATOR_COUNTS(o.verified, o.denied), tone: o.denied ? "warning" : "info", onClick: () => onOpenOperator(o.id) }))}
								empty={m.AID_OPERATORS_NONE}
							/>
						</div>
					) : null}
				</div>
			)}
		</QuestionSection>
	);
}

/**
 * SHIELD: security drill-down — where a client-type segment opens (#30): Edge's
 * events of the kinds it counts, or the inbound agents for the identities it
 * checked (verified, or claimed and failed).
 */
export function clientTypeHref(type: string): string {
	if (type === "verified_agent" || type === "suspected_ai_agent") return AID_LINKS.inbound;
	const kinds: Record<string, string> = { human: "browser", unverified_automation: "bot,scanner,tool", unclassified: "unknown" };
	return `/security/waf?${new URLSearchParams({ kind: kinds[type] ?? "unknown" }).toString()}`;
}

function Figures({ rows }: { rows: ([string, number | null] | [string, number | null, string])[] }) {
	const m = getMessage();
	return (
		<dl className="flex flex-col gap-1">
			{rows.map(([label, value, href]) => (
				<div key={label} className="flex items-center justify-between gap-2 text-xs">
					<dt className="text-tertiary">{href ? <Link href={href} className="hover:underline">{label}</Link> : label}</dt>
					<dd className="font-medium tabular-nums text-text-primary">{value === null ? <span className="font-normal text-quaternary">{m.AID_DENIED_SHORT}</span> : value.toLocaleString()}</dd>
				</div>
			))}
		</dl>
	);
}

// ---------------------------------------------------------------- incidents

export function IncidentsSection({ data, now }: { data: AidSnapshot; now: number }) {
	const m = getMessage();
	const part = data.incidents;
	if (part.state === "denied") return null;
	const d = part.state === "ok" ? part.data : null;
	return (
		<QuestionSection id="aid-incidents" question={m.AID_INCIDENTS_TITLE} answer={d ? m.AID_INCIDENTS_ANSWER(d.open) : undefined} actions={<Button size="xs" color="link-color" href={AID_LINKS.cases}>{m.AID_INCIDENTS_ALL}</Button>}>
			{!d ? (
				<PartState part={part} />
			) : d.latest.length ? (
				<ul className="flex flex-col gap-1.5">
					{d.latest.map((c) => (
						<li key={c.id} className="flex items-center gap-2 text-xs">
							<Badge type="pill-color" size="sm" color={c.severity === "critical" || c.severity === "high" ? "error" : c.severity === "medium" ? "warning" : "gray"}>
								{c.severity}
							</Badge>
							<Link href={AID_LINKS.case(c.id)} className="min-w-0 flex-1 truncate text-secondary hover:underline">
								{c.title}
							</Link>
							<span className="shrink-0 text-quaternary">{ago(c.createdAt, now)}</span>
						</li>
					))}
				</ul>
			) : (
				<Note>{m.AID_INCIDENTS_ANSWER(0)}</Note>
			)}
		</QuestionSection>
	);
}

// ---------------------------------------------------------------- Your AI

/** A change that cannot be undone by itself asks once more. */
function ConfirmButton({ label, confirm, busy, destructive, onConfirm }: { label: string; confirm: string; busy: boolean; destructive?: boolean; onConfirm: () => void }) {
	const [armed, setArmed] = useState(false);
	return (
		<Button
			size="xs"
			color={armed && destructive ? "primary-destructive" : "secondary"}
			isLoading={busy}
			onPress={() => {
				if (!armed) return setArmed(true);
				setArmed(false);
				onConfirm();
			}}
			onBlur={() => setArmed(false)}
		>
			{armed ? confirm : label}
		</Button>
	);
}

export function RosterSection({ data, now, actions, onOpenAgent }: { data: AidSnapshot; now: number; actions: AidActions; onOpenAgent: (id: string) => void }) {
	const m = getMessage();
	const part = data.roster;
	if (part.state === "denied") return null;
	const r = part.state === "ok" ? part.data : null;
	const head = [m.AID_COL_AGENT, m.AID_COL_STATE, m.AID_COL_GATEWAY, m.AID_COL_RISKY, m.AID_COL_PROTECT, m.AID_COL_SPEND, m.AID_COL_ROGUE, ...(data.can.killSwitch ? [m.AID_COL_ACTIONS] : [])];
	return (
		<QuestionSection id="aid-roster" index={2} question={m.AID_ROSTER_TITLE} answer={r ? m.AID_ROSTER_ANSWER(r.agents.length, r.total, r.protectMode ? m.AID_STATUS_GATEWAY(r.protectMode) : null) : undefined}>
			{!r ? (
				<PartState part={part} />
			) : !r.agents.length ? (
				<Note>{m.AID_ROSTER_NONE}</Note>
			) : (
				<div className="overflow-x-auto">
					<table className="w-full min-w-[720px] text-left text-xs">
						<thead>
							<tr className="text-[11px] uppercase tracking-wide text-quaternary">
								{head.map((h) => (
									<th key={h} scope="col" className="px-2 py-1 font-semibold">
										{h}
									</th>
								))}
							</tr>
						</thead>
						<tbody className="divide-y divide-border-secondary">
							{r.agents.map((a) => (
								<RosterRow key={a.id} agent={a} now={now} actions={actions} canKill={data.can.killSwitch} rogueAvailable={r.rogueAvailable} onOpen={() => onOpenAgent(a.id)} />
							))}
						</tbody>
					</table>
					{!r.rogueAvailable ? <Note>{m.AID_ROGUE_PENDING}</Note> : null}
				</div>
			)}
		</QuestionSection>
	);
}

function RosterRow({ agent: a, now, actions, canKill, rogueAvailable, onOpen }: { agent: AidAgent; now: number; actions: AidActions; canKill: boolean; rogueAvailable: boolean; onOpen: () => void }) {
	const m = getMessage();
	const share = a.spend.share;
	return (
		<tr>
			<td className="px-2 py-1.5">
				<button type="button" onClick={onOpen} className="font-medium text-text-primary hover:underline">
					{a.name}
				</button>
				<div className="text-[11px] text-quaternary">{[a.riskTier, a.enrolled ? null : m.AID_NOT_ENROLLED, a.lastUsedAt ? ago(a.lastUsedAt, now) : null].filter(Boolean).join(" · ")}</div>
			</td>
			<td className="px-2 py-1.5">
				<Badge type="pill-color" size="sm" color={a.kill.state === "killed" ? "error" : "success"}>
					{a.kill.state === "killed" ? m.AID_STATE_KILLED : m.AID_STATE_ACTIVE}
				</Badge>
				{a.kill.automatic ? <div className="text-[11px] text-quaternary">{m.AID_STATE_AUTO}</div> : null}
			</td>
			{/* SHIELD: security drill-down — every count opens the agent's timeline, each event down to its record. */}
			<td className="px-2 py-1.5 tabular-nums text-secondary">
				<button type="button" onClick={onOpen} className="hover:underline" aria-label={m.AID_OPEN_TIMELINE(a.name)}>
					{m.AID_GATEWAY_CELL(a.gateway.calls, a.gateway.denied, a.gateway.awaitingApproval)}
				</button>
			</td>
			<td className={`px-2 py-1.5 tabular-nums ${a.gateway.risky ? "text-warning-primary" : "text-secondary"}`}>
				<button type="button" onClick={onOpen} className="hover:underline" aria-label={m.AID_OPEN_TIMELINE(a.name)}>
					{a.gateway.risky}
				</button>
			</td>
			<td className="px-2 py-1.5 tabular-nums text-secondary">
				<button type="button" onClick={onOpen} className="hover:underline" aria-label={m.AID_OPEN_TIMELINE(a.name)}>
					{m.AID_PROTECT_CELL(a.decisions.denied, a.decisions.needsApproval)}
				</button>
			</td>
			<td className={`px-2 py-1.5 tabular-nums ${share !== null && share >= 1 ? "text-error-primary" : share !== null && share >= 0.8 ? "text-warning-primary" : "text-secondary"}`}>
				<button type="button" onClick={onOpen} className="hover:underline" aria-label={m.AID_OPEN_TIMELINE(a.name)}>
					{m.AID_SPEND_CELL(usd.format(a.spend.today), a.spend.dailyBudget !== null ? usd.format(a.spend.dailyBudget) : null)}
				</button>
			</td>
			<td className="px-2 py-1.5 tabular-nums text-secondary">
				{a.rogue ? (
					<button type="button" onClick={onOpen} className="hover:underline" aria-label={m.AID_OPEN_TIMELINE(a.name)}>
						{`${a.rogue.score} (${a.rogue.level})`}
					</button>
				) : (
					<span className="text-quaternary">{rogueAvailable ? "—" : m.AID_NOT_YET}</span>
				)}
			</td>
			{canKill ? (
				<td className="px-2 py-1.5">
					{a.kill.state === "killed" ? (
						<ConfirmButton label={m.AID_REINSTATE} confirm={m.AID_REINSTATE_CONFIRM} busy={actions.busy === `reinstate:${a.id}`} onConfirm={() => void actions.reinstate(a.id, a.name)} />
					) : (
						<ConfirmButton label={m.AID_KILL} confirm={m.AID_KILL_CONFIRM} destructive busy={actions.busy === `kill:${a.id}`} onConfirm={() => void actions.kill(a.id, a.name)} />
					)}
				</td>
			) : null}
		</tr>
	);
}

// ---------------------------------------------------------------- action queue

export function QueueSection({ data, now, actions, onOpenAgent }: { data: AidSnapshot; now: number; actions: AidActions; onOpenAgent: (id: string) => void }) {
	const m = getMessage();
	const part = data.queue;
	if (part.state === "denied") return null;
	const q = part.state === "ok" ? part.data : null;
	const hidden = q ? (Object.keys(q.reach) as (keyof typeof q.reach)[]).filter((k) => !q.reach[k]).map((k) => m.AID_QUEUE_FLOW_NAMES[k]) : [];
	return (
		<QuestionSection id="aid-queue" index={3} question={m.AID_QUEUE_TITLE} answer={q ? m.AID_QUEUE_ANSWER(q.items.length) : undefined}>
			{!q ? (
				<PartState part={part} />
			) : (
				<>
					{q.items.length ? (
						<ul className="flex flex-col divide-y divide-border-secondary">
							{q.items.map((item) => (
								<QueueRow key={queueKey(item)} item={item} now={now} actions={actions} can={data.can} onOpenAgent={onOpenAgent} />
							))}
						</ul>
					) : null}
					{hidden.length ? <Note>{m.AID_QUEUE_HIDDEN(hidden.join(", "))}</Note> : null}
				</>
			)}
		</QuestionSection>
	);
}

const queueKey = (i: AidQueueItem) => (i.kind === "rasp" ? `rasp:${i.app}:${i.attack}` : i.kind === "killed_agent" ? `killed:${i.agentId}` : `${i.kind}:${i.id}`);

function QueueRow({ item, now, actions, can, onOpenAgent }: { item: AidQueueItem; now: number; actions: AidActions; can: AidSnapshot["can"]; onOpenAgent: (id: string) => void }) {
	const m = getMessage();
	let text: ReactNode;
	let when: string | null = null;
	let controls: ReactNode = null;
	switch (item.kind) {
		case "response_rule":
			text = m.AID_QUEUE_RESPONSE_RULE(item.title, item.target);
			when = item.createdAt;
			controls = can.act ? (
				<>
					<Button size="xs" color="primary" isLoading={actions.busy === `rule:approve:${item.id}`} onPress={() => void actions.decideRule(item.id, "approve")}>
						{m.AID_APPROVE}
					</Button>
					<Button size="xs" color="secondary" isLoading={actions.busy === `rule:reject:${item.id}`} onPress={() => void actions.decideRule(item.id, "reject")}>
						{m.AID_REJECT}
					</Button>
				</>
			) : (
				<Button size="xs" color="secondary" href={AID_LINKS.responseRules}>
					{m.AID_OPEN}
				</Button>
			);
			break;
		case "gateway_approval":
			text = (
				<>
					{m.AID_QUEUE_GATEWAY(item.agentName, item.tool)}{" "}
					<button type="button" className="text-brand-secondary hover:underline" onClick={() => onOpenAgent(item.agentId)}>
						{m.AID_DRILL_OPEN}
					</button>
				</>
			);
			when = item.createdAt;
			controls = can.decideApprovals ? (
				<>
					<Button size="xs" color="primary" isLoading={actions.busy === `approval:approve:${item.id}`} onPress={() => void actions.decideApproval(item.id, "approve")}>
						{m.AID_APPROVE}
					</Button>
					<Button size="xs" color="secondary" isLoading={actions.busy === `approval:reject:${item.id}`} onPress={() => void actions.decideApproval(item.id, "reject")}>
						{m.AID_REJECT}
					</Button>
				</>
			) : (
				<Button size="xs" color="secondary" href={AID_LINKS.approvals}>
					{m.AID_OPEN}
				</Button>
			);
			break;
		case "rasp":
			text = m.AID_QUEUE_RASP(item.attack, item.app, item.monitored);
			// SHIELD: security drill-down — the item opens its own attacks (app and attack), not the whole queue.
			controls = (
				<>
					<Button size="xs" color="secondary" href={AID_LINKS.raspGroup(item.app, item.attack)}>
						{m.AID_OPEN_EVENTS}
					</Button>
					{can.decideRasp ? (
						<Button size="xs" color="primary" href={AID_LINKS.raspQueue}>
							{m.AID_DECIDE_RASP}
						</Button>
					) : null}
				</>
			);
			break;
		case "killed_agent":
			text = (
				<>
					{m.AID_QUEUE_KILLED(item.agentName)}
					{item.reason ? <span className="text-quaternary"> · {item.reason}</span> : null}
				</>
			);
			when = item.at;
			controls = can.killSwitch ? (
				<ConfirmButton label={m.AID_REINSTATE} confirm={m.AID_REINSTATE_CONFIRM} busy={actions.busy === `reinstate:${item.agentId}`} onConfirm={() => void actions.reinstate(item.agentId, item.agentName)} />
			) : (
				<Button size="xs" color="secondary" href={AID_LINKS.agent(item.agentId)}>
					{m.AID_OPEN}
				</Button>
			);
			break;
	}
	return (
		<li className="flex flex-wrap items-center gap-2 py-2 first:pt-0 last:pb-0">
			<span className="w-28 shrink-0 text-[11px] uppercase tracking-wide text-quaternary">{m.AID_QUEUE_KIND[item.kind]}</span>
			<span className="min-w-0 flex-1 text-xs text-secondary">{text}</span>
			{when ? <span className="shrink-0 text-[11px] text-quaternary">{ago(when, now)}</span> : null}
			<span className="flex shrink-0 items-center gap-1">{controls}</span>
		</li>
	);
}

// ---------------------------------------------------------------- empty state

/** Nothing reported yet: say exactly what to install, and what is already in. */
export function SetupEmpty({ setup }: { setup: AidSnapshot["setup"] }) {
	const m = getMessage();
	const all: { key: string; done: boolean | null; text: string; href: string | null }[] = [
		{ key: "edge", done: setup.edge, text: m.AID_SETUP_EDGE, href: AID_LINKS.edgeSetup },
		{ key: "rasp", done: setup.rasp, text: m.AID_SETUP_RASP, href: AID_LINKS.raspSetup },
		{ key: "gateway", done: setup.gateway, text: m.AID_SETUP_GATEWAY, href: AID_LINKS.protect },
		{ key: "defend", done: setup.defend, text: m.AID_SETUP_DEFEND, href: null },
	];
	// Only the layers the role reaches.
	const steps = all.filter((s) => s.done !== null);
	return (
		<section className={`${SURFACE} flex flex-col gap-2 p-4`} aria-labelledby="aid-empty-heading">
			<h2 id="aid-empty-heading" className="text-sm font-semibold text-text-primary">
				{m.AID_EMPTY_TITLE}
			</h2>
			<p className="text-xs text-tertiary">{m.AID_EMPTY_BODY}</p>
			<ul className="flex flex-col gap-1.5">
				{steps.map((s) => (
					<li key={s.key} className="flex items-center gap-2 text-xs">
						<Badge type="pill-color" size="sm" color={s.done ? "success" : "gray"}>
							{s.done ? m.AID_SETUP_DONE : m.AID_STATUS_STATE.not_installed}
						</Badge>
						{s.href && !s.done ? (
							<Link href={s.href} className="text-secondary hover:underline">
								{s.text}
							</Link>
						) : (
							<span className="text-secondary">{s.text}</span>
						)}
					</li>
				))}
			</ul>
		</section>
	);
}

/** Nothing the role reaches has reported or is set up. */
export function nothingSeen(data: AidSnapshot): boolean {
	return Object.values(data.setup).every((v) => !v);
}
