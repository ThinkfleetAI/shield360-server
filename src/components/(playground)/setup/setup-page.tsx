"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, CheckCircle2, Circle, CircleHelp, Clock, Rocket, SlidersHorizontal } from "lucide-react";
import { usePostHog } from "posthog-js/react";
import ConnectApp from "@/components/(playground)/connect/connect-app";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import SetupGuides from "@/components/(playground)/setup-guides/setup-guides";
import SetupCollector from "@/components/(playground)/setup/setup-collector";
import SetupLogs from "@/components/(playground)/setup/setup-logs";
// SHIELD: browser monitoring — the Web SDK tab.
import SetupBrowser from "@/components/(playground)/setup/setup-browser";
import SetupTools from "@/components/(playground)/setup/setup-tools";
// SHIELD: cloud metrics — connecting a cloud account.
import SetupCloud from "@/components/(playground)/setup/setup-cloud";
// SHIELD: install everything — every protection layer on one screen.
import InstallEverything from "@/components/(playground)/setup/install-everything";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CLIENT_EVENTS } from "@/constants/events";
import getMessage from "@/constants/messages";
import { COLLECTION_PATH } from "@/lib/platform/collector/collection-links";
import { SETUP_TABS, setupTab, type SetupTab } from "@/lib/platform/connect/setup-links";
import { UNREAD_SETUP_FACTS, nextSetupStep, setupSteps, type SetupFacts, type SetupStep, type SetupStepState } from "@/lib/platform/connect/setup-state";
import { cn } from "@/lib/utils";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";

// SHIELD: the one place a site owner starts: connect an app, protect it,
// install the collector, and see what is done and what is next. Replaces
// /connect, /getting-started and /settings/setup-guides, which redirect here.
// Every tab stays mounted, so an API key shown once survives switching tabs.

const HEADER_TONE = "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300";
const PANEL = "mt-0 data-[state=inactive]:hidden";
const POLL_MS = 60_000;


const STATE_ICONS: Record<SetupStepState, React.ReactNode> = {
	done: <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />,
	waiting: <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400" />,
	todo: <Circle className="h-4 w-4 text-stone-400" />,
	unknown: <CircleHelp className="h-4 w-4 text-stone-400" />,
};

/** Reads the live state for the current project and environment, and keeps it fresh while the page is open. */
function useSetupFacts() {
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const [facts, setFacts] = useState<SetupFacts | null>(null);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		setFacts(null);
		setFailed(false);
		const poll = async () => {
			try {
				const response = await fetch("/api/connect/setup");
				const body = (await response.json().catch(() => ({}))) as { data?: SetupFacts };
				if (cancelled) return;
				setFailed(!response.ok || !body.data);
				if (response.ok && body.data) setFacts(body.data);
			} catch {
				if (!cancelled) setFailed(true);
			}
			if (!cancelled) timer = setTimeout(poll, POLL_MS);
		};
		void poll();
		return () => {
			cancelled = true;
			if (timer) clearTimeout(timer);
		};
	}, [projectId, environment]);
	return { facts, failed };
}

function stepDetail(step: SetupStep, facts: SetupFacts): string {
	const m = getMessage();
	if (step.state === "unknown") return m.SETUP_STEP_UNKNOWN;
	if (step.id === "connect") return step.state === "done" ? m.SETUP_STEP_CONNECT_DONE(facts.apps ?? 0) : m.SETUP_STEP_CONNECT_TODO;
	if (step.id === "protect") {
		if (step.state === "done") return m.SETUP_STEP_PROTECT_DONE(facts.raspApps ?? 0, facts.edgeActive ?? 0);
		return step.state === "waiting" ? m.SETUP_STEP_PROTECT_WAITING : m.SETUP_STEP_PROTECT_TODO;
	}
	if (step.state === "done") return m.SETUP_STEP_COLLECTOR_DONE(facts.computersReporting ?? 0);
	return step.state === "waiting" ? m.SETUP_STEP_COLLECTOR_WAITING(facts.computersEnrolled ?? 0) : m.SETUP_STEP_COLLECTOR_TODO;
}

function StepTile({ step, facts, next }: { step: SetupStep; facts: SetupFacts | null; next: boolean }) {
	const m = getMessage();
	const copy = m.SETUP_STEPS[step.id];
	const frame = {
		"data-testid": `setup-step-${step.id}`,
		"data-state": facts ? step.state : "loading",
		className: cn(
			"flex flex-col gap-1 rounded-lg border p-3",
			step.href ? "transition-colors hover:bg-stone-50 dark:hover:bg-stone-800/50" : "",
			next ? "border-primary" : "border-stone-200 dark:border-stone-800"
		),
	};
	const body = (
		<>
			<span className="flex items-center gap-2 text-sm font-semibold text-stone-900 dark:text-stone-100">
				{facts ? STATE_ICONS[step.state] : <Circle className="h-4 w-4 animate-pulse text-stone-300 dark:text-stone-600" />}
				{copy.title}
				{next ? <span className="ml-auto rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">{m.SETUP_STEP_NEXT}</span> : null}
			</span>
			<span className="text-xs text-stone-600 dark:text-stone-400">{facts ? stepDetail(step, facts) : m.SETUP_STEP_CHECKING}</span>
			{step.href ? (
				<span className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary">
					{step.state === "done" ? copy.openAction : copy.action}
					<ArrowRight className="h-3 w-3" />
				</span>
			) : null}
		</>
	);
	// SHIELD: workspace isolation — a step whose page is another workspace's shows its state without a link.
	return step.href ? (
		<Link href={step.href} {...frame}>
			{body}
		</Link>
	) : (
		<div {...frame}>{body}</div>
	);
}

export default function SetupPage() {
	const m = getMessage();
	const posthog = usePostHog();
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	const { facts, failed } = useSetupFacts();
	const steps = useMemo(() => setupSteps(facts || UNREAD_SETUP_FACTS), [facts]);
	const next = facts ? nextSetupStep(steps) : null;
	const done = facts ? steps.filter((step) => step.state === "done").length : 0;
	const tab = setupTab(params?.get("tab"));

	useEffect(() => {
		posthog?.capture(CLIENT_EVENTS.GETTING_STARTED_PAGE_VISITED);
	}, [posthog]);

	const selectTab = (value: string) => {
		const query = new URLSearchParams(params?.toString() || "");
		query.set("tab", setupTab(value));
		router.replace(`${pathname}?${query.toString()}`, { scroll: false });
	};

	const tabs: { value: SetupTab; label: string }[] = [
		{ value: SETUP_TABS.everything, label: m.SETUP_TAB_EVERYTHING },
		{ value: SETUP_TABS.connect, label: m.SETUP_TAB_CONNECT },
		{ value: SETUP_TABS.guides, label: m.SETUP_TAB_GUIDES },
		{ value: SETUP_TABS.collector, label: m.SETUP_TAB_COLLECTOR },
		{ value: SETUP_TABS.logs, label: m.SETUP_TAB_LOGS },
		{ value: SETUP_TABS.browser, label: m.SETUP_TAB_BROWSER },
		{ value: SETUP_TABS.tools, label: m.SETUP_TAB_TOOLS },
		{ value: SETUP_TABS.cloud, label: m.SETUP_TAB_CLOUD },
	];

	const progress = !facts ? (failed ? m.SETUP_CHECK_FAILED : m.SETUP_STEP_CHECKING) : done === steps.length ? m.SETUP_ALL_DONE : m.SETUP_PROGRESS(done, steps.length);

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.SETUP_EYEBROW} title={m.SETUP_TITLE} description={m.SETUP_DESCRIPTION} icon={<Rocket className="h-4 w-4" />} tone={HEADER_TONE} />
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<section className="flex flex-col gap-2" aria-label={m.SETUP_PROGRESS_LABEL}>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<p className="text-xs font-medium text-stone-700 dark:text-stone-300" data-testid="setup-progress">
							{progress}
						</p>
						<Link href={COLLECTION_PATH} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
							<SlidersHorizontal className="h-3 w-3" />
							{m.SETUP_DEPLOYMENT_LINK}
						</Link>
					</div>
					{facts && failed ? <p className="text-xs text-amber-700 dark:text-amber-300">{m.SETUP_CHECK_FAILED}</p> : null}
					<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
						{steps.map((step) => (
							<StepTile key={step.id} step={step} facts={facts} next={step.id === next} />
						))}
					</div>
				</section>
				<Tabs value={tab} onValueChange={selectTab} className="flex flex-col gap-3">
					<TabsList className="h-auto w-fit flex-wrap justify-start">
						{tabs.map((t) => (
							<TabsTrigger key={t.value} value={t.value}>
								{t.label}
							</TabsTrigger>
						))}
					</TabsList>
					<TabsContent forceMount value={SETUP_TABS.everything} className={PANEL}>
						<InstallEverything facts={facts} failed={failed} />
					</TabsContent>
					<TabsContent forceMount value={SETUP_TABS.connect} className={PANEL}>
						<ConnectApp />
						<p className="text-xs text-stone-600 dark:text-stone-400">{m.SETUP_PRIVACY_NOTE}</p>
					</TabsContent>
					<TabsContent forceMount value={SETUP_TABS.guides} className={PANEL}>
						<SetupGuides />
					</TabsContent>
					<TabsContent forceMount value={SETUP_TABS.collector} className={PANEL}>
						<SetupCollector />
					</TabsContent>
					<TabsContent forceMount value={SETUP_TABS.logs} className={PANEL}>
						<SetupLogs />
					</TabsContent>
					<TabsContent forceMount value={SETUP_TABS.browser} className={PANEL}>
						<SetupBrowser />
					</TabsContent>
					<TabsContent forceMount value={SETUP_TABS.tools} className={PANEL}>
						<SetupTools />
					</TabsContent>
					<TabsContent forceMount value={SETUP_TABS.cloud} className={PANEL}>
						<SetupCloud />
					</TabsContent>
				</Tabs>
			</div>
		</div>
	);
}
