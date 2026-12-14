"use client";

/**
 * SHIELD: WAF & RASP — the top of the page and the Apps tab. Status tiles that
 * filter the list, what each layer protects, one row per app with each layer's
 * value, where it comes from and whether it is in force, and one app's path
 * from nothing to block. Nothing here claims protection for a layer that is
 * not reporting. Every change goes through the existing routes.
 */

import Link from "next/link";
import { useState } from "react";
import { Check, Circle } from "lucide-react";
import { ValueTile } from "@/components/(playground)/compliance/parts";
import { RouteBlockButton } from "@/components/(playground)/detections/edge-rule-actions";
import FeatureAccess from "@/components/rbac/feature-access";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import { appsInView, type ProtectionApp, type ProtectionApply, type ProtectionOverview, type ProtectionView } from "@/lib/security/protection/shared";
import { RASP_DOCS_URL, WAF_RASP_TABS, wafRaspAppLink, wafRaspTabLink } from "@/lib/security/waf-rasp-links";
import { formatDateTime } from "@/utils/date";

const HINT = "text-xs text-stone-500 dark:text-stone-400";
const LINK = "text-xs text-sky-700 hover:underline dark:text-sky-400";
const WARN = "rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300";

const APPLY_TONE: Record<ProtectionApply, string> = {
	applied: "text-emerald-700 dark:text-emerald-400",
	pending: "text-amber-700 dark:text-amber-400",
	unconfirmed: "text-stone-500 dark:text-stone-400",
	local: "text-stone-500 dark:text-stone-400",
	not_reachable: "text-red-600 dark:text-red-400",
	not_enrolled: "text-red-600 dark:text-red-400",
};

export function ProtectionTiles({ overview, view, onView }: { overview: ProtectionOverview; view: ProtectionView; onView: (view: ProtectionView) => void }) {
	const m = getMessage();
	const { totals } = overview;
	const tiles: { view: ProtectionView; label: string; value: string }[] = [
		{ view: "protected", label: m.WAF_RASP_TILE_PROTECTED, value: totals.protected.toLocaleString() },
		{ view: "monitor", label: m.WAF_RASP_TILE_MONITOR, value: totals.monitor.toLocaleString() },
		{ view: "block", label: m.WAF_RASP_TILE_BLOCK, value: totals.block.toLocaleString() },
		{ view: "not_reporting", label: m.WAF_RASP_TILE_NOT_REPORTING, value: totals.notReporting.toLocaleString() },
		{ view: "blocks", label: m.WAF_RASP_TILE_BLOCKS, value: overview.activityRead ? totals.blocks24h.toLocaleString() : m.WAF_RASP_UNKNOWN },
	];
	return (
		<div className="grid grid-cols-2 gap-3 md:grid-cols-5">
			{tiles.map((t) => (
				<ValueTile key={t.view} label={t.label} value={t.value} pressed={view === t.view} onClick={() => onView(view === t.view ? "all" : t.view)} />
			))}
		</div>
	);
}

/** Which layer protects what, in plain words. */
export function LayerGuide() {
	const m = getMessage();
	return (
		<dl className="grid gap-1 text-xs text-stone-600 sm:grid-cols-2 dark:text-stone-300">
			<div>
				<dt className="inline font-medium text-stone-900 dark:text-stone-100">{m.WAF_RASP_LAYER_WAF}: </dt>
				<dd className="inline">{m.WAF_RASP_LAYER_WAF_HINT}</dd>
			</div>
			<div>
				<dt className="inline font-medium text-stone-900 dark:text-stone-100">{m.WAF_RASP_LAYER_RASP}: </dt>
				<dd className="inline">{m.WAF_RASP_LAYER_RASP_HINT}</dd>
			</div>
		</dl>
	);
}

function LayerCell({ value, source, apply, lastReported }: { value: string; source: string | null; apply: ProtectionApply | null; lastReported: string | null }) {
	const m = getMessage();
	return (
		<div className="min-w-36 space-y-0.5">
			<div className="text-sm font-medium text-stone-900 dark:text-stone-100">{value}</div>
			{source ? <div className={HINT}>{source}</div> : null}
			{apply ? <div className={`text-xs ${APPLY_TONE[apply]}`}>{m.WAF_RASP_APPLY[apply]}</div> : null}
			{lastReported ? <div className={HINT}>{m.WAF_RASP_LAST_REPORTED(formatDateTime(lastReported))}</div> : null}
		</div>
	);
}

function WafCell({ app }: { app: ProtectionApp }) {
	const m = getMessage();
	if (!app.waf) return <span className={HINT}>{m.WAF_RASP_NO_ACCESS}</span>;
	return <LayerCell value={m.WAF_RASP_WAF_VALUES[app.waf.effective]} source={app.waf.source ? m.WAF_RASP_WAF_SOURCES[app.waf.source] : null} apply={app.waf.apply} lastReported={app.waf.lastReported} />;
}

function RaspCell({ app }: { app: ProtectionApp }) {
	const m = getMessage();
	if (!app.rasp) return <span className={HINT}>{m.WAF_RASP_NO_ACCESS}</span>;
	return <LayerCell value={m.WAF_RASP_RASP_VALUES[app.rasp.effective]} source={app.rasp.source ? m.WAF_RASP_RASP_SOURCES[app.rasp.source] : null} apply={app.rasp.apply} lastReported={app.rasp.lastReported} />;
}

function Step({ done, title, children }: { done: boolean; title: string; children?: React.ReactNode }) {
	return (
		<li className="flex items-start gap-2">
			{done ? <Check className="mt-0.5 size-4 text-emerald-600 dark:text-emerald-400" aria-hidden /> : <Circle className="mt-0.5 size-4 text-stone-400" aria-hidden />}
			<div className="min-w-0 flex-1 space-y-1">
				<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{title}</p>
				{children}
			</div>
		</li>
	);
}

/** One app, from no protection to block: what is done, and the next step. */
export function AppPath({ app, onChanged }: { app: ProtectionApp; onChanged: () => void }) {
	const m = getMessage();
	const routes = app.waf?.routes ?? [];
	const edgeLive = routes.some((r) => r.apply !== "not_reachable" && r.apply !== "not_enrolled");
	const raspReporting = Boolean(app.rasp && app.rasp.apply !== null && app.rasp.apply !== "not_reachable");
	const blocking = routes.some((r) => r.mode === "block") || app.rasp?.effective === "block" || app.rasp?.effective === "partial";
	const review = `/compliance/rasp-decisions?app=${encodeURIComponent(app.app)}`;
	return (
		<section aria-label={m.WAF_RASP_PATH_TITLE(app.app)} className="w-full space-y-3 rounded-md border border-stone-200 p-3 dark:border-stone-800">
			<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.WAF_RASP_PATH_TITLE(app.app)}</h2>
			<ol className="space-y-3">
				<Step done={edgeLive} title={m.WAF_RASP_STEP_EDGE}>
					{edgeLive ? null : (
						<>
							<p className={HINT}>{m.WAF_RASP_STEP_EDGE_HINT}</p>
							<Link href={wafRaspTabLink(WAF_RASP_TABS.edge)} className={LINK}>
								{m.WAF_RASP_STEP_EDGE_LINK}
							</Link>
						</>
					)}
				</Step>
				<Step done={raspReporting} title={m.WAF_RASP_STEP_RASP}>
					{raspReporting ? null : (
						<>
							<p className={HINT}>{m.WAF_RASP_STEP_RASP_HINT}</p>
							<div className="flex flex-wrap gap-3">
								<Link href="/connect" className={LINK}>
									{m.WAF_RASP_STEP_RASP_CONNECT}
								</Link>
								<a href={RASP_DOCS_URL} target="_blank" rel="noreferrer" className={LINK}>
									{m.WAF_RASP_STEP_RASP_DOCS}
								</a>
							</div>
						</>
					)}
				</Step>
				<Step done={blocking || app.wouldBlock24h > 0} title={m.WAF_RASP_STEP_REVIEW}>
					<p className={HINT}>{m.WAF_RASP_WOULD_BLOCK(app.wouldBlock24h)}</p>
					{app.wouldBlock24h > 0 ? (
						<Link href={review} className={LINK}>
							{m.WAF_RASP_REVIEW_DECISIONS}
						</Link>
					) : null}
				</Step>
				<Step done={blocking} title={m.WAF_RASP_STEP_BLOCK}>
					{routes.filter((r) => r.mode !== "block" && r.mode !== "off" && r.apply !== "not_reachable" && r.apply !== "not_enrolled").map((r) => (
						<FeatureAccess key={r.route} access="collector.manage" hideWhenDenied>
							<RouteBlockButton route={r.route} onChanged={onChanged} />
						</FeatureAccess>
					))}
					<Link href={wafRaspAppLink(app.app)} className={LINK}>
						{m.WAF_RASP_STEP_BLOCK_RASP}
					</Link>
				</Step>
			</ol>
		</section>
	);
}

export default function AppsTab({ overview, view, app, onSelectApp, onChanged }: { overview: ProtectionOverview; view: ProtectionView; app: string; onSelectApp: (app: string) => void; onChanged: () => void }) {
	const m = getMessage();
	const [showAll, setShowAll] = useState(false);
	const rows = appsInView(overview.apps, view);
	const selected = overview.apps.find((a) => a.app === app) ?? null;
	const limit = 100;
	const shown = showAll ? rows : rows.slice(0, limit);
	return (
		<>
			{overview.unenrolled.length > 0 ? (
				<div role="alert" className={WARN}>
					<p className="font-medium">{m.WAF_RASP_UNENROLLED(overview.unenrolled.map((u) => u.name))}</p>
					<p className="text-xs">{m.WAF_RASP_UNENROLLED_FIX}</p>
					<Link href={wafRaspTabLink(WAF_RASP_TABS.edge)} className="text-xs underline underline-offset-2">
						{m.WAF_RASP_STEP_EDGE_LINK}
					</Link>
				</div>
			) : null}
			{overview.unavailable.length > 0 ? <p className={WARN}>{m.WAF_RASP_PARTS_UNAVAILABLE}</p> : null}
			{!overview.activityRead ? <p className={HINT}>{m.WAF_RASP_ACTIVITY_UNREAD}</p> : null}

			{selected ? <AppPath app={selected} onChanged={onChanged} /> : null}

			{rows.length === 0 ? (
				<p className={HINT}>{overview.apps.length ? m.WAF_RASP_VIEW_EMPTY : m.WAF_RASP_NO_APPS}</p>
			) : (
				<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
					<Table className="text-xs">
						<TableHeader>
							<TableRow>
								<TableHead>{m.WAF_RASP_COL_APP}</TableHead>
								<TableHead>{m.WAF_RASP_COL_STATUS}</TableHead>
								<TableHead>{m.WAF_RASP_LAYER_WAF}</TableHead>
								<TableHead>{m.WAF_RASP_LAYER_RASP}</TableHead>
								<TableHead>{m.WAF_RASP_COL_24H}</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{shown.map((a) => (
								<TableRow key={a.app} data-testid="waf-rasp-app" data-state={a.app === app ? "selected" : undefined} className="align-top">
									<TableCell>
										<button type="button" className="text-left text-sm font-medium text-sky-700 hover:underline dark:text-sky-400" aria-label={m.WAF_RASP_OPEN_APP_LABEL(a.app)} onClick={() => onSelectApp(a.app)}>
											{a.app}
										</button>
									</TableCell>
									<TableCell>{m.WAF_RASP_OVERALL[a.overall]}</TableCell>
									<TableCell>
										<WafCell app={a} />
									</TableCell>
									<TableCell>
										<RaspCell app={a} />
									</TableCell>
									<TableCell className="whitespace-nowrap">
										{overview.activityRead ? (
											<>
												<div>{m.WAF_RASP_BLOCKED(a.blocked24h)}</div>
												<div className={HINT}>{m.WAF_RASP_WOULD_BLOCK_SHORT(a.wouldBlock24h)}</div>
											</>
										) : (
											m.WAF_RASP_UNKNOWN
										)}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</div>
			)}
			{rows.length > limit && !showAll ? (
				<Button size="sm" variant="outline" onClick={() => setShowAll(true)}>
					{m.WAF_RASP_SHOW_ALL(rows.length)}
				</Button>
			) : null}
			<p className={HINT}>{m.WAF_RASP_SOURCES_NOTE}</p>
		</>
	);
}
