"use client";

/**
 * SHIELD: Application security — one app: an overview, then its Detections,
 * Logs, Vulnerabilities, Code findings and Protection. Each tab is the list
 * that owns the data, filtered to this app, never a copy; the tab mounts only
 * while open, so the logs' app lock lets go on leaving it.
 */

import { ArrowLeft, ShieldCheck } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import AgentScopeProvider from "@/components/(playground)/agents/agent-scope-provider";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import AllDetections from "@/components/(playground)/detections/all-detections";
import { useDetections } from "@/components/(playground)/detections/use-detections";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import IntermediateState from "@/components/(playground)/intermediate-state";
import RaspVulnerabilities from "@/components/(playground)/compliance/rasp-vulnerabilities";
import CodeFindings from "@/components/(playground)/security/code/code-findings";
import { CrossModulePanel } from "@/components/module-teaser";
import FeatureAccess from "@/components/rbac/feature-access";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import getMessage from "@/constants/messages";
import { APP_SECURITY_TABS, appSecurityTab, type AppSecurityPart, type AppSecurityTab, type ApplicationSecurityApp, type ApplicationSecurityList } from "@/lib/application-security/shared";
import { detectionsForApp, statusCounts, DETECTION_SOURCES } from "@/lib/detections/unified";
// SHIELD: app identity and the address's period.
import { detectionPeriodFromQuery, type DetectionRange } from "@/lib/detections/period";
import type { DetectionWindow } from "@/components/(playground)/detections/use-detections";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { useDynamicBreadcrumbs } from "@/utils/hooks/useBreadcrumbs";
import { when } from "@/components/(playground)/command/command-parts";
import AppContain from "./app-contain";
import AppProtection from "./app-protection";
// SHIELD: service level objectives — the app's SLOs on its page.
import AppSlos from "@/components/(playground)/slos/app-slos";
import { AppSecurityLoadState, Missing, MUTED, PartNotes, RuntimeMark, useApplicationSecurity, WafMark } from "./parts";

const LogExplorer = dynamic(() => import("@/components/(playground)/logs/log-explorer"), { loading: () => <IntermediateState type="loading" />, ssr: false });

const ALL_SOURCES = new Set(DETECTION_SOURCES);
const NO_SCAN = () => undefined;

function Fact({ label, children, note }: { label: string; children: React.ReactNode; note?: string | null }) {
	return (
		<div className="flex flex-wrap items-baseline justify-between gap-3 py-1.5 text-sm">
			<dt className="text-stone-500 dark:text-stone-400">{label}</dt>
			<dd className="flex items-center gap-2">
				{note ? <span className={MUTED}>{note}</span> : null}
				{children}
			</dd>
		</div>
	);
}

function Overview({ app, restricted, canContain, open, reload }: { app: ApplicationSecurityApp; restricted: AppSecurityPart[]; canContain: boolean; open: (tab: AppSecurityTab) => void; reload: () => void }) {
	const m = getMessage();
	const project = useRootStore(getCurrentProject);
	// SHIELD: the period the address asks for, as the Detections tab reads it.
	const [period, setPeriod] = useState<DetectionWindow | DetectionRange | null>(null);
	useEffect(() => {
		setPeriod(detectionPeriodFromQuery(globalThis.location?.search ?? "") ?? "7d");
	}, []);
	const found = useDetections(period ?? "7d", period ? project?.id ?? null : null, app.app);
	const detections = useMemo(() => statusCounts(detectionsForApp(found.items, app.aliases ?? app.app), { sources: ALL_SOURCES, severity: "all", query: "" }).open, [found.items, app.aliases, app.app]);
	const otherNames = (app.aliases?.names ?? []).filter((n) => n !== app.app).concat(app.aliases?.routes.filter((r) => r !== app.app && !app.aliases?.names.includes(r)) ?? []);
	const seen = (at: string | null | undefined) => (at ? m.APPSEC_LAST_SEEN(when(at)) : null);
	const missing = (part: AppSecurityPart) => <Missing restricted={restricted.includes(part)} />;
	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
				<Tile label={m.APPSEC_TILE_DETECTIONS} value={detections} tone="text-amber-600 dark:text-amber-400" onClick={() => open("detections")} />
				<Tile label={m.APPSEC_TILE_VULNERABILITIES} value={app.vulnerabilities?.open ?? 0} tone="text-amber-600 dark:text-amber-400" onClick={() => open("vulnerabilities")} />
				<Tile label={m.APPSEC_TILE_CODE} value={app.code?.open ?? 0} tone="text-amber-600 dark:text-amber-400" onClick={() => open("code")} />
			</div>
			<Panel
				title={m.APPSEC_OVERVIEW_PROTECTION}
				actions={
					<Button size="sm" variant="outline" onClick={() => open("protection")}>
						{m.APPSEC_TAB_LABELS.protection}
					</Button>
				}
			>
				<dl className="divide-y divide-stone-100 dark:divide-stone-800/60">
					<Fact label={m.APPSEC_FACT_WAF}>{app.waf ? <WafMark status={app.waf.status} /> : missing("waf")}</Fact>
					<Fact label={m.APPSEC_FACT_RUNTIME} note={seen(app.runtime?.lastSeen)}>
						{app.runtime ? <RuntimeMark status={app.runtime.status} /> : missing("runtime")}
					</Fact>
					<Fact label={m.APPSEC_FACT_GUARD} note={seen(app.guard?.lastSeen)}>
						{app.guard ? <span className="text-sm">{m.COMMAND_VIEW_GUARD_LABELS[app.guard.status]}</span> : missing("runtime")}
					</Fact>
					{/* SHIELD: app identity — the other names and Edge routes this page includes. */}
					{otherNames.length ? (
						<Fact label={m.APPSEC_FACT_ALIASES}>
							<span className="font-mono text-xs">{otherNames.join(", ")}</span>
						</Fact>
					) : null}
					{app.aliases?.sharedNames.length ? (
						<Fact label={m.APPSEC_FACT_SHARED}>
							<span className="font-mono text-xs">{app.aliases.sharedNames.join(", ")}</span>
						</Fact>
					) : null}
				</dl>
			</Panel>
			<AppContain app={app} canContain={canContain} onChanged={reload} />
			{/* SHIELD: service level objectives. */}
			<AppSlos app={app.app} />
			{app.agentKey ? (
				<Link href={`/agents/${encodeURIComponent(app.agentKey)}`} className="text-xs text-sky-700 hover:underline dark:text-sky-400">
					{m.APPSEC_OPEN_FULL_APP}
				</Link>
			) : null}
		</div>
	);
}

function TabBody({ tab, app, data, open, reload }: { tab: AppSecurityTab; app: ApplicationSecurityApp; data: ApplicationSecurityList; open: (tab: AppSecurityTab) => void; reload: () => void }) {
	const preset = useMemo(() => ({ app: app.app }), [app.app]);
	if (tab === "detections") {
		return (
			<CrossModulePanel api="/api/compliance/violations" what="app_detections">
				<AllDetections app={app.app} aliases={app.aliases} />
			</CrossModulePanel>
		);
	}
	if (tab === "logs") {
		return (
			<CrossModulePanel api="/api/telemetry/logs" what="telemetry">
				<FeatureAccess access="logs.read" requireProject>
					{/* "default": no environment lock, and the filter it clears comes back on leaving. */}
					<AgentScopeProvider serviceName={app.app} environment="default">
						<LogExplorer />
					</AgentScopeProvider>
				</FeatureAccess>
			</CrossModulePanel>
		);
	}
	if (tab === "vulnerabilities") {
		return (
			<FeatureAccess access="compliance.dataprotection.view" requireProject>
				<div className="flex flex-col gap-3">
					<div className="flex justify-end">
						<Filter />
					</div>
					<RaspVulnerabilities app={app.app} />
				</div>
			</FeatureAccess>
		);
	}
	if (tab === "code") {
		return (
			<FeatureAccess access="ai_security.read" requireProject>
				<CodeFindings scan={null} onClearScan={NO_SCAN} preset={preset} lockApp />
			</FeatureAccess>
		);
	}
	if (tab === "protection") return <AppProtection app={app} restricted={data.restricted} />;
	return <Overview app={app} restricted={data.restricted} canContain={data.canContain} open={open} reload={reload} />;
}

export default function AppDetail({ app }: { app: string }) {
	const m = getMessage();
	const router = useRouter();
	const params = useSearchParams();
	const tab = appSecurityTab(params?.get("tab"));
	const { load, reload, pending } = useApplicationSecurity(app);
	useDynamicBreadcrumbs({ title: app }, [app]);

	const open = useCallback(
		(next: AppSecurityTab) => {
			const query = new URLSearchParams(params?.toString() ?? "");
			if (next === "overview") query.delete("tab");
			else query.set("tab", next);
			const qs = query.toString();
			router.replace(qs ? `?${qs}` : "?", { scroll: false });
		},
		[params, router]
	);

	// SHIELD: app identity — an Edge route's or Edge name's address opens the service it stands for.
	const row = load.state === "ready" ? load.data.apps.find((a) => a.app === app) ?? (load.data.apps.length === 1 && load.data.apps[0].aliases?.names.includes(app) ? load.data.apps[0] : undefined) : undefined;
	useEffect(() => {
		if (row && row.app !== app) {
			const qs = params?.toString() ?? "";
			router.replace(`/application-security/${encodeURIComponent(row.app)}${qs ? `?${qs}` : ""}`, { scroll: false });
		}
	}, [row, app, params, router]);

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.APPSEC_TITLE}
				title={app}
				description={m.APPSEC_APP_PURPOSE}
				icon={<ShieldCheck className="h-4 w-4" />}
				leading={
					<Link href="/application-security" aria-label={m.APPSEC_BACK} title={m.APPSEC_BACK} className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-stone-200 text-stone-600 hover:bg-stone-100 dark:border-stone-800 dark:text-stone-300 dark:hover:bg-stone-800">
						<ArrowLeft className="h-3.5 w-3.5" />
					</Link>
				}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<FeatureAccess access="compliance.dataprotection.view" requireProject>
					{load.state !== "ready" ? (
						<AppSecurityLoadState load={load} pending={pending} onRetry={() => void reload()} />
					) : !row ? (
						<div className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">
							<p className="font-medium">{m.APPSEC_NOT_FOUND}</p>
							<p className="text-xs">{m.APPSEC_NOT_FOUND_HINT}</p>
							<Button size="sm" variant="outline" asChild>
								<Link href="/application-security">{m.APPSEC_BACK}</Link>
							</Button>
						</div>
					) : (
						<>
							<Tabs value={tab} onValueChange={(v) => open(appSecurityTab(v))}>
								<TabsList>
									{APP_SECURITY_TABS.map((t) => (
										<TabsTrigger key={t} value={t}>
											{m.APPSEC_TAB_LABELS[t]}
										</TabsTrigger>
									))}
								</TabsList>
							</Tabs>
							<PartNotes data={load.data} />
							<TabBody tab={tab} app={row} data={load.data} open={open} reload={() => void reload()} />
						</>
					)}
				</FeatureAccess>
			</section>
		</div>
	);
}
