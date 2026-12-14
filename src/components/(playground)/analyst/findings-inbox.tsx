"use client";

/**
 * Monitor → Findings: what the AI analyst found in this environment, newest
 * first. Filter by status, kind and severity; open one to read it, see its
 * evidence, mark it useful or noise, and acknowledge, dismiss or resolve it.
 * ?finding=<id> (the link an "Investigation ready" notification carries)
 * opens that finding.
 */

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import {
	FINDING_KINDS,
	FINDING_STATUSES,
	moneyRange,
	type AnalystSettingsView,
	type FindingStatus,
	type FindingView,
} from "@/lib/platform/analyst/types";
import { formatDateTime } from "@/utils/date";
import { alertsApi, Empty, Failed, Forbidden, Loading, SELECT_CLASSES, SeverityBadge, useAlertsData } from "../alerts/parts";
import ChecksBar from "./checks-bar";
import FindingBody, { ConfidenceBadge, FindingStatusBadge } from "./finding-body";
import { useDemoSnapshot } from "../demo/demo-banner";
import { scrollWithinPage } from "@/utils/scroll-within-page";
import { cn } from "@/lib/utils";

type Page = { items: FindingView[]; nextCursor: string | null; counts: Record<FindingStatus, number>; canManage: boolean };
type StatusFilter = "open" | FindingStatus | "all";
const STATUS_FILTERS: StatusFilter[] = ["open", ...FINDING_STATUSES, "all"];

function FindingRow({ finding, canManage, initiallyOpen, onChange }: { finding: FindingView; canManage: boolean; initiallyOpen: boolean; onChange: (f: FindingView) => void }) {
	const m = getMessage();
	const [open, setOpen] = useState(initiallyOpen);
	useEffect(() => {
		if (initiallyOpen) scrollWithinPage(document.getElementById(`finding-${finding.id}`), { block: "nearest" });
	}, [initiallyOpen, finding.id]);
	return (
		<li id={`finding-${finding.id}`} className="px-4 py-3">
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen((v) => !v)}
				className="flex w-full items-start gap-2 rounded-xs text-left outline-hidden focus-visible:ring-2 focus-visible:ring-sky-500"
			>
				{open ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-stone-500" aria-hidden /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-stone-500" aria-hidden />}
				<span className="min-w-0 flex-1 space-y-1">
					<span className="flex flex-wrap items-center gap-2">
						<SeverityBadge severity={finding.severity} />
						<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{finding.title}</span>
						{finding.evidence.estimate ? (
							<span className="inline-flex shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800 ring-1 ring-inset ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900">
								{m.ANALYST_ESTIMATE_PER_MONTH(moneyRange(finding.evidence.estimate))}
							</span>
						) : null}
					</span>
					<span className="flex flex-wrap items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
						<span>{m.ANALYST_KIND_LABELS[finding.kind]}</span>
						<span aria-hidden>·</span>
						<span>{formatDateTime(finding.createdAt)}</span>
						<ConfidenceBadge confidence={finding.confidence} />
						<FindingStatusBadge status={finding.status} />
						{finding.feedback ? <span>{m.ANALYST_FEEDBACK_LABELS[finding.feedback]}</span> : null}
					</span>
				</span>
			</button>
			{open ? (
				<div className="mt-3 pl-6">
					<FindingBody finding={finding} canManage={canManage} onChange={onChange} />
				</div>
			) : null}
		</li>
	);
}

/** What to say when the analyst is not running for this organisation. */
function AnalystStatusNote() {
	const m = getMessage();
	const [settings] = useAlertsData<AnalystSettingsView>("/api/analyst/settings");
	const inDemo = Boolean(useDemoSnapshot());
	if (settings.state !== "ready") return null;
	const { enabled, model } = settings.data;
	if (enabled && model.configured) return null;
	// SHIELD: demo — paused on purpose; the findings below are from its earlier runs.
	if (inDemo) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.ANALYST_DEMO_PAUSED_NOTE}</p>;
	return (
		<div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
			{!enabled ? m.ANALYST_OFF_NOTE : m.ANALYST_NO_MODEL_NOTE}{" "}
			<Link href={!enabled ? "/settings/analyst" : "/chat/settings"} className="font-medium underline">
				{!enabled ? m.ANALYST_OPEN_SETTINGS : m.ANALYST_CONFIGURE_MODEL}
			</Link>
		</div>
	);
}

export default function FindingsInbox() {
	const m = getMessage();
	const params = useSearchParams();
	const focus = params.get("finding");
	const [status, setStatus] = useState<StatusFilter>(focus ? "all" : "open");
	const [kind, setKind] = useState("");
	const [severity, setSeverity] = useState("");
	const query = new URLSearchParams({ status, ...(kind ? { kind } : {}), ...(severity ? { severity } : {}) }).toString();
	const [load, reload, update] = useAlertsData<Page>(`/api/analyst/findings?${query}`);
	const [focused, setFocused] = useState<FindingView | null>(null);
	const [more, setMore] = useState(false);
	// Bumped when a cost finding changes status, so the savings total is read again.
	const [checksVersion, setChecksVersion] = useState(0);

	// A linked finding that is not on the first page is fetched on its own.
	useEffect(() => {
		if (!focus) return;
		alertsApi<{ finding: FindingView }>(`/api/analyst/findings/${encodeURIComponent(focus)}`)
			.then(({ finding }) => setFocused(finding))
			.catch((err) => toast.error(err instanceof Error ? err.message : m.ANALYST_LOAD_FAILED));
	}, [focus, m]);

	const loadMore = useCallback(async () => {
		if (load.state !== "ready" || !load.data.nextCursor) return;
		setMore(true);
		try {
			const next = await alertsApi<Page>(`/api/analyst/findings?${query}&cursor=${encodeURIComponent(load.data.nextCursor)}`);
			update((current) => ({ ...next, items: [...current.items, ...next.items] }));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ANALYST_LOAD_FAILED);
		} finally {
			setMore(false);
		}
	}, [load, query, update, m]);

	const onChange = (next: FindingView) => {
		if (focused?.id === next.id) setFocused(next);
		if (next.kind === "cost") setChecksVersion((v) => v + 1);
		update((current) => ({ ...current, items: current.items.map((f) => (f.id === next.id ? next : f)) }));
	};

	const items = load.state === "ready" ? load.data.items : [];
	const showFocused = focused && !items.some((f) => f.id === focused.id);
	const canManage = load.state === "ready" && load.data.canManage;

	return (
		<div className="flex flex-col gap-3">
			<AnalystStatusNote />
			<ChecksBar key={checksVersion} showSavings={kind === "cost"} kind={kind} onRan={reload} />
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div role="group" aria-label={m.ANALYST_FILTER_STATUS} className="inline-flex flex-wrap rounded-md border border-stone-200 p-0.5 dark:border-stone-800">
					{STATUS_FILTERS.map((s) => (
						<button
							key={s}
							type="button"
							aria-pressed={status === s}
							onClick={() => setStatus(s)}
							className={`rounded px-2.5 py-1 text-xs font-medium outline-hidden focus-visible:ring-2 focus-visible:ring-sky-500 ${
								status === s ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
							}`}
						>
							{s === "open" ? m.ANALYST_FILTER_OPEN : s === "all" ? m.ANALYST_FILTER_ALL : m.ANALYST_STATUS_LABELS[s]}
							{load.state === "ready" && s !== "open" && s !== "all" ? ` (${load.data.counts[s] ?? 0})` : null}
						</button>
					))}
				</div>
				<div className="flex items-center gap-2">
					<select aria-label={m.ANALYST_FILTER_KIND} className={cn(SELECT_CLASSES, "w-40")} value={kind} onChange={(e) => setKind(e.target.value)}>
						<option value="">{m.ANALYST_FILTER_KIND_ALL}</option>
						{FINDING_KINDS.map((k) => (
							<option key={k} value={k}>
								{m.ANALYST_KIND_LABELS[k]}
							</option>
						))}
					</select>
					<select aria-label={m.ALERTS_FILTER_SEVERITY} className={cn(SELECT_CLASSES, "w-36")} value={severity} onChange={(e) => setSeverity(e.target.value)}>
						<option value="">{m.ALERTS_FILTER_SEVERITY_ALL}</option>
						<option value="critical">{m.ALERT_SEVERITY_CRITICAL}</option>
						<option value="warning">{m.ALERT_SEVERITY_WARNING}</option>
						<option value="info">{m.ALERT_SEVERITY_INFO}</option>
					</select>
				</div>
			</div>
			{load.state === "ready" && !load.data.canManage ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.ANALYST_READ_ONLY}</p> : null}

			{showFocused ? (
				<ul className="rounded-lg border border-sky-200 bg-white dark:border-sky-900 dark:bg-stone-900">
					<FindingRow finding={focused} canManage={canManage} initiallyOpen onChange={onChange} />
				</ul>
			) : null}

			{load.state === "loading" ? (
				<Loading />
			) : load.state === "forbidden" ? (
				<Forbidden message={load.message} />
			) : load.state === "error" ? (
				<Failed message={load.message} onRetry={reload} />
			) : !items.length ? (
				<Empty>{status === "open" && !kind && !severity ? m.ANALYST_EMPTY_OPEN : m.ANALYST_EMPTY_FILTERED}</Empty>
			) : (
				<>
					<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
						{items.map((finding) => (
							<FindingRow key={finding.id} finding={finding} canManage={canManage} initiallyOpen={finding.id === focus} onChange={onChange} />
						))}
					</ul>
					{load.data.nextCursor ? (
						<div className="flex justify-center">
							<Button size="sm" variant="outline" onClick={loadMore} disabled={more}>
								{more ? m.ALERTS_LOADING : m.ALERTS_LOAD_MORE}
							</Button>
						</div>
					) : null}
				</>
			)}
		</div>
	);
}
