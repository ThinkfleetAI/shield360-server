"use client";

import { Pause, Play } from "lucide-react";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Note, SubHeading } from "@/components/(playground)/command-center/frame/parts";
import { useDemoReadOnly } from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import { TACTICS } from "@/lib/platform/analyst/case-investigation/attack-story/mitre";
import { SCC_TTL_CHOICES, type SccBlock, type SccClient, type SccFeedItem, type SccPart, type SccQueueItem } from "@/lib/platform/security-command/shared";
import { cx } from "@/utils/cx";
import { ago } from "./format";
import type { SccActions } from "./use-scc-actions";

// SHIELD: Security command center — question 5: respond. The live feed of
// what is happening (Edge clients, RASP attacks inside apps, response-rule
// actions), each with its actions inline, the decisions waiting for a person,
// and the challenges and blocks in force. Every action goes through its route.

const OUTCOME_COLOR: Record<string, "error" | "warning" | "gray" | "brand" | "success"> = {
	blocked: "error",
	challenged: "warning",
	alerted: "brand",
	pending_approval: "warning",
	undone: "gray",
	monitored: "gray",
};

export type RespondProps = {
	actions: SccActions;
	can: { act: boolean; cases: boolean };
	ttl: number;
	onTtl: (ttl: number) => void;
	now: number;
	onOpenClient: (client: SccClient) => void;
};

export function TtlPicker({ ttl, onTtl }: { ttl: number; onTtl: (ttl: number) => void }) {
	const m = getMessage();
	return (
		<div className="flex items-center gap-1" role="group" aria-label={m.SCC_TTL_LABEL}>
			<span className="text-xs text-tertiary">{m.SCC_TTL_LABEL}</span>
			{SCC_TTL_CHOICES.map((t) => (
				<Button key={t} size="xs" color={t === ttl ? "primary" : "tertiary"} onPress={() => onTtl(t)} aria-pressed={t === ttl}>
					{m.SCC_TTL_OPTION(t)}
				</Button>
			))}
		</div>
	);
}

/** Block, Challenge, Undo, Open case and Build attack story for one Edge client. */
export function ClientActions({ client, actions, can, ttl, compact }: { client: Pick<SccClient, "client" | "active">; actions: SccActions; can: RespondProps["can"]; ttl: number; compact?: boolean }) {
	const m = getMessage();
	const demo = useDemoReadOnly();
	const busy = actions.busy;
	const off = demo || !!busy;
	if (!can.act && !can.cases) return null;
	return (
		<div className={cx("flex flex-wrap items-center gap-1", compact && "justify-end")}>
			{can.act && client.active ? (
				<Button size="xs" color="secondary" isDisabled={off} isLoading={busy === `undo:${client.active.id}`} onPress={() => void actions.undo(client.active!.id)}>
					{m.SCC_UNDO}
				</Button>
			) : null}
			{can.act && client.active?.outcome !== "blocked" ? (
				<>
					<Button size="xs" color="primary-destructive" isDisabled={off} isLoading={busy === `block:${client.client}`} onPress={() => void actions.block(client.client, "block", ttl)}>
						{m.SCC_BLOCK}
					</Button>
					{!client.active ? (
						<Button size="xs" color="secondary" isDisabled={off} isLoading={busy === `challenge:${client.client}`} onPress={() => void actions.block(client.client, "challenge", ttl)}>
							{m.SCC_CHALLENGE}
						</Button>
					) : null}
				</>
			) : null}
			{can.cases ? (
				<>
					<Button size="xs" color="tertiary" isDisabled={off} isLoading={busy === `case:${client.client}`} onPress={() => void actions.openCase(client.client, false)}>
						{m.SCC_OPEN_CASE}
					</Button>
					<Button size="xs" color="secondary" isDisabled={off} isLoading={busy === `story:${client.client}`} onPress={() => void actions.openCase(client.client, true)}>
						{m.SCC_BUILD_STORY}
					</Button>
				</>
			) : null}
		</div>
	);
}

function FeedRow({ item, props }: { item: SccFeedItem; props: RespondProps }) {
	const m = getMessage();
	if (item.kind === "edge") {
		const c = item.client;
		const decision = c.blocked > 0 ? "blocked" : "monitored";
		return (
			<li className="flex flex-col gap-1 border-b border-border-secondary py-2 last:border-0">
				<div className="flex flex-wrap items-center gap-1.5">
					<span className="text-[11px] tabular-nums text-quaternary">{ago(item.at, props.now)}</span>
					<button type="button" onClick={() => props.onOpenClient(c)} className="font-mono text-xs font-medium text-text-primary underline-offset-2 hover:underline">
						{c.client}
					</button>
					<Badge type="color" size="sm" color="gray">
						{m.SCC_CLIENT_KINDS[c.kind] ?? c.kind}
					</Badge>
					<Badge type="pill-color" size="sm" color={OUTCOME_COLOR[decision]}>
						{m.SCC_DECISION_LABELS[decision]}
					</Badge>
					{c.active ? (
						<Badge type="pill-color" size="sm" color={OUTCOME_COLOR[c.active.outcome]}>
							{m.SCC_IN_FORCE(m.SCC_OUTCOME_LABELS[c.active.outcome] ?? c.active.outcome, ago(c.active.expiresAt, props.now, true))}
						</Badge>
					) : null}
				</div>
				<p className="truncate text-xs text-tertiary">
					{m.SCC_FEED_EDGE(c.events, c.blocked, [...c.attacks, ...c.categories.filter((x) => x !== "waf").map((x) => m.SCC_CATEGORY_LABELS[x] ?? x)].slice(0, 4).join(", "), c.routes.slice(0, 2).join(", "))}
					{c.tactic ? ` · ${TACTICS[c.tactic]}` : ""}
				</p>
				<ClientActions client={c} actions={props.actions} can={props.can} ttl={props.ttl} />
			</li>
		);
	}
	if (item.kind === "rasp") {
		const g = item.group;
		return (
			<li className="flex flex-col gap-1 border-b border-border-secondary py-2 last:border-0">
				<div className="flex flex-wrap items-center gap-1.5">
					<span className="text-[11px] tabular-nums text-quaternary">{ago(item.at, props.now)}</span>
					<Badge type="color" size="sm" color="purple">
						{m.SCC_SOURCE_RASP}
					</Badge>
					<span className="text-xs font-medium text-text-primary">{m.SCC_FEED_RASP_TITLE(g.attack, g.app)}</span>
					<Badge type="pill-color" size="sm" color={g.monitored > 0 ? "warning" : "error"}>
						{g.monitored > 0 ? m.SCC_RASP_REACHED : m.SCC_DECISION_LABELS.blocked}
					</Badge>
				</div>
				<p className="text-xs text-tertiary">
					{m.SCC_FEED_RASP(g.events, g.blocked)}
					{g.tactic ? ` · ${TACTICS[g.tactic]}` : ""}
				</p>
			</li>
		);
	}
	const a = item.action;
	return (
		<li className="flex flex-col gap-1 border-b border-border-secondary py-2 last:border-0">
			<div className="flex flex-wrap items-center gap-1.5">
				<span className="text-[11px] tabular-nums text-quaternary">{ago(item.at, props.now)}</span>
				<Badge type="color" size="sm" color="brand">
					{m.SCC_SOURCE_RULE}
				</Badge>
				<span className="font-mono text-xs text-text-primary">{a.target}</span>
				<Badge type="pill-color" size="sm" color={OUTCOME_COLOR[a.outcome] ?? "gray"}>
					{m.SCC_OUTCOME_LABELS[a.outcome] ?? a.outcome}
				</Badge>
			</div>
			<p className="text-xs text-tertiary">{m.SCC_FEED_RULE(a.ruleName, m.SCC_DECIDED_BY[a.decidedBy] ?? a.decidedBy)}</p>
		</li>
	);
}

export function LiveFeed({ feed, paused, onPause, props }: { feed: SccFeedItem[]; paused: boolean; onPause: () => void; props: RespondProps }) {
	const m = getMessage();
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<div className="flex items-center justify-between gap-2">
				<SubHeading>{m.SCC_FEED_TITLE}</SubHeading>
				<Button size="xs" color="tertiary" iconLeading={paused ? Play : Pause} onPress={onPause} aria-pressed={paused}>
					{paused ? m.SCC_RESUME : m.SCC_PAUSE}
				</Button>
			</div>
			{feed.length ? (
				<ul className="max-h-[28rem] overflow-y-auto pr-1" aria-live={paused ? "off" : "polite"} aria-relevant="additions">
					{feed.map((item) => (
						<FeedRow key={item.id} item={item} props={props} />
					))}
				</ul>
			) : (
				<Note>{m.SCC_FEED_EMPTY}</Note>
			)}
		</div>
	);
}

const QUEUE_COLOR: Record<SccQueueItem["kind"], "warning" | "brand" | "gray"> = { pending: "warning", ai_below: "brand", would_block: "gray" };

export function DecisionQueue({ queue, props }: { queue: SccPart<SccQueueItem[]>; props: RespondProps }) {
	const m = getMessage();
	const demo = useDemoReadOnly();
	const { actions, can, ttl } = props;
	const off = demo || !!actions.busy || !can.act;
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<SubHeading>{m.SCC_QUEUE_TITLE}</SubHeading>
			{queue.state === "denied" ? <Note>{m.SCC_DENIED}</Note> : null}
			{queue.state === "failed" ? <Note tone="danger">{m.SCC_PART_FAILED}</Note> : null}
			{queue.state === "ok" && !queue.data.length ? <Note>{m.SCC_QUEUE_EMPTY}</Note> : null}
			{queue.state === "ok" && queue.data.length ? (
				<ul className="flex max-h-72 flex-col overflow-y-auto pr-1">
					{queue.data.map((q) => (
						<li key={q.id} className="flex flex-col gap-1 border-b border-border-secondary py-2 last:border-0">
							<div className="flex flex-wrap items-center gap-1.5">
								<Badge type="pill-color" size="sm" color={QUEUE_COLOR[q.kind]}>
									{m.SCC_QUEUE_KINDS[q.kind]}
								</Badge>
								<span className="font-mono text-xs text-text-primary">{q.target}</span>
								<span className="text-[11px] text-quaternary">{ago(q.createdAt, props.now)}</span>
							</div>
							<p className="text-xs text-tertiary">
								{m.SCC_QUEUE_LINE(q.ruleName, m.SCC_INTENDED[q.intended] ?? q.intended, q.observed, q.threshold, q.windowSeconds)}
								{q.confidence !== null ? ` · ${m.SCC_AI_CONFIDENCE(Math.round(q.confidence * 100), q.category ?? "")}` : ""}
							</p>
							{can.act ? (
								<div className="flex flex-wrap gap-1">
									{q.kind === "pending" ? (
										<>
											<Button size="xs" color="primary-destructive" isDisabled={off} isLoading={actions.busy === `approve:${q.id}`} onPress={() => void actions.decide(q.id, "approve")}>
												{m.SCC_APPROVE}
											</Button>
											<Button size="xs" color="secondary" isDisabled={off} isLoading={actions.busy === `reject:${q.id}`} onPress={() => void actions.decide(q.id, "reject")}>
												{m.SCC_REJECT}
											</Button>
										</>
									) : (
										<>
											<Button
												size="xs"
												color="primary-destructive"
												isDisabled={off}
												isLoading={actions.busy === `${q.intended === "challenge" ? "challenge" : "block"}:${q.id}`}
												onPress={() => void actions.block(q.target, q.intended === "challenge" ? "challenge" : "block", ttl, q.id)}
											>
												{q.intended === "challenge" ? m.SCC_CHALLENGE : m.SCC_BLOCK}
											</Button>
											<Button size="xs" color="secondary" isDisabled={off} isLoading={actions.busy === `dismiss:${q.id}`} onPress={() => void actions.dismiss(q.id)}>
												{m.SCC_DISMISS}
											</Button>
										</>
									)}
								</div>
							) : null}
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
}

export function BlocksInForce({ blocks, props }: { blocks: SccPart<SccBlock[]>; props: RespondProps }) {
	const m = getMessage();
	const demo = useDemoReadOnly();
	const { actions, can } = props;
	if (blocks.state !== "ok") return null;
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<SubHeading>{m.SCC_BLOCKS_TITLE}</SubHeading>
			{blocks.data.length ? (
				<ul className="flex max-h-48 flex-col overflow-y-auto pr-1">
					{blocks.data.map((b) => (
						<li key={b.id} className="flex items-center gap-1.5 border-b border-border-secondary py-1.5 last:border-0">
							<Badge type="pill-color" size="sm" color={OUTCOME_COLOR[b.outcome] ?? "gray"}>
								{m.SCC_OUTCOME_LABELS[b.outcome] ?? b.outcome}
							</Badge>
							<span className="min-w-0 flex-1 truncate font-mono text-xs text-text-primary">{b.target}</span>
							<span className="shrink-0 text-[11px] text-quaternary">{m.SCC_ENDS(ago(b.expiresAt, props.now, true))}</span>
							{can.act ? (
								<Button size="xs" color="tertiary" isDisabled={demo || !!actions.busy} isLoading={actions.busy === `undo:${b.id}`} onPress={() => void actions.undo(b.id)}>
									{m.SCC_UNDO}
								</Button>
							) : null}
						</li>
					))}
				</ul>
			) : (
				<Note>{m.SCC_BLOCKS_EMPTY}</Note>
			)}
		</div>
	);
}
