"use client";

/**
 * SHIELD: Telemetry → Browser: real-user monitoring from the Web SDK. Tiles
 * for page views, JS error rate and Web Vitals at p75, the pages list, JS
 * errors grouped by message and stack, and one page's detail with its
 * slowest loads and requests, each opening its trace (and the backend spans
 * that joined it through traceparent). Presentation only: the routes check
 * the caller's permission and current environment.
 */

import Link from "next/link";
import { useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, ExternalLink, MonitorSmartphone } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Empty, Failed, Forbidden, Loading, SELECT_CLASSES, useAlertsData } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { setupTabLink } from "@/lib/platform/connect/setup-links";
import {
	BROWSER_PATH,
	BROWSER_RANGES,
	browserTraceHref,
	isBrowserRange,
	type BrowserOverview,
	type BrowserRange,
	type ErrorGroupRow,
	type HostRow,
	type PageDetail,
	type PageRow,
	type VitalName,
} from "@/lib/platform/browser-rum/shared";
import { formatDateTime } from "@/utils/date";
import { RatingBadge, VitalTile, formatMs, formatVital } from "./parts";
import { cn } from "@/lib/utils";

const TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";
const TABLE = "overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900";
const TH = "px-3 py-2 font-medium";
const TD = "px-3 py-2 text-stone-700 dark:text-stone-300";
const ROW = "cursor-pointer hover:bg-stone-50 focus:bg-stone-50 focus:outline-hidden dark:hover:bg-stone-800/60 dark:focus:bg-stone-800/60";
const LINK = "inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline";

// SHIELD: websites by domain — a Domains tab, and ?host= narrows everything to one domain.
type Tab = "domains" | "pages" | "errors";
type Sort = "views" | "load" | "LCP" | "INP" | "CLS" | "errors";
const MAIN_VITALS = ["LCP", "INP", "CLS"] as const;
const MORE_VITALS: VitalName[] = ["FCP", "TTFB"];

const percent = (v: number) => `${(v * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;

function query(range: BrowserRange, service: string | null, extra: Record<string, string> = {}, host: string | null = null) {
	const q = new URLSearchParams({ range, ...extra });
	if (service) q.set("service", service);
	if (host) q.set("host", host);
	return q.toString();
}

function DomainsTable({ hosts, onOpen }: { hosts: HostRow[]; onOpen: (host: string) => void }) {
	const m = getMessage();
	if (!hosts.length) return <Empty>{m.BROWSER_DOMAINS_EMPTY}</Empty>;
	const total = hosts.reduce((n, h) => n + h.views, 0) || 1;
	return (
		<div className="space-y-2">
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.BROWSER_DOMAINS_HELP}</p>
			<div className={TABLE}>
				<table className="w-full text-left text-sm">
					<thead className="border-b border-stone-200 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
						<tr>
							<th className={TH}>{m.BROWSER_COL_DOMAIN}</th>
							<th className={TH}>{m.BROWSER_COL_VIEWS}</th>
							<th className={TH}>{m.BROWSER_COL_SESSIONS}</th>
							<th className={TH}>{m.BROWSER_COL_PAGES}</th>
							<th className={TH}>{m.BROWSER_COL_LOAD}</th>
						</tr>
					</thead>
					<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
						{hosts.map((h) => (
							<tr key={h.host || "-"} tabIndex={h.host ? 0 : -1} className={h.host ? ROW : undefined} onClick={h.host ? () => onOpen(h.host) : undefined} onKeyDown={h.host ? onKey(() => onOpen(h.host)) : undefined}>
								<td className="max-w-xs px-3 py-2">
									<span className="block truncate font-mono text-xs text-stone-900 dark:text-stone-100" title={h.host}>
										{h.host || m.BROWSER_DOMAIN_UNKNOWN}
									</span>
									<span className="mt-1 block h-1 rounded-full bg-stone-100 dark:bg-stone-800" aria-hidden>
										<span className="block h-1 rounded-full bg-sky-500" style={{ width: `${Math.max(2, Math.round((h.views / total) * 100))}%` }} />
									</span>
								</td>
								<td className={TD}>{h.views.toLocaleString("en-US")}</td>
								<td className={TD}>{h.sessions.toLocaleString("en-US")}</td>
								<td className={TD}>{h.pages.toLocaleString("en-US")}</td>
								<td className={TD}>{formatMs(h.loadP75)}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}

const onKey = (fn: () => void) => (e: React.KeyboardEvent) => {
	if (e.key === "Enter" || e.key === " ") {
		e.preventDefault();
		fn();
	}
};

function StatTile({ label, value, detail, onOpen, active }: { label: string; value: string; detail?: string; onOpen: () => void; active?: boolean }) {
	return (
		<button
			type="button"
			onClick={onOpen}
			className={`flex min-w-0 flex-col gap-1 rounded-lg border bg-white p-3 text-left hover:bg-stone-50 dark:bg-stone-900 dark:hover:bg-stone-800/60 ${active ? "border-primary" : "border-stone-200 dark:border-stone-800"}`}
		>
			<span className="text-xs font-medium text-stone-500 dark:text-stone-400">{label}</span>
			<span className="text-lg font-semibold text-stone-900 dark:text-stone-100">{value}</span>
			{detail ? <span className="text-[11px] text-stone-500 dark:text-stone-400">{detail}</span> : null}
		</button>
	);
}

function sortPages(pages: PageRow[], sort: Sort): PageRow[] {
	const key = (p: PageRow): number => {
		if (sort === "views") return p.views;
		if (sort === "errors") return p.errors;
		if (sort === "load") return p.loadP75 ?? -1;
		if (sort === "LCP") return p.lcpP75 ?? -1;
		if (sort === "INP") return p.inpP75 ?? -1;
		return p.clsP75 ?? -1;
	};
	return pages.slice().sort((a, b) => key(b) - key(a) || b.views - a.views);
}

function PagesTable({ pages, sort, onSort, onOpen }: { pages: PageRow[]; sort: Sort; onSort: (s: Sort) => void; onOpen: (path: string, host: string) => void }) {
	const m = getMessage();
	const sorted = useMemo(() => sortPages(pages, sort), [pages, sort]);
	// The domain column shows only when the list spans more than one domain.
	const showHost = useMemo(() => new Set(pages.map((p) => p.host ?? "")).size > 1, [pages]);
	const head = (s: Sort, label: string) => (
		<th className={TH} aria-sort={sort === s ? "descending" : "none"}>
			<button type="button" className={`hover:underline ${sort === s ? "text-stone-900 dark:text-stone-100" : ""}`} onClick={() => onSort(s)}>
				{label}
			</button>
		</th>
	);
	if (!pages.length) return <Empty>{m.BROWSER_PAGES_EMPTY}</Empty>;
	return (
		<div className={TABLE}>
			<table className="w-full text-left text-sm">
				<thead className="border-b border-stone-200 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
					<tr>
						{showHost ? <th className={TH}>{m.BROWSER_COL_DOMAIN}</th> : null}
						<th className={TH}>{m.BROWSER_COL_PAGE}</th>
						{head("views", m.BROWSER_COL_VIEWS)}
						{head("load", m.BROWSER_COL_LOAD)}
						{head("LCP", m.BROWSER_VITAL_LABELS.LCP)}
						{head("INP", m.BROWSER_VITAL_LABELS.INP)}
						{head("CLS", m.BROWSER_VITAL_LABELS.CLS)}
						{head("errors", m.BROWSER_COL_ERRORS)}
					</tr>
				</thead>
				<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
					{sorted.map((p) => (
						<tr key={`${p.host}|${p.path}`} tabIndex={0} className={ROW} onClick={() => onOpen(p.path, p.host)} onKeyDown={onKey(() => onOpen(p.path, p.host))}>
							{showHost ? (
								<td className="max-w-[14rem] truncate px-3 py-2 font-mono text-xs text-stone-500 dark:text-stone-400" title={p.host}>
									{p.host || m.BROWSER_DOMAIN_UNKNOWN}
								</td>
							) : null}
							<td className="max-w-xs truncate px-3 py-2 font-mono text-xs text-stone-900 dark:text-stone-100" title={p.path}>
								{p.path}
							</td>
							<td className={TD}>{p.views.toLocaleString("en-US")}</td>
							<td className={TD}>{formatMs(p.loadP75)}</td>
							<td className={TD}>{formatVital("LCP", p.lcpP75)}</td>
							<td className={TD}>{formatVital("INP", p.inpP75)}</td>
							<td className={TD}>{formatVital("CLS", p.clsP75)}</td>
							<td className={TD}>{p.errors.toLocaleString("en-US")}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function ErrorRows({ errors, onOpenPage, from }: { errors: ErrorGroupRow[]; onOpenPage?: (path: string) => void; from: string }) {
	const m = getMessage();
	const [open, setOpen] = useState<string | null>(null);
	if (!errors.length) return <Empty>{m.BROWSER_ERRORS_EMPTY}</Empty>;
	return (
		<ul className="divide-y divide-stone-100 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
			{errors.map((e) => {
				const expanded = open === e.fingerprint;
				return (
					<li key={e.fingerprint}>
						<div tabIndex={0} role="button" aria-expanded={expanded} className={`${ROW} flex flex-wrap items-start justify-between gap-2 px-3 py-2`} onClick={() => setOpen(expanded ? null : e.fingerprint)} onKeyDown={onKey(() => setOpen(expanded ? null : e.fingerprint))}>
							<div className="min-w-0 flex-1">
								<p className="truncate text-sm font-medium text-stone-900 dark:text-stone-100">
									<span className="text-red-700 dark:text-red-400">{e.type}</span>: {e.message || m.BROWSER_ERROR_NO_MESSAGE}
								</p>
								<p className="truncate font-mono text-[11px] text-stone-500 dark:text-stone-400">{e.stack.split("\n").find((l) => /:\d+:\d+/.test(l))?.trim() || m.BROWSER_ERROR_NO_STACK}</p>
							</div>
							<p className="shrink-0 text-xs text-stone-500 dark:text-stone-400">{m.BROWSER_ERROR_COUNTS(e.count, e.pages, e.sessions)}</p>
						</div>
						{expanded ? (
							<div className="space-y-2 px-3 pb-3">
								<p className="text-xs text-stone-500 dark:text-stone-400">{m.BROWSER_ERROR_SEEN(formatDateTime(new Date(e.firstSeen).toISOString()), formatDateTime(new Date(e.lastSeen).toISOString()))}</p>
								{e.stack ? <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-md bg-stone-50 p-2 font-mono text-[11px] text-stone-700 dark:bg-stone-950 dark:text-stone-300">{e.stack}</pre> : null}
								<div className="flex flex-wrap gap-3">
									{e.example ? (
										<Link className={LINK} href={browserTraceHref(e.example.traceId, e.example.spanId, from)}>
											<ExternalLink className="h-3 w-3" aria-hidden />
											{m.BROWSER_OPEN_TRACE}
										</Link>
									) : null}
									{e.example?.path && onOpenPage ? (
										<button type="button" className={LINK} onClick={() => onOpenPage(e.example!.path)}>
											{m.BROWSER_OPEN_PAGE(e.example.path)}
										</button>
									) : null}
								</div>
							</div>
						) : null}
					</li>
				);
			})}
		</ul>
	);
}

function PageDetailView({ path, range, service, host, onBack }: { path: string; range: BrowserRange; service: string | null; host: string | null; onBack: () => void }) {
	const m = getMessage();
	const [load, reload] = useAlertsData<PageDetail>(`/api/telemetry/browser/page?${query(range, service, { path }, host)}`);
	const from = `${BROWSER_PATH}?${query(range, service, { page: path }, host)}`;
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-2">
				<button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-sm text-stone-600 hover:underline dark:text-stone-300">
					<ArrowLeft className="h-4 w-4" aria-hidden />
					{m.BROWSER_BACK}
				</button>
				<h2 className="min-w-0 truncate font-mono text-sm font-semibold text-stone-900 dark:text-stone-100" title={host ? `${host}${path}` : path}>
					{host ? <span className="font-normal text-stone-500 dark:text-stone-400">{host}</span> : null}
					{path}
				</h2>
			</div>
			{load.state === "loading" ? <Loading /> : null}
			{load.state === "forbidden" ? <Forbidden message={load.message} /> : null}
			{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
			{load.state === "ready" ? (
				<>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.BROWSER_PAGE_VIEWS(load.data.views)}</p>
					<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
						{load.data.vitals.map((v) => (
							<VitalTile key={v.name} vital={v} />
						))}
					</div>
					<section className="space-y-2">
						<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.BROWSER_SLOW_LOADS}</h3>
						{!load.data.loads.length ? (
							<Empty>{m.BROWSER_SLOW_LOADS_EMPTY}</Empty>
						) : (
							<ul className="divide-y divide-stone-100 rounded-lg border border-stone-200 bg-white text-sm dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
								{load.data.loads.map((l) => (
									<li key={l.spanId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
										<span className="text-stone-700 dark:text-stone-300">
											{formatMs(l.durationMs)} · {formatDateTime(new Date(l.at).toISOString())}
											{l.navigation ? <span className="ml-1 text-xs text-stone-500 dark:text-stone-400">({l.navigation})</span> : null}
										</span>
										<Link className={LINK} href={browserTraceHref(l.traceId, l.spanId, from)}>
											<ExternalLink className="h-3 w-3" aria-hidden />
											{m.BROWSER_OPEN_TRACE}
										</Link>
									</li>
								))}
							</ul>
						)}
					</section>
					<section className="space-y-2">
						<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.BROWSER_REQUESTS}</h3>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.BROWSER_REQUESTS_HELP}</p>
						{!load.data.requests.length ? (
							<Empty>{m.BROWSER_REQUESTS_EMPTY}</Empty>
						) : (
							<ul className="divide-y divide-stone-100 rounded-lg border border-stone-200 bg-white text-sm dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
								{load.data.requests.map((r) => (
									<li key={r.spanId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
										<span className="min-w-0 flex-1 truncate font-mono text-xs text-stone-700 dark:text-stone-300" title={r.url}>
											<span className={r.error ? "text-red-700 dark:text-red-400" : ""}>
												{r.method} {r.status ?? m.BROWSER_REQUEST_FAILED}
											</span>{" "}
											{r.url}
										</span>
										<span className="shrink-0 text-xs text-stone-500 dark:text-stone-400">{formatMs(r.durationMs)}</span>
										<Link className={LINK} href={browserTraceHref(r.traceId, r.spanId, from)}>
											<ExternalLink className="h-3 w-3" aria-hidden />
											{m.BROWSER_OPEN_BACKEND_TRACE}
										</Link>
									</li>
								))}
							</ul>
						)}
					</section>
					<section className="space-y-2">
						<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.BROWSER_TAB_ERRORS}</h3>
						<ErrorRows errors={load.data.errors} from={from} />
					</section>
				</>
			) : null}
		</div>
	);
}

function ErrorsTab({ range, service, host, onOpenPage }: { range: BrowserRange; service: string | null; host: string | null; onOpenPage: (path: string) => void }) {
	const [load, reload] = useAlertsData<ErrorGroupRow[]>(`/api/telemetry/browser/errors?${query(range, service, {}, host)}`);
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	return <ErrorRows errors={load.data} onOpenPage={onOpenPage} from={`${BROWSER_PATH}?${query(range, service, { tab: "errors" }, host)}`} />;
}

function NoData() {
	const m = getMessage();
	return (
		<Empty
			action={
				<div className="flex flex-wrap justify-center gap-3">
					<Link className={LINK} href={setupTabLink("browser")}>
						{m.BROWSER_EMPTY_SETUP}
					</Link>
					<Link className={LINK} href="/settings/browser-keys">
						{m.BROWSER_KEYS_TITLE}
					</Link>
				</div>
			}
		>
			{m.BROWSER_EMPTY}
		</Empty>
	);
}

export default function BrowserPage() {
	const m = getMessage();
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	const rangeParam = params?.get("range");
	const range: BrowserRange = isBrowserRange(rangeParam) ? rangeParam : "24h";
	const service = params?.get("service") || null;
	const tabParam = params?.get("tab");
	const tab: Tab = tabParam === "errors" ? "errors" : tabParam === "domains" ? "domains" : "pages";
	const page = params?.get("page") || null;
	const host = params?.get("host") || null;
	const [sort, setSort] = useState<Sort>("views");
	const [load, reload] = useAlertsData<BrowserOverview>(`/api/telemetry/browser?${query(range, service, {}, host)}`);
	// The domains seen without the domain filter, for the picker (the overview is narrowed when one is chosen).
	const [allHosts] = useAlertsData<BrowserOverview>(host ? `/api/telemetry/browser?${query(range, service)}` : null);
	const hostChoices = (host ? (allHosts.state === "ready" ? (allHosts.data?.hosts ?? []) : []) : load.state === "ready" ? (load.data?.hosts ?? []) : []).map((h) => h.host).filter(Boolean);

	const go = (changes: Record<string, string | null>) => {
		const q = new URLSearchParams(params?.toString() || "");
		for (const [k, v] of Object.entries(changes)) {
			if (v === null) q.delete(k);
			else q.set(k, v);
		}
		router.replace(`${pathname}?${q.toString()}`, { scroll: false });
	};
	const openPage = (path: string, pageHost?: string) => go(pageHost && pageHost !== host ? { page: path, host: pageHost } : { page: path });
	const openHost = (next: string | null) => go({ host: next, page: null, tab: null });
	const openPages = (s: Sort) => {
		setSort(s);
		go({ tab: null, page: null });
	};

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_TELEMETRY}
				// SHIELD: navigation v5 — the page is Monitoring → Websites, Dash0-style.
				title={m.NAV_V2_WEBSITES}
				description={m.BROWSER_DESCRIPTION}
				icon={<MonitorSmartphone className="h-4 w-4" />}
				tone={TONE}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						{load.state === "ready" && load.data.services.length > 1 ? (
							<select aria-label={m.BROWSER_APP_LABEL} className={cn(SELECT_CLASSES, "w-auto")} value={service ?? ""} onChange={(e) => go({ service: e.target.value || null, page: null })}>
								<option value="">{m.BROWSER_ALL_APPS}</option>
								{load.data.services.map((s) => (
									<option key={s} value={s}>
										{s}
									</option>
								))}
							</select>
						) : null}
						{hostChoices.length > 1 || host ? (
							<select aria-label={m.BROWSER_DOMAIN_LABEL} className={cn(SELECT_CLASSES, "w-auto")} value={host ?? ""} onChange={(e) => openHost(e.target.value || null)}>
								<option value="">{m.BROWSER_ALL_DOMAINS}</option>
								{(host && !hostChoices.includes(host) ? [host, ...hostChoices] : hostChoices).map((h) => (
									<option key={h} value={h}>
										{h}
									</option>
								))}
							</select>
						) : null}
						<div className="flex gap-1" role="tablist" aria-label={m.BROWSER_RANGE_LABEL}>
							{BROWSER_RANGES.map((r) => (
								<button
									key={r}
									type="button"
									role="tab"
									aria-selected={range === r}
									onClick={() => go({ range: r })}
									className={`rounded-md border px-2 py-1 text-xs ${range === r ? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900" : "border-stone-200 text-stone-600 dark:border-stone-800 dark:text-stone-300"}`}
								>
									{m.BROWSER_RANGE_LABELS[r]}
								</button>
							))}
						</div>
					</div>
				}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{page ? (
					<PageDetailView key={`${page}|${range}|${service}|${host}`} path={page} range={range} service={service} host={host} onBack={() => go({ page: null })} />
				) : (
					<>
						{load.state === "loading" ? <Loading /> : null}
						{load.state === "forbidden" ? <Forbidden message={load.message} /> : null}
						{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
						{load.state === "ready" && !load.data.pageViews && !load.data.errors ? <NoData /> : null}
						{load.state === "ready" && (load.data.pageViews || load.data.errors) ? (
							<>
								<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
									<StatTile label={m.BROWSER_TILE_VIEWS} value={load.data.pageViews.toLocaleString("en-US")} detail={m.BROWSER_TILE_SESSIONS(load.data.sessions)} onOpen={() => openPages("views")} active={tab === "pages" && sort === "views"} />
									<StatTile label={m.BROWSER_TILE_ERROR_RATE} value={percent(load.data.errorRate)} detail={m.BROWSER_TILE_ERRORS(load.data.errors)} onOpen={() => go({ tab: "errors" })} active={tab === "errors"} />
									{MAIN_VITALS.map((name) => {
										const v = load.data.vitals.find((x) => x.name === name);
										return v ? <VitalTile key={name} vital={v} onOpen={() => openPages(name)} active={tab === "pages" && sort === name} /> : null;
									})}
								</div>
								<div className="flex flex-wrap gap-3 text-xs text-stone-500 dark:text-stone-400">
									{MORE_VITALS.map((name) => {
										const v = load.data.vitals.find((x) => x.name === name);
										return v ? (
											<span key={name} className="inline-flex items-center gap-1">
												{m.BROWSER_VITAL_LABELS[name]} {formatVital(name, v.p75)} <RatingBadge rating={v.rating} />
											</span>
										) : null;
									})}
									<span>{m.BROWSER_VITALS_NOTE}</span>
								</div>
								{host ? (
									<p className="flex flex-wrap items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
										<span className="font-mono">{m.BROWSER_DOMAIN_FILTERED(host)}</span>
										<button type="button" className={LINK} onClick={() => openHost(null)}>
											{m.BROWSER_DOMAIN_CLEAR}
										</button>
									</p>
								) : null}
								<div className="flex gap-1" role="tablist" aria-label={m.NAV_V2_WEBSITES}>
									{(["domains", "pages", "errors"] as Tab[]).map((t) => (
										<button
											key={t}
											type="button"
											role="tab"
											aria-selected={tab === t}
											onClick={() => go({ tab: t === "pages" ? null : t })}
											className={`rounded-md border px-3 py-1 text-sm ${tab === t ? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900" : "border-stone-200 text-stone-600 dark:border-stone-800 dark:text-stone-300"}`}
										>
											{t === "pages" ? m.BROWSER_TAB_PAGES : t === "domains" ? m.BROWSER_TAB_DOMAINS : m.BROWSER_TAB_ERRORS}
										</button>
									))}
								</div>
								{tab === "domains" ? (
									<DomainsTable hosts={load.data.hosts ?? []} onOpen={(h) => openHost(h)} />
								) : tab === "pages" ? (
									<PagesTable pages={load.data.pages} sort={sort} onSort={setSort} onOpen={openPage} />
								) : (
									<ErrorsTab range={range} service={service} host={host} onOpenPage={(path) => openPage(path)} />
								)}
							</>
						) : null}
					</>
				)}
			</section>
		</div>
	);
}
