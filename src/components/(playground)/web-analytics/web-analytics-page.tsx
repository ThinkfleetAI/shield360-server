"use client";

/**
 * SHIELD: Monitoring → Websites → Web analytics. Visitors, page views,
 * engaged time and bounce rate; pages with their section funnels;
 * acquisition; audience; and visitors, each down to a timeline of page views
 * (and, for an address, the Edge requests and RASP findings it sent). Built
 * on the Web SDK's browser.page_view summary and one identity per visitor:
 * consent-free identifiers always, the visitor id and fingerprint only when
 * the browser sent them with consent. Every tile, chart point, bar and row
 * opens the next level; the Visitors list's drill filter and a page's
 * sessions order stay in the URL. Presentation only: the routes check
 * the caller's permission and current environment.
 */

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { BarChart3 } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import getMessage from "@/constants/messages";
import { parseWaFilter, WA_FILTER_KEYS, waFilterEntries, type WaFilter, type WaFilterKey } from "@/lib/platform/web-analytics/filters";
import { isSubjectKind, isWaRange, isWaSessionSort, WA_DEFAULT_RANGE, WA_RANGES, type Subject, type WaRange, type WaSessionSort } from "@/lib/platform/web-analytics/shared";
import { BUTTON_OFF, BUTTON_ON } from "./parts";
import WaOverviewTab from "./wa-overview";
import { WaAcquisitionTab, WaAudienceTab } from "./wa-acquisition";
import { WaPageDetailView, WaPagesTab } from "./wa-pages";
import { WaTimelineView, WaVisitorsTab } from "./wa-visitors";

const TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";
const WA_TABS = ["overview", "pages", "acquisition", "audience", "visitors"] as const;
type Tab = (typeof WA_TABS)[number];
const isTab = (v: unknown): v is Tab => typeof v === "string" && (WA_TABS as readonly string[]).includes(v);


export default function WebAnalyticsPage() {
	const m = getMessage();
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	const rangeParam = params?.get("range");
	const range: WaRange = isWaRange(rangeParam) ? rangeParam : WA_DEFAULT_RANGE;
	const tabParam = params?.get("tab");
	const tab: Tab = isTab(tabParam) ? tabParam : "overview";
	const page = params?.get("path") || null;
	const kind = params?.get("kind");
	const value = params?.get("value");
	const subject: Subject | null = isSubjectKind(kind) && value ? { kind, value, ...(params?.get("ip") ? { ip: params.get("ip") as string } : {}) } : null;
	const sortParam = params?.get("sort");
	const sort: WaSessionSort = isWaSessionSort(sortParam) ? sortParam : "recent";
	// The Visitors list's drill filter lives in the URL; a malformed one is dropped (and said so).
	const parsedFilter = parseWaFilter(params ?? new URLSearchParams());
	const filter: WaFilter = parsedFilter.ok ? parsedFilter.filter : {};

	const go = (changes: Record<string, string | null>) => {
		const q = new URLSearchParams(params?.toString() || "");
		for (const [k, v] of Object.entries(changes)) {
			if (v === null) q.delete(k);
			else q.set(k, v);
		}
		router.replace(`${pathname}?${q.toString()}`, { scroll: false });
	};
	const clearFilter = Object.fromEntries(WA_FILTER_KEYS.map((k) => [k, null])) as Record<WaFilterKey, null>;
	const clearDetail = { path: null, kind: null, value: null, ip: null, sort: null };
	const openTab = (t: Tab) => go({ ...clearDetail, ...clearFilter, tab: t === "overview" ? null : t });
	const openPage = (path: string) => go({ ...clearDetail, tab: "pages", path });
	const openSubject = (s: Subject) => go({ ...clearDetail, tab: "visitors", kind: s.kind, value: s.value, ip: s.ip ?? null });
	/** A chart, tile or row drilling into the Visitors list, narrowed to what it counted. */
	const openVisitors = (f: WaFilter) => go({ ...clearDetail, ...clearFilter, tab: "visitors", ...Object.fromEntries(waFilterEntries(f)) });

	let body: React.ReactNode;
	if (tab === "pages" && page) body = <WaPageDetailView key={`${page}|${range}`} path={page} range={range} sort={sort} onSort={(s) => go({ sort: s === "recent" ? null : s })} onBack={() => go({ path: null, sort: null })} onOpenSubject={openSubject} />;
	else if (tab === "visitors" && subject) body = <WaTimelineView key={`${subject.kind}|${subject.value}|${subject.ip ?? ""}|${range}`} subject={subject} range={range} onBack={() => go(clearDetail)} onOpenSubject={openSubject} />;
	else if (tab === "pages") body = <WaPagesTab range={range} onOpenPage={openPage} />;
	else if (tab === "acquisition") body = <WaAcquisitionTab range={range} onOpenVisitors={openVisitors} />;
	else if (tab === "audience") body = <WaAudienceTab range={range} onOpenVisitors={openVisitors} />;
	else if (tab === "visitors")
		body = <WaVisitorsTab range={range} filter={filter} filterInvalid={!parsedFilter.ok} onRemoveFilter={(k) => go({ [k]: null })} onClearFilters={() => go(clearFilter)} onOpenSubject={openSubject} />;
	else body = <WaOverviewTab range={range} onOpen={openTab} onOpenVisitors={openVisitors} />;

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_TELEMETRY}
				title={m.WA_TITLE}
				description={m.WA_DESCRIPTION}
				icon={<BarChart3 className="h-4 w-4" />}
				tone={TONE}
				actions={
					<div className="flex gap-1" role="tablist" aria-label={m.WA_RANGE_LABEL}>
						{WA_RANGES.map((r) => (
							<button key={r} type="button" role="tab" aria-selected={range === r} onClick={() => go({ range: r })} className={`rounded-md border px-2 py-1 text-xs ${range === r ? BUTTON_ON : BUTTON_OFF}`}>
								{m.WA_RANGE_LABELS[r]}
							</button>
						))}
					</div>
				}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<div className="flex flex-wrap gap-1" role="tablist" aria-label={m.WA_TITLE}>
					{WA_TABS.map((t) => (
						<button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => openTab(t)} className={`rounded-md border px-3 py-1 text-sm ${tab === t ? BUTTON_ON : BUTTON_OFF}`}>
							{m.WA_TAB_LABELS[t]}
						</button>
					))}
				</div>
				{body}
			</section>
		</div>
	);
}
