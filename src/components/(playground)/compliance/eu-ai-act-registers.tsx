"use client";

/**
 * SHIELD: Compliance → EU AI Act → Serious incidents (Art. 73) and AI
 * literacy (Art. 4).
 *
 * The incident register records a serious incident against an AI system with
 * when the organisation became aware of it; the reporting deadline follows
 * from the category (2, 10 or 15 days). The literacy register records who
 * completed which training or acknowledgement, by hand or from a CSV, and
 * shows the share of members covered. The server checks every permission.
 */

import { useCallback, useEffect, useState } from "react";
import { Lock, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile, ValueTile } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import type { SystemView } from "@/lib/platform/governance/eu-ai-act";
import { daysLeft } from "@/lib/platform/governance/eu-ai-act/deadlines";
import {
	INCIDENT_CATEGORIES,
	INCIDENT_LIMITS,
	INCIDENT_STATUSES,
	LITERACY_KINDS,
	LITERACY_LIMITS,
	REPORTER_ROLES,
	type Incident,
	type IncidentCategory,
	type IncidentStatus,
	type LiteracyCoverage,
	type LiteracyKind,
	type LiteracyRecord,
	type ReporterRole,
} from "@/lib/platform/governance/eu-ai-act/types";
import { formatDateTime, formatDay } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

/** A stored moment as an <input type="datetime-local"> value, in the viewer's own zone. */
function localInput(value: string | null): string {
	if (!value) return "";
	const d = new Date(value);
	if (!Number.isFinite(d.getTime())) return "";
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** A datetime-local value as an ISO moment; empty stays empty. */
const toIso = (value: string) => (value ? new Date(value).toISOString() : null);

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
	return (
		<div className="flex flex-col gap-1">
			<Label htmlFor={id} className="text-xs text-stone-700 dark:text-stone-300">
				{label}
			</Label>
			{children}
			{hint ? <p className="text-xs text-stone-500 dark:text-stone-400">{hint}</p> : null}
		</div>
	);
}

function ChoiceSelect<T extends string>({ id, value, options, labels, onChange, disabled }: { id: string; value: T; options: readonly T[]; labels: Record<string, string>; onChange: (v: T) => void; disabled?: boolean }) {
	return (
		<Select value={value} disabled={disabled} onValueChange={(v) => onChange(v as T)}>
			<SelectTrigger id={id} className="h-8 text-xs">
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{options.map((o) => (
					<SelectItem key={o} value={o}>
						{labels[o] || o}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

// ---------------------------------------------------------------- incidents

type NewIncident = { assetKey: string; title: string; summary: string; category: IncidentCategory; widespread: boolean; reporterRole: ReporterRole; awareAt: string };

function NewIncidentDialog({ open, systems, onClose, onSaved }: { open: boolean; systems: SystemView[]; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const blank = (): NewIncident => ({ assetKey: systems[0]?.assetKey ?? "", title: "", summary: "", category: "health", widespread: false, reporterRole: "deployer", awareAt: localInput(new Date().toISOString()) });
	const [form, setForm] = useState<NewIncident>(blank);
	const [err, setErr] = useState("");
	const { fireRequest, isLoading } = useFetchWrapper<{ incident: Incident }>();
	useEffect(() => {
		if (open) {
			setForm(blank());
			setErr("");
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open]);
	if (!open) return null;
	const set = <K extends keyof NewIncident>(k: K, v: NewIncident[K]) => setForm((f) => ({ ...f, [k]: v }));
	const save = () => {
		setErr("");
		fireRequest({
			requestType: "POST",
			url: "/api/governance/eu-ai-act/incidents",
			responseDataKey: "data",
			body: JSON.stringify({ ...form, title: form.title.trim(), summary: form.summary.trim(), awareAt: toIso(form.awareAt) }),
			successCb: () => {
				toast.success(m.EU_INCIDENT_SAVED, { id: "eu-incident" });
				onSaved();
			},
			failureCb: (message?: string) => setErr(message || m.EU_SAVE_FAILED),
		});
	};
	return (
		<Dialog open onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>{m.EU_INCIDENT_NEW_TITLE}</DialogTitle>
					<DialogDescription>{m.EU_INCIDENT_NEW_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-3">
					<Field id="eu-inc-system" label={m.EU_INCIDENT_FIELD_SYSTEM}>
						<Select value={form.assetKey} onValueChange={(v) => set("assetKey", v)}>
							<SelectTrigger id="eu-inc-system" className="h-8 text-xs">
								<SelectValue placeholder={m.EU_INCIDENT_FIELD_SYSTEM} />
							</SelectTrigger>
							<SelectContent>
								{systems.map((s) => (
									<SelectItem key={s.assetKey} value={s.assetKey}>
										{s.assetName}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</Field>
					<Field id="eu-inc-title" label={m.EU_INCIDENT_FIELD_TITLE} hint={m.EU_INCIDENT_FIELD_TITLE_HINT}>
						<Input id="eu-inc-title" maxLength={INCIDENT_LIMITS.title} value={form.title} onChange={(e) => set("title", e.target.value)} />
					</Field>
					<Field id="eu-inc-summary" label={m.EU_INCIDENT_FIELD_SUMMARY}>
						<Textarea id="eu-inc-summary" rows={3} maxLength={INCIDENT_LIMITS.summary} value={form.summary} onChange={(e) => set("summary", e.target.value)} />
					</Field>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field id="eu-inc-category" label={m.EU_INCIDENT_FIELD_CATEGORY}>
							<ChoiceSelect id="eu-inc-category" value={form.category} options={INCIDENT_CATEGORIES} labels={m.EU_INCIDENT_CATEGORY_LABELS} onChange={(v) => set("category", v)} />
						</Field>
						<Field id="eu-inc-role" label={m.EU_INCIDENT_FIELD_ROLE}>
							<ChoiceSelect id="eu-inc-role" value={form.reporterRole} options={REPORTER_ROLES} labels={m.EU_ROLE_LABELS} onChange={(v) => set("reporterRole", v)} />
						</Field>
					</div>
					<div className="flex items-start gap-2">
						<Checkbox id="eu-inc-widespread" checked={form.widespread} onCheckedChange={(v) => set("widespread", v === true)} />
						<Label htmlFor="eu-inc-widespread" className="text-xs text-stone-700 dark:text-stone-300">
							{m.EU_INCIDENT_FIELD_WIDESPREAD}
						</Label>
					</div>
					<Field id="eu-inc-aware" label={m.EU_INCIDENT_FIELD_AWARE} hint={m.EU_INCIDENT_DEADLINE_HINT}>
						<Input id="eu-inc-aware" type="datetime-local" value={form.awareAt} onChange={(e) => set("awareAt", e.target.value)} />
					</Field>
					{err ? <p className="text-xs text-red-600 dark:text-red-400">{err}</p> : null}
				</div>
				<DialogFooter>
					<Button variant="outline" size="sm" onClick={onClose}>
						{m.SOA_CANCEL}
					</Button>
					<Button size="sm" disabled={isLoading || !form.assetKey || !form.title.trim() || !form.awareAt} onClick={save}>
						{isLoading ? m.EU_SAVING : m.SOA_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

type IncidentForm = { status: IncidentStatus; providerInformedAt: string; initialReportAt: string; reportSentAt: string; authority: string; reference: string; correctiveAction: string };

function IncidentDialog({ incident, canManage, onClose, onSaved }: { incident: Incident | null; canManage: boolean; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const formOf = (i: Incident): IncidentForm => ({
		status: i.status,
		providerInformedAt: localInput(i.providerInformedAt),
		initialReportAt: localInput(i.initialReportAt),
		reportSentAt: localInput(i.reportSentAt),
		authority: i.authority,
		reference: i.reference,
		correctiveAction: i.correctiveAction,
	});
	const [form, setForm] = useState<IncidentForm | null>(incident ? formOf(incident) : null);
	const [err, setErr] = useState("");
	const { fireRequest, isLoading } = useFetchWrapper<{ incident: Incident }>();
	useEffect(() => {
		setForm(incident ? formOf(incident) : null);
		setErr("");
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [incident]);
	if (!incident || !form) return null;
	const set = <K extends keyof IncidentForm>(k: K, v: IncidentForm[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));
	const disabled = !canManage || isLoading;
	const save = () => {
		setErr("");
		const body: Record<string, unknown> = {};
		const before = formOf(incident);
		if (form.status !== before.status) body.status = form.status;
		for (const k of ["providerInformedAt", "initialReportAt", "reportSentAt"] as const) if (form[k] !== before[k]) body[k] = toIso(form[k]);
		for (const k of ["authority", "reference", "correctiveAction"] as const) if (form[k].trim() !== before[k]) body[k] = form[k].trim();
		if (!Object.keys(body).length) return onClose();
		fireRequest({
			requestType: "PATCH",
			url: `/api/governance/eu-ai-act/incidents/${encodeURIComponent(incident.id)}`,
			responseDataKey: "data",
			body: JSON.stringify(body),
			successCb: () => {
				toast.success(m.EU_INCIDENT_SAVED, { id: "eu-incident" });
				onSaved();
			},
			failureCb: (message?: string) => setErr(message || m.EU_SAVE_FAILED),
		});
	};
	return (
		<Dialog open onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>{incident.title}</DialogTitle>
					<DialogDescription>{m.EU_INCIDENT_DEADLINE_LINE(formatDateTime(incident.deadlineAt), incident.deadlineBasis, incident.deadlineDays)}</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-3">
					{!canManage ? (
						<p className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
							<Lock className="h-3.5 w-3.5" />
							{m.EU_READ_ONLY}
						</p>
					) : null}
					{incident.summary ? <p className="whitespace-pre-wrap text-sm text-stone-700 dark:text-stone-300">{incident.summary}</p> : null}
					<Field id="eu-inc-status" label={m.EU_INCIDENT_FIELD_STATUS}>
						<ChoiceSelect id="eu-inc-status" value={form.status} options={INCIDENT_STATUSES} labels={m.EU_INCIDENT_STATUS_LABELS} disabled={disabled} onChange={(v) => set("status", v)} />
					</Field>
					<div className="grid gap-3 sm:grid-cols-3">
						<Field id="eu-inc-provider" label={m.EU_INCIDENT_FIELD_PROVIDER_INFORMED}>
							<Input id="eu-inc-provider" type="datetime-local" disabled={disabled} value={form.providerInformedAt} onChange={(e) => set("providerInformedAt", e.target.value)} />
						</Field>
						<Field id="eu-inc-initial" label={m.EU_INCIDENT_FIELD_INITIAL_REPORT}>
							<Input id="eu-inc-initial" type="datetime-local" disabled={disabled} value={form.initialReportAt} onChange={(e) => set("initialReportAt", e.target.value)} />
						</Field>
						<Field id="eu-inc-report" label={m.EU_INCIDENT_FIELD_REPORT_SENT}>
							<Input id="eu-inc-report" type="datetime-local" disabled={disabled} value={form.reportSentAt} onChange={(e) => set("reportSentAt", e.target.value)} />
						</Field>
					</div>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field id="eu-inc-authority" label={m.EU_INCIDENT_FIELD_AUTHORITY}>
							<Input id="eu-inc-authority" maxLength={INCIDENT_LIMITS.authority} disabled={disabled} value={form.authority} onChange={(e) => set("authority", e.target.value)} />
						</Field>
						<Field id="eu-inc-reference" label={m.EU_INCIDENT_FIELD_REFERENCE}>
							<Input id="eu-inc-reference" maxLength={INCIDENT_LIMITS.reference} disabled={disabled} value={form.reference} onChange={(e) => set("reference", e.target.value)} />
						</Field>
					</div>
					<Field id="eu-inc-corrective" label={m.EU_INCIDENT_FIELD_CORRECTIVE}>
						<Textarea id="eu-inc-corrective" rows={3} maxLength={INCIDENT_LIMITS.correctiveAction} disabled={disabled} value={form.correctiveAction} onChange={(e) => set("correctiveAction", e.target.value)} />
					</Field>
					{err ? <p className="text-xs text-red-600 dark:text-red-400">{err}</p> : null}
				</div>
				<DialogFooter>
					<Button variant="outline" size="sm" onClick={onClose}>
						{m.SOA_CANCEL}
					</Button>
					<Button size="sm" disabled={disabled} onClick={save}>
						{isLoading ? m.EU_SAVING : m.SOA_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function DeadlineText({ incident }: { incident: Incident }) {
	const m = getMessage();
	if (incident.overdue) return <span className="text-xs font-medium text-red-600 dark:text-red-400">{m.EU_INCIDENT_OVERDUE(formatDateTime(incident.deadlineAt))}</span>;
	if (incident.status === "open") return <span className="text-xs text-amber-700 dark:text-amber-400">{m.EU_INCIDENT_DUE(formatDateTime(incident.deadlineAt), daysLeft(incident.deadlineAt, new Date()))}</span>;
	return <span className="text-xs text-stone-500 dark:text-stone-400">{incident.late ? m.EU_INCIDENT_REPORTED_LATE : m.EU_INCIDENT_DEADLINE_WAS(formatDateTime(incident.deadlineAt))}</span>;
}

export function EuIncidents({ systems, canManage, reloadKey, onChanged }: { systems: SystemView[]; canManage: boolean; reloadKey: string; onChanged: () => void }) {
	const m = getMessage();
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<{ incidents: Incident[]; canManage: boolean }>();
	const [creating, setCreating] = useState(false);
	const [editing, setEditing] = useState<string | null>(null);
	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: "/api/governance/eu-ai-act/incidents", responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	useEffect(() => load(), [load, reloadKey]);
	const incidents = data?.incidents ?? [];
	const current = incidents.find((i) => i.id === editing) ?? null;
	const saved = () => {
		setCreating(false);
		setEditing(null);
		load();
		onChanged();
	};
	if (!isFetched && isLoading) return <IntermediateState type="loading" />;
	return (
		<Panel
			title={m.EU_INCIDENTS_TITLE(incidents.length)}
			actions={
				canManage ? (
					<Button size="sm" variant="outline" disabled={!systems.length} onClick={() => setCreating(true)}>
						<Plus className="mr-1.5 h-3.5 w-3.5" />
						{m.EU_INCIDENT_NEW}
					</Button>
				) : null
			}
		>
			<div className="flex flex-col gap-3">
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.EU_INCIDENTS_INTRO}</p>
				{error && !data ? (
					<div className="flex items-center gap-2 text-sm text-red-700 dark:text-red-300">
						<span>{m.EU_LOAD_FAILED}</span>
						<Button size="sm" variant="outline" onClick={load}>
							{m.CONTROLS_RETRY}
						</Button>
					</div>
				) : !incidents.length ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{systems.length ? m.EU_INCIDENTS_EMPTY : m.EU_INCIDENTS_NO_SYSTEMS}</p>
				) : (
					<ul>
						{incidents.map((i) => (
							<li key={i.id} className="flex flex-wrap items-start gap-2 border-b border-stone-100 py-2.5 last:border-0 dark:border-stone-800/60">
								<span className="flex min-w-0 flex-1 flex-col gap-0.5">
									<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{i.title}</span>
									<span className="text-xs text-stone-500 dark:text-stone-400">
										{[i.assetName, m.EU_INCIDENT_CATEGORY_LABELS[i.category], i.widespread ? m.EU_INCIDENT_WIDESPREAD : "", m.EU_INCIDENT_AWARE_ON(formatDateTime(i.awareAt))].filter(Boolean).join(" · ")}
									</span>
									<DeadlineText incident={i} />
								</span>
								<span className="text-xs text-stone-600 dark:text-stone-300">{m.EU_INCIDENT_STATUS_LABELS[i.status]}</span>
								<Button size="sm" variant="ghost" className="h-7 px-2" aria-label={m.EU_INCIDENT_EDIT_LABEL(i.title)} onClick={() => setEditing(i.id)}>
									{canManage ? <Pencil className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
								</Button>
							</li>
						))}
					</ul>
				)}
			</div>
			<NewIncidentDialog open={creating} systems={systems} onClose={() => setCreating(false)} onSaved={saved} />
			<IncidentDialog incident={current} canManage={canManage} onClose={() => setEditing(null)} onSaved={saved} />
		</Panel>
	);
}

// ---------------------------------------------------------------- literacy

type LiteracyData = { records: LiteracyRecord[]; coverage: LiteracyCoverage; members: { id: string; name: string }[]; canManage: boolean };
type LiteracyForm = { userId: string; course: string; kind: LiteracyKind; completedAt: string; expiresAt: string; evidenceRef: string };

export function EuLiteracy({ reloadKey, onChanged }: { reloadKey: string; onChanged: () => void }) {
	const m = getMessage();
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<LiteracyData>();
	const save = useFetchWrapper<unknown>();
	const remove = useFetchWrapper<unknown>();
	const today = new Date().toISOString().slice(0, 10);
	const blank = (): LiteracyForm => ({ userId: "", course: "", kind: "training", completedAt: today, expiresAt: "", evidenceRef: "" });
	const [form, setForm] = useState<LiteracyForm>(blank);
	const [csv, setCsv] = useState("");
	const [result, setResult] = useState("");
	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: "/api/governance/eu-ai-act/literacy", responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	useEffect(() => load(), [load, reloadKey]);
	const after = () => {
		load();
		onChanged();
	};
	const literacy = data as LiteracyData | null;
	if (!isFetched && isLoading) return <IntermediateState type="loading" />;
	if (error && !literacy) {
		return (
			<div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
				<span>{m.EU_LOAD_FAILED}</span>
				<Button size="sm" variant="outline" onClick={load}>
					{m.CONTROLS_RETRY}
				</Button>
			</div>
		);
	}
	if (!literacy) return <IntermediateState type="loading" />;
	const c = literacy.coverage;
	const set = <K extends keyof LiteracyForm>(k: K, v: LiteracyForm[K]) => setForm((f) => ({ ...f, [k]: v }));
	const addRecord = () =>
		save.fireRequest({
			requestType: "POST",
			url: "/api/governance/eu-ai-act/literacy",
			responseDataKey: "data",
			body: JSON.stringify({ ...form, course: form.course.trim(), evidenceRef: form.evidenceRef.trim(), expiresAt: form.expiresAt || null }),
			successCb: () => {
				toast.success(m.EU_LITERACY_SAVED, { id: "eu-literacy" });
				setForm(blank());
				after();
			},
			failureCb: (message?: string) => toast.error(message || m.EU_SAVE_FAILED, { id: "eu-literacy" }),
		});
	const importCsv = () =>
		save.fireRequest({
			requestType: "POST",
			url: "/api/governance/eu-ai-act/literacy",
			responseDataKey: "data",
			body: JSON.stringify({ csv }),
			successCb: (res?: { created: number; unmatched: number[]; rejected: { line: number }[] }) => {
				setResult(m.EU_LITERACY_IMPORTED(res?.created ?? 0, res?.unmatched ?? [], (res?.rejected ?? []).map((r) => r.line)));
				setCsv("");
				after();
			},
			failureCb: (message?: string) => toast.error(message || m.EU_SAVE_FAILED, { id: "eu-literacy" }),
		});
	const onFile = async (file: File | undefined) => {
		if (!file) return;
		if (file.size > LITERACY_LIMITS.csvBytes) return toast.error(m.EU_CSV_TOO_LARGE(LITERACY_LIMITS.csvBytes), { id: "eu-literacy" });
		setCsv(await file.text());
	};
	const deleteRecord = (id: string) =>
		remove.fireRequest({
			requestType: "DELETE",
			url: `/api/governance/eu-ai-act/literacy/${encodeURIComponent(id)}`,
			successCb: () => after(),
			failureCb: (message?: string) => toast.error(message || m.EU_SAVE_FAILED, { id: "eu-literacy" }),
		});

	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-2 gap-3 md:grid-cols-3">
				<ValueTile label={m.EU_LITERACY_TILE_COVERAGE} value={`${c.percent}%`} hint={m.EU_LITERACY_TILE_TARGET(c.targetPercent)} tone={c.members && c.percent >= c.targetPercent ? "text-emerald-600 dark:text-emerald-400" : undefined} />
				<Tile label={m.EU_LITERACY_TILE_COVERED} value={c.covered} />
				<Tile label={m.EU_LITERACY_TILE_MEMBERS} value={c.members} />
			</div>
			{literacy.canManage ? (
				<Panel title={m.EU_LITERACY_ADD_TITLE}>
					<div className="flex flex-col gap-4">
						<div className="grid gap-3 md:grid-cols-3">
							<Field id="eu-lit-member" label={m.EU_LITERACY_FIELD_MEMBER}>
								<Select value={form.userId} onValueChange={(v) => set("userId", v)}>
									<SelectTrigger id="eu-lit-member" className="h-8 text-xs">
										<SelectValue placeholder={m.EU_LITERACY_FIELD_MEMBER} />
									</SelectTrigger>
									<SelectContent>
										{literacy.members.map((p) => (
											<SelectItem key={p.id} value={p.id}>
												{p.name}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</Field>
							<Field id="eu-lit-course" label={m.EU_LITERACY_FIELD_COURSE}>
								<Input id="eu-lit-course" maxLength={LITERACY_LIMITS.course} value={form.course} onChange={(e) => set("course", e.target.value)} />
							</Field>
							<Field id="eu-lit-kind" label={m.EU_LITERACY_FIELD_KIND}>
								<ChoiceSelect id="eu-lit-kind" value={form.kind} options={LITERACY_KINDS} labels={m.EU_LITERACY_KIND_LABELS} onChange={(v) => set("kind", v)} />
							</Field>
							<Field id="eu-lit-completed" label={m.EU_LITERACY_FIELD_COMPLETED}>
								<Input id="eu-lit-completed" type="date" max={today} value={form.completedAt} onChange={(e) => set("completedAt", e.target.value)} />
							</Field>
							<Field id="eu-lit-expires" label={m.EU_LITERACY_FIELD_EXPIRES} hint={m.EU_LITERACY_FIELD_EXPIRES_HINT}>
								<Input id="eu-lit-expires" type="date" value={form.expiresAt} onChange={(e) => set("expiresAt", e.target.value)} />
							</Field>
							<Field id="eu-lit-evidence" label={m.SOA_FIELD_EVIDENCE}>
								<Input id="eu-lit-evidence" maxLength={LITERACY_LIMITS.evidenceRef} placeholder={m.SOA_FIELD_EVIDENCE_PLACEHOLDER} value={form.evidenceRef} onChange={(e) => set("evidenceRef", e.target.value)} />
							</Field>
						</div>
						<div>
							<Button size="sm" disabled={save.isLoading || !form.userId || !form.course.trim() || !form.completedAt} onClick={addRecord}>
								<Plus className="mr-1.5 h-3.5 w-3.5" />
								{m.EU_LITERACY_ADD}
							</Button>
						</div>
						<div className="flex flex-col gap-2 border-t border-stone-200 pt-3 dark:border-stone-800">
							<Label htmlFor="eu-lit-csv" className="text-xs text-stone-700 dark:text-stone-300">
								{m.EU_LITERACY_CSV_LABEL}
							</Label>
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.EU_LITERACY_CSV_HINT}</p>
							<input type="file" accept=".csv,text/csv" aria-label={m.EU_LITERACY_CSV_FILE} className="text-xs text-stone-600 dark:text-stone-300" onChange={(e) => onFile(e.target.files?.[0])} />
							<Textarea id="eu-lit-csv" rows={4} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder="email,course,completed_at" />
							<div>
								<Button size="sm" variant="outline" disabled={save.isLoading || !csv.trim()} onClick={importCsv}>
									<Upload className="mr-1.5 h-3.5 w-3.5" />
									{m.EU_LITERACY_IMPORT}
								</Button>
							</div>
							{result ? <p className="text-xs text-stone-600 dark:text-stone-300">{result}</p> : null}
						</div>
					</div>
				</Panel>
			) : null}
			<Panel title={m.EU_LITERACY_RECORDS_TITLE(literacy.records.length)}>
				{!literacy.records.length ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.EU_LITERACY_EMPTY}</p>
				) : (
					<ul>
						{literacy.records.map((r) => (
							<li key={r.id} className="flex flex-wrap items-center gap-2 border-b border-stone-100 py-2 last:border-0 dark:border-stone-800/60">
								<span className="flex min-w-0 flex-1 flex-col">
									<span className="text-sm text-stone-900 dark:text-stone-100">{r.memberName || m.EU_LITERACY_FORMER_MEMBER}</span>
									<span className="text-xs text-stone-500 dark:text-stone-400">
										{[r.course, m.EU_LITERACY_KIND_LABELS[r.kind], m.EU_LITERACY_COMPLETED_ON(formatDay(r.completedAt)), r.expiresAt ? m.EU_LITERACY_EXPIRES_ON(formatDay(r.expiresAt)) : ""].filter(Boolean).join(" · ")}
									</span>
								</span>
								<span className={`text-xs ${r.current ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}`}>{r.current ? m.EU_LITERACY_CURRENT : m.EU_LITERACY_LAPSED}</span>
								{literacy.canManage ? (
									<Button size="sm" variant="ghost" className="h-7 px-2" aria-label={m.EU_LITERACY_DELETE_LABEL(r.course)} disabled={remove.isLoading} onClick={() => deleteRecord(r.id)}>
										<Trash2 className="h-3.5 w-3.5" />
									</Button>
								) : null}
							</li>
						))}
					</ul>
				)}
			</Panel>
		</div>
	);
}
