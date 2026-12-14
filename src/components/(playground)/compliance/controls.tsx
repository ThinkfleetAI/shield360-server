"use client";

/**
 * SHIELD: Compliance → Controls.
 *
 * Each framework control's status in the current environment, backed by what
 * the platform observed: the evidence checks behind it, each with its reason,
 * period and the page that shows the evidence. Evidence, not a legal
 * determination.
 */

import Link from "next/link";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ChevronDown, ChevronRight, Download, Info } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
// SHIELD: Statement of Applicability.
import { SoaTable } from "@/components/(playground)/compliance/statement-of-applicability";
// SHIELD: control status history.
import { ControlHistorySummaryLine, ControlTimeline, ControlTimelineLegend, historyDay } from "@/components/(playground)/compliance/control-timeline";
import { historyRangeForPeriod, type ControlHistory, type ControlHistoryReport } from "@/lib/platform/governance/controls/history-model";
// SHIELD: evidence packages.
import EvidencePackage from "@/components/(playground)/compliance/evidence-package";
// SHIELD: findings — open and overdue findings, and suggested ones.
import FindingSuggestions from "@/components/(playground)/compliance/finding-suggestions";
import getMessage from "@/constants/messages";
import {
	CHECK_STATUSES,
	DEFAULT_PERIOD,
	PERIODS,
	type CheckResult,
	type CheckStatus,
	type ControlStatusRow,
	type ControlsReport,
	type PeriodId,
} from "@/lib/platform/governance/controls/types";
// SHIELD: functions → categories, and the filters (NIST AI RMF).
import { EVIDENCE_BASES, filterControls, sectionControls, topGroups, type EvidenceBasis } from "@/lib/platform/governance/controls/groups";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

const ALL = "__all__";

const STATUS_TONE: Record<CheckStatus, string> = {
	met: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300",
	gap: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
	no_evidence: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
	not_applicable: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
};

export function ControlStatusBadge({ status }: { status: CheckStatus }) {
	const m = getMessage();
	return (
		<span className={`inline-flex w-fit whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium ${STATUS_TONE[status] || STATUS_TONE.not_applicable}`}>
			{m.CONTROLS_STATUS_LABELS[status] || status}
		</span>
	);
}

const day = (value: string) => formatDateTime(value, { dateStyle: "medium" });

function query(params: Record<string, string>) {
	return new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
}

async function download(framework: string, period: string, format: "json" | "csv" = "json") {
	const m = getMessage();
	try {
		const response = await fetch(`/api/governance/controls/export?${query({ format, framework, period })}`, { headers: getRequestHeaders() });
		if (!response.ok) throw new Error(String(response.status));
		const blob = await response.blob();
		const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || `shield360-controls.${format}`;
		const href = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = href;
		anchor.download = name;
		anchor.click();
		URL.revokeObjectURL(href);
	} catch {
		toast.error(m.CONTROLS_EXPORT_FAILED, { id: "controls-export" });
	}
}

/** SHIELD: drill-down (C1, C2) — one check's record as Compliance keeps it: every count behind the status, where it was read, the period. */
export function CheckRecord({ check }: { check: Pick<CheckResult, "id" | "status" | "reason" | "counts" | "period" | "sources" | "evidence"> }) {
	const m = getMessage();
	const counts = Object.entries(check.counts ?? {});
	return (
		<dl className="mt-1 grid grid-cols-[minmax(0,12rem)_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border border-stone-200 bg-white p-2 text-xs dark:border-stone-800 dark:bg-stone-900" data-testid="check-record">
			<dt className="text-stone-500 dark:text-stone-400">{m.CHECK_RECORD_ID}</dt>
			<dd className="font-mono">{check.id}</dd>
			<dt className="text-stone-500 dark:text-stone-400">{m.CHECK_RECORD_STATUS}</dt>
			<dd>{m.CONTROLS_STATUS_LABELS[check.status] ?? check.status}</dd>
			<dt className="text-stone-500 dark:text-stone-400">{m.CHECK_RECORD_PERIOD}</dt>
			<dd>{m.CONTROLS_CHECK_PERIOD(day(check.period.start), day(check.period.end))}</dd>
			<dt className="text-stone-500 dark:text-stone-400">{m.CHECK_RECORD_SOURCES}</dt>
			<dd>{check.sources.join(", ") || "—"}</dd>
			{counts.length ? (
				counts.map(([key, value]) => (
					<Fragment key={key}>
						<dt className="font-mono text-stone-500 dark:text-stone-400">{key}</dt>
						<dd className="tabular-nums">{value.toLocaleString("en-US")}</dd>
					</Fragment>
				))
			) : (
				<>
					<dt className="text-stone-500 dark:text-stone-400">{m.CHECK_RECORD_COUNTS}</dt>
					<dd>{m.CHECK_RECORD_NO_COUNTS}</dd>
				</>
			)}
			<dt className="text-stone-500 dark:text-stone-400">{m.CHECK_RECORD_EVIDENCE}</dt>
			<dd>{check.evidence.map((e) => e.label).join(", ") || "—"}</dd>
		</dl>
	);
}

function CheckRow({ check }: { check: CheckResult }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	// SHIELD: drill-down (C1) — the check's own record, held in Compliance: the numbers behind its status, its sources and period.
	const [record, setRecord] = useState(false);
	return (
		<li className="flex flex-col gap-1 border-b border-stone-100 py-2 last:border-0 dark:border-stone-800/60">
			<div className="flex flex-wrap items-center gap-2">
				<ControlStatusBadge status={check.status} />
				<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{check.title}</span>
				<span className="font-mono text-[11px] text-stone-400 dark:text-stone-500">{check.id}</span>
			</div>
			<p className="text-sm text-stone-700 dark:text-stone-300">{check.reason}</p>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-500 dark:text-stone-400">
				<span>{m.CONTROLS_CHECK_PERIOD(day(check.period.start), day(check.period.end))}</span>
				{/* SHIELD: workspace isolation — evidence on another workspace's page shows as text, never a link out of Compliance. */}
				{check.evidence.map((e) =>
					inWorkspace(e.href) ? (
						<Link key={`${check.id}:${e.href}`} href={inWorkspace(e.href)!} className="text-sky-700 hover:underline dark:text-sky-400">
							{e.label}
						</Link>
					) : (
						<span key={`${check.id}:${e.href}`} title={m.CONTROLS_EVIDENCE_ELSEWHERE}>
							{e.label}
						</span>
					)
				)}
				<button type="button" onClick={() => setRecord((r) => !r)} aria-expanded={record} className="font-medium text-sky-700 hover:underline dark:text-sky-400">
					{record ? m.CHECK_RECORD_HIDE : m.CHECK_RECORD_SHOW}
				</button>
			</div>
			{record ? <CheckRecord check={check} /> : null}
		</li>
	);
}

/** SHIELD: control status history — the range shown and each control's recorded days, once loaded. */
type HistoryView = { from: string; to: string; byControl: Map<string, ControlHistory> | null };

function ControlRow({ control, history, defaultOpen = false }: { control: ControlStatusRow; history: HistoryView; defaultOpen?: boolean }) {
	const m = getMessage();
	const [open, setOpen] = useState(defaultOpen);
	const Chevron = open ? ChevronDown : ChevronRight;
	return (
		<li className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
			<button
				type="button"
				onClick={() => setOpen((o) => !o)}
				aria-expanded={open}
				className="flex w-full items-start gap-3 py-2.5 text-left hover:bg-stone-50 dark:hover:bg-stone-800/40"
			>
				<Chevron className="mt-0.5 h-4 w-4 shrink-0 text-stone-400 dark:text-stone-500" />
				<span className="w-24 shrink-0 font-mono text-xs leading-5 text-stone-500 dark:text-stone-400">{control.controlId}</span>
				<span className="flex min-w-0 flex-1 flex-col">
					<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{control.title}</span>
					{control.rationale ? <span className="text-xs text-stone-500 dark:text-stone-400">{control.rationale}</span> : null}
					{/* SHIELD: Statement of Applicability — an excluded control says why. */}
					{control.soa?.applicability === "not_applicable" ? (
						<span className="text-xs text-stone-500 dark:text-stone-400">
							{m.SOA_EXCLUDED}: {control.soa.justification}
						</span>
					) : null}
					{control.soa && control.attestedOnly ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.SOA_EVIDENCE_ATTESTED}</span> : null}
					{/* SHIELD: some of its checks are met. */}
					{control.partial ? <span className="text-xs text-amber-700 dark:text-amber-400">{m.CONTROLS_PARTIAL}</span> : null}
					{/* SHIELD: control status history — the period at a glance, once it has loaded. */}
					{history.byControl ? (
						<span className="mt-1.5 flex flex-col gap-1">
							<ControlTimeline controlId={control.controlId} from={history.from} to={history.to} history={history.byControl.get(control.controlId)} />
							<ControlHistorySummaryLine history={history.byControl.get(control.controlId)} applicability={control.soa?.applicability} />
						</span>
					) : null}
				</span>
				<span className="hidden shrink-0 text-xs text-stone-500 sm:inline dark:text-stone-400">
					{open ? m.CONTROLS_HIDE_CHECKS : m.CONTROLS_SHOW_CHECKS(control.checks.length)}
				</span>
				<ControlStatusBadge status={control.status} />
			</button>
			{open ? (
				<div className="mb-2 ml-7 rounded-md bg-stone-50 px-3 dark:bg-stone-950/40">
					{/* SHIELD: the framework's own wording, where the pack carries it. */}
					{control.text ? (
						<p className="border-b border-stone-100 py-2 text-xs text-stone-600 dark:border-stone-800/60 dark:text-stone-300">
							<span className="font-medium">{m.CONTROLS_FRAMEWORK_TEXT}: </span>
							{control.text}
						</p>
					) : null}
					{/* SHIELD: drill-down — the control's findings, each down to its evidence. */}
					<p className="border-b border-stone-100 py-2 text-xs dark:border-stone-800/60">
						<Link href={`/compliance/findings?${new URLSearchParams({ control: control.controlId }).toString()}`} className="font-medium text-sky-700 hover:underline dark:text-sky-400">
							{m.CONTROLS_OPEN_FINDINGS}
						</Link>
					</p>
					{control.checks.length ? (
						<ul>
							{control.checks.map((check) => (
								<CheckRow key={check.id} check={check} />
							))}
						</ul>
					) : (
						<p className="py-2 text-sm text-stone-500 dark:text-stone-400">{m.CONTROLS_NO_CHECKS}</p>
					)}
				</div>
			) : null}
		</li>
	);
}

export default function Controls() {
	const m = getMessage();
	const searchParams = useSearchParams();
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<ControlsReport>();
	// SHIELD: control status history.
	const historyFetch = useFetchWrapper<ControlHistoryReport>();
	const [framework, setFramework] = useState(() => searchParams.get("framework") || "");
	const [period, setPeriod] = useState<PeriodId>(() => {
		const requested = searchParams.get("period") || "";
		return (PERIODS as readonly string[]).includes(requested) ? (requested as PeriodId) : DEFAULT_PERIOD;
	});
	const [status, setStatus] = useState<CheckStatus | "">("");
	// SHIELD: function, evidence basis and text filters.
	const [groupFilter, setGroupFilter] = useState("");
	const [evidenceFilter, setEvidenceFilter] = useState<EvidenceBasis | "">("");
	const [search, setSearch] = useState("");
	// SHIELD: drill-down (C7) — ?control= opens one control: the list narrowed to it, its checks open.
	const [onlyControl, setOnlyControl] = useState(() => {
		const c = searchParams.get("control") || "";
		return /^[A-Za-z0-9._-]{1,40}$/.test(c) ? c : "";
	});
	const [exporting, setExporting] = useState<"" | "json" | "csv">("");
	// SHIELD: Statement of Applicability — the controls or the applicability view.
	const [view, setView] = useState<"controls" | "applicability">(() => (searchParams.get("view") === "applicability" ? "applicability" : "controls"));

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/controls?${query({ framework, period })}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [framework, period]);

	// Loads again when the project or environment changes, as the evidence is theirs.
	useEffect(() => {
		if (pingStatus !== "success") return;
		load();
	}, [load, pingStatus, projectId, environment]);

	const report = data as ControlsReport | undefined;

	// SHIELD: control status history — the selected framework over the period's days, ending yesterday (UTC).
	const historyFramework = report?.framework.id || "";
	const range = useMemo(() => historyRangeForPeriod(period), [period]);
	const loadHistory = useCallback(() => {
		if (!historyFramework) return;
		historyFetch.fireRequest({
			requestType: "GET",
			url: `/api/governance/controls/history?${query({ framework: historyFramework, from: range.from, to: range.to })}`,
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [historyFramework, range.from, range.to]);
	// A different project or environment never shows the previous one's days, even for a moment.
	const resetHistory = historyFetch.reset;
	useEffect(() => {
		resetHistory();
	}, [resetHistory, projectId, environment]);
	useEffect(() => {
		if (pingStatus !== "success") return;
		loadHistory();
	}, [loadHistory, pingStatus, projectId, environment]);
	const historyReport = historyFetch.data as ControlHistoryReport | null;
	const historyCurrent = !!historyReport && historyReport.framework === historyFramework && historyReport.from === range.from && historyReport.to === range.to;
	const historyView: HistoryView = useMemo(
		() => ({
			from: range.from,
			to: range.to,
			byControl: historyCurrent && historyReport ? new Map(historyReport.controls.map((c) => [c.controlId, c])) : null,
		}),
		[historyCurrent, historyReport, range.from, range.to]
	);

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error && !report) {
		return (
			<div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
				<p>{typeof error === "string" ? error : m.CONTROLS_LOAD_FAILED}</p>
				<Button size="sm" variant="outline" className="mt-2" onClick={load}>
					{m.CONTROLS_RETRY}
				</Button>
			</div>
		);
	}
	if (!report) return <IntermediateState type="loading" />;

	const selected = report.framework;
	const s = selected.summary;
	const groups = selected.groups ?? [];
	const rows = filterControls(selected.controls, { status, group: groupFilter, evidence: evidenceFilter, search }, groups).filter((c) => !onlyControl || c.controlId === onlyControl);
	// SHIELD: page standard — a tile shows exactly the controls it counts: that status, the other filters cleared.
	const showStatus = (next: CheckStatus | "") => () => {
		setOnlyControl("");
		setStatus(next);
		setGroupFilter("");
		setEvidenceFilter("");
		setSearch("");
		setView("controls");
	};
	const tileOn = (value: CheckStatus | "") => status === value && !groupFilter && !evidenceFilter && !search && view === "controls";
	const sections = sectionControls(rows, groups);
	const onlyStatus = !!status && !groupFilter && !evidenceFilter && !search.trim();
	const coverage = selected.coverage;

	const exportAs = async (format: "json" | "csv") => {
		setExporting(format);
		try {
			await download(selected.id, period, format);
		} finally {
			setExporting("");
		}
	};
	const showApplicability = !!selected.attestable && view === "applicability";

	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-start gap-2 rounded-lg border border-stone-200 bg-stone-50 p-3 text-sm text-stone-700 dark:border-stone-800 dark:bg-stone-900/60 dark:text-stone-300">
				<Info className="mt-0.5 h-4 w-4 shrink-0 text-stone-500 dark:text-stone-400" />
				<p>{report.disclaimer}</p>
			</div>

			<div className="flex flex-wrap items-center gap-2">
				<div role="tablist" aria-label={m.CONTROLS_FRAMEWORK_SELECT} className="flex flex-wrap gap-1 rounded-lg border border-stone-200 bg-white p-1 dark:border-stone-800 dark:bg-stone-900">
					{report.frameworks.map((f) => {
						const active = f.id === selected.id;
						return (
							<button
								key={f.id}
								type="button"
								role="tab"
								aria-selected={active}
								onClick={() => {
									setFramework(f.id);
									setGroupFilter("");
									setEvidenceFilter("");
									setSearch("");
								}}
								className={`rounded-md px-2.5 py-1 text-xs font-medium ${
									active
										? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900"
										: "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
								}`}
							>
								{f.name}
								<span className={`ml-1.5 tabular-nums ${active ? "opacity-80" : "text-red-600 dark:text-red-400"}`}>{f.summary.gap ? f.summary.gap : ""}</span>
							</button>
						);
					})}
				</div>
				<Select value={period} onValueChange={(v) => setPeriod(v as PeriodId)}>
					<SelectTrigger className="h-8 w-[150px] text-xs" aria-label={m.CONTROLS_PERIOD_SELECT}>
						<SelectValue placeholder={m.CONTROLS_PERIOD_SELECT} />
					</SelectTrigger>
					<SelectContent>
						{PERIODS.map((p) => (
							<SelectItem key={p} value={p}>
								{m.CONTROLS_PERIOD_LABELS[p]}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				{selected.attestable ? (
					<div role="tablist" aria-label={m.CONTROLS_VIEW_SELECT} className="flex gap-1 rounded-lg border border-stone-200 bg-white p-1 dark:border-stone-800 dark:bg-stone-900">
						{(["controls", "applicability"] as const).map((v) => (
							<button
								key={v}
								type="button"
								role="tab"
								aria-selected={view === v}
								onClick={() => setView(v)}
								className={`rounded-md px-2.5 py-1 text-xs font-medium ${
									view === v
										? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900"
										: "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
								}`}
							>
								{v === "controls" ? m.CONTROLS_VIEW_CONTROLS : m.CONTROLS_VIEW_APPLICABILITY}
							</button>
						))}
					</div>
				) : null}
				{isLoading ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.CONTROLS_REFRESHING}</span> : null}
			</div>

			{report.unavailable.length ? (
				<p className="text-xs text-amber-700 dark:text-amber-400">{m.CONTROLS_SOURCES_UNAVAILABLE(report.unavailable.join(", "))}</p>
			) : null}

			<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
				<Tile onClick={showStatus("")} pressed={tileOn("")} label={m.CONTROLS_TILE_CONTROLS} value={s.total} hint={m.CONTROLS_TILE_HINT(selected.version)} />
				<Tile onClick={showStatus("met")} pressed={tileOn("met")} label={m.CONTROLS_TILE_MET} value={s.met} tone={s.met ? "text-emerald-600 dark:text-emerald-400" : undefined} />
				<Tile onClick={showStatus("gap")} pressed={tileOn("gap")} label={m.CONTROLS_TILE_GAP} value={s.gap} tone={s.gap ? "text-red-600 dark:text-red-400" : undefined} />
				<Tile onClick={showStatus("no_evidence")} pressed={tileOn("no_evidence")} label={m.CONTROLS_TILE_NO_EVIDENCE} value={s.no_evidence} tone={s.no_evidence ? "text-amber-600 dark:text-amber-400" : undefined} />
			</div>

			{/* SHIELD: coverage of an attestable framework, and where its controls come from. */}
			{coverage || selected.source ? (
				<div className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300" data-testid="controls-coverage">
					{coverage ? <p>{m.CONTROLS_COVERAGE(selected.id, coverage.withStatus, coverage.controls, coverage.observed, coverage.attestedOnly)}</p> : null}
					{coverage ? <p>{m.CONTROLS_COVERAGE_DECIDED(selected.id, coverage.decided, coverage.controls, coverage.notApplicable, coverage.partial)}</p> : null}
					{selected.source ? (
						<p className="text-stone-500 dark:text-stone-400">
							<a href={selected.source.url} target="_blank" rel="noopener noreferrer" className="text-sky-700 hover:underline dark:text-sky-400">
								{m.CONTROLS_SOURCE(selected.source.document, selected.source.title, selected.source.published)}
							</a>
						</p>
					) : null}
				</div>
			) : null}

			{/* SHIELD: control status history — loading, failed, nothing recorded yet, or since when. */}
			<div className="flex flex-col gap-1.5 rounded-lg border border-stone-200 bg-white p-3 dark:border-stone-800 dark:bg-stone-900" data-testid="controls-history-state">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.CONTROLS_HISTORY_TITLE}</span>
					<ControlTimelineLegend />
				</div>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.CONTROLS_HISTORY_RANGE(historyDay(range.from), historyDay(range.to))}</p>
				{historyFetch.error && !historyCurrent ? (
					<div className="flex flex-wrap items-center gap-2 text-xs text-red-700 dark:text-red-300">
						<span>{m.CONTROLS_HISTORY_FAILED}</span>
						<Button size="sm" variant="outline" className="h-7" onClick={loadHistory}>
							{m.CONTROLS_RETRY}
						</Button>
					</div>
				) : !historyCurrent ? (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.CONTROLS_HISTORY_LOADING}</p>
				) : historyReport?.firstRecordedDay ? (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.CONTROLS_HISTORY_STARTED(historyDay(historyReport.firstRecordedDay))}</p>
				) : (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.CONTROLS_HISTORY_EMPTY}</p>
				)}
			</div>

			<div className="flex flex-wrap justify-end gap-2">
				<Button size="sm" variant="outline" disabled={!!exporting || !selected.controls.length} onClick={() => exportAs("json")}>
					<Download className="mr-1.5 h-3.5 w-3.5" />
					{exporting === "json" ? m.CONTROLS_EXPORTING : m.CONTROLS_EXPORT_JSON}
				</Button>
				<Button size="sm" variant="outline" disabled={!!exporting || !selected.controls.length} onClick={() => exportAs("csv")}>
					<Download className="mr-1.5 h-3.5 w-3.5" />
					{exporting === "csv" ? m.CONTROLS_EXPORTING : m.CONTROLS_EXPORT_CSV}
				</Button>
			</div>

			{/* SHIELD: evidence packages — this environment, the framework on screen. */}
			<EvidencePackage framework={selected.id} frameworkName={selected.name} reloadKey={`${projectId || ""}:${environment || ""}`} />

			{/* SHIELD: findings — this environment's, and suggestions for the framework on screen. */}
			<FindingSuggestions framework={selected.id} frameworkName={selected.name} reloadKey={`${projectId || ""}:${environment || ""}`} />

			{/* SHIELD: the filters apply to both views. */}
			<div className="flex flex-wrap items-center justify-end gap-2" data-testid="controls-filters">
				<Input
					type="search"
					className="h-8 w-[180px] text-xs"
					aria-label={m.CONTROLS_SEARCH}
					placeholder={m.CONTROLS_SEARCH_PLACEHOLDER}
					value={search}
					onChange={(e) => setSearch(e.target.value)}
				/>
				{groups.length ? (
					<Select value={groupFilter || ALL} onValueChange={(v) => setGroupFilter(v === ALL ? "" : v)}>
						<SelectTrigger className="h-8 w-[150px] text-xs" aria-label={m.CONTROLS_GROUP_FILTER_LABELS[selected.id]?.[0] ?? m.CONTROLS_FILTER_GROUP}>
							<SelectValue placeholder={m.CONTROLS_GROUP_FILTER_LABELS[selected.id]?.[1] ?? m.CONTROLS_FILTER_ALL_GROUPS} />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>{m.CONTROLS_GROUP_FILTER_LABELS[selected.id]?.[1] ?? m.CONTROLS_FILTER_ALL_GROUPS}</SelectItem>
							{topGroups(groups).map((g) => (
								<SelectItem key={g.id} value={g.id}>
									{g.title}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				) : null}
				{selected.attestable ? (
					<Select value={evidenceFilter || ALL} onValueChange={(v) => setEvidenceFilter(v === ALL ? "" : (v as EvidenceBasis))}>
						<SelectTrigger className="h-8 w-[170px] text-xs" aria-label={m.CONTROLS_FILTER_EVIDENCE}>
							<SelectValue placeholder={m.CONTROLS_FILTER_ALL_EVIDENCE} />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>{m.CONTROLS_FILTER_ALL_EVIDENCE}</SelectItem>
							{EVIDENCE_BASES.map((b) => (
								<SelectItem key={b} value={b}>
									{b === "observed" ? m.SOA_EVIDENCE_OBSERVED : m.SOA_EVIDENCE_ATTESTED}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				) : null}
				<Select value={status || ALL} onValueChange={(v) => setStatus(v === ALL ? "" : (v as CheckStatus))}>
					<SelectTrigger className="h-8 w-[150px] text-xs" aria-label={m.CONTROLS_FILTER_ALL}>
						<SelectValue placeholder={m.CONTROLS_FILTER_ALL} />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={ALL}>{m.CONTROLS_FILTER_ALL}</SelectItem>
						{CHECK_STATUSES.map((st) => (
							<SelectItem key={st} value={st}>
								{m.CONTROLS_STATUS_LABELS[st]}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>

			{onlyControl ? (
				<div className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
					<span>{m.CONTROLS_ONLY_CONTROL(onlyControl)}</span>
					<Button size="sm" variant="outline" onClick={() => setOnlyControl("")}>
						{m.DRILL_SHOW_ALL}
					</Button>
				</div>
			) : null}
			{showApplicability ? (
				<SoaTable framework={selected} controls={rows} canManage={!!report.canManageSoa} onSaved={load} StatusBadge={ControlStatusBadge} />
			) : (
			<Panel title={m.CONTROLS_PANEL_TITLE(selected.name, selected.controls.length)}>
				{!selected.controls.length ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.CONTROLS_EMPTY}</p>
				) : !rows.length ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{onlyStatus ? m.CONTROLS_NO_MATCHES : m.CONTROLS_NO_FILTER_MATCHES}</p>
				) : (
					<div className="flex flex-col gap-3">
						{/* SHIELD: function → category → controls, where the pack groups them. */}
						{sections.map((section, i) => {
							const showTop = !!section.top && (i === 0 || sections[i - 1].top?.id !== section.top.id);
							return (
								<section key={section.group?.id ?? section.top?.id ?? `rest-${i}`} aria-label={section.group?.id ?? section.top?.title ?? undefined}>
									{showTop && section.top ? (
										<h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{section.top.title}</h3>
									) : null}
									{section.group ? (
										<p className="mb-1 text-xs text-stone-600 dark:text-stone-300">
											<span className="font-mono font-medium text-stone-700 dark:text-stone-200">{m.CONTROLS_GROUP_HEADING(section.group.id, section.controls.length)}</span>{" "}
											{section.group.title}
										</p>
									) : null}
									<ul>
										{section.controls.map((control) => (
											<ControlRow key={control.id} control={control} history={historyView} defaultOpen={!!onlyControl && control.controlId === onlyControl} />
										))}
									</ul>
								</section>
							);
						})}
					</div>
				)}
			</Panel>
			)}

			<p className="text-xs text-stone-500 dark:text-stone-400">
				{m.CONTROLS_GENERATED(formatDateTime(report.generatedAt), day(report.period.start), day(report.period.end))}
			</p>
		</div>
	);
}
