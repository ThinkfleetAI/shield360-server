"use client";

/**
 * SHIELD: Alerts → Incidents: the project's incidents, PagerDuty-style.
 * Alerts that match an escalation policy open (or join) an incident, which
 * pages people until someone acknowledges it. Each incident has a timeline
 * of who did what and when, its alerts, and notes.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
// SHIELD: investigation detail pages — the incident on its own Details / Timeline / Evidence page.
import { incidentDetailHref } from "@/lib/investigation/shared";
import { CheckCircle2, Eye, Siren } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import InvestigationPanel, { useInvestigations } from "../analyst/investigation-panel";
import type { FixKind, IncidentDetailView, IncidentStatusFilter, IncidentView, SimilarIncidentView } from "@/lib/incidents/shared";
import { FIX_KINDS, INCIDENT_STATUS_FILTERS, RESOLUTION_NOTE_MAX } from "@/lib/incidents/shared";
import { alertsApi, Empty, Failed, Forbidden, Loading, SeverityBadge, useAlertsData, useAlertsMeta } from "./parts";
// SHIELD: Investigate an issue — an incident opens the workspace's Investigate page, prefilled.
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

const STATUS_TONE: Record<string, string> = {
	triggered: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	acknowledged: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	resolved: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
};

export function IncidentStatusBadge({ status }: { status: string }) {
	const m = getMessage();
	return (
		<span className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${STATUS_TONE[status] || STATUS_TONE.triggered}`}>
			{m.INCIDENT_STATUS_LABELS[status] || status}
		</span>
	);
}

type ListData = { items: IncidentView[]; counts: Record<string, number> };

function timelineText(entry: IncidentDetailView["timeline"][number]): string {
	const m = getMessage();
	const who = entry.actorEmail || (entry.actorType === "system" ? m.INCIDENT_ACTOR_SYSTEM : entry.actorType === "link" ? m.INCIDENT_ACTOR_LINK : m.INCIDENT_ACTOR_SOMEONE);
	const d = entry.detail || {};
	switch (entry.type) {
		case "triggered":
			return m.INCIDENT_TIMELINE_TRIGGERED(String(d.kind || ""));
		case "alert_added":
			return m.INCIDENT_TIMELINE_ALERT_ADDED(String(d.kind || ""));
		case "severity_raised":
			return m.INCIDENT_TIMELINE_SEVERITY(String(d.to || ""));
		case "notified":
			return m.INCIDENT_TIMELINE_NOTIFIED(Number(d.channels || 0), Number(d.people || 0));
		case "escalated":
			return m.INCIDENT_TIMELINE_ESCALATED(Number(d.level || 0), Number(d.channels || 0), Number(d.people || 0));
		case "acknowledged":
			return m.INCIDENT_TIMELINE_ACKNOWLEDGED(who);
		case "resolved":
			return d.auto ? m.INCIDENT_TIMELINE_AUTO_RESOLVED : m.INCIDENT_TIMELINE_RESOLVED(who);
		case "note":
			return m.INCIDENT_TIMELINE_NOTE(who);
		case "grouping_closed":
			return m.INCIDENT_TIMELINE_GROUPING_CLOSED(Number(d.windowMinutes || 0));
		default:
			return entry.type;
	}
}

/**
 * SHIELD: the AI analyst's investigation of the incident — of its first alert
 * with a finished one, or else its first alert's state. Not shown to a role
 * without the analyst's findings (the hook gets a 403 and stays unavailable).
 */
function IncidentInvestigation({ alertIds }: { alertIds: string[] }) {
	const m = getMessage();
	const key = alertIds.slice(0, 100).join(",");
	const ids = useMemo(() => (key ? key.split(",") : []), [key]);
	const [state, update] = useInvestigations(ids);
	if (!state.available || !ids.length) return null;
	const views = ids.map((id) => state.byAlert.get(id)).filter((v): v is NonNullable<typeof v> => !!v);
	const view = views.find((v) => v.status === "done" && v.finding) ?? views.find((v) => v.status === "pending" || v.status === "running") ?? views[0];
	if (!view) return null;
	return (
		<section className="space-y-2">
			<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.INCIDENT_INVESTIGATION_HEADING}</h3>
			<InvestigationPanel view={view} canManage={state.canManage} onChange={update} />
		</section>
	);
}

/**
 * SHIELD: incident memory — how the incident was fixed. Saving it resolves an
 * open incident, or records the fix on one already resolved.
 */
function IncidentFix({ incident, canManage, onSaved }: { incident: IncidentDetailView; canManage: boolean; onSaved: (view: IncidentView) => void }) {
	const m = getMessage();
	const [fixKind, setFixKind] = useState<FixKind | "">(incident.resolution?.fixKind ?? "");
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);
	if (!canManage) {
		return incident.resolution ? (
			<p className="text-sm text-stone-700 dark:text-stone-300">{m.INCIDENT_FIX_RECORDED(m.INCIDENT_FIX_KINDS[incident.resolution.fixKind])}</p>
		) : null;
	}
	const save = async () => {
		if (!fixKind) return;
		setBusy(true);
		try {
			const view = await alertsApi<IncidentView>(`/api/alerting/incidents/${encodeURIComponent(incident.id)}/resolve`, {
				method: "POST",
				body: JSON.stringify({ fixKind, ...(note.trim() ? { note: note.trim() } : {}) }),
			});
			setNote("");
			toast.success(m.INCIDENT_FIX_SAVED_TOAST);
			onSaved(view);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<section className="space-y-2">
			<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.INCIDENT_FIX_HEADING}</h3>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.INCIDENT_FIX_HINT}</p>
			{incident.resolution ? <p className="text-sm text-stone-700 dark:text-stone-300">{m.INCIDENT_FIX_RECORDED(m.INCIDENT_FIX_KINDS[incident.resolution.fixKind])}</p> : null}
			<select
				aria-label={m.INCIDENT_FIX_KIND}
				value={fixKind}
				onChange={(e) => setFixKind(e.target.value as FixKind | "")}
				className="h-9 w-full rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100"
			>
				<option value="">{m.INCIDENT_FIX_NONE}</option>
				{FIX_KINDS.map((k) => (
					<option key={k} value={k}>
						{m.INCIDENT_FIX_KINDS[k]}
					</option>
				))}
			</select>
			<Textarea value={note} maxLength={RESOLUTION_NOTE_MAX} onChange={(e) => setNote(e.target.value)} placeholder={m.INCIDENT_FIX_NOTE_PLACEHOLDER} aria-label={m.INCIDENT_FIX_NOTE_PLACEHOLDER} />
			<Button size="sm" variant="outline" disabled={busy || !fixKind} onClick={save}>
				<CheckCircle2 className="mr-1 h-4 w-4" aria-hidden />
				{m.INCIDENT_FIX_SAVE}
			</Button>
		</section>
	);
}

/** SHIELD: incident memory — similar past incidents of the project, and how each was fixed. */
function SimilarIncidents({ similar }: { similar: SimilarIncidentView[] }) {
	const m = getMessage();
	return (
		<section className="space-y-2">
			<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.INCIDENT_SIMILAR_HEADING}</h3>
			{similar.length ? (
				<ul className="divide-y divide-stone-100 rounded-md border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
					{similar.map((s) => (
						<li key={s.incidentId} className="space-y-0.5 px-3 py-2 text-sm">
							<p className="truncate text-stone-800 dark:text-stone-200">{s.title}</p>
							<p className="text-xs text-stone-600 dark:text-stone-300">
								{m.INCIDENT_FIX_KINDS[s.fixKind]} · {m.INCIDENT_SIMILAR_META(formatDateTime(s.resolvedAt), s.durationMinutes)} · {s.matched.map((k) => m.INCIDENT_SIMILAR_MATCHED[k]).join(", ")}
							</p>
							{s.note ? <p className="whitespace-pre-wrap text-xs text-stone-500 dark:text-stone-400">{s.note}</p> : null}
						</li>
					))}
				</ul>
			) : (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.INCIDENT_SIMILAR_EMPTY}</p>
			)}
		</section>
	);
}

/** SHIELD: Investigate an issue — the incident as a question, its service and window. */
function incidentInvestigateQuery(incident: { title: string; service?: string | null; triggeredAt: string }): string {
	const params = new URLSearchParams({ q: getMessage().ISSUE_PREFILL_PROBLEM(incident.title).slice(0, 2_000) });
	if (incident.service) params.set("apps", incident.service);
	const at = Date.parse(incident.triggeredAt);
	if (Number.isFinite(at)) {
		params.set("from", new Date(at - 3_600_000).toISOString());
		params.set("to", new Date(Math.min(Date.now(), at + 2 * 3_600_000)).toISOString());
	}
	return params.toString();
}

function IncidentDetail({ id, canManage, onChanged, onClose }: { id: string; canManage: boolean; onChanged: (view: IncidentView) => void; onClose: () => void }) {
	const m = getMessage();
	const [load, reload] = useAlertsData<IncidentDetailView>(`/api/alerting/incidents/${encodeURIComponent(id)}`);
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState("");
	const inWorkspace = useWorkspaceHref();
	const investigateHref = load.state === "ready" ? inWorkspace(`/telemetry/investigate?${incidentInvestigateQuery(load.data)}`) : null;

	const act = async (action: "acknowledge" | "resolve") => {
		setBusy(true);
		try {
			const view = await alertsApi<IncidentView>(`/api/alerting/incidents/${encodeURIComponent(id)}/${action}`, { method: "POST" });
			onChanged(view);
			toast.success(action === "acknowledge" ? m.INCIDENT_ACKNOWLEDGED_TOAST : m.INCIDENT_RESOLVED_TOAST);
			reload();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const addNote = async () => {
		if (!note.trim()) return;
		setBusy(true);
		try {
			await alertsApi<IncidentDetailView>(`/api/alerting/incidents/${encodeURIComponent(id)}/notes`, { method: "POST", body: JSON.stringify({ text: note }) });
			setNote("");
			reload();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<Sheet open onOpenChange={(open) => !open && onClose()}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-xl">
				{load.state === "loading" ? <Loading /> : null}
				{load.state === "forbidden" ? <Forbidden message={load.message} /> : null}
				{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
				{load.state === "ready" ? (
					<div className="space-y-5">
						<SheetHeader>
							<SheetTitle className="pr-6">{load.data.title}</SheetTitle>
							<SheetDescription>
								{load.data.service ? `${load.data.service} · ` : ""}
								{m.INCIDENT_TRIGGERED_AT(formatDateTime(load.data.triggeredAt))}
							</SheetDescription>
						</SheetHeader>
						<div className="flex flex-wrap items-center gap-2">
							<SeverityBadge severity={load.data.severity} />
							<IncidentStatusBadge status={load.data.status} />
							{load.data.policyName ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.INCIDENT_POLICY_LABEL(load.data.policyName)}</span> : null}
							{investigateHref ? (
								<Button size="sm" variant="outline" asChild>
									<Link href={investigateHref}>{m.ISSUE_FROM_PROBLEM}</Link>
								</Button>
							) : null}
							<Button size="sm" variant="outline" asChild>
								<Link href={incidentDetailHref(load.data.id)}>{m.INVT_OPEN_DETAILS}</Link>
							</Button>
						</div>
						{canManage && load.data.status !== "resolved" ? (
							<div className="flex flex-wrap gap-2">
								{load.data.status === "triggered" ? (
									<Button size="sm" disabled={busy} onClick={() => act("acknowledge")}>
										<Eye className="mr-1 h-4 w-4" aria-hidden />
										{m.INCIDENT_NOTIFY_ACKNOWLEDGE}
									</Button>
								) : null}
								<Button size="sm" variant="outline" disabled={busy} onClick={() => act("resolve")}>
									<CheckCircle2 className="mr-1 h-4 w-4" aria-hidden />
									{m.INCIDENT_NOTIFY_RESOLVE}
								</Button>
							</div>
						) : null}

						<section className="space-y-2">
							<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.INCIDENT_ALERTS_HEADING(load.data.alerts.length)}</h3>
							<ul className="divide-y divide-stone-100 rounded-md border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
								{load.data.alerts.map((a) => (
									<li key={a.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
										<span className="min-w-0 truncate text-stone-800 dark:text-stone-200">{a.title}</span>
										<span className="shrink-0 text-xs text-stone-500 dark:text-stone-400">
											{a.status === "resolved" ? m.INCIDENT_ALERT_RESOLVED : m.INCIDENT_ALERT_FIRING} · {formatDateTime(a.firedAt)}
										</span>
									</li>
								))}
							</ul>
						</section>

						<IncidentInvestigation alertIds={load.data.alerts.map((a) => a.id)} />

						<IncidentFix incident={load.data} canManage={canManage} onSaved={(view) => { onChanged(view); reload(); }} />
						<SimilarIncidents similar={load.data.similar} />

						<section className="space-y-2">
							<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.INCIDENT_TIMELINE_HEADING}</h3>
							<ol className="space-y-2 border-l border-stone-200 pl-4 dark:border-stone-800">
								{load.data.timeline.map((entry) => (
									<li key={entry.id} className="text-sm">
										<p className="text-stone-800 dark:text-stone-200">{timelineText(entry)}</p>
										{entry.message ? <p className="whitespace-pre-wrap text-stone-600 dark:text-stone-300">{entry.message}</p> : null}
										<p className="text-xs text-stone-500 dark:text-stone-400">{formatDateTime(entry.createdAt)}</p>
									</li>
								))}
							</ol>
						</section>

						{canManage ? (
							<section className="space-y-2">
								<Textarea value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} placeholder={m.INCIDENT_NOTE_PLACEHOLDER} aria-label={m.INCIDENT_NOTE_PLACEHOLDER} />
								<Button size="sm" variant="outline" disabled={busy || !note.trim()} onClick={addNote}>
									{m.INCIDENT_NOTE_ADD}
								</Button>
							</section>
						) : null}
					</div>
				) : null}
			</SheetContent>
		</Sheet>
	);
}

export default function Incidents() {
	const m = getMessage();
	const params = useSearchParams();
	const meta = useAlertsMeta();
	const [status, setStatus] = useState<IncidentStatusFilter>("open");
	const [selected, setSelected] = useState<string | null>(params.get("incident"));
	const [load, reload, update] = useAlertsData<ListData>(`/api/alerting/incidents?status=${status}`);
	const canManage = meta.state === "ready" && meta.data.canManage;

	useEffect(() => {
		const fromUrl = params.get("incident");
		if (fromUrl) setSelected(fromUrl);
	}, [params]);

	const onChanged = useCallback(
		(view: IncidentView) => update((current) => ({ ...current, items: current.items.map((i) => (i.id === view.id ? view : i)) })),
		[update]
	);

	const filters = useMemo(() => INCIDENT_STATUS_FILTERS, []);

	return (
		<div className="space-y-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap gap-1" role="tablist" aria-label={m.INCIDENT_FILTER_LABEL}>
					{filters.map((f) => (
						<button
							key={f}
							role="tab"
							aria-selected={status === f}
							onClick={() => setStatus(f)}
							className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
								status === f
									? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900"
									: "border-stone-200 bg-white text-stone-600 hover:bg-stone-50 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
							}`}
						>
							{m.INCIDENT_FILTER_LABELS[f]}
							{load.state === "ready" && (f === "triggered" || f === "acknowledged") ? ` (${load.data.counts[f] ?? 0})` : ""}
						</button>
					))}
				</div>
			</div>

			{load.state === "loading" ? <Loading /> : null}
			{load.state === "forbidden" ? <Forbidden message={load.message} /> : null}
			{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
			{load.state === "ready" && !load.data.items.length ? (
				<Empty>
					<Siren className="mx-auto mb-2 h-5 w-5" aria-hidden />
					{status === "open" ? m.INCIDENT_EMPTY_OPEN : m.INCIDENT_EMPTY}
				</Empty>
			) : null}
			{load.state === "ready" && load.data.items.length ? (
				<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
					<table className="w-full text-left text-sm">
						<thead className="border-b border-stone-200 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
							<tr>
								<th className="px-3 py-2 font-medium">{m.INCIDENT_COL_STATUS}</th>
								<th className="px-3 py-2 font-medium">{m.INCIDENT_COL_TITLE}</th>
								<th className="px-3 py-2 font-medium">{m.INCIDENT_COL_SERVICE}</th>
								<th className="px-3 py-2 font-medium">{m.INCIDENT_COL_ALERTS}</th>
								<th className="px-3 py-2 font-medium">{m.INCIDENT_COL_TRIGGERED}</th>
								<th className="px-3 py-2 font-medium">{m.INCIDENT_COL_RESPONDER}</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
							{load.data.items.map((incident) => (
								<tr
									key={incident.id}
									tabIndex={0}
									onClick={() => setSelected(incident.id)}
									onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setSelected(incident.id)}
									className="cursor-pointer hover:bg-stone-50 focus:bg-stone-50 focus:outline-hidden dark:hover:bg-stone-800/60 dark:focus:bg-stone-800/60"
								>
									<td className="px-3 py-2">
										<div className="flex flex-wrap gap-1">
											<IncidentStatusBadge status={incident.status} />
											<SeverityBadge severity={incident.severity} />
										</div>
									</td>
									<td className="max-w-md truncate px-3 py-2 text-stone-900 dark:text-stone-100">{incident.title}</td>
									<td className="px-3 py-2 text-stone-600 dark:text-stone-300">{incident.service || "—"}</td>
									<td className="px-3 py-2 text-stone-600 dark:text-stone-300">{incident.alertCount}</td>
									<td className="whitespace-nowrap px-3 py-2 text-stone-600 dark:text-stone-300">{formatDateTime(incident.triggeredAt)}</td>
									<td className="px-3 py-2 text-stone-600 dark:text-stone-300">
										{incident.resolvedByEmail || incident.acknowledgedByEmail || (incident.autoResolved ? m.INCIDENT_ACTOR_SYSTEM : "—")}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : null}
			{selected ? <IncidentDetail id={selected} canManage={canManage} onChanged={onChanged} onClose={() => setSelected(null)} /> : null}
		</div>
	);
}
