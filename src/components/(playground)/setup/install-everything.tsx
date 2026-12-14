"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, BookOpen, CheckCircle2, ChevronDown, ChevronRight, Circle, CircleHelp, CircleSlash, Clock, KeyRound, ScanEye } from "lucide-react";
import CodeBlock from "@/components/common/code-block";
import getMessage from "@/constants/messages";
import { useModuleAccess } from "@/features/module-access";
import { DOCS_BASE, KEY_PAGES, installLayers, installProgress, type InstallLayer, type InstallLayerState } from "@/lib/platform/connect/install-layers";
import { UNREAD_SETUP_FACTS, type SetupFacts } from "@/lib/platform/connect/setup-state";
import { cn } from "@/lib/utils";
import { availableWorkspaces } from "@/lib/workspaces/catalog";
import { heldWorkspaces, hrefForHolder } from "@/lib/workspaces/routes";
import { getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";

// SHIELD: install everything — one screen with every protection layer, in the
// order to install them: what each protects, whether it is installed in the
// current environment (the setup page's live facts, read per area with that
// area's own permission), its page, where its key is made and the command to
// paste. Like the Command Center it spans workspaces, so a row links to its
// page only when the person holds that page's workspace.

const ICON = "h-4 w-4 shrink-0";
const STATE_ICONS: Record<InstallLayerState | "loading", React.ReactNode> = {
	done: <CheckCircle2 className={cn(ICON, "text-emerald-600 dark:text-emerald-400")} />,
	waiting: <Clock className={cn(ICON, "text-amber-600 dark:text-amber-400")} />,
	todo: <Circle className={cn(ICON, "text-stone-400")} />,
	unknown: <CircleHelp className={cn(ICON, "text-stone-400")} />,
	unavailable: <CircleSlash className={cn(ICON, "text-stone-400")} />,
	unchecked: <ScanEye className={cn(ICON, "text-sky-600 dark:text-sky-400")} />,
	loading: <Circle className={cn(ICON, "animate-pulse text-stone-300 dark:text-stone-600")} />,
};
const STATE_TONE: Record<InstallLayerState | "loading", string> = {
	done: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
	waiting: "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
	todo: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
	unknown: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-400",
	unavailable: "bg-stone-100 text-stone-500 dark:bg-stone-800 dark:text-stone-500",
	unchecked: "bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300",
	loading: "bg-stone-100 text-stone-500 dark:bg-stone-800 dark:text-stone-400",
};
const LINK = "inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline";
const BODY = "text-xs text-stone-600 dark:text-stone-400";

/** SHIELD: workspace isolation — the link to a page, or null when its workspace is not held (as the Command Center does). */
function useHeldHref(): (href: string) => string | null {
	const access = useModuleAccess();
	const roleView = access.roleView ?? (access.auditor ? "auditor" : null);
	const held = useMemo(() => heldWorkspaces(availableWorkspaces({ holds: (module) => access.holds(module), roleView, granted: access.workspaces })), [access, roleView]);
	return useCallback((href: string) => hrefForHolder(held, href), [held]);
}

const day = (iso: string) => (Number.isFinite(new Date(iso).getTime()) ? new Date(iso).toISOString().slice(0, 10) : iso);

function layerDetail(layer: InstallLayer, facts: SetupFacts): string {
	const m = getMessage();
	if (layer.state === "unknown") return m.SETUP_STEP_UNKNOWN;
	if (layer.state === "unavailable") return m.INSTALL_DETAIL_UNAVAILABLE;
	switch (layer.id) {
		case "sdk":
			return m.INSTALL_DETAIL_SDK(layer.counts[0], layer.counts[1]);
		case "operator":
			return m.INSTALL_DETAIL_OPERATOR;
		case "patchFeed":
			return facts.patchFeed ? m.INSTALL_DETAIL_FEED(facts.patchFeed.version, day(facts.patchFeed.publishedAt), facts.autoPatch) : m.INSTALL_DETAIL_FEED_TODO;
		case "codingAgents":
			return m.INSTALL_DETAIL_CODING(layer.counts[0]);
		default: {
			const [one, many] = m.INSTALL_NOUNS[layer.id];
			return m.INSTALL_DETAIL_REPORTING(layer.counts[0], layer.counts[1], one, many);
		}
	}
}

function LayerRow({ layer, index, facts, open, onToggle, heldHref }: { layer: InstallLayer; index: number; facts: SetupFacts | null; open: boolean; onToggle: () => void; heldHref: (href: string) => string | null }) {
	const m = getMessage();
	const copy = m.INSTALL_LAYERS[layer.id];
	const state = facts ? layer.state : "loading";
	const detailHref = layer.href || null;
	const keyHref = layer.key ? heldHref(KEY_PAGES[layer.key]) : null;
	const stepsId = `install-steps-${layer.id}`;
	return (
		<li className="border-b border-stone-200 last:border-b-0 dark:border-stone-800" data-testid={`install-layer-${layer.id}`} data-state={state}>
			<div className="flex flex-col gap-2 p-3 md:flex-row md:items-start md:gap-4">
				<span className="w-5 shrink-0 pt-0.5 text-xs font-semibold tabular-nums text-stone-400">{index + 1}</span>
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<div className="flex flex-wrap items-center gap-2">
						{STATE_ICONS[state]}
						{detailHref ? (
							<Link href={detailHref} className="text-sm font-semibold text-stone-900 hover:underline dark:text-stone-100">
								{copy.title}
							</Link>
						) : (
							<span className="text-sm font-semibold text-stone-900 dark:text-stone-100">{copy.title}</span>
						)}
						<span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", STATE_TONE[state])} data-testid={`install-state-${layer.id}`}>
							{m.INSTALL_STATE_LABELS[state]}
						</span>
					</div>
					<p className={BODY}>{copy.protects}</p>
					<p className="text-xs text-stone-800 dark:text-stone-200" data-testid={`install-detail-${layer.id}`}>
						{facts ? layerDetail(layer, facts) : m.SETUP_STEP_CHECKING}
					</p>
					<div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
						<button type="button" className={LINK} aria-expanded={open} aria-controls={stepsId} onClick={onToggle}>
							{open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
							{m.INSTALL_SHOW_STEPS}
						</button>
						{layer.key && keyHref ? (
							<Link href={keyHref} className={LINK}>
								<KeyRound className="h-3 w-3" />
								{m.INSTALL_KEY_ACTIONS[layer.key]}
							</Link>
						) : null}
						{detailHref ? (
							<Link href={detailHref} className={LINK}>
								{m.INSTALL_OPEN}
								<ArrowRight className="h-3 w-3" />
							</Link>
						) : (
							<span className="text-xs text-stone-500 dark:text-stone-500">{m.INSTALL_NO_LINK}</span>
						)}
						<a href={`${DOCS_BASE}${layer.docsPath}`} target="_blank" rel="noreferrer" className={LINK}>
							<BookOpen className="h-3 w-3" />
							{m.INSTALL_GUIDE}
						</a>
					</div>
					{open ? (
						<div id={stepsId} className="mt-2 flex flex-col gap-3" data-testid={`install-steps-${layer.id}`}>
							{layer.id === "sdk" ? (
								<p className={BODY}>
									{m.INSTALL_SDK_LANGUAGES}{" "}
									{m.INSTALL_SDK_LANGUAGE_LINKS.map(([label, path], i) => (
										<span key={path}>
											{i > 0 ? " · " : ""}
											<a className="font-medium text-primary hover:underline" href={`${DOCS_BASE}${path}`} target="_blank" rel="noreferrer">
												{label}
											</a>
										</span>
									))}
								</p>
							) : null}
							{layer.snippets.map((snippet) => (
								<div key={snippet.id} className="flex flex-col gap-1">
									<span className="text-[11px] font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.INSTALL_SNIPPET_LABELS[snippet.id] ?? snippet.id}</span>
									<CodeBlock className="text-xs" code={snippet.code} language={snippet.language} />
								</div>
							))}
						</div>
					) : null}
				</div>
			</div>
		</li>
	);
}

export default function InstallEverything({ facts, failed }: { facts: SetupFacts | null; failed: boolean }) {
	const m = getMessage();
	const environment = useRootStore(getCurrentProjectEnvironment) || "production";
	const heldHref = useHeldHref();
	const [url, setUrl] = useState("https://app.shield360.ai");
	useEffect(() => setUrl(window.location.origin), []);
	// Each layer's page passes the held-workspace gate here, where the table is read.
	const layers = useMemo(() => installLayers(facts || UNREAD_SETUP_FACTS, { url, environment }).map((layer) => ({ ...layer, href: heldHref(layer.href) ?? "" })), [facts, url, environment, heldHref]);
	// The first row that needs doing opens by itself; the rest open on request.
	const firstToDo = facts ? (layers.find((layer) => layer.state === "todo" || layer.state === "waiting")?.id ?? null) : null;
	const [toggled, setToggled] = useState<Record<string, boolean>>({});
	const isOpen = (id: string) => toggled[id] ?? id === firstToDo;

	const { done, checkable } = installProgress(layers);
	const nothingYet = !!facts && layers.every((layer) => layer.state !== "done" && layer.state !== "waiting") && layers.some((layer) => layer.state === "todo");
	const summary = !facts ? (failed ? m.INSTALL_CHECK_FAILED : m.INSTALL_CHECKING) : nothingYet ? m.INSTALL_NOTHING_YET : done === checkable ? m.INSTALL_ALL_DONE : m.INSTALL_PROGRESS(done, checkable);

	return (
		<section className="flex flex-col gap-3 rounded-lg border border-stone-200 dark:border-stone-800" data-testid="install-everything" aria-label={m.INSTALL_TITLE}>
			<div className="flex flex-col gap-1 border-b border-stone-200 p-4 dark:border-stone-800">
				<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.INSTALL_TITLE}</h2>
				<p className={BODY}>{m.INSTALL_INTRO}</p>
				<p className={BODY}>{m.INSTALL_ENV_NOTE(environment)}</p>
				<p className="text-xs font-medium text-stone-800 dark:text-stone-200" data-testid="install-summary" role="status">
					{summary}
				</p>
				{facts && failed ? <p className="text-xs text-amber-700 dark:text-amber-300">{m.INSTALL_CHECK_FAILED}</p> : null}
			</div>
			<ol className="flex flex-col">
				{layers.map((layer, index) => (
					<LayerRow key={layer.id} layer={layer} index={index} facts={facts} open={isOpen(layer.id)} heldHref={heldHref} onToggle={() => setToggled((t) => ({ ...t, [layer.id]: !isOpen(layer.id) }))} />
				))}
			</ol>
		</section>
	);
}
