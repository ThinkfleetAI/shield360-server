"use client";

/**
 * SHIELD: Application security — every app of the current environment and how
 * it is protected. The protection, vulnerability and code columns come from
 * /api/application-security; open detections are counted from the reads
 * /detections makes, so each number is the tab it opens. Presentation only.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Tile } from "@/components/(playground)/compliance/parts";
import { useDetections } from "@/components/(playground)/detections/use-detections";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import ConnectAppButton from "@/components/(playground)/workspaces/drawers/connect-app-sheet";
import { appSecurityHref, isUnprotected, type AppSecurityPart, type AppSecurityTab, type ApplicationSecurityApp, type ApplicationSecurityList } from "@/lib/application-security/shared";
import { DETECTION_SOURCES, openDetectionCount, openDetectionsByApp } from "@/lib/detections/unified";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { AppSecurityLoadState, Missing, MUTED, PartNotes, RuntimeMark, useApplicationSecurity, WafMark } from "./parts";

type View = "all" | "unprotected" | "detections" | "vulnerabilities" | "code";

function CountLink({ app, tab, value, label }: { app: string; tab: AppSecurityTab; value: number; label: string }) {
	if (!value) return <span className="tabular-nums text-stone-400 dark:text-stone-500">0</span>;
	return (
		<Link href={appSecurityHref(app, tab)} aria-label={`${label}: ${value}`} onClick={(e) => e.stopPropagation()} className="font-medium tabular-nums text-sky-700 hover:underline dark:text-sky-400">
			{value.toLocaleString()}
		</Link>
	);
}

function AppsTable({ apps, detections, data }: { apps: ApplicationSecurityApp[]; detections: (app: string) => number | null; data: ApplicationSecurityList }) {
	const m = getMessage();
	const router = useRouter();
	const missing = (part: AppSecurityPart) => <Missing restricted={data.restricted.includes(part)} />;
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<Table className="text-xs">
				<TableHeader>
					<TableRow>
						<TableHead>{m.APPSEC_COL_APP}</TableHead>
						<TableHead>{m.APPSEC_COL_WAF}</TableHead>
						<TableHead>{m.APPSEC_COL_RUNTIME}</TableHead>
						<TableHead>{m.APPSEC_COL_DETECTIONS}</TableHead>
						<TableHead>{m.APPSEC_COL_VULNERABILITIES}</TableHead>
						<TableHead>{m.APPSEC_COL_CODE}</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{apps.map((a) => {
						const open = detections(a.app);
						return (
							<TableRow key={a.app} data-testid="application-security-row" className="cursor-pointer" onClick={() => router.push(appSecurityHref(a.app))}>
								<TableCell>
									<Link href={appSecurityHref(a.app)} aria-label={m.APPSEC_OPEN_APP(a.app)} onClick={(e) => e.stopPropagation()} className="font-medium text-sky-700 hover:underline dark:text-sky-400">
										{a.app}
									</Link>
								</TableCell>
								<TableCell>{a.waf ? <WafMark status={a.waf.status} /> : missing("waf")}</TableCell>
								<TableCell>{a.runtime ? <RuntimeMark status={a.runtime.status} /> : missing("runtime")}</TableCell>
								<TableCell>{open === null ? <span className={MUTED}>—</span> : <CountLink app={a.app} tab="detections" value={open} label={m.APPSEC_COL_DETECTIONS} />}</TableCell>
								<TableCell>
									{a.vulnerabilities ? <CountLink app={a.app} tab="vulnerabilities" value={a.vulnerabilities.open} label={m.APPSEC_COL_VULNERABILITIES} /> : missing("vulnerabilities")}
								</TableCell>
								<TableCell>{a.code ? <CountLink app={a.app} tab="code" value={a.code.open} label={m.APPSEC_COL_CODE} /> : missing("code")}</TableCell>
							</TableRow>
						);
					})}
				</TableBody>
			</Table>
		</div>
	);
}

export default function AppsList() {
	const m = getMessage();
	const project = useRootStore(getCurrentProject);
	const { load, reload, pending } = useApplicationSecurity();
	const found = useDetections("7d", project?.id ?? null);
	const [view, setView] = useState<View>("all");
	const [query, setQuery] = useState("");

	const openByApp = useMemo(() => openDetectionsByApp(found.items), [found.items]);
	// Nothing to count from until a source answers; a source that is hidden or failed is said on /detections.
	const anySource = DETECTION_SOURCES.some((s) => found.sources[s].status === "ok");
	// SHIELD: app identity — counted under every name the app goes by.
	const aliasesOf = new Map(load.state === "ready" ? load.data.apps.map((a) => [a.app, a.aliases] as const) : []);
	const openDetections = (app: string) => (anySource ? openDetectionCount(openByApp, aliasesOf.get(app) ?? app) : null);

	if (load.state !== "ready") return <AppSecurityLoadState load={load} pending={pending} onRetry={() => void reload()} />;
	const data = load.data;
	const { apps } = data;

	if (!apps.length) {
		return (
			<div className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">
				<p className="font-medium">{m.APPSEC_EMPTY}</p>
				<p className="text-xs">{m.APPSEC_EMPTY_HINT}</p>
				{/* SHIELD: workspace isolation — connecting an app is Engineering's setup page; here it opens in a panel. */}
				<ConnectAppButton variant="default" />
			</div>
		);
	}

	const inView: Record<View, (a: ApplicationSecurityApp) => boolean> = {
		all: () => true,
		unprotected: isUnprotected,
		detections: (a) => (openDetections(a.app) ?? 0) > 0,
		vulnerabilities: (a) => (a.vulnerabilities?.open ?? 0) > 0,
		code: (a) => (a.code?.open ?? 0) > 0,
	};
	const total = (value: (a: ApplicationSecurityApp) => number) => apps.reduce((sum, a) => sum + value(a), 0);
	const tile = (next: View) => ({ onClick: () => setView((v) => (v === next ? "all" : next)), pressed: view === next });

	const needle = query.trim().toLowerCase();
	const weight = (a: ApplicationSecurityApp) => (openDetections(a.app) ?? 0) + (a.vulnerabilities?.open ?? 0) + (a.code?.open ?? 0);
	const shown = apps.filter((a) => inView[view](a) && (!needle || a.app.toLowerCase().includes(needle))).sort((a, b) => weight(b) - weight(a) || a.app.localeCompare(b.app));

	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-2 gap-3 md:grid-cols-5">
				<Tile label={m.APPSEC_TILE_APPS} value={apps.length} {...tile("all")} />
				<Tile label={m.APPSEC_TILE_UNPROTECTED} value={apps.filter(isUnprotected).length} hint={m.APPSEC_TILE_UNPROTECTED_HINT} tone="text-red-600 dark:text-red-400" {...tile("unprotected")} />
				<Tile label={m.APPSEC_TILE_DETECTIONS} value={total((a) => openDetections(a.app) ?? 0)} tone="text-amber-600 dark:text-amber-400" {...tile("detections")} />
				<Tile label={m.APPSEC_TILE_VULNERABILITIES} value={total((a) => a.vulnerabilities?.open ?? 0)} tone="text-amber-600 dark:text-amber-400" {...tile("vulnerabilities")} />
				<Tile label={m.APPSEC_TILE_CODE} value={total((a) => a.code?.open ?? 0)} tone="text-amber-600 dark:text-amber-400" {...tile("code")} />
			</div>
			<PartNotes data={data} />
			<div className="flex flex-wrap items-center gap-3">
				<Input aria-label={m.APPSEC_SEARCH} placeholder={m.APPSEC_SEARCH} value={query} onChange={(e) => setQuery(e.target.value)} className="h-9 w-56" />
				<span className={MUTED}>{m.APPSEC_DETECTIONS_NOTE}</span>
			</div>
			{shown.length ? (
				<AppsTable apps={shown} detections={openDetections} data={data} />
			) : (
				<div className="flex items-center gap-3 rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">
					{m.APPSEC_FILTERED_EMPTY}
					<Button
						size="sm"
						variant="outline"
						onClick={() => {
							setView("all");
							setQuery("");
						}}
					>
						{m.APPSEC_CLEAR_FILTER}
					</Button>
				</div>
			)}
		</div>
	);
}
