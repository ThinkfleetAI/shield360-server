"use client";

// SHIELD: usage true-up — Settings → True-up. The numbers behind the
// customer's quarterly true-up: what was bought, the 10% buffer, this and
// last quarter's peak months and what a true-up would add, 12 months of
// counts (chart, table, CSV), who and what was counted last, and how the
// counts reach Shield360. Presentation only: GET /api/usage/true-up checks
// `billing.read` and computes everything (lib/usage/true-up.ts).

import { useCallback, useEffect, useMemo, useState } from "react";
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CalendarClock, Download, FileDown, Loader2, Scale } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import getMessage from "@/constants/messages";
import type { UsageReportingStatus } from "@/lib/usage/reporting-shared";
import type { UsageMeter } from "@/lib/usage/shared";
import { trueUpCsv, type TrueUpMeter, type TrueUpQuarter, type TrueUpView } from "@/lib/usage/true-up";
import { cn } from "@/lib/utils";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { downloadStatement } from "./usage-reporting";

export type TrueUpPayload = TrueUpView & { reporting: UsageReportingStatus | null; canDownloadStatement: boolean };

type Status = "due" | "within" | "not_applicable" | "no_data";

const STATUS_TONE: Record<Status, string> = {
	due: "border-red-200 bg-red-50 text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300",
	within: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300",
	not_applicable: "border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300",
	no_data: "border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300",
};

// One hue for the counts (emerald-600, validated light and dark in
// costs/cloud-trend.tsx); the licensed and buffer lines are neutral ink, the
// buffer dashed, so the chart reads without colour.
const COLOR_VARS = "[--trueup-count:#059669] [--trueup-ink:#57534e] dark:[--trueup-ink:#d6d3d1]";

const LABEL = "text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400";
const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const TOAST_ID = "true-up";

const meterStatus = (meter: TrueUpMeter): Status =>
	meter.applies !== "applies" ? "not_applicable" : meter.peak === null ? "no_data" : meter.over ? "due" : "within";

const count = (n: number | null) => (n === null ? getMessage().TRUE_UP_EMPTY_CELL : n.toLocaleString());

function Field({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="flex flex-col gap-0.5">
			<dt className={LABEL}>{label}</dt>
			<dd className="text-sm text-stone-900 dark:text-stone-100">{children}</dd>
		</div>
	);
}

function TermsCard({ data }: { data: TrueUpPayload }) {
	const m = getMessage();
	const meters: { meter: UsageMeter; terms: TrueUpPayload["users"] }[] = [
		{ meter: "users", terms: data.users },
		{ meter: "apps", terms: data.apps },
	];
	return (
		<Card className="w-full" data-testid="true-up-terms">
			<CardHeader className="pb-4">
				<CardTitle className="flex items-center gap-2 text-base">
					<Scale className="h-4 w-4" aria-hidden />
					{m.TRUE_UP_TERMS_TITLE}
				</CardTitle>
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.TRUE_UP_TERMS_SOURCE(data.source)}</p>
				{data.companyWide ? (
					<p className="text-sm text-stone-700 dark:text-stone-300" data-testid="true-up-company-wide">
						{m.USAGE_COMPANY_WIDE(data.companyWide.terms)} {m.TRUE_UP_COMPANY_WIDE_NOTE}
					</p>
				) : null}
				{data.scope === "deployment" ? <p className={MUTED}>{m.USAGE_SCOPE_DEPLOYMENT}</p> : null}
			</CardHeader>
			<CardContent className="flex flex-col gap-5">
				<div className="grid gap-5 sm:grid-cols-2">
					{meters.map(({ meter, terms }) => (
						<div key={meter} className="flex flex-col gap-2" data-testid={`true-up-terms-${meter}`}>
							<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.USAGE_METER_LABEL(meter)}</span>
							<dl className="grid grid-cols-2 gap-3">
								<Field label={m.TRUE_UP_LICENSED}>{terms.licensed === null ? m.TRUE_UP_NO_LIMIT : terms.licensed.toLocaleString()}</Field>
								<Field label={m.TRUE_UP_ALLOWED(data.bufferPercent)}>{terms.allowed === null ? m.TRUE_UP_NO_LIMIT : terms.allowed.toLocaleString()}</Field>
							</dl>
							<span className={MUTED}>{m.TRUE_UP_APPLIES(terms.applies)}</span>
						</div>
					))}
				</div>
				<dl className="grid grid-cols-1 gap-3 border-t border-stone-100 pt-4 dark:border-stone-800 sm:grid-cols-2">
					<Field label={m.TRUE_UP_NEXT_REVIEW}>
						<span className="inline-flex items-center gap-1.5">
							<CalendarClock className="h-3.5 w-3.5 text-stone-500 dark:text-stone-400" aria-hidden />
							{m.TRUE_UP_DATE(data.nextReviewDate)}
						</span>
					</Field>
					<Field label={m.TRUE_UP_CONTRACT_END(data.source)}>{data.contractEndsAt ? m.TRUE_UP_DATE(data.contractEndsAt) : m.TRUE_UP_NOT_KNOWN}</Field>
				</dl>
				<ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-stone-600 dark:text-stone-300">
					<li>{m.TRUE_UP_RULE_BUFFER(data.bufferPercent)}</li>
					<li>{m.TRUE_UP_RULE_PEAK}</li>
					<li>{m.TRUE_UP_RULE_NEVER_BACKDATED}</li>
					<li>{m.TRUE_UP_RULE_LOCKED_RATE}</li>
				</ul>
			</CardContent>
		</Card>
	);
}

function QuarterMeter({ meter, value }: { meter: UsageMeter; value: TrueUpMeter }) {
	const m = getMessage();
	const status = meterStatus(value);
	return (
		<div className="flex flex-col gap-1.5" data-testid={`true-up-quarter-${meter}`}>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.USAGE_METER_LABEL(meter)}</span>
				<Badge variant="outline" className={cn("font-medium", STATUS_TONE[status])}>
					{m.TRUE_UP_STATUS(status)}
				</Badge>
			</div>
			<dl className="grid grid-cols-2 gap-3">
				<Field label={m.TRUE_UP_PEAK}>{value.peak === null || !value.peakMonth ? m.TRUE_UP_NO_COUNT : m.TRUE_UP_PEAK_VALUE(value.peak, value.peakMonth)}</Field>
				<Field label={m.TRUE_UP_LICENSED_AND_ALLOWED}>
					{value.licensed === null ? m.TRUE_UP_NO_LIMIT : `${value.licensed.toLocaleString()} / ${(value.allowed ?? value.licensed).toLocaleString()}`}
				</Field>
			</dl>
			{value.applies === "applies" && value.peak !== null ? (
				<p className={cn("text-xs", value.over ? "text-red-700 dark:text-red-300" : "text-stone-500 dark:text-stone-400")}>
					{value.over ? m.TRUE_UP_ADDITIONAL(meter, value.additional) : m.TRUE_UP_ADDITIONAL_NONE}
				</p>
			) : null}
		</div>
	);
}

function QuarterCard({ quarter }: { quarter: TrueUpQuarter }) {
	const m = getMessage();
	return (
		<Card className="w-full" data-testid={`true-up-quarter-${quarter.quarter}`}>
			<CardHeader className="pb-3">
				<CardTitle className="text-base">{m.TRUE_UP_QUARTER_TITLE(quarter.quarter, quarter.inProgress)}</CardTitle>
				<p className={MUTED}>{m.TRUE_UP_QUARTER_REVIEW(quarter.reviewDate)}</p>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				<QuarterMeter meter="users" value={quarter.users} />
				<QuarterMeter meter="apps" value={quarter.apps} />
				{quarter.missingMonths.length ? <p className="text-xs text-amber-700 dark:text-amber-300">{m.TRUE_UP_MISSING_MONTHS(quarter.missingMonths)}</p> : null}
				{quarter.inProgress ? <p className={MUTED}>{m.TRUE_UP_IN_PROGRESS_NOTE}</p> : null}
			</CardContent>
		</Card>
	);
}

const shortMonth = (month: string) => {
	const [year, index] = month.split("-").map(Number);
	return new Date(Date.UTC(year, index - 1, 1)).toLocaleDateString(undefined, { month: "short", year: "2-digit", timeZone: "UTC" });
};

function TrendChart({ meter, data }: { meter: UsageMeter; data: TrueUpPayload }) {
	const m = getMessage();
	const terms = meter === "users" ? data.users : data.apps;
	const points = data.history.map((row) => ({
		month: row.month,
		counted: meter === "users" ? row.monitoredPeople : row.productionApps,
		licensed: terms.licensed,
		allowed: terms.allowed,
	}));
	const latest = points[points.length - 1]?.counted ?? null;
	return (
		<Card className="w-full">
			<CardHeader className="pb-2">
				<CardTitle className="text-sm">{m.TRUE_UP_CHART_TITLE(meter)}</CardTitle>
			</CardHeader>
			<CardContent>
				<figure
					className={cn("h-56 w-full text-stone-500 dark:text-stone-400", COLOR_VARS)}
					role="img"
					aria-label={m.TRUE_UP_CHART_SUMMARY(meter, latest, terms.licensed, terms.allowed)}
					data-testid={`true-up-chart-${meter}`}
				>
					<ResponsiveContainer width="100%" height="100%">
						{/* noDrill: billed usage per day for the true-up; the table below lists each day's figures, the finest the billing record holds. */}
						<ComposedChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
							<CartesianGrid vertical={false} stroke="currentColor" strokeOpacity={0.15} />
							<XAxis dataKey="month" tickFormatter={shortMonth} tickLine={false} axisLine={false} minTickGap={16} tick={{ fill: "currentColor", fontSize: 11 }} />
							<YAxis allowDecimals={false} width={48} tickLine={false} axisLine={false} tick={{ fill: "currentColor", fontSize: 11 }} />
							<Tooltip
								cursor={{ fill: "currentColor", fillOpacity: 0.08 }}
								labelFormatter={(month: string) => m.USAGE_MONTH_LABEL(month)}
								contentStyle={{ fontSize: 12 }}
							/>
							<Legend verticalAlign="top" align="left" height={28} iconSize={10} wrapperStyle={{ fontSize: 12 }} />
							<Bar dataKey="counted" name={m.TRUE_UP_SERIES_COUNTED} fill="var(--trueup-count)" radius={[2, 2, 0, 0]} isAnimationActive={false} />
							{terms.licensed !== null ? (
								<Line dataKey="licensed" name={m.TRUE_UP_SERIES_LICENSED} type="stepAfter" stroke="var(--trueup-ink)" strokeWidth={1.5} dot={false} isAnimationActive={false} />
							) : null}
							{terms.allowed !== null ? (
								<Line
									dataKey="allowed"
									name={m.TRUE_UP_SERIES_ALLOWED}
									type="stepAfter"
									stroke="var(--trueup-ink)"
									strokeWidth={1.5}
									strokeDasharray="4 4"
									dot={false}
									isAnimationActive={false}
								/>
							) : null}
						</ComposedChart>
					</ResponsiveContainer>
				</figure>
			</CardContent>
		</Card>
	);
}

function exportCsv(data: TrueUpPayload) {
	const m = getMessage();
	const csv = trueUpCsv(
		data,
		{
			month: m.TRUE_UP_COL_MONTH,
			people: m.TRUE_UP_COL_PEOPLE,
			licensedUsers: m.TRUE_UP_COL_LICENSED_USERS,
			allowedUsers: m.TRUE_UP_COL_ALLOWED_USERS,
			apps: m.TRUE_UP_COL_APPS,
			licensedApps: m.TRUE_UP_COL_LICENSED_APPS,
			allowedApps: m.TRUE_UP_COL_ALLOWED_APPS,
			calls: m.TRUE_UP_COL_CALLS,
			final: m.TRUE_UP_COL_FINAL,
		},
		m.TRUE_UP_FINAL_YES,
		m.TRUE_UP_FINAL_NO
	);
	const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
	const link = document.createElement("a");
	link.href = url;
	link.download = m.TRUE_UP_CSV_FILE(data.month);
	document.body.appendChild(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
}

function HistoryCard({ data }: { data: TrueUpPayload }) {
	const m = getMessage();
	const rows = [...data.history].reverse();
	return (
		<Card className="w-full" data-testid="true-up-history">
			<CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
				<CardTitle className="text-base">{m.TRUE_UP_HISTORY_TITLE}</CardTitle>
				<Button type="button" variant="outline" size="sm" onClick={() => exportCsv(data)} data-testid="true-up-export">
					<Download className="mr-1.5 h-3.5 w-3.5" aria-hidden />
					{m.TRUE_UP_EXPORT_CSV}
				</Button>
			</CardHeader>
			<CardContent>
				<div className="overflow-x-auto">
					<table className="w-full text-left text-sm">
						<thead className="text-xs text-stone-500 dark:text-stone-400">
							<tr>
								<th scope="col" className="py-1 pr-3 font-medium">{m.TRUE_UP_COL_MONTH}</th>
								<th scope="col" className="py-1 pr-3 text-right font-medium">{m.TRUE_UP_COL_PEOPLE}</th>
								<th scope="col" className="py-1 pr-3 text-right font-medium">{m.TRUE_UP_COL_APPS}</th>
								<th scope="col" className="py-1 pr-3 text-right font-medium">{m.TRUE_UP_COL_CALLS}</th>
								<th scope="col" className="py-1 text-right font-medium">{m.TRUE_UP_COL_FINAL}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{rows.map((row) => {
								const peopleOver = data.users.allowed !== null && row.monitoredPeople !== null && row.monitoredPeople > data.users.allowed;
								const appsOver = data.apps.allowed !== null && row.productionApps !== null && row.productionApps > data.apps.allowed;
								return (
									<tr key={row.month} className="border-t border-stone-100 dark:border-stone-800">
										<th scope="row" className="py-1 pr-3 font-normal">{m.USAGE_MONTH_LABEL(row.month)}</th>
										<td className={cn("py-1 pr-3 text-right tabular-nums", peopleOver && "font-semibold text-red-700 dark:text-red-300")}>{count(row.monitoredPeople)}</td>
										<td className={cn("py-1 pr-3 text-right tabular-nums", appsOver && "font-semibold text-red-700 dark:text-red-300")}>{count(row.productionApps)}</td>
										<td className="py-1 pr-3 text-right tabular-nums">{count(row.appCalls)}</td>
										<td className="py-1 text-right text-xs text-stone-500 dark:text-stone-400">
											{row.final === null ? m.TRUE_UP_EMPTY_CELL : row.final ? m.TRUE_UP_FINAL_YES : m.TRUE_UP_COUNTING}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			</CardContent>
		</Card>
	);
}

function LatestCard({ data }: { data: TrueUpPayload }) {
	const m = getMessage();
	const latest = data.latest;
	if (!latest) return null;
	const sources = (["machine", "browser", "gateway"] as const).map((source) => ({ source, n: latest.peopleBySource[source] }));
	const max = Math.max(1, ...sources.map((s) => s.n));
	const apps = data.topApps?.month === latest.month ? data.topApps.apps : [];
	return (
		<Card className="w-full" data-testid="true-up-latest">
			<CardHeader className="pb-3">
				<CardTitle className="text-base">{m.TRUE_UP_LATEST_TITLE(latest.month)}</CardTitle>
			</CardHeader>
			<CardContent className="grid gap-6 md:grid-cols-2">
				<div className="flex flex-col gap-2">
					<span className={LABEL}>{m.TRUE_UP_PEOPLE_BY_SOURCE}</span>
					<ul className="flex flex-col gap-2">
						{sources.map(({ source, n }) => (
							<li key={source} className="flex flex-col gap-1">
								<div className="flex justify-between gap-3 text-sm text-stone-700 dark:text-stone-300">
									<span>{m.TRUE_UP_SOURCE_LABEL(source)}</span>
									<span className="tabular-nums">{n.toLocaleString()}</span>
								</div>
								<div className="h-1.5 w-full overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800" aria-hidden>
									<div className="h-full rounded-full bg-emerald-600" style={{ width: `${Math.round((n * 100) / max)}%` }} />
								</div>
							</li>
						))}
					</ul>
					<p className={MUTED}>
						{m.TRUE_UP_UNATTRIBUTED(latest.unattributedPeople)} {m.TRUE_UP_SOURCE_NOTE}
					</p>
				</div>
				<div className="flex flex-col gap-2">
					<span className={LABEL}>{m.TRUE_UP_TOP_APPS}</span>
					{apps.length ? (
						<ol className="flex flex-col gap-0.5 text-sm">
							{apps.map((app) => (
								<li key={app.name} className="flex justify-between gap-3 text-stone-700 dark:text-stone-300">
									<span className="truncate font-mono text-xs">{app.name}</span>
									<span className="shrink-0 tabular-nums">{m.USAGE_APP_CALLS(app.calls)}</span>
								</li>
							))}
						</ol>
					) : (
						<p className="text-sm text-stone-500 dark:text-stone-400">{m.TRUE_UP_NO_APPS}</p>
					)}
					{data.scope === "deployment" ? <p className={MUTED}>{m.TRUE_UP_TOP_APPS_ORG_NOTE}</p> : null}
				</div>
			</CardContent>
		</Card>
	);
}

function ReportingCard({ data }: { data: TrueUpPayload }) {
	const m = getMessage();
	const [downloading, setDownloading] = useState(false);
	if (data.channel !== "self-hosted") {
		return (
			<Card className="w-full" data-testid="true-up-reporting">
				<CardHeader className="pb-2">
					<CardTitle className="text-base">{m.TRUE_UP_REPORTING_TITLE}</CardTitle>
				</CardHeader>
				<CardContent>
					<p className="text-sm text-stone-600 dark:text-stone-300">{m.TRUE_UP_REPORTING_HOSTED}</p>
				</CardContent>
			</Card>
		);
	}
	const download = async () => {
		setDownloading(true);
		toast.loading(m.USAGE_STATEMENT_DOWNLOADING, { id: TOAST_ID });
		try {
			const problem = await downloadStatement();
			if (problem) toast.error(problem, { id: TOAST_ID });
			else toast.success(m.USAGE_STATEMENT_DOWNLOADED, { id: TOAST_ID });
		} catch {
			toast.error(m.USAGE_STATEMENT_FAILED("failed"), { id: TOAST_ID });
		} finally {
			setDownloading(false);
		}
	};
	const reporting = data.reporting;
	return (
		<Card className="w-full" data-testid="true-up-reporting">
			<CardHeader className="pb-2">
				<CardTitle className="text-base">{m.TRUE_UP_REPORTING_TITLE}</CardTitle>
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.TRUE_UP_REPORTING_SELF_HOSTED}</p>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{reporting ? (
					<dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<Field label={m.USAGE_REPORTING_TITLE}>{m.USAGE_REPORTING_STATE(reporting.state)}</Field>
						<Field label={m.USAGE_REPORTING_LAST_SENT}>{reporting.lastSentAt ? new Date(reporting.lastSentAt).toLocaleString() : m.USAGE_REPORTING_NEVER}</Field>
					</dl>
				) : (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.TRUE_UP_REPORTING_UNAVAILABLE}</p>
				)}
				{data.canDownloadStatement ? (
					<div className="flex flex-col items-start gap-2">
						<Button type="button" variant="outline" onClick={download} disabled={downloading} data-testid="true-up-statement-download">
							{downloading ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <FileDown className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
							{m.USAGE_STATEMENT_DOWNLOAD}
						</Button>
						<p className={MUTED}>{m.USAGE_STATEMENT_HELP}</p>
					</div>
				) : null}
			</CardContent>
		</Card>
	);
}

export default function TrueUpReport() {
	const m = getMessage();
	const { data, error, fireRequest, isLoading } = useFetchWrapper<TrueUpPayload>();
	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: "/api/usage/true-up", responseDataKey: "data" });
	}, [fireRequest]);
	useEffect(() => {
		load();
	}, [load]);
	const counted = useMemo(() => (data ? data.history.some((row) => row.monitoredPeople !== null || row.productionApps !== null) : false), [data]);

	if (isLoading && !data) {
		return (
			<div className="flex w-full flex-col gap-4" aria-busy="true" data-testid="true-up-loading">
				<div className="h-48 w-full animate-pulse rounded-lg bg-stone-100 dark:bg-stone-900" />
				<div className="h-40 w-full animate-pulse rounded-lg bg-stone-100 dark:bg-stone-900" />
			</div>
		);
	}
	if (error && !data) {
		return (
			<Card className="w-full" data-testid="true-up-error">
				<CardContent className="flex items-center justify-between gap-4 pt-6">
					<p className="text-sm text-red-600 dark:text-red-400">{typeof error === "string" && error ? error : m.TRUE_UP_LOAD_FAILED}</p>
					<Button type="button" variant="outline" onClick={load}>
						{m.USAGE_RETRY}
					</Button>
				</CardContent>
			</Card>
		);
	}
	if (!data) return null;

	return (
		<div className="flex w-full flex-col gap-4" data-testid="true-up-report">
			<TermsCard data={data} />
			{!counted ? (
				<Card className="w-full" data-testid="true-up-empty">
					<CardContent className="pt-6">
						<p className="text-sm text-stone-500 dark:text-stone-400">{m.TRUE_UP_EMPTY}</p>
					</CardContent>
				</Card>
			) : (
				<>
					<div className="grid gap-4 lg:grid-cols-2">
						{data.quarters.map((quarter) => (
							<QuarterCard key={quarter.quarter} quarter={quarter} />
						))}
					</div>
					<div className="grid gap-4 lg:grid-cols-2">
						<TrendChart meter="users" data={data} />
						<TrendChart meter="apps" data={data} />
					</div>
					<HistoryCard data={data} />
					<LatestCard data={data} />
				</>
			)}
			<ReportingCard data={data} />
		</div>
	);
}
