"use client";

/**
 * SHIELD: AI Defense command center — Security → AI Defense.
 *
 * Top to bottom: what needs attention now (issues and setup gaps, ranked,
 * one next step each), the honest status of each protection layer, the four
 * numbers (active incidents, agents contained, AI attackers trapped or
 * blocked, spend at risk), then "AI attacking you", "Your AI", the action
 * queue and incidents. A drill-down per actor opens in a side panel.
 *
 * Presentation only. One read (/api/security/ai-defense), every 15 s while
 * the tab is visible and the screen is not paused; the server caches it per
 * environment and decides what this person may see and do. Every action goes
 * through its own existing route, which checks again.
 */

import { Suspense, useCallback, useEffect, useState } from "react";
import CrawlingYou from "@/components/(playground)/security/crawlers/crawling-you";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import { Note } from "@/components/(playground)/command-center/frame/parts";
import { useLivePoll } from "@/components/(playground)/command-center/frame/use-live-poll";
import { ago } from "@/components/(playground)/security/command-center/format";
import getMessage from "@/constants/messages";
import { AID_API, AID_MAX_BACKOFF_MS, AID_POLL_MS, type AidSnapshot } from "@/lib/platform/ai-defense/shared";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import LiveConnectionMap from "@/components/(playground)/security/live/live-connection-map";
import ActorDrawer, { type ActorRef } from "./actor-drawer";
import { AttackersSection, AttentionList, IncidentsSection, nothingSeen, QueueSection, RosterSection, SetupEmpty, StatusRow, Strip } from "./panels";
import { useAidActions } from "./use-aid-actions";

export default function AiDefenseCommandCenter() {
	const m = getMessage();
	const project = useRootStore(getCurrentProject) as { id?: string } | undefined;
	const configs = useRootStore(getDatabaseConfigList) as { id: string; isCurrent?: boolean }[] | undefined;
	const configId = Array.isArray(configs) ? (configs.find((c) => c.isCurrent)?.id ?? null) : null;
	const projectId = project?.id ?? null;
	const [paused, setPaused] = useState(false);
	const [actor, setActor] = useState<ActorRef>(null);
	const [now, setNow] = useState(() => Date.now());

	const poll = useLivePoll<AidSnapshot>(projectId ? AID_API : null, `${projectId ?? ""}|${configId ?? ""}`, { intervalMs: AID_POLL_MS, maxBackoffMs: AID_MAX_BACKOFF_MS, paused, failed: m.AID_LOAD_FAILED });
	const data = poll.data;
	const actions = useAidActions(poll.refresh);
	const openAgent = useCallback((id: string) => setActor({ kind: "agent", id }), []);
	const openOperator = useCallback((id: string) => setActor({ kind: "inbound_operator", id }), []);

	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 15_000);
		return () => clearInterval(timer);
	}, []);
	useEffect(() => setNow(Date.now()), [poll.updatedAt]);

	if (!projectId) return <Note>{m.SCC_NO_PROJECT}</Note>;
	if (poll.status === "locked") return <Note>{poll.error ?? m.AID_LOCKED}</Note>;
	if (poll.status === "denied") return <Note>{poll.error ?? m.AID_DENIED}</Note>;

	const loading = poll.status === "loading" && !data;
	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-2">
				<span className="flex items-center gap-1.5 text-xs text-tertiary" aria-live="polite">
					<span className={paused ? "size-2 rounded-full bg-fg-quaternary" : "size-2 animate-pulse rounded-full bg-fg-success-secondary"} aria-hidden />
					{paused ? m.AID_PAUSED : m.AID_LIVE}
					{poll.updatedAt ? ` · ${m.AID_UPDATED(ago(new Date(poll.updatedAt).toISOString(), now))}` : ""}
					{` · ${m.AID_WINDOW_NOTE}`}
				</span>
				<div className="ml-auto flex items-center gap-1">
					<Button size="xs" color="secondary" onPress={() => setPaused((p) => !p)} aria-pressed={paused}>
						{paused ? m.AID_RESUME : m.AID_PAUSE}
					</Button>
					<Button size="xs" color="secondary" iconLeading={RefreshCw} isLoading={poll.refreshing} onPress={poll.refresh}>
						{m.AID_REFRESH}
					</Button>
				</div>
			</div>

			{poll.status === "error" ? (
				<div role="alert" className="flex items-center gap-2 rounded-lg bg-error-primary px-3 py-2 text-xs text-error-primary">
					<span>{poll.error ?? m.AID_LOAD_FAILED}</span>
					<Button size="xs" color="secondary" onPress={poll.refresh}>
						{m.AID_RETRY}
					</Button>
				</div>
			) : null}

			{loading ? (
				<div className="flex flex-col gap-3" aria-busy>
					<div className="h-28 animate-pulse rounded-xl bg-bg-tertiary" />
					<Strip data={null} loading />
				</div>
			) : null}

			{data && nothingSeen(data) ? <SetupEmpty setup={data.setup} /> : null}

			{data && !nothingSeen(data) ? (
				<>
					{data.scope === "agents" ? <Note>{m.AID_SCOPE_AGENTS}</Note> : null}
					<AttentionList items={data.attention} />
					<StatusRow status={data.status} />
					{data.unavailable.length ? <Note tone="danger">{m.AID_PARTIAL(data.unavailable.map((p) => m.AID_PART_NAMES[p] ?? p).join(", "))}</Note> : null}
					<Strip data={data} loading={false} />
					<div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
						<AttackersSection data={data} onOpenOperator={openOperator} />
						<IncidentsSection data={data} now={now} />
					</div>
					{/* SHIELD: live security views — the live connection map, who is talking to what right now. */}
					<LiveConnectionMap compact title={m.SLV_MAP_TITLE} initial={{ threatsOnly: true }} />
					{/* SHIELD: crawler handling — who is crawling the apps, verified or spoofed, with the raw requests. */}
					{data.scope !== "agents" ? (
						<Suspense fallback={null}>
							<CrawlingYou />
						</Suspense>
					) : null}
					<RosterSection data={data} now={now} actions={actions} onOpenAgent={openAgent} />
					<QueueSection data={data} now={now} actions={actions} onOpenAgent={openAgent} />
				</>
			) : null}

			<ActorDrawer actor={actor} now={now} onClose={() => setActor(null)} />
		</div>
	);
}
