"use client";

/**
 * SHIELD: Security command center — the Security workspace's home (/security).
 *
 * One screen a SOC analyst scans top to bottom: the threat strip, then six
 * questions in order — who is accessing, what they try to reach, whether they
 * were blocked, whether anything is malicious, how to respond (the live feed
 * with Block / Challenge / Undo / Open case / Build attack story, and the
 * decisions waiting for a person), and who uses AI and whether they follow
 * policy — with recent cases and the estimated cost of attacks beside them.
 *
 * Presentation only. One read (/api/security/command-center), every 15 s
 * while the tab is visible and the feed is not paused; the server caches it
 * per environment and decides what this person may see and do. Every action
 * goes through its own route, which checks again. Drill-downs open in a side
 * panel or a Security page, never another workspace's: every element of "Is
 * anything malicious?" opens its own (malicious-panel.tsx).
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import { Note } from "@/components/(playground)/command-center/frame/parts";
import { useLivePoll } from "@/components/(playground)/command-center/frame/use-live-poll";
import getMessage from "@/constants/messages";
import type { SccDetailTarget } from "@/lib/platform/security-command/detail-shared";
import { DEFAULT_SCC_WINDOW, isSccWindow, SCC_API, SCC_LIMITS_TTL, SCC_MAX_BACKOFF_MS, SCC_POLL_MS, SCC_WINDOWS, type SccClient, type SccSnapshot, type SccWindow } from "@/lib/platform/security-command/shared";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import RiskiestPanel from "@/components/(playground)/security/automation/riskiest-panel";
import ClientPanel from "./client-panel";
import { ago } from "./format";
import MaliciousPanel from "./malicious-panel";
import { AiSection, BlockedSection, CasesPanel, CostPanel, MaliciousSection, RespondSection, WhatSection, WhoSection } from "./sections";
import SetupChecklist, { needsSetup } from "./setup-checklist";
import ThreatStrip from "./threat-strip";
import { useSccActions } from "./use-scc-actions";

const WINDOW_KEY = "shield360.security-command.window";

function storedWindow(): SccWindow {
	try {
		const v = window.localStorage.getItem(WINDOW_KEY);
		return isSccWindow(v) ? v : DEFAULT_SCC_WINDOW;
	} catch {
		return DEFAULT_SCC_WINDOW;
	}
}

export default function SecurityCommandCenter() {
	const m = getMessage();
	const router = useRouter();
	const project = useRootStore(getCurrentProject) as { id?: string } | undefined;
	const configs = useRootStore(getDatabaseConfigList) as { id: string; isCurrent?: boolean }[] | undefined;
	const configId = Array.isArray(configs) ? (configs.find((c) => c.isCurrent)?.id ?? null) : null;
	const projectId = project?.id ?? null;
	const [win, setWin] = useState<SccWindow>(DEFAULT_SCC_WINDOW);
	const [paused, setPaused] = useState(false);
	const [ttl, setTtl] = useState<number>(SCC_LIMITS_TTL.default);
	const [selected, setSelected] = useState<SccClient | null>(null);
	// SHIELD: the drill-downs of question 4: what is open (the last on top), and what opened it, to give focus back.
	const [detail, setDetail] = useState<SccDetailTarget[]>([]);
	const opener = useRef<HTMLElement | null>(null);
	const openDetail = useCallback((target: SccDetailTarget) => {
		opener.current = typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null;
		setDetail([target]);
	}, []);
	const pushDetail = useCallback((target: SccDetailTarget) => setDetail((s) => [...s, target]), []);
	const backDetail = useCallback(() => setDetail((s) => s.slice(0, -1)), []);
	const closeDetail = useCallback(() => setDetail([]), []);
	const returnFocus = useCallback(() => opener.current?.focus(), []);
	const [now, setNow] = useState(() => Date.now());

	useEffect(() => setWin(storedWindow()), []);
	const chooseWindow = (next: SccWindow) => {
		setWin(next);
		try {
			window.localStorage.setItem(WINDOW_KEY, next);
		} catch {
			// A private window keeps no preference; the default is fine.
		}
	};

	const resetKey = `${projectId ?? ""}|${configId ?? ""}`;
	const poll = useLivePoll<SccSnapshot>(projectId ? `${SCC_API}?window=${win}` : null, resetKey, { intervalMs: SCC_POLL_MS, maxBackoffMs: SCC_MAX_BACKOFF_MS, paused, failed: m.SCC_LOAD_FAILED });
	const data = poll.data;

	// Relative times move on between reads.
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 15_000);
		return () => clearInterval(timer);
	}, []);
	useEffect(() => setNow(Date.now()), [poll.updatedAt]);

	// The panel follows the client's newest numbers.
	useEffect(() => {
		if (!selected || !data || data.who.state !== "ok") return;
		const fresh = data.who.data.clients.find((c) => c.client === selected.client);
		if (fresh && fresh !== selected) setSelected(fresh);
	}, [data, selected]);

	const openCaseHref = useCallback((caseId: string, story: boolean) => router.push(story ? `/security/investigate?case=${encodeURIComponent(caseId)}` : `/cases?case=${encodeURIComponent(caseId)}`), [router]);
	const actions = useSccActions(poll.refresh, openCaseHref);
	const respond = useMemo(
		() => ({ actions, can: { act: !!data?.can.act, cases: !!data?.can.cases }, ttl, onTtl: setTtl, now, onOpenClient: setSelected }),
		[actions, data?.can.act, data?.can.cases, ttl, now]
	);

	if (!projectId) return <Note>{m.SCC_NO_PROJECT}</Note>;
	if (poll.status === "locked") return <Note>{poll.error ?? m.SCC_LOCKED}</Note>;
	if (poll.status === "denied") return <Note>{poll.error ?? m.SCC_DENIED}</Note>;

	const loading = poll.status === "loading" && !data;
	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-2">
				<div className="flex items-center gap-1" role="group" aria-label={m.SCC_WINDOW_LABEL}>
					{SCC_WINDOWS.map((w) => (
						<Button key={w} size="xs" color={w === win ? "primary" : "secondary"} onPress={() => chooseWindow(w)} aria-pressed={w === win}>
							{m.SCC_WINDOW_OPTIONS[w]}
						</Button>
					))}
				</div>
				<span className="flex items-center gap-1.5 text-xs text-tertiary" aria-live="polite">
					<span className={paused ? "size-2 rounded-full bg-fg-quaternary" : "size-2 animate-pulse rounded-full bg-fg-success-secondary"} aria-hidden />
					{paused ? m.SCC_PAUSED : m.SCC_LIVE}
					{poll.updatedAt ? ` · ${m.SCC_UPDATED(ago(new Date(poll.updatedAt).toISOString(), now))}` : ""}
					{data ? ` · ${m.SCC_CACHED(data.cachedSeconds)}` : ""}
				</span>
				<Button className="ml-auto" size="xs" color="secondary" iconLeading={RefreshCw} isLoading={poll.refreshing} onPress={poll.refresh}>
					{m.SCC_REFRESH}
				</Button>
			</div>

			{poll.status === "error" ? (
				<div role="alert" className="flex items-center gap-2 rounded-lg bg-error-primary px-3 py-2 text-xs text-error-primary">
					<span>{data ? m.SCC_STALE(poll.error ?? m.SCC_LOAD_FAILED) : (poll.error ?? m.SCC_LOAD_FAILED)}</span>
					<Button size="xs" color="secondary" onPress={poll.refresh}>
						{m.SCC_RETRY}
					</Button>
				</div>
			) : null}

			<ThreatStrip data={data} loading={loading} />

			{loading ? (
				<div className="grid grid-cols-1 gap-3 lg:grid-cols-3" aria-busy>
					{Array.from({ length: 6 }, (_, i) => (
						<div key={i} className="h-48 animate-pulse rounded-xl bg-bg-tertiary" />
					))}
				</div>
			) : null}

			{/* SHIELD: identity-aware access — apps a sign-in rule covers are open on these instances. */}
			{data?.signInGaps?.rules ? (
				<div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-error-secondary px-3 py-2 text-sm text-error-primary">
					<span className="font-semibold">{m.SCC_SIGN_IN_GAPS(data.signInGaps.rules, data.signInGaps.instances)}</span>
					<Link href="/security/rules" className="font-medium underline">
						{m.SCC_SIGN_IN_GAPS_OPEN}
					</Link>
				</div>
			) : null}

			{data && needsSetup(data) ? <SetupChecklist setup={data.setup} /> : null}

			{data && !needsSetup(data) ? (
				<>
					<div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
						<WhoSection data={data} now={now} onOpenClient={setSelected} />
						<WhatSection data={data} />
						<BlockedSection data={data} />
					</div>
					<div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
						<MaliciousSection data={data} onOpen={openDetail} />
						<RespondSection data={data} paused={paused} onPause={() => setPaused((p) => !p)} props={respond} />
					</div>
					<div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
						<AiSection data={data} />
						<CasesPanel data={data} now={now} />
						<CostPanel window={win} resetKey={resetKey} />
					</div>
					{/* SHIELD: risk scoring — who is riskiest, from deterministic, decaying scores. */}
					<div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
						<RiskiestPanel />
					</div>
				</>
			) : null}

			<ClientPanel client={selected} onClose={() => setSelected(null)} props={respond} />
			<MaliciousPanel stack={detail} window={win} props={respond} onOpen={pushDetail} onBack={backDetail} onClose={closeDetail} onChanged={poll.refresh} returnFocus={returnFocus} />
		</div>
	);
}
