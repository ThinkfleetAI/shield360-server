"use client";

/**
 * SHIELD: Telemetry → Issues: exceptions and error logs grouped into issues
 * by fingerprint (type + normalised message + top frames), with how often
 * and since when they happen, the releases they appear in, triage (resolve,
 * ignore, reopen) and links to the last trace and its logs. A new issue and
 * a resolved one coming back raise alerts (issue.new, issue.regression).
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Bug } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import { alertsApi, Empty, Failed, Forbidden, Loading, SELECT_CLASSES, useAlertsData } from "@/components/(playground)/alerts/parts";
import { ISSUE_SORTS, ISSUE_STATUSES, type IssueListView, type IssueSort, type IssueStatus, type IssueView } from "@/lib/issues/shared";
import { LOGS_PATH } from "@/lib/platform/logs/links";
import { issueOccurrencesHref } from "@/lib/apm/drill";
import { cn } from "@/lib/utils";

const TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/40 dark:text-rose-300";

function IssueDetail({ issue, canManage, onChanged }: { issue: IssueView; canManage: boolean; onChanged: (i: IssueView) => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const set = async (status: IssueStatus) => {
		setBusy(true);
		try {
			onChanged(await alertsApi<IssueView>(`/api/telemetry/issues/${encodeURIComponent(issue.id)}`, { method: "PATCH", body: JSON.stringify({ status }) }));
			toast.success(m.ISSUE_STATUS_SAVED);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="space-y-3 rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="min-w-0">
					<h2 className="wrap-break-word font-semibold text-stone-900 dark:text-stone-100">{issue.title}</h2>
					<p className="text-xs text-stone-500 dark:text-stone-400">
						{issue.service || "—"} · {m.ISSUE_SOURCE_LABELS[issue.source]} ·{" "}
						{/* SHIELD: drill-down (E13) — the count opens every occurrence, not only the last trace. */}
						<Link className="text-primary underline-offset-2 hover:underline" href={issueOccurrencesHref(issue)} title={m.ISSUE_ALL_OCCURRENCES}>
							{m.ISSUE_COUNT(issue.count)}
						</Link>
					</p>
				</div>
				{canManage ? (
					<div className="flex gap-1">
						{issue.status !== "resolved" ? (
							<Button size="sm" disabled={busy} onClick={() => set("resolved")}>
								{m.ISSUE_RESOLVE}
							</Button>
						) : null}
						{issue.status !== "ignored" ? (
							<Button size="sm" variant="outline" disabled={busy} onClick={() => set("ignored")}>
								{m.ISSUE_IGNORE}
							</Button>
						) : null}
						{issue.status !== "open" ? (
							<Button size="sm" variant="outline" disabled={busy} onClick={() => set("open")}>
								{m.ISSUE_REOPEN}
							</Button>
						) : null}
					</div>
				) : null}
			</div>
			<dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
				<div>
					<dt className="text-xs text-stone-500 dark:text-stone-400">{m.ISSUE_FIRST_SEEN}</dt>
					<dd className="text-stone-900 dark:text-stone-100">{formatDateTime(issue.firstSeen)}</dd>
				</div>
				<div>
					<dt className="text-xs text-stone-500 dark:text-stone-400">{m.ISSUE_LAST_SEEN}</dt>
					<dd className="text-stone-900 dark:text-stone-100">{formatDateTime(issue.lastSeen)}</dd>
				</div>
				<div>
					<dt className="text-xs text-stone-500 dark:text-stone-400">{m.ISSUE_RELEASES}</dt>
					<dd className="wrap-break-word text-stone-900 dark:text-stone-100">
						{/* SHIELD: release tracking — each release opens its comparison. */}
						{issue.releases.length
							? issue.releases.map((r, i) => (
									<span key={r}>
										{i ? ", " : ""}
										<Link
											className="text-primary underline-offset-2 hover:underline"
											href={`/releases?${new URLSearchParams({ ...(issue.service ? { app: issue.service } : {}), release: r }).toString()}`}
										>
											{r}
										</Link>
									</span>
								))
							: "—"}
					</dd>
				</div>
				<div>
					<dt className="text-xs text-stone-500 dark:text-stone-400">{m.ISSUE_STATUS}</dt>
					<dd className="text-stone-900 dark:text-stone-100">
						{m.ISSUE_STATUS_LABELS[issue.status]}
						{issue.regressedAt ? ` · ${m.ISSUE_REGRESSED(formatDateTime(issue.regressedAt))}` : ""}
						{issue.resolvedByEmail ? ` · ${issue.resolvedByEmail}` : ""}
					</dd>
				</div>
			</dl>
			{issue.message ? <p className="whitespace-pre-wrap wrap-break-word rounded-sm bg-stone-50 p-2 font-mono text-xs text-stone-700 dark:bg-stone-950 dark:text-stone-300">{issue.message}</p> : null}
			{issue.frames.length ? (
				<div>
					<h3 className="mb-1 text-xs font-medium text-stone-500 dark:text-stone-400">{m.ISSUE_FRAMES}</h3>
					<ol className="space-y-0.5 font-mono text-xs text-stone-700 dark:text-stone-300">
						{issue.frames.map((f, i) => (
							<li key={i} className="break-all">
								{f}
							</li>
						))}
					</ol>
				</div>
			) : null}
			{issue.lastTraceId ? (
				<div className="flex flex-wrap gap-3 text-sm">
					<Link className="text-primary underline-offset-2 hover:underline" href={`/telemetry/traces/${encodeURIComponent(issue.lastTraceId)}`}>
						{m.ISSUE_OPEN_TRACE}
					</Link>
					<Link className="text-primary underline-offset-2 hover:underline" href={`${LOGS_PATH}?logTrace=${encodeURIComponent(issue.lastTraceId)}`}>
						{m.ISSUE_OPEN_LOGS}
					</Link>
				</div>
			) : null}
		</div>
	);
}

export default function IssuesPage() {
	const m = getMessage();
	const params = useSearchParams();
	const [status, setStatus] = useState<IssueStatus>("open");
	const [sort, setSort] = useState<IssueSort>("last_seen");
	const [selected, setSelected] = useState<string | null>(params.get("issue"));
	const [load, reload, update] = useAlertsData<IssueListView>(`/api/telemetry/issues?status=${status}&sort=${sort}`);
	const [direct] = useAlertsData<IssueView>(selected ? `/api/telemetry/issues/${encodeURIComponent(selected)}` : null);
	useEffect(() => {
		const fromUrl = params.get("issue");
		if (fromUrl) setSelected(fromUrl);
	}, [params]);
	const canManage = load.state === "ready" && load.data.canManage;
	const listed = load.state === "ready" ? load.data.items.find((i) => i.id === selected) : undefined;
	const shown = listed ?? (direct.state === "ready" ? direct.data : undefined);
	const onChanged = (issue: IssueView) => {
		update((current) => ({ ...current, items: current.items.map((i) => (i.id === issue.id ? issue : i)).filter((i) => i.status === status) }));
		if (issue.status !== status) reload();
	};

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_TELEMETRY}
				title={m.ISSUES_TITLE}
				description={m.ISSUES_DESCRIPTION}
				icon={<Bug className="h-4 w-4" />}
				tone={TONE}
				actions={
					<select className={cn(SELECT_CLASSES, "w-auto")} value={sort} onChange={(e) => setSort(e.target.value as IssueSort)} aria-label={m.ISSUE_SORT_LABEL}>
						{ISSUE_SORTS.map((s) => (
							<option key={s} value={s}>
								{m.ISSUE_SORT_LABELS[s]}
							</option>
						))}
					</select>
				}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<div className="flex flex-wrap gap-1" role="tablist" aria-label={m.ISSUE_STATUS}>
					{ISSUE_STATUSES.map((s) => (
						<button
							key={s}
							role="tab"
							aria-selected={status === s}
							onClick={() => setStatus(s)}
							className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
								status === s
									? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900"
									: "border-stone-200 bg-white text-stone-600 hover:bg-stone-50 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
							}`}
						>
							{m.ISSUE_STATUS_LABELS[s]}
							{load.state === "ready" ? ` (${load.data.counts[s]})` : ""}
						</button>
					))}
				</div>
				{load.state === "loading" ? <Loading /> : null}
				{load.state === "forbidden" ? <Forbidden message={load.message} /> : null}
				{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
				{load.state === "ready" && !load.data.items.length ? <Empty>{status === "open" ? m.ISSUES_EMPTY_OPEN : m.ISSUES_EMPTY}</Empty> : null}
				{load.state === "ready" && load.data.items.length ? (
					<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
						<table className="w-full text-left text-sm">
							<thead className="border-b border-stone-200 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
								<tr>
									<th className="px-3 py-2 font-medium">{m.ISSUE_COL_ISSUE}</th>
									<th className="px-3 py-2 font-medium">{m.ISSUE_COL_SERVICE}</th>
									<th className="px-3 py-2 font-medium">{m.ISSUE_COL_EVENTS}</th>
									<th className="px-3 py-2 font-medium">{m.ISSUE_LAST_SEEN}</th>
									<th className="px-3 py-2 font-medium">{m.ISSUE_FIRST_SEEN}</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
								{load.data.items.map((issue) => (
									<tr
										key={issue.id}
										tabIndex={0}
										onClick={() => setSelected(issue.id)}
										onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setSelected(issue.id)}
										className={`cursor-pointer hover:bg-stone-50 focus:bg-stone-50 focus:outline-hidden dark:hover:bg-stone-800/60 dark:focus:bg-stone-800/60 ${selected === issue.id ? "bg-stone-50 dark:bg-stone-800/60" : ""}`}
									>
										<td className="max-w-lg px-3 py-2">
											<p className="truncate font-medium text-stone-900 dark:text-stone-100">{issue.title}</p>
											<p className="truncate text-xs text-stone-500 dark:text-stone-400">{issue.culprit || m.ISSUE_SOURCE_LABELS[issue.source]}</p>
										</td>
										<td className="px-3 py-2 text-stone-600 dark:text-stone-300">{issue.service || "—"}</td>
										<td className="px-3 py-2 tabular-nums text-stone-600 dark:text-stone-300">
											<Link className="hover:underline" href={issueOccurrencesHref(issue)} title={m.ISSUE_ALL_OCCURRENCES} onClick={(e) => e.stopPropagation()}>
												{issue.count.toLocaleString("en-US")}
											</Link>
										</td>
										<td className="whitespace-nowrap px-3 py-2 text-stone-600 dark:text-stone-300">{formatDateTime(issue.lastSeen)}</td>
										<td className="whitespace-nowrap px-3 py-2 text-stone-500 dark:text-stone-400">{formatDateTime(issue.firstSeen)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				) : null}
				{shown ? <IssueDetail key={shown.id} issue={shown} canManage={canManage} onChanged={onChanged} /> : null}
			</section>
		</div>
	);
}
