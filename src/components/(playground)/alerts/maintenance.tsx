"use client";

/**
 * SHIELD: Alerts → Maintenance: the project's maintenance windows (Checkmk's
 * scheduled downtimes). While one is on, the alerts it covers are recorded
 * but not sent. One-off or weekly, for the whole project, some rules or some
 * kinds of alert, with the reason and who set it up.
 */

import { useMemo, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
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
import type { AlertsMeta, RuleView } from "@/lib/alerts/shared";
import type { MaintenanceWindowView } from "@/lib/alerts/silences-shared";
import { formatDateTime } from "@/utils/date";
import { alertsApi, Empty, Failed, Field, Forbidden, Loading, ReadOnlyNote, SELECT_CLASSES, useAlertsData, useAlertsMeta } from "./parts";

type Form = {
	name: string;
	reason: string;
	schedule: "once" | "weekly";
	startsAt: string;
	endsAt: string;
	weekdays: number[];
	startTime: string;
	endTime: string;
	timeZone: string;
	scope: "project" | "rules" | "kinds";
	ruleIds: string[];
	kinds: string[];
	notifyCritical: boolean;
};

const browserZone = () => {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
	} catch {
		return "UTC";
	}
};

/** A datetime-local input's value for an instant, in the browser's zone. */
const localInput = (date: Date) => {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

function newForm(): Form {
	const start = new Date(Date.now() + 15 * 60_000);
	start.setSeconds(0, 0);
	return {
		name: "",
		reason: "",
		schedule: "once",
		startsAt: localInput(start),
		endsAt: localInput(new Date(start.getTime() + 2 * 3_600_000)),
		weekdays: [6, 0],
		startTime: "22:00",
		endTime: "06:00",
		timeZone: browserZone(),
		scope: "project",
		ruleIds: [],
		kinds: [],
		notifyCritical: false,
	};
}

function formOf(w: MaintenanceWindowView): Form {
	return {
		...newForm(),
		name: w.name,
		reason: w.reason,
		schedule: w.schedule,
		...(w.startsAt ? { startsAt: localInput(new Date(w.startsAt)) } : {}),
		...(w.endsAt ? { endsAt: localInput(new Date(w.endsAt)) } : {}),
		weekdays: w.weekdays.length ? w.weekdays : [6, 0],
		startTime: w.startTime || "22:00",
		endTime: w.endTime || "06:00",
		timeZone: w.timeZone,
		scope: w.scope,
		ruleIds: w.ruleIds,
		kinds: w.kinds,
		notifyCritical: w.notifyCritical,
	};
}

function bodyOf(form: Form) {
	const iso = (value: string) => {
		const date = new Date(value);
		return Number.isNaN(date.getTime()) ? value : date.toISOString();
	};
	return {
		name: form.name,
		reason: form.reason,
		schedule: form.schedule,
		notifyCritical: form.notifyCritical,
		scope: form.scope,
		ruleIds: form.ruleIds,
		kinds: form.kinds,
		timeZone: form.timeZone,
		...(form.schedule === "once"
			? { startsAt: iso(form.startsAt), endsAt: iso(form.endsAt) }
			: { weekdays: form.weekdays, startTime: form.startTime, endTime: form.endTime }),
	};
}

function toggle<T>(list: T[], item: T): T[] {
	return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

function WindowDialog({
	window: existing,
	meta,
	rules,
	onClose,
	onSaved,
}: {
	window: MaintenanceWindowView | null;
	meta: AlertsMeta;
	rules: RuleView[];
	onClose: () => void;
	onSaved: (w: MaintenanceWindowView) => void;
}) {
	const m = getMessage();
	const [form, setForm] = useState<Form>(() => (existing ? formOf(existing) : newForm()));
	const [saving, setSaving] = useState(false);
	const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));

	const save = async () => {
		setSaving(true);
		try {
			const saved = await alertsApi<MaintenanceWindowView>(existing ? `/api/alerting/maintenance/${existing.id}` : "/api/alerting/maintenance", {
				method: existing ? "PATCH" : "POST",
				body: JSON.stringify(bodyOf(form)),
			});
			toast.success(m.ALERTS_MAINTENANCE_SAVED);
			onSaved(saved);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_MAINTENANCE_SAVE_FAILED);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-h-[90vh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{existing ? m.ALERTS_MAINTENANCE_EDIT_TITLE : m.ALERTS_MAINTENANCE_NEW_TITLE}</DialogTitle>
					<DialogDescription>{m.ALERTS_MAINTENANCE_FORM_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="space-y-3">
					<Field label={m.ALERTS_FIELD_NAME}>
						<Input value={form.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} />
					</Field>
					<Field label={m.ALERTS_MAINTENANCE_FIELD_REASON} help={m.ALERTS_MAINTENANCE_FIELD_REASON_HELP}>
						<Input value={form.reason} maxLength={500} onChange={(e) => set({ reason: e.target.value })} />
					</Field>
					<Field label={m.ALERTS_MAINTENANCE_FIELD_SCHEDULE}>
						<select className={SELECT_CLASSES} value={form.schedule} onChange={(e) => set({ schedule: e.target.value as Form["schedule"] })}>
							<option value="once">{m.ALERTS_MAINTENANCE_ONCE}</option>
							<option value="weekly">{m.ALERTS_MAINTENANCE_WEEKLY}</option>
						</select>
					</Field>
					{form.schedule === "once" ? (
						<div className="grid grid-cols-2 gap-2">
							<Field label={m.ALERTS_MAINTENANCE_FIELD_STARTS}>
								<Input type="datetime-local" value={form.startsAt} onChange={(e) => set({ startsAt: e.target.value })} />
							</Field>
							<Field label={m.ALERTS_MAINTENANCE_FIELD_ENDS}>
								<Input type="datetime-local" value={form.endsAt} onChange={(e) => set({ endsAt: e.target.value })} />
							</Field>
						</div>
					) : (
						<>
							<fieldset className="space-y-1 text-sm">
								<legend className="font-medium text-stone-800 dark:text-stone-200">{m.ALERTS_MAINTENANCE_FIELD_DAYS}</legend>
								<div className="flex flex-wrap gap-3">
									{m.ALERTS_WEEKDAYS.map((label, day) => (
										<label key={label} className="flex items-center gap-1.5">
											<input type="checkbox" checked={form.weekdays.includes(day)} onChange={() => set({ weekdays: toggle(form.weekdays, day) })} />
											{label}
										</label>
									))}
								</div>
							</fieldset>
							<div className="grid grid-cols-3 gap-2">
								<Field label={m.ALERTS_FIELD_QUIET_START}>
									<Input type="time" value={form.startTime} onChange={(e) => set({ startTime: e.target.value })} />
								</Field>
								<Field label={m.ALERTS_FIELD_QUIET_END}>
									<Input type="time" value={form.endTime} onChange={(e) => set({ endTime: e.target.value })} />
								</Field>
								<Field label={m.ALERTS_FIELD_TIME_ZONE}>
									<Input value={form.timeZone} onChange={(e) => set({ timeZone: e.target.value })} />
								</Field>
							</div>
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_MAINTENANCE_OVERNIGHT_HELP}</p>
						</>
					)}
					<Field label={m.ALERTS_MAINTENANCE_FIELD_SCOPE}>
						<select className={SELECT_CLASSES} value={form.scope} onChange={(e) => set({ scope: e.target.value as Form["scope"] })}>
							<option value="project">{m.ALERTS_MAINTENANCE_SCOPE_PROJECT}</option>
							<option value="rules">{m.ALERTS_MAINTENANCE_SCOPE_RULES}</option>
							<option value="kinds">{m.ALERTS_MAINTENANCE_SCOPE_KINDS}</option>
						</select>
					</Field>
					{form.scope === "rules" ? (
						<fieldset className="max-h-48 space-y-1 overflow-y-auto text-sm">
							<legend className="sr-only">{m.ALERTS_MAINTENANCE_SCOPE_RULES}</legend>
							{rules.length ? (
								rules.map((r) => (
									<label key={r.id} className="flex items-center gap-2">
										<input type="checkbox" checked={form.ruleIds.includes(r.id)} onChange={() => set({ ruleIds: toggle(form.ruleIds, r.id) })} />
										{r.name}
									</label>
								))
							) : (
								<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_RULES_EMPTY}</p>
							)}
						</fieldset>
					) : null}
					{form.scope === "kinds" ? (
						<fieldset className="max-h-48 space-y-1 overflow-y-auto text-sm">
							<legend className="sr-only">{m.ALERTS_MAINTENANCE_SCOPE_KINDS}</legend>
							{meta.kinds.map((k) => (
								<label key={k.kind} className="flex items-center gap-2">
									<input type="checkbox" checked={form.kinds.includes(k.kind)} onChange={() => set({ kinds: toggle(form.kinds, k.kind) })} />
									<span className="font-mono text-xs">{k.kind}</span>
								</label>
							))}
						</fieldset>
					) : null}
					<label className="flex items-center gap-2 text-sm font-medium text-stone-800 dark:text-stone-200">
						<Switch checked={form.notifyCritical} onCheckedChange={(notifyCritical) => set({ notifyCritical })} aria-label={m.ALERTS_MAINTENANCE_FIELD_CRITICAL} />
						{m.ALERTS_MAINTENANCE_FIELD_CRITICAL}
					</label>
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						{m.ALERTS_CANCEL}
					</Button>
					<Button onClick={save} disabled={saving || !form.name.trim() || !form.reason.trim()}>
						{saving ? m.ALERTS_SAVING : m.ALERTS_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function scheduleText(w: MaintenanceWindowView): string {
	const m = getMessage();
	if (w.schedule === "once") return m.ALERTS_MAINTENANCE_ONCE_TEXT(formatDateTime(w.startsAt), formatDateTime(w.endsAt));
	const days = w.weekdays.map((d) => m.ALERTS_WEEKDAYS[d]).join(", ");
	return m.ALERTS_MAINTENANCE_WEEKLY_TEXT(days, w.startTime || "", w.endTime || "", w.timeZone);
}

function scopeText(w: MaintenanceWindowView, rules: RuleView[]): string {
	const m = getMessage();
	if (w.scope === "rules") return m.ALERTS_MAINTENANCE_COVERS_RULES(w.ruleIds.map((id) => rules.find((r) => r.id === id)?.name || id).join(", "));
	if (w.scope === "kinds") return m.ALERTS_MAINTENANCE_COVERS_KINDS(w.kinds.join(", "));
	return m.ALERTS_MAINTENANCE_COVERS_PROJECT;
}

function StatusBadge({ w }: { w: MaintenanceWindowView }) {
	const m = getMessage();
	const base = "inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset";
	if (!w.enabled) return <span className={`${base} bg-stone-100 text-stone-600 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700`}>{m.ALERTS_DISABLED}</span>;
	if (w.active)
		return (
			<span className={`${base} bg-violet-50 text-violet-800 ring-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-900`}>
				{m.ALERTS_MAINTENANCE_ACTIVE_UNTIL(formatDateTime(w.activeUntil))}
			</span>
		);
	if (w.nextStart)
		return (
			<span className={`${base} bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900`}>
				{m.ALERTS_MAINTENANCE_NEXT(formatDateTime(w.nextStart))}
			</span>
		);
	return <span className={`${base} bg-stone-100 text-stone-600 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700`}>{m.ALERTS_MAINTENANCE_ENDED}</span>;
}

export default function AlertMaintenance() {
	const m = getMessage();
	const meta = useAlertsMeta();
	const [windows, reload, update] = useAlertsData<MaintenanceWindowView[]>("/api/alerting/maintenance");
	const [rules] = useAlertsData<RuleView[]>("/api/alerting/rules");
	const [dialog, setDialog] = useState<{ window: MaintenanceWindowView | null } | null>(null);
	const [deleting, setDeleting] = useState<MaintenanceWindowView | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const ruleList = useMemo(() => (rules.state === "ready" ? rules.data : []), [rules]);
	const canManage = meta.state === "ready" && meta.data.canManage;

	const saved = (w: MaintenanceWindowView) => {
		update((list) => (list.some((x) => x.id === w.id) ? list.map((x) => (x.id === w.id ? w : x)) : [w, ...list]));
		setDialog(null);
	};

	const setEnabled = async (w: MaintenanceWindowView, enabled: boolean) => {
		setBusy(w.id);
		try {
			saved(await alertsApi<MaintenanceWindowView>(`/api/alerting/maintenance/${w.id}`, { method: "PATCH", body: JSON.stringify({ enabled }) }));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_MAINTENANCE_SAVE_FAILED);
		} finally {
			setBusy(null);
		}
	};

	const remove = async () => {
		if (!deleting) return;
		setBusy(deleting.id);
		try {
			await alertsApi(`/api/alerting/maintenance/${deleting.id}`, { method: "DELETE" });
			update((list) => list.filter((x) => x.id !== deleting.id));
			toast.success(m.ALERTS_MAINTENANCE_DELETED);
			setDeleting(null);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_MAINTENANCE_SAVE_FAILED);
		} finally {
			setBusy(null);
		}
	};

	if (windows.state === "loading" || meta.state === "loading") return <Loading />;
	if (windows.state === "forbidden") return <Forbidden message={windows.message} />;
	if (meta.state === "forbidden") return <Forbidden message={meta.message} />;
	if (windows.state === "error") return <Failed message={windows.message} onRetry={reload} />;
	if (meta.state === "error") return <Failed message={meta.message} onRetry={reload} />;

	const addButton = canManage ? (
		<Button size="sm" onClick={() => setDialog({ window: null })}>
			<Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
			{m.ALERTS_MAINTENANCE_ADD}
		</Button>
	) : null;

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center justify-between gap-2">
				{canManage ? <p className="text-sm text-stone-600 dark:text-stone-300">{m.ALERTS_MAINTENANCE_INTRO}</p> : <ReadOnlyNote />}
				{windows.data.length ? addButton : null}
			</div>
			{!windows.data.length ? (
				<Empty action={addButton}>{m.ALERTS_MAINTENANCE_EMPTY}</Empty>
			) : (
				<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
					{windows.data.map((w) => (
						<li key={w.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
							<div className="min-w-0 space-y-1">
								<div className="flex flex-wrap items-center gap-2">
									<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{w.name}</span>
									<StatusBadge w={w} />
									{w.notifyCritical ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_MAINTENANCE_CRITICAL_THROUGH}</span> : null}
								</div>
								<p className="text-xs text-stone-500 dark:text-stone-400">{[scheduleText(w), scopeText(w, ruleList)].join(" · ")}</p>
								<p className="text-xs text-stone-600 dark:text-stone-300">{m.ALERTS_MAINTENANCE_REASON_BY(w.reason, w.createdByEmail || m.ALERTS_SOMEONE)}</p>
							</div>
							<div className="flex shrink-0 items-center gap-2">
								<Switch checked={w.enabled} disabled={!canManage || busy === w.id} onCheckedChange={(on) => setEnabled(w, on)} aria-label={m.ALERTS_TOGGLE_LABEL(w.name)} />
								{canManage ? (
									<>
										<Button size="sm" variant="ghost" onClick={() => setDialog({ window: w })} aria-label={`${m.ALERTS_EDIT} ${w.name}`}>
											<Pencil className="h-3.5 w-3.5" aria-hidden />
										</Button>
										<Button size="sm" variant="ghost" onClick={() => setDeleting(w)} aria-label={`${m.ALERTS_DELETE} ${w.name}`}>
											<Trash2 className="h-3.5 w-3.5" aria-hidden />
										</Button>
									</>
								) : null}
							</div>
						</li>
					))}
				</ul>
			)}
			{dialog ? <WindowDialog key={dialog.window?.id || "new"} window={dialog.window} meta={meta.data} rules={ruleList} onClose={() => setDialog(null)} onSaved={saved} /> : null}
			<AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.ALERTS_DELETE}</AlertDialogTitle>
						<AlertDialogDescription>{deleting ? m.ALERTS_MAINTENANCE_DELETE_CONFIRM(deleting.name) : ""}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.ALERTS_CANCEL}</AlertDialogCancel>
						<AlertDialogAction onClick={remove} disabled={!!busy}>
							{busy ? m.ALERTS_DELETING : m.ALERTS_DELETE}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
