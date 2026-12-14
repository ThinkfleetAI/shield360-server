"use client";

import { useEffect, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { usePostHog } from "posthog-js/react";
import ObservabilitySignalList from "@/components/(playground)/observability/signal-list";
import type { ObservabilitySignalConfig } from "@/components/(playground)/observability/registry";
import TraceExplorer from "@/components/(playground)/traces/trace-explorer";
import LogExplorer from "@/components/(playground)/logs/log-explorer";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import AgentScopeProvider from "@/components/(playground)/agents/agent-scope-provider";
import AppPicker, { APPS_URL } from "@/components/(playground)/apm/app-picker";
import { useApm } from "@/components/(playground)/apm/use-apm";
import { CLIENT_EVENTS } from "@/constants/events";
import getMessage from "@/constants/messages";
import { useCrossModuleLock } from "@/components/module-teaser";
import type { ServiceRow, ServicesOverview } from "@/lib/apm/shared";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

// SHIELD: one signal's page — header, app scope and list — shared by the
// Telemetry hub and the Logs home, so a list has one implementation wherever
// it lives.

function SignalBody({ config }: { config: ObservabilitySignalConfig }) {
	if (config.key === "traces") return <TraceExplorer key="traces" />;
	if (config.key === "logs") return <LogExplorer key="logs" />;
	return <ObservabilitySignalList key={config.key} config={config} />;
}

export default function SignalPage({
	config,
	path,
	description,
	actions,
	title,
	toolbar,
	children,
}: {
	config: ObservabilitySignalConfig;
	/** The page's own path: the app scope stays on it. */
	path: string;
	description: string;
	actions?: ReactNode;
	/** SHIELD: unified explore — the page's own title (the signal's label by default). */
	title?: string;
	/** SHIELD: unified explore — a row under the header (tabs, an explainer). */
	toolbar?: ReactNode;
	/** SHIELD: unified explore — the body instead of the signal's own list, inside the app scope. */
	children?: ReactNode;
}) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const searchParams = useSearchParams();
	const router = useRouter();
	const posthog = usePostHog();
	const Icon = config.icon;
	// SHIELD: app scope — kept in the URL, so it survives tab changes and links.
	const app = searchParams.get("app")?.trim().slice(0, 256) || null;
	// SHIELD: logs — /logs opens with Security alone, but the picker's list
	// (/api/telemetry/services) stays Observability's, so it is left out.
	const appsLocked = useCrossModuleLock(APPS_URL, "GET");
	const apps = useApm<ServicesOverview>(app && !appsLocked ? APPS_URL : null);
	const appKey = apps.data?.services.find((s) => s.service === app)?.agentKey;
	const setApp = (row: ServiceRow | null) => {
		const params = new URLSearchParams(searchParams.toString());
		if (row) params.set("app", row.service);
		else params.delete("app");
		params.delete("selected");
		const query = params.toString();
		router.replace(query ? `${path}?${query}` : path, { scroll: false });
	};

	useEffect(() => {
		posthog?.capture(CLIENT_EVENTS.OBSERVABILITY_PAGE_VISITED, {
			tab: config.key,
		});
	}, [config.key, posthog]);

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={getMessage().SIDEBAR_MONITOR}
				title={title || config.label}
				description={description}
				icon={<Icon className="h-4 w-4" />}
				tone={config.tone}
				actions={actions}
			/>
			{toolbar}
			{/* SHIELD: app scope — every list below reads only this app's rows while one is picked. */}
			<div className={`${appsLocked && !app ? "hidden" : "flex"} flex-wrap items-center gap-2 border-b border-stone-200 bg-white px-4 py-2 dark:border-stone-800 dark:bg-stone-950`}>
				<span className="text-xs font-medium text-stone-500 dark:text-stone-400">{getMessage().APP_SCOPE_LABEL}</span>
				{appsLocked ? null : <AppPicker value={app} onChange={setApp} />}
				{app ? (
					<>
						<span className="text-xs text-stone-500 dark:text-stone-400">{getMessage().APP_SCOPE_SHOWING(app)}</span>
						{appKey && inWorkspace(`/agents/${appKey}?from=telemetry&tab=performance`) ? (
							<Link href={inWorkspace(`/agents/${appKey}?from=telemetry&tab=performance`)!} className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
								{getMessage().APP_SCOPE_OPEN}
							</Link>
						) : null}
						<button type="button" onClick={() => setApp(null)} className="text-xs text-stone-500 hover:underline dark:text-stone-400">
							{getMessage().APP_SCOPE_CLEAR}
						</button>
					</>
				) : null}
			</div>
			<section className="min-h-0 flex-1 overflow-auto bg-white p-4 dark:bg-stone-950">
				{app ? (
					<AgentScopeProvider key={app} serviceName={app}>
						{children ?? <SignalBody config={config} />}
					</AgentScopeProvider>
				) : (
					children ?? <SignalBody config={config} />
				)}
			</section>
		</div>
	);
}
