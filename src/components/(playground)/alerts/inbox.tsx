"use client";

/**
 * Alerts → Inbox: what fired in this project, newest first. Filter by status
 * and severity, open the page the alert is about, and acknowledge it.
 */

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { CheckCheck, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { ALERT_STATUS_FILTERS, type AlertStatusFilter, type AlertView } from "@/lib/alerts/shared";
import { formatDateTime } from "@/utils/date";
// SHIELD: investigation detail pages — each alert opens on its own Details / Timeline / Evidence page.
import { alertDetailHref } from "@/lib/investigation/shared";
// SHIELD: the AI analyst's investigation of each alert.
import InvestigationPanel, { useAlertIds, useInvestigations } from "../analyst/investigation-panel";
import { useCrossModuleLock } from "@/components/module-teaser";
import type { InvestigationView } from "@/lib/platform/analyst/types";
// SHIELD: alert silences — snooze, acknowledgement options, bulk actions, why-routed.
import { AlertBulkBar, AlertSilenceActions, AlertSilenceBadges } from "./alert-actions";
import {
	alertsApi,
	Empty,
	Failed,
	Forbidden,
	Loading,
	ReadOnlyNote,
	SELECT_CLASSES,
	SeverityBadge,
	useAlertsData,
	useAlertsMeta,
} from "./parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import { cn } from "@/lib/utils";

type Page = { items: AlertView[]; nextCursor: string | null; counts: { open: number; acknowledged: number } };

const NO_ALERTS: string[] = [];

const isStatus = (value: string | null): value is AlertStatusFilter => !!value && (ALERT_STATUS_FILTERS as string[]).includes(value);

function statusLabel(status: AlertStatusFilter): string {
	const m = getMessage();
	return { open: m.ALERTS_FILTER_OPEN, acknowledged: m.ALERTS_FILTER_ACKNOWLEDGED, resolved: m.ALERTS_FILTER_RESOLVED, all: m.ALERTS_FILTER_ALL }[status];
}

function SourceLink({ link }: { link: string }) {
	const m = getMessage();
	const classes =
		"inline-flex items-center gap-1 rounded-xs text-xs font-medium text-sky-700 outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-sky-500 dark:text-sky-400";
	if (link.startsWith("/")) {
		return (
			<Link href={link} className={classes}>
				{m.ALERTS_OPEN_SOURCE}
			</Link>
		);
	}
	return (
		<a href={link} target="_blank" rel="noopener noreferrer" className={classes}>
			{m.ALERTS_OPEN_SOURCE}
			<ExternalLink className="h-3 w-3" aria-hidden />
		</a>
	);
}

function AlertRow({
	alert,
	canManage,
	onAcknowledged,
	investigation,
	selection,
	onChanged,
}: {
	alert: AlertView;
	canManage: boolean;
	onAcknowledged: (a: AlertView) => void;
	investigation?: { view: InvestigationView; canManage: boolean; onChange: (v: InvestigationView) => void };
	selection?: { selected: boolean; onToggle: () => void };
	onChanged?: (a: AlertView) => void;
}) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const acknowledge = async () => {
		setBusy(true);
		try {
			onAcknowledged(await alertsApi<AlertView>(`/api/alerting/events/${alert.id}/acknowledge`, { method: "POST", body: "{}" }));
			toast.success(m.ALERTS_ACKNOWLEDGED);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_ACKNOWLEDGE_FAILED);
		} finally {
			setBusy(false);
		}
	};
	const resolved = alert.status === "resolved";
	return (
		<li id={alert.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between">
			{selection ? (
				<input type="checkbox" className="mt-1 shrink-0" checked={selection.selected} onChange={selection.onToggle} aria-label={m.ALERTS_SELECT(alert.title)} />
			) : null}
			<div className="min-w-0 flex-1 space-y-1">
				<div className="flex flex-wrap items-center gap-2">
					<SeverityBadge severity={alert.severity} />
					<span className={`text-sm font-medium ${resolved ? "text-stone-500 dark:text-stone-400" : "text-stone-900 dark:text-stone-100"}`}>{alert.title}</span>
				</div>
				{alert.body ? <p className="whitespace-pre-wrap text-sm text-stone-600 dark:text-stone-300">{alert.body}</p> : null}
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{[
						m.ALERT_KIND_LABELS[alert.kind],
						m.ALERTS_FIRED_AT(formatDateTime(alert.firedAt)),
						resolved ? m.ALERTS_RESOLVED_AT(formatDateTime(alert.resolvedAt)) : m.ALERTS_STATUS_FIRING,
						alert.occurrences > 1 ? m.ALERTS_OCCURRENCES(alert.occurrences) : null,
						m.ALERTS_DELIVERY_SUMMARY(alert.deliveries.sent, alert.deliveries.pending, alert.deliveries.failed, alert.deliveries.offInDemo),
					]
						.filter(Boolean)
						.join(" · ")}
				</p>
				<AlertSilenceBadges alert={alert} />
				{alert.acknowledgedAt ? (
					<p className="text-xs text-emerald-700 dark:text-emerald-400">
						{m.ALERTS_ACKNOWLEDGED_BY(alert.acknowledgedByEmail || m.ALERTS_SOMEONE, formatDateTime(alert.acknowledgedAt))}
					</p>
				) : null}
				{/* SHIELD: the AI analyst's investigation, for a role that may read findings. */}
				{investigation ? (
					<div className="pt-1">
						<InvestigationPanel view={investigation.view} canManage={investigation.canManage} onChange={investigation.onChange} />
					</div>
				) : null}
			</div>
			<div className="flex shrink-0 items-center gap-3">
				<Link href={alertDetailHref(alert.id)} className="text-sm font-medium text-sky-700 hover:underline dark:text-sky-400" data-testid="alert-details-link">
					{m.INVT_OPEN_DETAILS}
				</Link>
				{alert.link ? <SourceLink link={alert.link} /> : null}
				<AlertSilenceActions alert={alert} canManage={canManage} onChange={onChanged || onAcknowledged} />
				{canManage && !alert.acknowledgedAt && !resolved ? (
					<DemoReadOnly>
						<Button size="sm" variant="outline" onClick={acknowledge} disabled={busy}>
							<CheckCheck className="mr-1.5 h-3.5 w-3.5" aria-hidden />
							{busy ? m.ALERTS_ACKNOWLEDGING : m.ALERTS_ACKNOWLEDGE}
						</Button>
					</DemoReadOnly>
				) : null}
			</div>
		</li>
	);
}

export default function AlertsInbox() {
	const m = getMessage();
	const params = useSearchParams();
	const initial = params.get("status");
	const [status, setStatus] = useState<AlertStatusFilter>(isStatus(initial) ? initial : "open");
	const [severity, setSeverity] = useState("");
	const meta = useAlertsMeta();
	const query = new URLSearchParams({ status, ...(severity ? { severity } : {}) }).toString();
	const [load, reload, update] = useAlertsData<Page>(`/api/alerting/events?${query}`);
	const [more, setMore] = useState(false);
	// SHIELD: the AI analyst's investigations of the alerts on screen.
	const alertIds = useAlertIds(load.state === "ready" ? load.data.items : []);
	// SHIELD: product modules — investigations are the Security analyst's; without
	// Security none is asked for and an alert shows no investigation.
	const investigationsLocked = useCrossModuleLock("/api/analyst/investigations", "GET");
	const [investigations, updateInvestigation] = useInvestigations(investigationsLocked ? NO_ALERTS : alertIds);
	// SHIELD: alert silences — the alerts picked for a bulk action.
	const [selected, setSelected] = useState<string[]>([]);
	useEffect(() => setSelected([]), [status, severity]);

	useEffect(() => {
		if (isStatus(initial)) setStatus(initial);
	}, [initial]);

	const loadMore = useCallback(async () => {
		if (load.state !== "ready" || !load.data.nextCursor) return;
		setMore(true);
		try {
			const next = await alertsApi<Page>(`/api/alerting/events?${query}&cursor=${encodeURIComponent(load.data.nextCursor)}`);
			update((current) => ({ ...next, items: [...current.items, ...next.items] }));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setMore(false);
		}
	}, [load, query, update, m]);

	const canManage = meta.state === "ready" && meta.data.canManage;
	const onAcknowledged = (next: AlertView) =>
		update((current) => ({
			...current,
			// Acknowledged alerts leave the "open" view.
			items: status === "open" ? current.items.filter((a) => a.id !== next.id) : current.items.map((a) => (a.id === next.id ? next : a)),
			counts: { open: Math.max(0, current.counts.open - 1), acknowledged: current.counts.acknowledged + 1 },
		}));

	const onChanged = (next: AlertView) => update((current) => ({ ...current, items: current.items.map((a) => (a.id === next.id ? next : a)) }));

	return (
		<div className="flex flex-col gap-3">
			{canManage ? <AlertBulkBar ids={selected} onDone={() => {
						setSelected([]);
						reload();
					}} onClear={() => setSelected([])} /> : null}
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div role="group" aria-label={m.ALERTS_FILTER_STATUS} className="inline-flex rounded-md border border-stone-200 p-0.5 dark:border-stone-800">
					{ALERT_STATUS_FILTERS.map((s) => (
						<button
							key={s}
							type="button"
							aria-pressed={status === s}
							onClick={() => setStatus(s)}
							className={`rounded px-2.5 py-1 text-xs font-medium outline-hidden focus-visible:ring-2 focus-visible:ring-sky-500 ${
								status === s ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
							}`}
						>
							{statusLabel(s)}
						</button>
					))}
				</div>
				<div className="flex items-center gap-3">
					{load.state === "ready" ? (
						<span className="text-xs text-stone-500 dark:text-stone-400">
							{m.ALERTS_COUNT_OPEN(load.data.counts.open)} · {m.ALERTS_COUNT_ACKNOWLEDGED(load.data.counts.acknowledged)}
						</span>
					) : null}
					<select aria-label={m.ALERTS_FILTER_SEVERITY} className={cn(SELECT_CLASSES, "w-40")} value={severity} onChange={(e) => setSeverity(e.target.value)}>
						<option value="">{m.ALERTS_FILTER_SEVERITY_ALL}</option>
						<option value="critical">{m.ALERT_SEVERITY_CRITICAL}</option>
						<option value="warning">{m.ALERT_SEVERITY_WARNING}</option>
						<option value="info">{m.ALERT_SEVERITY_INFO}</option>
					</select>
				</div>
			</div>
			{meta.state === "ready" && !meta.data.canManage ? <ReadOnlyNote /> : null}

			{load.state === "loading" ? (
				<Loading />
			) : load.state === "forbidden" ? (
				<Forbidden message={load.message} />
			) : load.state === "error" ? (
				<Failed message={load.message} onRetry={reload} />
			) : !load.data.items.length ? (
				<Empty
					action={
						status === "open" && !severity ? (
							<Link href="/alerts/rules" className="text-sm font-medium text-sky-700 hover:underline dark:text-sky-400">
								{m.ALERTS_RULES_ADD}
							</Link>
						) : undefined
					}
				>
					{status === "open" && !severity ? m.ALERTS_EMPTY_OPEN : m.ALERTS_EMPTY_FILTERED}
				</Empty>
			) : (
				<>
					<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
						{load.data.items.map((alert) => (
							<AlertRow
								key={alert.id}
								alert={alert}
								canManage={canManage}
								onAcknowledged={onAcknowledged}
								onChanged={onChanged}
								selection={
									canManage
										? {
												selected: selected.includes(alert.id),
												onToggle: () => setSelected((list) => (list.includes(alert.id) ? list.filter((id) => id !== alert.id) : [...list, alert.id])),
											}
										: undefined
								}
								investigation={
									investigations.available && investigations.byAlert.get(alert.id)
										? { view: investigations.byAlert.get(alert.id)!, canManage: investigations.canManage, onChange: updateInvestigation }
										: undefined
								}
							/>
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
