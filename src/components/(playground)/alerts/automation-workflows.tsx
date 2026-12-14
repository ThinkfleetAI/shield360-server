"use client";

/**
 * SHIELD: Alerts → Workflows. Automation workflows of the current environment:
 * a trigger (a problem, an SLO burn alert, an alert or a security event),
 * conditions and ordered steps from a fixed catalog, with each run's steps
 * and the approvals remediations wait on. Form based; the server decides
 * everything shown as allowed here.
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowDown, ArrowLeft, ArrowUp, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import getMessage from "@/constants/messages";
import {
	AUTOMATION_EVENTS,
	AUTOMATION_LIMITS,
	AUTOMATION_STEP_TYPES,
	AUTOMATION_TRIGGER_TYPES,
	CHANNEL_STEPS,
	RUN_STATUSES,
	isRemediation,
	type AutomationEvent,
	type AutomationStepType,
	type AutomationTriggerType,
	type ChannelOption,
	type RunList,
	type RunView,
	type WorkflowList,
	type WorkflowStep,
	type WorkflowView,
} from "@/lib/automation/shared";
import { formatDateTime } from "@/utils/date";
import { alertsApi, Empty, Failed, Field, Forbidden, Loading, ReadOnlyNote, SELECT_CLASSES, SeverityBadge, useAlertsData } from "./parts";

const API = "/api/alerting/workflows";

const BADGE = "inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset";
const TONE = {
	neutral: "bg-stone-50 text-stone-700 ring-stone-200 dark:bg-stone-900 dark:text-stone-300 dark:ring-stone-700",
	good: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	warn: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	bad: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	info: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
};
const CARD = "rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900";

const RUN_TONE: Record<string, string> = {
	queued: TONE.neutral,
	running: TONE.info,
	waiting_approval: TONE.warn,
	succeeded: TONE.good,
	failed: TONE.bad,
	denied: TONE.bad,
	expired: TONE.neutral,
	cancelled: TONE.neutral,
};
const STEP_TONE: Record<string, string> = {
	pending: TONE.neutral,
	done: TONE.good,
	skipped: TONE.neutral,
	failed: TONE.bad,
	dry_run: TONE.info,
	waiting_approval: TONE.warn,
	approved: TONE.good,
	denied: TONE.bad,
	expired: TONE.neutral,
};

const when = (iso: string | null) => (iso ? formatDateTime(iso) : "");

function triggerSummary(w: Pick<WorkflowView, "trigger">): string {
	const m = getMessage();
	const events = w.trigger.events.map((e) => m.AUTOMATION_EVENT_LABELS[e] || e).join(m.AUTOMATION_EVENTS_JOIN);
	return m.AUTOMATION_TRIGGER_SUMMARY(m.AUTOMATION_TRIGGER_LABELS[w.trigger.type] || w.trigger.type, events);
}

/** Moves within the page by query string, so Back works and links can be shared. */
function useNav() {
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	const go = (next: Record<string, string | null>) => {
		const q = new URLSearchParams();
		for (const [k, v] of Object.entries(next)) if (v) q.set(k, v);
		const s = q.toString();
		router.push(s ? `${pathname}?${s}` : pathname);
	};
	return { params, go };
}

export default function AutomationWorkflows() {
	const { params } = useNav();
	const edit = params.get("edit");
	const run = params.get("run");
	const [load, reload] = useAlertsData<WorkflowList>(API);
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	if (run) return <RunDetail id={run} />;
	if (edit) {
		const existing = edit === "new" ? null : load.data.items.find((w) => w.id === edit) ?? null;
		if (edit !== "new" && !existing) return <NotFound />;
		return <Editor key={edit} list={load.data} existing={existing} onSaved={reload} />;
	}
	return <Overview list={load.data} />;
}

/** An editor link to a workflow this environment does not have (another environment's, or deleted). */
function NotFound() {
	const m = getMessage();
	const { go } = useNav();
	return (
		<Empty
			action={
				<Button size="sm" variant="outline" onClick={() => go({})}>
					{m.AUTOMATION_BACK}
				</Button>
			}
		>
			{m.AUTOMATION_NOT_FOUND}
		</Empty>
	);
}

// ---------------------------------------------------------------- overview

function Tile({ label, value, onClick, active }: { label: string; value: string; onClick: () => void; active?: boolean }) {
	return (
		<button
			type="button"
			onClick={onClick}
			aria-pressed={active}
			className={`${CARD} flex flex-col items-start gap-1 p-3 text-left outline-hidden hover:border-stone-300 focus-visible:ring-2 focus-visible:ring-sky-500 dark:hover:border-stone-700 ${active ? "ring-2 ring-stone-400 dark:ring-stone-500" : ""}`}
		>
			<span className="text-xs text-stone-500 dark:text-stone-400">{label}</span>
			<span className="text-lg font-semibold text-stone-900 dark:text-stone-100">{value}</span>
		</button>
	);
}

function Overview({ list }: { list: WorkflowList }) {
	const m = getMessage();
	const { params, go } = useNav();
	const view = params.get("view") === "runs" ? "runs" : "workflows";
	const status = params.get("status");
	const workflowId = params.get("workflow");
	const c = list.counts;
	return (
		<div className="space-y-4">
			<p className="text-sm text-stone-600 dark:text-stone-300">{m.AUTOMATION_PURPOSE}</p>
			<div className="grid grid-cols-2 gap-2 md:grid-cols-4">
				<Tile label={m.AUTOMATION_TILE_WORKFLOWS} value={m.AUTOMATION_TILE_OF(c.enabled, c.workflows)} onClick={() => go({})} active={view === "workflows"} />
				<Tile label={m.AUTOMATION_TILE_AWAITING} value={String(c.awaitingApproval)} onClick={() => go({ view: "runs", status: "waiting_approval" })} active={view === "runs" && status === "waiting_approval"} />
				<Tile label={m.AUTOMATION_TILE_FAILED} value={String(c.failed24h)} onClick={() => go({ view: "runs", status: "failed" })} active={view === "runs" && status === "failed"} />
				<Tile label={m.AUTOMATION_TILE_RUNS} value={String(c.runs24h)} onClick={() => go({ view: "runs" })} active={view === "runs" && !status} />
			</div>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div role="tablist" className="inline-flex rounded-md border border-stone-200 p-0.5 dark:border-stone-800">
					{(["workflows", "runs"] as const).map((v) => (
						<button
							key={v}
							type="button"
							role="tab"
							aria-selected={view === v}
							onClick={() => go(v === "runs" ? { view: "runs" } : {})}
							className={`rounded-sm px-3 py-1 text-sm ${view === v ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-stone-100"}`}
						>
							{v === "runs" ? m.AUTOMATION_VIEW_RUNS : m.AUTOMATION_VIEW_WORKFLOWS}
						</button>
					))}
				</div>
				{list.canManage ? (
					<Button size="sm" onClick={() => go({ edit: "new" })}>
						<Plus className="mr-1 h-4 w-4" aria-hidden />
						{m.AUTOMATION_NEW}
					</Button>
				) : (
					<ReadOnlyNote />
				)}
			</div>
			{view === "runs" ? <RunsList status={status} workflowId={workflowId} workflows={list.items} /> : <WorkflowsList list={list} />}
		</div>
	);
}

function WorkflowsList({ list }: { list: WorkflowList }) {
	const m = getMessage();
	const { go } = useNav();
	if (!list.items.length) {
		return (
			<Empty
				action={
					list.canManage ? (
						<Button size="sm" variant="outline" onClick={() => go({ edit: "new" })}>
							{m.AUTOMATION_NEW}
						</Button>
					) : undefined
				}
			>
				{m.AUTOMATION_EMPTY}
			</Empty>
		);
	}
	return (
		<ul className={`${CARD} divide-y divide-stone-200 dark:divide-stone-800`}>
			{list.items.map((w) => (
				<li key={w.id}>
					<button type="button" onClick={() => go({ edit: w.id })} className="flex w-full flex-col gap-1 p-3 text-left hover:bg-stone-50 focus-visible:bg-stone-50 focus-visible:outline-hidden dark:hover:bg-stone-800/50 dark:focus-visible:bg-stone-800/50">
						<span className="flex flex-wrap items-center gap-2">
							<span className="font-medium text-stone-900 dark:text-stone-100">{w.name}</span>
							<span className={`${BADGE} ${w.enabled ? TONE.good : TONE.neutral}`}>{w.enabled ? m.AUTOMATION_ENABLED : m.AUTOMATION_DISABLED}</span>
							{w.dryRun ? <span className={`${BADGE} ${TONE.info}`}>{m.AUTOMATION_DRY_RUN_BADGE}</span> : null}
						</span>
						<span className="text-sm text-stone-600 dark:text-stone-300">
							{triggerSummary(w)} · {m.AUTOMATION_STEPS_COUNT(w.steps.length)}
						</span>
						<span className="text-xs text-stone-500 dark:text-stone-400">
							{w.lastRunAt ? m.AUTOMATION_LAST_RUN(when(w.lastRunAt)) : m.AUTOMATION_NEVER_RAN}
							{w.suppressedRuns ? ` · ${m.AUTOMATION_SUPPRESSED(w.suppressedRuns)}` : ""}
						</span>
					</button>
				</li>
			))}
		</ul>
	);
}

function RunsList({ status, workflowId, workflows }: { status: string | null; workflowId: string | null; workflows: WorkflowView[] }) {
	const m = getMessage();
	const { go } = useNav();
	const q = new URLSearchParams();
	if (status) q.set("status", status);
	if (workflowId) q.set("workflowId", workflowId);
	const [load, reload] = useAlertsData<RunList>(`${API}/runs${q.toString() ? `?${q}` : ""}`);
	const workflow = workflowId ? workflows.find((w) => w.id === workflowId) : null;
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-end gap-3">
				<label className="block w-full space-y-1 text-sm sm:w-56">
					<span className="font-medium text-stone-800 dark:text-stone-200">{m.AUTOMATION_RUNS_FILTER_LABEL}</span>
					<select className={SELECT_CLASSES} value={status || ""} onChange={(e) => go({ view: "runs", status: e.target.value || null, workflow: workflowId })}>
						<option value="">{m.AUTOMATION_RUNS_FILTER_ALL}</option>
						{RUN_STATUSES.map((s) => (
							<option key={s} value={s}>
								{m.AUTOMATION_RUN_STATUS_LABELS[s]}
							</option>
						))}
					</select>
				</label>
				{workflow ? (
					<span className="flex items-center gap-2 text-sm text-stone-600 dark:text-stone-300">
						{m.AUTOMATION_RUNS_FOR(workflow.name)}
						<Button size="sm" variant="outline" onClick={() => go({ view: "runs", status })}>
							{m.AUTOMATION_RUNS_CLEAR_WORKFLOW}
						</Button>
					</span>
				) : null}
			</div>
			{load.state === "loading" ? <Loading /> : null}
			{load.state === "forbidden" ? <Forbidden message={load.message} /> : null}
			{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
			{load.state === "ready" && !load.data.items.length ? <Empty>{m.AUTOMATION_RUNS_EMPTY}</Empty> : null}
			{load.state === "ready" && load.data.items.length ? (
				<ul className={`${CARD} divide-y divide-stone-200 dark:divide-stone-800`}>
					{load.data.items.map((r) => (
						<li key={r.id}>
							<button type="button" onClick={() => go({ run: r.id })} className="flex w-full flex-col gap-1 p-3 text-left hover:bg-stone-50 focus-visible:bg-stone-50 focus-visible:outline-hidden dark:hover:bg-stone-800/50 dark:focus-visible:bg-stone-800/50">
								<span className="flex flex-wrap items-center gap-2">
									<span className="font-medium text-stone-900 dark:text-stone-100">{r.workflowName}</span>
									<span className={`${BADGE} ${RUN_TONE[r.status]}`}>{m.AUTOMATION_RUN_STATUS_LABELS[r.status]}</span>
									{r.dryRun ? <span className={`${BADGE} ${TONE.info}`}>{m.AUTOMATION_DRY_RUN_BADGE}</span> : null}
									<SeverityBadge severity={r.subject.severity} />
								</span>
								<span className="wrap-break-word text-sm text-stone-600 dark:text-stone-300">{r.subject.title}</span>
								<span className="text-xs text-stone-500 dark:text-stone-400">{m.AUTOMATION_RUN_STARTED(when(r.createdAt))}</span>
							</button>
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
}

// ------------------------------------------------------------------ editor

type Form = {
	name: string;
	description: string;
	enabled: boolean;
	dryRun: boolean;
	triggerType: AutomationTriggerType;
	events: AutomationEvent[];
	kinds: string;
	minSeverity: string;
	services: string;
	environments: string;
	labels: string;
	steps: WorkflowStep[];
	maxRunsPerHour: string;
	remediationsPerHour: string;
};

function formOf(w: WorkflowView | null): Form {
	const L = AUTOMATION_LIMITS;
	if (!w) {
		return {
			name: "",
			description: "",
			enabled: true,
			dryRun: true,
			triggerType: "problem",
			events: ["opened"],
			kinds: "",
			minSeverity: "warning",
			services: "",
			environments: "",
			labels: "",
			steps: [{ type: "notify" }],
			maxRunsPerHour: String(L.runsPerHour.default),
			remediationsPerHour: String(L.remediationsPerHour.default),
		};
	}
	return {
		name: w.name,
		description: w.description,
		enabled: w.enabled,
		dryRun: w.dryRun,
		triggerType: w.trigger.type,
		events: w.trigger.events,
		kinds: w.trigger.kinds.join(", "),
		minSeverity: w.conditions.minSeverity,
		services: w.conditions.services.join(", "),
		environments: w.conditions.environments.join(", "),
		labels: w.conditions.labels.map((l) => `${l.key}=${l.value}`).join("\n"),
		steps: w.steps,
		maxRunsPerHour: String(w.maxRunsPerHour),
		remediationsPerHour: String(w.remediationsPerHour),
	};
}

const bodyOf = (f: Form) => ({
	name: f.name,
	description: f.description,
	enabled: f.enabled,
	dryRun: f.dryRun,
	trigger: { type: f.triggerType, events: f.events, kinds: f.triggerType === "alert" ? f.kinds : [] },
	conditions: { minSeverity: f.minSeverity, services: f.services, environments: f.environments, labels: f.labels },
	steps: f.steps,
	maxRunsPerHour: f.maxRunsPerHour,
	remediationsPerHour: f.remediationsPerHour,
});

function StepEditor({
	step,
	index,
	count,
	channels,
	disabled,
	fourEyes,
	canApprove,
	onChange,
	onMove,
	onRemove,
}: {
	step: WorkflowStep;
	index: number;
	count: number;
	channels: ChannelOption[];
	disabled: boolean;
	fourEyes: boolean;
	canApprove: boolean;
	onChange: (s: WorkflowStep) => void;
	onMove: (by: -1 | 1) => void;
	onRemove: () => void;
}) {
	const m = getMessage();
	const n = index + 1;
	const channelStep = CHANNEL_STEPS.includes(step.type);
	const options = step.type === "webhook" ? channels.filter((c) => c.type === "webhook") : channels;
	return (
		<li className="space-y-2 p-3">
			<div className="flex flex-wrap items-center gap-2">
				<span className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.AUTOMATION_STEP_NUMBER(n)}</span>
				{isRemediation(step.type) ? <span className={`${BADGE} ${TONE.warn}`}>{m.AUTOMATION_REMEDIATION_BADGE}</span> : null}
				<span className="ml-auto flex gap-1">
					<Button type="button" size="sm" variant="ghost" aria-label={m.AUTOMATION_STEP_UP(n)} disabled={disabled || index === 0} onClick={() => onMove(-1)}>
						<ArrowUp className="h-4 w-4" aria-hidden />
					</Button>
					<Button type="button" size="sm" variant="ghost" aria-label={m.AUTOMATION_STEP_DOWN(n)} disabled={disabled || index === count - 1} onClick={() => onMove(1)}>
						<ArrowDown className="h-4 w-4" aria-hidden />
					</Button>
					<Button type="button" size="sm" variant="ghost" aria-label={m.AUTOMATION_STEP_REMOVE(n)} disabled={disabled || count === 1} onClick={onRemove}>
						<Trash2 className="h-4 w-4" aria-hidden />
					</Button>
				</span>
			</div>
			<select
				aria-label={m.AUTOMATION_STEP_NUMBER(n)}
				className={SELECT_CLASSES}
				value={step.type}
				disabled={disabled}
				onChange={(e) => onChange({ type: e.target.value as AutomationStepType })}
			>
				{AUTOMATION_STEP_TYPES.map((t) => (
					<option key={t} value={t}>
						{m.AUTOMATION_STEP_LABELS[t]}
					</option>
				))}
			</select>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.AUTOMATION_STEP_HELP[step.type]}</p>
			{channelStep ? (
				options.length ? (
					<Field label={m.AUTOMATION_STEP_CHANNEL}>
						<select className={SELECT_CLASSES} value={step.channelId || ""} disabled={disabled} onChange={(e) => onChange({ ...step, channelId: e.target.value || undefined })}>
							<option value="">{m.AUTOMATION_STEP_CHANNEL_NONE}</option>
							{options.map((c) => (
								<option key={c.id} value={c.id}>
									{c.name}
								</option>
							))}
						</select>
					</Field>
				) : (
					<p className="text-xs text-amber-700 dark:text-amber-300">{m.AUTOMATION_NO_CHANNELS}</p>
				)
			) : null}
			{isRemediation(step.type) ? (
				<div className="space-y-2">
					<label className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
						<Switch checked={!!step.dryRun} disabled={disabled} onCheckedChange={(v) => onChange({ ...step, dryRun: v })} />
						{m.AUTOMATION_STEP_DRY_RUN}
					</label>
					<label className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
						<Switch checked={!!step.auto} disabled={disabled || fourEyes || (!canApprove && !step.auto)} onCheckedChange={(v) => onChange({ ...step, auto: v })} />
						{m.AUTOMATION_STEP_AUTO}
					</label>
					<p className="text-xs text-stone-500 dark:text-stone-400">{fourEyes ? m.AUTOMATION_AUTO_FOUR_EYES : m.AUTOMATION_STEP_AUTO_HELP}</p>
				</div>
			) : null}
		</li>
	);
}

function Editor({ list, existing, onSaved }: { list: WorkflowList; existing: WorkflowView | null; onSaved: () => void }) {
	const m = getMessage();
	const { go } = useNav();
	const [form, setForm] = useState<Form>(() => formOf(existing));
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const disabled = !list.canManage || saving;
	const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
	const setStep = (i: number, s: WorkflowStep) => set("steps", form.steps.map((x, j) => (j === i ? s : x)));
	const moveStep = (i: number, by: -1 | 1) => {
		const next = form.steps.slice();
		const [s] = next.splice(i, 1);
		next.splice(i + by, 0, s);
		set("steps", next);
	};
	const toggleEvent = (e: AutomationEvent) => set("events", form.events.includes(e) ? form.events.filter((x) => x !== e) : [...form.events, e]);
	const runsLink = useMemo(() => (existing ? `?view=runs&workflow=${encodeURIComponent(existing.id)}` : null), [existing]);

	const save = async () => {
		setSaving(true);
		setError(null);
		try {
			await alertsApi<WorkflowView>(existing ? `${API}/${existing.id}` : API, { method: existing ? "PUT" : "POST", body: JSON.stringify(bodyOf(form)) });
			toast.success(m.AUTOMATION_SAVED);
			onSaved();
			go({});
		} catch (err) {
			setError(err instanceof Error ? err.message : m.ALERTS_ACTION_FAILED);
		} finally {
			setSaving(false);
		}
	};
	const remove = async () => {
		if (!existing) return;
		setSaving(true);
		try {
			await alertsApi(`${API}/${existing.id}`, { method: "DELETE" });
			toast.success(m.AUTOMATION_DELETED);
			onSaved();
			go({});
		} catch (err) {
			setError(err instanceof Error ? err.message : m.ALERTS_ACTION_FAILED);
		} finally {
			setSaving(false);
			setConfirmDelete(false);
		}
	};

	return (
		<form
			className="space-y-4"
			onSubmit={(e) => {
				e.preventDefault();
				if (!disabled) void save();
			}}
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<button type="button" onClick={() => go({})} className="inline-flex items-center gap-1 text-sm text-stone-500 hover:underline dark:text-stone-400">
					<ArrowLeft className="h-4 w-4" aria-hidden />
					{m.AUTOMATION_BACK}
				</button>
				{runsLink ? (
					<Link href={runsLink} className="text-sm text-sky-700 hover:underline dark:text-sky-400">
						{m.AUTOMATION_VIEW_RUNS}
					</Link>
				) : null}
			</div>
			<h2 className="text-base font-semibold text-stone-900 dark:text-stone-100">{existing ? m.AUTOMATION_EDIT_TITLE : m.AUTOMATION_NEW_TITLE}</h2>
			{!list.canManage ? <ReadOnlyNote /> : null}

			<section className={`${CARD} space-y-3 p-4`}>
				<Field label={m.AUTOMATION_FIELD_NAME}>
					<Input value={form.name} maxLength={AUTOMATION_LIMITS.maxName} disabled={disabled} onChange={(e) => set("name", e.target.value)} />
				</Field>
				<Field label={m.AUTOMATION_FIELD_DESCRIPTION}>
					<Textarea value={form.description} maxLength={AUTOMATION_LIMITS.maxDescription} rows={2} disabled={disabled} onChange={(e) => set("description", e.target.value)} />
				</Field>
				<div className="flex flex-wrap gap-6">
					<label className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
						<Switch checked={form.enabled} disabled={disabled} onCheckedChange={(v) => set("enabled", v)} />
						{m.AUTOMATION_FIELD_ENABLED}
					</label>
					<label className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
						<Switch checked={form.dryRun} disabled={disabled} onCheckedChange={(v) => set("dryRun", v)} />
						{m.AUTOMATION_FIELD_DRY_RUN}
					</label>
				</div>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.AUTOMATION_FIELD_DRY_RUN_HELP}</p>
			</section>

			<section className={`${CARD} space-y-3 p-4`}>
				<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.AUTOMATION_SECTION_TRIGGER}</h3>
				<Field label={m.AUTOMATION_FIELD_TRIGGER}>
					<select className={SELECT_CLASSES} value={form.triggerType} disabled={disabled} onChange={(e) => set("triggerType", e.target.value as AutomationTriggerType)}>
						{AUTOMATION_TRIGGER_TYPES.map((t) => (
							<option key={t} value={t}>
								{m.AUTOMATION_TRIGGER_LABELS[t]}
							</option>
						))}
					</select>
				</Field>
				<fieldset className="space-y-1">
					<legend className="text-sm font-medium text-stone-800 dark:text-stone-200">{m.AUTOMATION_FIELD_EVENTS}</legend>
					<div className="flex flex-wrap gap-4">
						{AUTOMATION_EVENTS.map((e) => (
							<label key={e} className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
								<input type="checkbox" checked={form.events.includes(e)} disabled={disabled} onChange={() => toggleEvent(e)} />
								{m.AUTOMATION_EVENT_LABELS[e]}
							</label>
						))}
					</div>
				</fieldset>
				{form.triggerType === "alert" ? (
					<Field label={m.AUTOMATION_FIELD_KINDS} help={m.AUTOMATION_FIELD_KINDS_HELP}>
						<Input value={form.kinds} disabled={disabled} onChange={(e) => set("kinds", e.target.value)} />
					</Field>
				) : null}
			</section>

			<section className={`${CARD} space-y-3 p-4`}>
				<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.AUTOMATION_SECTION_CONDITIONS}</h3>
				<Field label={m.AUTOMATION_FIELD_MIN_SEVERITY}>
					<select className={SELECT_CLASSES} value={form.minSeverity} disabled={disabled} onChange={(e) => set("minSeverity", e.target.value)}>
						<option value="info">{m.ALERT_SEVERITY_INFO}</option>
						<option value="warning">{m.ALERT_SEVERITY_WARNING}</option>
						<option value="critical">{m.ALERT_SEVERITY_CRITICAL}</option>
					</select>
				</Field>
				<Field label={m.AUTOMATION_FIELD_SERVICES} help={m.AUTOMATION_FIELD_SERVICES_HELP}>
					<Input value={form.services} disabled={disabled} onChange={(e) => set("services", e.target.value)} />
				</Field>
				<Field label={m.AUTOMATION_FIELD_ENVIRONMENTS} help={m.AUTOMATION_FIELD_ENVIRONMENTS_HELP}>
					<Input value={form.environments} disabled={disabled} onChange={(e) => set("environments", e.target.value)} />
				</Field>
				<Field label={m.AUTOMATION_FIELD_LABELS} help={m.AUTOMATION_FIELD_LABELS_HELP}>
					<Textarea value={form.labels} rows={3} disabled={disabled} onChange={(e) => set("labels", e.target.value)} />
				</Field>
			</section>

			<section className={`${CARD} p-0`}>
				<h3 className="px-4 pt-4 text-sm font-semibold text-stone-900 dark:text-stone-100">{m.AUTOMATION_SECTION_STEPS}</h3>
				<ol className="divide-y divide-stone-200 dark:divide-stone-800">
					{form.steps.map((s, i) => (
						<StepEditor
							key={i}
							step={s}
							index={i}
							count={form.steps.length}
							channels={list.channels}
							disabled={disabled}
							fourEyes={list.fourEyes}
							canApprove={list.canApprove}
							onChange={(next) => setStep(i, next)}
							onMove={(by) => moveStep(i, by)}
							onRemove={() => set("steps", form.steps.filter((_, j) => j !== i))}
						/>
					))}
				</ol>
				<div className="p-3">
					<Button type="button" size="sm" variant="outline" disabled={disabled || form.steps.length >= AUTOMATION_LIMITS.maxSteps} onClick={() => set("steps", [...form.steps, { type: "notify" }])}>
						<Plus className="mr-1 h-4 w-4" aria-hidden />
						{m.AUTOMATION_STEP_ADD}
					</Button>
				</div>
			</section>

			<section className={`${CARD} grid gap-3 p-4 sm:grid-cols-2`}>
				<h3 className="text-sm font-semibold text-stone-900 sm:col-span-2 dark:text-stone-100">{m.AUTOMATION_SECTION_LIMITS}</h3>
				<Field label={m.AUTOMATION_FIELD_MAX_RUNS} help={m.AUTOMATION_FIELD_MAX_RUNS_HELP}>
					<Input type="number" min={AUTOMATION_LIMITS.runsPerHour.min} max={AUTOMATION_LIMITS.runsPerHour.max} value={form.maxRunsPerHour} disabled={disabled} onChange={(e) => set("maxRunsPerHour", e.target.value)} />
				</Field>
				<Field label={m.AUTOMATION_FIELD_REMEDIATIONS} help={m.AUTOMATION_FIELD_REMEDIATIONS_HELP}>
					<Input
						type="number"
						min={AUTOMATION_LIMITS.remediationsPerHour.min}
						max={AUTOMATION_LIMITS.remediationsPerHour.max}
						value={form.remediationsPerHour}
						disabled={disabled}
						onChange={(e) => set("remediationsPerHour", e.target.value)}
					/>
				</Field>
			</section>

			{error ? (
				<p role="alert" className="text-sm text-red-700 dark:text-red-300">
					{error}
				</p>
			) : null}
			{list.canManage ? (
				<div className="flex flex-wrap gap-2">
					<Button type="submit" disabled={disabled}>
						{saving ? m.AUTOMATION_SAVING : m.AUTOMATION_SAVE}
					</Button>
					<Button type="button" variant="outline" disabled={saving} onClick={() => go({})}>
						{m.AUTOMATION_CANCEL}
					</Button>
					{existing ? (
						<Button type="button" variant="outline" className="sm:ml-auto" disabled={saving} onClick={() => setConfirmDelete(true)}>
							<Trash2 className="mr-1 h-4 w-4" aria-hidden />
							{m.AUTOMATION_DELETE}
						</Button>
					) : null}
				</div>
			) : null}
			<AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.AUTOMATION_DELETE_CONFIRM_TITLE(existing?.name || "")}</AlertDialogTitle>
						<AlertDialogDescription>{m.AUTOMATION_DELETE_CONFIRM_BODY}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.AUTOMATION_CANCEL}</AlertDialogCancel>
						<AlertDialogAction onClick={() => void remove()}>{m.AUTOMATION_DELETE}</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</form>
	);
}

// -------------------------------------------------------------- run detail

function RunDetail({ id }: { id: string }) {
	const m = getMessage();
	const { go } = useNav();
	const [load, reload, update] = useAlertsData<RunView & { canApprove: boolean }>(`${API}/runs/${encodeURIComponent(id)}`);
	const [comment, setComment] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const back = (
		<button type="button" onClick={() => go({ view: "runs" })} className="inline-flex items-center gap-1 text-sm text-stone-500 hover:underline dark:text-stone-400">
			<ArrowLeft className="h-4 w-4" aria-hidden />
			{m.AUTOMATION_BACK_TO_RUNS}
		</button>
	);
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error")
		return (
			<div className="space-y-3">
				{back}
				<Failed message={load.message} onRetry={reload} />
			</div>
		);
	const run = load.data;
	const waiting = run.status === "waiting_approval";
	const decide = async (decision: "approve" | "deny") => {
		setBusy(true);
		setError(null);
		try {
			const next = await alertsApi<RunView>(`${API}/runs/${encodeURIComponent(run.id)}/decision`, { method: "POST", body: JSON.stringify({ decision, comment }) });
			update((current) => ({ ...current, ...next }));
			toast.success(decision === "approve" ? m.AUTOMATION_APPROVED : m.AUTOMATION_DENIED);
			setComment("");
		} catch (err) {
			setError(err instanceof Error ? err.message : m.ALERTS_ACTION_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="space-y-4">
			{back}
			<section className={`${CARD} space-y-2 p-4`}>
				<div className="flex flex-wrap items-center gap-2">
					<h2 className="text-base font-semibold text-stone-900 dark:text-stone-100">{run.workflowName}</h2>
					<span className={`${BADGE} ${RUN_TONE[run.status]}`}>{m.AUTOMATION_RUN_STATUS_LABELS[run.status]}</span>
					<SeverityBadge severity={run.subject.severity} />
				</div>
				<p className="wrap-break-word text-sm text-stone-700 dark:text-stone-300">
					{m.AUTOMATION_RUN_EVENT(run.subject.type === "problem" ? m.AUTOMATION_RUN_SUBJECT_PROBLEM : m.AUTOMATION_RUN_SUBJECT_ALERT, m.AUTOMATION_EVENT_LABELS[run.event] || run.event)}: {run.subject.title}
				</p>
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{m.AUTOMATION_RUN_STARTED(when(run.createdAt))}
					{run.finishedAt ? ` · ${m.AUTOMATION_RUN_FINISHED(when(run.finishedAt))}` : ""}
				</p>
				{run.dryRun ? <p className="text-xs text-sky-700 dark:text-sky-300">{m.AUTOMATION_RUN_DRY}</p> : null}
				{run.subject.link ? (
					<Link href={run.subject.link} className="inline-block text-sm text-sky-700 hover:underline dark:text-sky-400">
						{m.AUTOMATION_RUN_OPEN_SUBJECT}
					</Link>
				) : null}
			</section>
			<section className={CARD}>
				<h3 className="px-4 pt-4 text-sm font-semibold text-stone-900 dark:text-stone-100">{m.AUTOMATION_RUN_STEPS}</h3>
				<ol className="divide-y divide-stone-200 dark:divide-stone-800">
					{run.steps.map((s, i) => (
						<li key={i} className="space-y-1 p-3">
							<div className="flex flex-wrap items-center gap-2">
								<span className="text-xs text-stone-500 dark:text-stone-400">{m.AUTOMATION_STEP_NUMBER(i + 1)}</span>
								<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.AUTOMATION_STEP_LABELS[s.type] || s.type}</span>
								<span className={`${BADGE} ${STEP_TONE[s.status] || TONE.neutral}`}>{m.AUTOMATION_STEP_STATUS_LABELS[s.status] || s.status}</span>
								{isRemediation(s.type) ? <span className={`${BADGE} ${TONE.warn}`}>{m.AUTOMATION_REMEDIATION_BADGE}</span> : null}
							</div>
							{s.reason ? <p className="text-xs text-stone-600 dark:text-stone-300">{m.AUTOMATION_STEP_REASONS[s.reason] || s.reason}</p> : null}
							{s.detail ? <p className="wrap-break-word text-xs text-stone-600 dark:text-stone-300">{s.detail}</p> : null}
							{s.decidedAt ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.AUTOMATION_RUN_DECIDED(s.decidedByEmail || "-", when(s.decidedAt))}</p> : null}
							{s.comment ? <p className="wrap-break-word text-xs italic text-stone-500 dark:text-stone-400">{s.comment}</p> : null}
						</li>
					))}
				</ol>
			</section>
			{waiting ? (
				<section className={`${CARD} space-y-3 p-4`}>
					<p className="text-sm text-stone-700 dark:text-stone-300">{m.AUTOMATION_APPROVAL_NOTE(AUTOMATION_LIMITS.approvalHours)}</p>
					{run.canApprove ? (
						<>
							<Field label={m.AUTOMATION_DECISION_COMMENT}>
								<Textarea value={comment} rows={2} maxLength={AUTOMATION_LIMITS.maxComment} disabled={busy} onChange={(e) => setComment(e.target.value)} />
							</Field>
							<div className="flex flex-wrap gap-2">
								<Button disabled={busy} onClick={() => void decide("approve")}>
									{m.AUTOMATION_APPROVE}
								</Button>
								<Button variant="outline" disabled={busy} onClick={() => void decide("deny")}>
									{m.AUTOMATION_DENY}
								</Button>
							</div>
						</>
					) : (
						<ReadOnlyNote />
					)}
					{error ? (
						<p role="alert" className="text-sm text-red-700 dark:text-red-300">
							{error}
						</p>
					) : null}
				</section>
			) : null}
		</div>
	);
}
