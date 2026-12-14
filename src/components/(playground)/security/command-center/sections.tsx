"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Badge } from "@/components/base/badges/badges";
import { BarList, Note, QuestionSection, SplitBar, SubHeading } from "@/components/(playground)/command-center/frame/parts";
import getMessage from "@/constants/messages";
import { RESPONSE_RULES_PATH } from "@/lib/platform/response-rules/links";
import type { AttackCost } from "@/lib/platform/security-command/cost";
import type { SccDetailSeverity, SccDetailTarget } from "@/lib/platform/security-command/detail-shared";
import { SCC_API, type SccClient, type SccPart, type SccSnapshot, type SccWindow } from "@/lib/platform/security-command/shared";
import { RASP_ATTACKS_PATH, WAF_EVENTS_PATH } from "@/lib/security/waf-rasp-links";
import { appSecurityHref } from "@/lib/application-security/shared";
import { getRequestHeaders } from "@/utils/api";
import { ago, compact, usd } from "./format";
// SHIELD: cost behind everything — the attack cost as every cost figure shows: amount, Estimated, and what it is made of.
import CostChip from "@/components/(playground)/cost/cost-chip";
import { costOf } from "@/lib/platform/cost/entity-cost-shared";
// SHIELD: one Live view — live traffic is Live's Outbound direction.
import { OUTBOUND_LIVE_HREF } from "@/lib/security/live/directions";
import { BlocksInForce, DecisionQueue, LiveFeed, TtlPicker, type RespondProps } from "./respond";

// SHIELD: Security command center — the six questions, one section each, in
// the order an analyst asks them. Every drill-down stays inside Security: a
// side panel here, or a Security page.

const LINK = "text-xs font-medium text-brand-secondary hover:underline";
const CHIP = "rounded-full hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";
const SEVERITY_COLOR: Record<string, "error" | "warning" | "gray" | "brand"> = { critical: "error", high: "error", warning: "warning", medium: "warning", low: "gray", info: "gray" };

function PartState({ part }: { part: SccPart<unknown> }) {
	const m = getMessage();
	if (part.state === "denied") return <Note>{m.SCC_DENIED}</Note>;
	if (part.state === "failed") return <Note tone="danger">{m.SCC_PART_FAILED}</Note>;
	return null;
}

const n = (v: number) => v.toLocaleString();

/** SHIELD: drill-down — a Security page narrowed by query values (empty ones dropped). */
export const narrowed = (path: string, q: Record<string, string>) => {
	const query = new URLSearchParams(Object.entries(q).filter(([, v]) => v)).toString();
	return query ? `${path}?${query}` : path;
};

/** 1. Who is accessing? */
export function WhoSection({ data, now, onOpenClient }: { data: SccSnapshot; now: number; onOpenClient: (c: SccClient) => void }) {
	const m = getMessage();
	const who = data.who;
	const clients = who.state === "ok" ? who.data.clients : [];
	const top = [...clients].sort((a, b) => b.events - a.events).slice(0, 6);
	return (
		<QuestionSection
			index={1}
			id="scc-who"
			question={m.SCC_Q_WHO}
			answer={who.state === "ok" ? m.SCC_A_WHO(who.data.distinct, data.strip.activeNow, data.strip.activeNowCapped, clients.some((c) => c.masked)) : undefined}
			actions={
				<Link href={OUTBOUND_LIVE_HREF} className={LINK}>
					{m.SCC_LINK_TRAFFIC}
				</Link>
			}
		>
			<PartState part={who} />
			{who.state === "ok" ? (
				<>
					{who.data.kinds.length ? (
						<ul className="flex flex-wrap gap-1" aria-label={m.SCC_KINDS_LABEL}>
							{who.data.kinds.map((k) => (
								<li key={k.value}>
									<Badge type="modern" size="sm">
										{m.SCC_CLIENT_KINDS[k.value] ?? k.value} · {compact.format(k.count)}
									</Badge>
								</li>
							))}
						</ul>
					) : null}
					<BarList
						empty={m.SCC_WHO_EMPTY}
						items={top.map((c) => ({
							key: c.client,
							label: (
								<span className="flex items-center gap-1.5">
									<span className="font-mono">{c.client}</span>
									<span className="text-quaternary">{m.SCC_CLIENT_KINDS[c.kind] ?? c.kind}</span>
									{c.active ? <span className="text-error-primary">{m.SCC_OUTCOME_LABELS[c.active.outcome]}</span> : null}
								</span>
							),
							value: c.events,
							detail: ago(c.last, now),
							tone: c.blocked > 0 ? "danger" : c.monitored > 0 ? "warning" : "neutral",
							onClick: () => onOpenClient(c),
						}))}
					/>
					<Note>{m.SCC_WHO_IDENTITY_NOTE}</Note>
				</>
			) : null}
		</QuestionSection>
	);
}

/** 2. What are they trying to access? */
export function WhatSection({ data }: { data: SccSnapshot }) {
	const m = getMessage();
	const router = useRouter();
	const what = data.what;
	const guard = data.data;
	return (
		<QuestionSection index={2} id="scc-what" question={m.SCC_Q_WHAT} answer={what.state === "ok" ? m.SCC_A_WHAT(what.data.apps.length, what.data.routes.length) : undefined}>
			<PartState part={what} />
			{what.state === "ok" ? (
				<>
					<SubHeading>{m.SCC_ROUTES}</SubHeading>
					<BarList
						empty={m.SCC_ROUTES_EMPTY}
						items={what.data.routes.slice(0, 6).map((r) => ({
							key: `${r.source}:${r.app}:${r.route}`,
							label: `${r.app ? `${r.app} · ` : ""}${r.route || m.SCC_ANY_ROUTE}`,
							value: r.events,
							detail: r.source === "rasp" ? m.SCC_SOURCE_RASP : m.SCC_SOURCE_EDGE,
							tone: r.blocked >= r.events ? "good" : "warning",
							onClick: () => router.push(r.source === "rasp" ? narrowed(RASP_ATTACKS_PATH, { app: r.app }) : narrowed(WAF_EVENTS_PATH, { route: r.route, app: r.app })),
						}))}
					/>
				</>
			) : null}
			{guard.state === "ok" && guard.data.apps.length ? (
				<>
					<SubHeading>{m.SCC_DATA}</SubHeading>
					<BarList
						empty={m.SCC_DATA_EMPTY}
						items={guard.data.apps
							.filter((r) => r.outcome !== "allowed")
							.slice(0, 4)
							.map((r) => ({ key: `${r.app}:${r.outcome}`, label: `${r.app || m.SCC_UNKNOWN_APP} · ${m.SCC_GUARD_OUTCOMES[r.outcome] ?? r.outcome}`, value: r.events, tone: r.outcome === "blocked" ? "good" : "warning", onClick: () => router.push(narrowed("/compliance/data-protection", { app: r.app, outcome: r.outcome })) }))}
					/>
				</>
			) : null}
		</QuestionSection>
	);
}

/** 3. Were they blocked? */
export function BlockedSection({ data }: { data: SccSnapshot }) {
	const m = getMessage();
	const router = useRouter();
	const b = data.blocked;
	return (
		<QuestionSection
			index={3}
			id="scc-blocked"
			question={m.SCC_Q_BLOCKED}
			answer={b.state === "ok" ? m.SCC_A_BLOCKED(b.data.edge.blocked + b.data.rasp.blocked, b.data.edge.monitored + b.data.rasp.monitored) : undefined}
			actions={
				<Link href={RESPONSE_RULES_PATH} className={LINK}>
					{m.SCC_LINK_RULES}
				</Link>
			}
		>
			<PartState part={b} />
			{b.state === "ok" ? (
				<div className="flex flex-col gap-3">
					<div className="flex flex-col gap-1">
						<Link href={WAF_EVENTS_PATH} className="w-fit">
							<SubHeading>{m.SCC_LAYER_EDGE}</SubHeading>
						</Link>
						<SplitBar
							empty={m.SCC_LAYER_EMPTY}
							parts={[
								{ key: "blocked", label: m.SCC_DECISION_LABELS.blocked, value: b.data.edge.blocked, tone: "good" },
								{ key: "monitored", label: m.SCC_DECISION_LABELS.monitored, value: b.data.edge.monitored, tone: "warning" },
								{ key: "failed", label: m.SCC_DECISION_LABELS.failed, value: b.data.edge.failed, tone: "danger" },
							]}
							onPick={(decision) => router.push(narrowed(WAF_EVENTS_PATH, { decision }))}
						/>
					</div>
					<div className="flex flex-col gap-1">
						<Link href={RASP_ATTACKS_PATH} className="w-fit">
							<SubHeading>{m.SCC_LAYER_RASP}</SubHeading>
						</Link>
						<SplitBar
							empty={m.SCC_LAYER_EMPTY}
							parts={[
								{ key: "blocked", label: m.SCC_DECISION_LABELS.blocked, value: b.data.rasp.blocked, tone: "good" },
								{ key: "monitored", label: m.SCC_RASP_REACHED, value: b.data.rasp.monitored, tone: "danger" },
							]}
							onPick={(decision) => router.push(narrowed(RASP_ATTACKS_PATH, { decision }))}
						/>
					</div>
					<div className="flex flex-col gap-1">
						<SubHeading>{m.SCC_LAYER_RULES}</SubHeading>
						<p className="text-xs text-tertiary">
							{data.strip.blocksInForce === null ? m.SCC_DENIED : m.SCC_RULES_LINE(data.strip.blocksInForce, data.strip.denyListed ?? 0)}
							{data.ai_auto_block ? ` · ${data.ai_auto_block.on ? m.SCC_AI_AUTO_ON(Math.round(data.ai_auto_block.threshold * 100)) : m.SCC_AI_AUTO_OFF}` : ""}
						</p>
					</div>
					{b.data.guard ? (
						<div className="flex flex-col gap-1">
							<Link href="/compliance/data-protection" className="w-fit">
								<SubHeading>{m.SCC_LAYER_GUARD}</SubHeading>
							</Link>
							<SplitBar
								empty={m.SCC_LAYER_EMPTY}
								parts={[
									{ key: "blocked", label: m.SCC_GUARD_OUTCOMES.blocked, value: b.data.guard.blocked, tone: "good" },
									{ key: "redacted", label: m.SCC_GUARD_OUTCOMES.redacted, value: b.data.guard.redacted, tone: "info" },
									{ key: "warned", label: m.SCC_GUARD_OUTCOMES.warned, value: b.data.guard.warned, tone: "warning" },
									{ key: "allowed", label: m.SCC_GUARD_OUTCOMES.allowed, value: b.data.guard.allowed, tone: "neutral" },
								]}
								onPick={(outcome) => router.push(narrowed("/compliance/data-protection", { outcome }))}
							/>
						</div>
					) : null}
				</div>
			) : null}
		</QuestionSection>
	);
}

/** 4. Is anything malicious? Every element opens its drill-down (malicious-panel.tsx). */
export function MaliciousSection({ data, onOpen }: { data: SccSnapshot; onOpen: (target: SccDetailTarget) => void }) {
	const m = getMessage();
	const mal = data.malicious;
	const det = data.detections;
	const queue = data.queue.state === "ok" ? data.queue.data : [];
	const aiBelow = queue.filter((q) => q.kind === "ai_below");
	const severities: { key: SccDetailSeverity; color: "error" | "warning" | "gray"; count: number }[] =
		det.state === "ok"
			? [
					{ key: "critical", color: "error", count: det.data.critical },
					{ key: "warning", color: "warning", count: det.data.warning },
					{ key: "info", color: "gray", count: det.data.info },
				]
			: [];
	return (
		<QuestionSection
			index={4}
			id="scc-malicious"
			question={m.SCC_Q_MALICIOUS}
			answer={mal.state === "ok" ? (mal.data.tactics.length ? m.SCC_A_MALICIOUS(mal.data.tactics[0].name, mal.data.tactics.length) : m.SCC_A_MALICIOUS_NONE) : undefined}
			actions={
				<Link href="/detections" className={LINK}>
					{m.SCC_LINK_DETECTIONS}
				</Link>
			}
		>
			<PartState part={mal} />
			{mal.state === "ok" ? (
				<>
					<SubHeading>{m.SCC_TACTICS}</SubHeading>
					<BarList
						empty={m.SCC_TACTICS_EMPTY}
						items={mal.data.tactics.slice(0, 6).map((t) => ({ key: t.id, label: `${t.name} (${t.id})`, value: t.count, tone: "danger", onClick: () => onOpen({ kind: "tactic", tactic: t.id }) }))}
					/>
					{mal.data.attacks.length ? (
						<ul className="flex flex-wrap gap-1" aria-label={m.SCC_ATTACKS_LABEL}>
							{mal.data.attacks.map((a) => (
								<li key={a.value}>
									<button type="button" className={CHIP} onClick={() => onOpen({ kind: "attack", attack: a.value })} aria-label={m.SCC_DETAIL_OPEN_ATTACK(a.value, a.count)}>
										<Badge type="color" size="sm" color="gray">
											{a.value} · {compact.format(a.count)}
										</Badge>
									</button>
								</li>
							))}
						</ul>
					) : null}
					<Note>{m.SCC_TACTICS_NOTE}</Note>
				</>
			) : null}
			<SubHeading>{m.SCC_DETECTIONS}</SubHeading>
			{det.state === "ok" ? (
				<>
					<div className="flex flex-wrap gap-1">
						{severities.map((s) => (
							<button key={s.key} type="button" className={CHIP} onClick={() => onOpen({ kind: "severity", severity: s.key })} aria-label={m.SCC_DETAIL_OPEN_SEVERITY(m.SCC_SEVERITY_LABELS[s.key], s.count)}>
								<Badge type="pill-color" size="sm" color={s.color}>
									{m.SCC_SEVERITY_COUNT(m.SCC_SEVERITY_LABELS[s.key], s.count)}
								</Badge>
							</button>
						))}
					</div>
					{det.data.latest.length ? (
						<ul className="flex flex-col gap-0.5">
							{det.data.latest.slice(0, 4).map((f) => (
								<li key={f.id}>
									<button type="button" onClick={() => onOpen({ kind: "finding", id: f.id, title: f.title })} className="flex w-full items-center gap-1.5 rounded text-left text-xs text-secondary hover:bg-bg-secondary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
										<span className={`size-1.5 shrink-0 rounded-full ${f.severity === "critical" ? "bg-fg-error-secondary" : f.severity === "warning" ? "bg-fg-warning-secondary" : "bg-fg-quaternary"}`} aria-hidden />
										<span className="truncate">{f.title}</span>
									</button>
								</li>
							))}
						</ul>
					) : null}
				</>
			) : (
				<PartState part={det} />
			)}
			<SubHeading>{m.SCC_AI_VERDICTS}</SubHeading>
			<Note>{data.ai_auto_block ? m.SCC_AI_VERDICTS_LINE(data.ai_auto_block.on, aiBelow.length) : m.SCC_DENIED}</Note>
		</QuestionSection>
	);
}

/** 5. Respond: the feed, the queue, blocks in force. */
export function RespondSection({ data, paused, onPause, props }: { data: SccSnapshot; paused: boolean; onPause: () => void; props: RespondProps }) {
	const m = getMessage();
	return (
		<QuestionSection
			index={5}
			id="scc-respond"
			question={m.SCC_Q_RESPOND}
			answer={m.SCC_A_RESPOND}
			className="lg:col-span-2"
			actions={props.can.act ? <TtlPicker ttl={props.ttl} onTtl={props.onTtl} /> : null}
		>
			<div className="grid grid-cols-1 gap-4 md:grid-cols-5">
				<div className="md:col-span-3">
					<LiveFeed feed={data.feed} paused={paused} onPause={onPause} props={props} />
				</div>
				<div className="flex flex-col gap-4 md:col-span-2">
					<DecisionQueue queue={data.queue} props={props} />
					<BlocksInForce blocks={data.blocks} props={props} />
				</div>
			</div>
		</QuestionSection>
	);
}

/** 6. Who is using AI, and are they following policy? */
export function AiSection({ data }: { data: SccSnapshot }) {
	const m = getMessage();
	const router = useRouter();
	const ai = data.ai;
	const guard = data.blocked.state === "ok" ? data.blocked.data.guard : null;
	const shadow = data.detections.state === "ok" ? data.detections.data.shadowAi : null;
	return (
		<QuestionSection
			index={6}
			id="scc-ai"
			question={m.SCC_Q_AI}
			answer={ai.state === "ok" ? m.SCC_A_AI(ai.data.total, ai.data.enforced) : undefined}
			actions={
				<Link href="/visibility" className={LINK}>
					{m.SCC_LINK_VISIBILITY}
				</Link>
			}
		>
			<SubHeading>{m.SCC_AI_CHECKS}</SubHeading>
			{ai.state === "ok" ? (
				<BarList
					empty={m.SCC_AI_CHECKS_EMPTY}
					items={ai.data.checks.slice(0, 6).map((c) => ({ key: `${c.app}:${c.check}:${c.action}`, label: `${c.app} · ${c.check}`, value: c.events, detail: c.action, tone: c.action === "allowed" ? "neutral" : "warning", onClick: () => router.push(appSecurityHref(c.app)) }))}
				/>
			) : (
				<PartState part={ai} />
			)}
			<SubHeading>{m.SCC_POLICY}</SubHeading>
			<Note>{guard ? m.SCC_POLICY_LINE(guard.blocked, guard.redacted, guard.warned, guard.allowed) : m.SCC_POLICY_NONE}</Note>
			<div className="flex flex-wrap items-center gap-2">
				<Link href="/compliance/policies" className={LINK}>
					{m.SCC_LINK_POLICIES}
				</Link>
				<Link href="/agents" className={LINK}>
					{m.SCC_LINK_AGENTS}
				</Link>
			</div>
			<SubHeading>{m.SCC_SHADOW_AI}</SubHeading>
			<Note>{shadow === null ? m.SCC_DENIED : m.SCC_SHADOW_LINE(shadow)}</Note>
		</QuestionSection>
	);
}

/** Recent open cases, with severity and owner. */
export function CasesPanel({ data, now }: { data: SccSnapshot; now: number }) {
	const m = getMessage();
	const cases = data.cases;
	return (
		<QuestionSection
			id="scc-cases"
			question={m.SCC_CASES_TITLE}
			answer={cases.state === "ok" ? m.SCC_A_CASES(cases.data.open, cases.data.awaitingTriage) : undefined}
			actions={
				<Link href="/cases" className={LINK}>
					{m.SCC_LINK_CASES}
				</Link>
			}
		>
			<PartState part={cases} />
			{cases.state === "ok" ? (
				cases.data.latest.length ? (
					<ul className="flex flex-col">
						{cases.data.latest.map((c) => (
							<li key={c.id} className="border-b border-border-secondary py-1.5 last:border-0">
								<Link href={`/cases?case=${encodeURIComponent(c.id)}`} className="flex items-center gap-2 hover:underline">
									<Badge type="pill-color" size="sm" color={SEVERITY_COLOR[c.severity] ?? "gray"}>
										{m.SCC_CASE_SEVERITY[c.severity] ?? c.severity}
									</Badge>
									<span className="min-w-0 flex-1 truncate text-xs text-secondary">{c.title}</span>
									<span className="shrink-0 text-[11px] text-quaternary">{c.owner ?? m.SCC_UNASSIGNED}</span>
									<span className="shrink-0 text-[11px] tabular-nums text-quaternary">{ago(c.createdAt, now)}</span>
								</Link>
							</li>
						))}
					</ul>
				) : (
					<Note>{m.SCC_CASES_EMPTY}</Note>
				)
			) : null}
		</QuestionSection>
	);
}

type CostState = { state: "loading" } | { state: "error" } | { state: "ok"; data: AttackCost };

/** What attacks cost: estimated, read once per load or window change (never polled). */
export function CostPanel({ window, resetKey }: { window: SccWindow; resetKey: string }) {
	const m = getMessage();
	const router = useRouter();
	const [cost, setCost] = useState<CostState>({ state: "loading" });
	useEffect(() => {
		let live = true;
		setCost({ state: "loading" });
		fetch(`${SCC_API}/cost?window=${window}`, { headers: getRequestHeaders(), cache: "no-store" })
			.then(async (r) => {
				const body = (await r.json().catch(() => ({}))) as { data?: AttackCost };
				if (!live) return;
				setCost(r.ok && body.data ? { state: "ok", data: body.data } : { state: "error" });
			})
			.catch(() => live && setCost({ state: "error" }));
		return () => {
			live = false;
		};
	}, [window, resetKey]);
	return (
		<QuestionSection id="scc-cost" question={m.SCC_COST_TITLE} answer={m.SCC_COST_LABEL}>
			{cost.state === "loading" ? <span className="h-7 w-20 animate-pulse rounded bg-bg-tertiary" aria-hidden /> : null}
			{cost.state === "error" ? <Note tone="danger">{m.SCC_PART_FAILED}</Note> : null}
			{cost.state === "ok" ? (
				cost.data.empty ? (
					<Note>{m.SCC_COST_EMPTY}</Note>
				) : (
					<>
						{(() => {
							const total = costOf([{ source: "compute_share", amount: cost.data.totalUsd }], cost.data.window ? { window: cost.data.window } : {});
							return total ? <CostChip cost={total} size="lg" /> : <p className="text-2xl font-semibold tabular-nums text-text-primary">{usd.format(0)}</p>;
						})()}
						<BarList
							empty={m.SCC_COST_NONE}
							format={(v) => usd.format(v)}
							items={cost.data.apps.slice(0, 5).map((a) => ({ key: a.app, label: a.app, value: a.costUsd, detail: m.SCC_COST_REACHED(n(a.reached)), tone: "warning", onClick: () => router.push(narrowed(RASP_ATTACKS_PATH, { app: a.app, decision: "monitored" })) }))}
						/>
						{cost.data.unpriced.length ? <Note>{m.SCC_COST_UNPRICED(cost.data.unpriced.length)}</Note> : null}
					</>
				)
			) : null}
		</QuestionSection>
	);
}
