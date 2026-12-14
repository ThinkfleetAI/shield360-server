"use client";

/**
 * SHIELD: Engineering command center (/command) — the home a developer or
 * DevOps engineer opens to see how things are running and act. Six questions,
 * one section each, scanned top to bottom: how the app is running, its logs,
 * how the system performs, what would cause issues, which code needs fixing
 * and what code costs. One time picker for the page; the environment is the
 * header's. A row opens the side panel, whose actions stay inside Engineering.
 *
 * Three polls, each paused while the tab is hidden: "now" every 30 s, logs
 * every 15 s, "code" every 5 minutes (use-command-poll.ts). The routes decide
 * what the caller sees (role, module and workspace); this only shows it.
 */

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Gauge, RefreshCw } from "lucide-react";
import FeatureAccess from "@/components/rbac/feature-access";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { ButtonGroup, ButtonGroupItem } from "@/components/base/button-group/button-group";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import {
	DEFAULT_ENG_WINDOW,
	ENG_POLL_MS,
	ENG_SECTIONS,
	ENG_WINDOWS,
	engLogsPath,
	engSummaryPath,
	isEngWindow,
	type EngCodeSummary,
	type EngLogLevel,
	type EngLogs,
	type EngNowSummary,
	type EngWindow,
} from "@/lib/command/engineering/shared";
import { answers, isNewEnvironment, setupSteps, type QuestionAnswer } from "@/lib/command/engineering/view";
import { selectedEnvironment } from "@/lib/tenancy/active-environment";
import { getCurrentOrganisation } from "@/selectors/organisation";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { cx } from "@/utils/cx";
import { useCommandPoll, type CommandPoll } from "../use-command-poll";
import DetailPanel, { type EngSelection } from "./detail-panel";
import { Denied, ErrorNote, Loading, STATUS_BAR } from "./parts";
import { CodeSection, CostSection, HealthSection, LogsSection, PerformanceSection, RisksSection, sectionAnchor } from "./sections";
import SetupChecklist from "./setup-checklist";

const HEADER_TONE = "border-brand-200 bg-brand-50 text-brand-700 dark:border-brand-900 dark:bg-brand-950 dark:text-brand-300";

type PollState = "loading" | "ready" | "error" | "denied";
const stateOf = (poll: CommandPoll<unknown>): PollState =>
	poll.data ? "ready" : poll.status === "denied" || poll.status === "locked" ? "denied" : poll.status === "error" ? "error" : "loading";

/** The six answers at a glance; each opens its section. */
function AnswerStrip({ items }: { items: QuestionAnswer[] }) {
	const m = getMessage();
	return (
		<nav aria-label={m.ENG_CC_STRIP_LABEL}>
			<ol className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
				{items.map((a, i) => (
					<li key={a.section}>
						<Link
							href={sectionAnchor(a.section)}
							className="relative flex h-full flex-col gap-1 overflow-hidden rounded-lg border border-border-secondary bg-bg-primary py-2 pr-3 pl-4 shadow-xs hover:bg-bg-secondary"
						>
							<span aria-hidden className={cx("absolute inset-y-0 left-0 w-1", STATUS_BAR[a.status])} />
							<span className="text-xs font-medium text-tertiary">
								{i + 1}. {m.ENG_CC_SHORT_QUESTION[a.section]}
							</span>
							<span className="text-sm font-semibold text-text-primary">{m.ENG_CC_HEADLINE(a.section, a.state, a.figures)}</span>
						</Link>
					</li>
				))}
			</ol>
		</nav>
	);
}

function Toolbar({
	range,
	onWindow,
	environment,
	updatedAt,
	refreshing,
	onRefresh,
}: {
	range: EngWindow;
	onWindow: (w: EngWindow) => void;
	environment: string | undefined;
	updatedAt: number | null;
	refreshing: boolean;
	onRefresh: () => void;
}) {
	const m = getMessage();
	return (
		<div className="flex flex-wrap items-center gap-3">
			<ButtonGroup
				size="sm"
				selectionMode="single"
				disallowEmptySelection
				selectedKeys={[range]}
				onSelectionChange={(keys) => {
					const next = [...keys][0];
					if (isEngWindow(next)) onWindow(next);
				}}
				aria-label={m.ENG_CC_WINDOW_LABEL}
			>
				{ENG_WINDOWS.map((w) => (
					<ButtonGroupItem key={w} id={w}>
						{m.ENG_CC_WINDOW[w]}
					</ButtonGroupItem>
				))}
			</ButtonGroup>
			<span className="text-xs text-tertiary">{environment ? m.ENG_CC_ENVIRONMENT(environment) : m.ENG_CC_NO_ENVIRONMENT}</span>
			<span className="ml-auto text-xs text-tertiary tabular-nums" aria-live="polite">
				{updatedAt ? m.ENG_CC_UPDATED(new Date(updatedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" })) : null}
			</span>
			<Button size="sm" color="secondary" onClick={onRefresh} isDisabled={refreshing} iconLeading={<RefreshCw data-icon className={cx("size-4", refreshing && "animate-spin")} aria-hidden />}>
				{m.ENG_CC_REFRESH}
			</Button>
		</div>
	);
}

function Body() {
	const m = getMessage();
	const organisation = useRootStore(getCurrentOrganisation);
	const project = useRootStore(getCurrentProject);
	const currentEnvironment = useRootStore((state) => state.project.currentEnvironment);
	const environment = selectedEnvironment(project?.id, currentEnvironment);
	const resetKey = organisation?.id ? `${organisation.id}:${project?.id ?? ""}:${environment ?? ""}` : null;

	const [range, setWindow] = useState<EngWindow>(DEFAULT_ENG_WINDOW);
	const [level, setLevel] = useState<EngLogLevel>("error");
	const [service, setService] = useState<string | null>(null);
	const [selection, setSelection] = useState<EngSelection | null>(null);

	const now = useCommandPoll<EngNowSummary>(resetKey ? engSummaryPath("now", range) : null, resetKey, ENG_POLL_MS.now);
	// The other two wait for the first "now" answer in this environment: a refused role sends nothing more.
	const [openedFor, setOpenedFor] = useState<string | null>(null);
	useEffect(() => {
		if (resetKey && (now.status === "ready" || now.status === "error")) setOpenedFor(resetKey);
	}, [now.status, resetKey]);
	const open = Boolean(resetKey) && openedFor === resetKey && now.status !== "denied" && now.status !== "locked";
	const code = useCommandPoll<EngCodeSummary>(open ? engSummaryPath("code", range) : null, resetKey, ENG_POLL_MS.code);
	const logs = useCommandPoll<EngLogs>(open ? engLogsPath(range, level, service) : null, resetKey, ENG_POLL_MS.logs);

	const answered = useMemo(
		() => answers({ now: now.data, nowState: stateOf(now), code: code.data, codeState: stateOf(code), logs: logs.data, logsState: stateOf(logs) }),
		[now, code, logs]
	);
	const services = useMemo(() => (now.data?.health?.services ?? []).map((s) => s.service).filter((s) => s.length <= 200), [now.data]);

	if (!resetKey) return <Loading />;
	if (now.status === "denied" || now.status === "locked") {
		return (
			<div className="p-4">
				<Denied text={now.error || m.ENG_CC_DENIED} />
			</div>
		);
	}

	const refreshAll = () => {
		now.refresh();
		code.refresh();
		logs.refresh();
	};
	const updatedAt = [now.updatedAt, logs.updatedAt].filter((t): t is number => t !== null).sort((a, b) => b - a)[0] ?? null;
	const fresh = isNewEnvironment(now.data, code.data, logs.data);

	return (
		<div className="flex flex-col gap-4 p-4">
			<Toolbar range={range} onWindow={setWindow} environment={environment} updatedAt={updatedAt} refreshing={now.refreshing || logs.refreshing} onRefresh={refreshAll} />
			{!now.data && now.status === "error" ? <ErrorNote message={now.error || m.ENG_CC_ERROR_LOAD_FAILED} onRetry={now.refresh} /> : null}
			{fresh ? (
				<SetupChecklist steps={setupSteps(now.data, code.data, logs.data)} />
			) : (
				<>
					<AnswerStrip items={ENG_SECTIONS.map((s) => answered[s])} />
					<HealthSection poll={now} answer={answered.health} onSelect={setSelection} />
					<LogsSection poll={logs} answer={answered.logs} level={level} onLevel={setLevel} service={service} onService={setService} services={services} onSelect={setSelection} />
					<PerformanceSection poll={now} answer={answered.performance} onSelect={setSelection} />
					<RisksSection poll={now} answer={answered.risks} onSelect={setSelection} />
					<CodeSection poll={code} answer={answered.code} onSelect={setSelection} />
					<CostSection poll={code} answer={answered.cost} onSelect={setSelection} />
				</>
			)}
			<DetailPanel selection={selection} onClose={() => setSelection(null)} onChanged={now.refresh} />
		</div>
	);
}

export default function EngineeringCommandCenter() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-auto bg-bg-secondary">
			<FeaturePageHeader eyebrow={m.ENG_CC_EYEBROW} title={m.ENG_CC_TITLE} description={m.ENG_CC_PURPOSE} icon={<Gauge className="h-4 w-4" />} tone={HEADER_TONE} />
			<FeatureAccess access="command.read">
				<Body />
			</FeatureAccess>
		</div>
	);
}
