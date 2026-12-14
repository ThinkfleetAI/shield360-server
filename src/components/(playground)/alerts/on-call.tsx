"use client";

/**
 * SHIELD: Alerts → On-call: who is paged when an incident opens.
 *
 * Escalation policies choose which of the project's alerts open incidents
 * (kinds, least severity, services), how they group, and the levels paged in
 * turn until someone acknowledges. Schedules are simple rotations with
 * overrides; a policy level can page whoever a schedule has on call.
 */

import { useState } from "react";
import { Pencil, Plus, Trash2, UserRoundCheck, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import type { EscalationLevel, EscalationPolicyView, EscalationTargetType, OnCallMeta, OnCallScheduleView } from "@/lib/incidents/shared";
import { INCIDENT_GROUP_BY, INCIDENT_LIMITS } from "@/lib/incidents/shared";
import { alertsApi, Empty, Failed, Field, Forbidden, Loading, ReadOnlyNote, SELECT_CLASSES, SeverityBadge, useAlertsData } from "./parts";

type PolicyForm = {
	name: string;
	enabled: boolean;
	kinds: string;
	minSeverity: "info" | "warning" | "critical";
	services: string;
	groupBy: (typeof INCIDENT_GROUP_BY)[number];
	/** SHIELD: alert grouping — "" for until the incident resolves. */
	groupWindowMinutes: string;
	autoResolve: boolean;
	levels: EscalationLevel[];
	repeat: number;
};

const newPolicy = (): PolicyForm => ({
	name: "",
	enabled: true,
	kinds: "*",
	minSeverity: "critical",
	services: "",
	groupBy: "service",
	groupWindowMinutes: "",
	autoResolve: true,
	levels: [{ delayMinutes: 15, targets: [] }],
	repeat: 0,
});

const policyForm = (p: EscalationPolicyView): PolicyForm => ({
	...p,
	kinds: p.kinds.join(", "),
	services: p.services.join(", "),
	groupWindowMinutes: p.groupWindowMinutes === null ? "" : String(p.groupWindowMinutes),
});

const listOf = (text: string) =>
	text
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);

function targetName(meta: OnCallMeta, type: EscalationTargetType, id: string): string {
	if (type === "channel") return meta.channels.find((c) => c.id === id)?.name ?? id;
	if (type === "schedule") return meta.schedules.find((s) => s.id === id)?.name ?? id;
	const member = meta.members.find((u) => u.id === id);
	return member ? member.name || member.email : id;
}

function LevelEditor({ meta, level, index, onChange, onRemove }: { meta: OnCallMeta; level: EscalationLevel; index: number; onChange: (l: EscalationLevel) => void; onRemove?: () => void }) {
	const m = getMessage();
	const [pick, setPick] = useState("");
	const options = [
		...meta.schedules.map((s) => ({ value: `schedule:${s.id}`, label: m.ONCALL_TARGET_SCHEDULE(s.name) })),
		...meta.members.map((u) => ({ value: `user:${u.id}`, label: m.ONCALL_TARGET_USER(u.name || u.email) })),
		...meta.channels.map((c) => ({ value: `channel:${c.id}`, label: m.ONCALL_TARGET_CHANNEL(c.name, c.type) })),
	];
	const add = () => {
		const [type, id] = pick.split(/:(.*)/s) as [EscalationTargetType, string];
		if (!type || !id || level.targets.some((t) => t.type === type && t.id === id)) return;
		onChange({ ...level, targets: [...level.targets, { type, id }] });
		setPick("");
	};
	return (
		<div className="space-y-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
			<div className="flex items-center justify-between gap-2">
				<span className="text-sm font-medium text-stone-800 dark:text-stone-200">{m.ONCALL_LEVEL_LABEL(index + 1)}</span>
				{onRemove ? (
					<Button size="sm" variant="ghost" onClick={onRemove} aria-label={m.ONCALL_LEVEL_REMOVE}>
						<Trash2 className="h-4 w-4" aria-hidden />
					</Button>
				) : null}
			</div>
			<div className="flex flex-wrap gap-1">
				{level.targets.map((t) => (
					<span key={`${t.type}:${t.id}`} className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-700 dark:bg-stone-800 dark:text-stone-200">
						{targetName(meta, t.type, t.id)}
						<button
							type="button"
							aria-label={m.ONCALL_TARGET_REMOVE}
							onClick={() => onChange({ ...level, targets: level.targets.filter((x) => !(x.type === t.type && x.id === t.id)) })}
						>
							<X className="h-3 w-3" aria-hidden />
						</button>
					</span>
				))}
				{!level.targets.length ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.ONCALL_LEVEL_EMPTY}</span> : null}
			</div>
			<div className="flex gap-2">
				<select className={SELECT_CLASSES} value={pick} onChange={(e) => setPick(e.target.value)} aria-label={m.ONCALL_TARGET_ADD}>
					<option value="">{m.ONCALL_TARGET_CHOOSE}</option>
					{options.map((o) => (
						<option key={o.value} value={o.value}>
							{o.label}
						</option>
					))}
				</select>
				<Button size="sm" variant="outline" onClick={add} disabled={!pick || level.targets.length >= INCIDENT_LIMITS.maxTargetsPerLevel}>
					{m.ONCALL_TARGET_ADD}
				</Button>
			</div>
			<Field label={m.ONCALL_LEVEL_DELAY} help={m.ONCALL_LEVEL_DELAY_HELP}>
				<Input
					type="number"
					min={INCIDENT_LIMITS.minDelayMinutes}
					max={INCIDENT_LIMITS.maxDelayMinutes}
					value={level.delayMinutes}
					onChange={(e) => onChange({ ...level, delayMinutes: Number(e.target.value) })}
				/>
			</Field>
		</div>
	);
}

function PolicyDialog({ meta, initial, onClose, onSaved }: { meta: OnCallMeta; initial: EscalationPolicyView | null; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const [form, setForm] = useState<PolicyForm>(initial ? policyForm(initial) : newPolicy());
	const [saving, setSaving] = useState(false);
	const set = <K extends keyof PolicyForm>(key: K, value: PolicyForm[K]) => setForm((f) => ({ ...f, [key]: value }));

	const save = async () => {
		setSaving(true);
		try {
			const window = form.groupWindowMinutes.trim();
			const body = JSON.stringify({ ...form, kinds: listOf(form.kinds), services: listOf(form.services), groupWindowMinutes: window ? Number(window) : null });
			if (initial) await alertsApi(`/api/alerting/escalation-policies/${encodeURIComponent(initial.id)}`, { method: "PATCH", body });
			else await alertsApi("/api/alerting/escalation-policies", { method: "POST", body });
			toast.success(m.ONCALL_POLICY_SAVED);
			onSaved();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{initial ? m.ONCALL_POLICY_EDIT : m.ONCALL_POLICY_NEW}</DialogTitle>
					<DialogDescription>{m.ONCALL_POLICY_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="space-y-3">
					<Field label={m.ONCALL_POLICY_NAME}>
						<Input value={form.name} maxLength={120} onChange={(e) => set("name", e.target.value)} />
					</Field>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label={m.ONCALL_POLICY_KINDS} help={m.ONCALL_POLICY_KINDS_HELP}>
							<Input value={form.kinds} list="oncall-kinds" onChange={(e) => set("kinds", e.target.value)} />
							<datalist id="oncall-kinds">
								{meta.kinds.map((k) => (
									<option key={k.kind} value={k.kind} />
								))}
							</datalist>
						</Field>
						<Field label={m.ONCALL_POLICY_MIN_SEVERITY}>
							<select className={SELECT_CLASSES} value={form.minSeverity} onChange={(e) => set("minSeverity", e.target.value as PolicyForm["minSeverity"])}>
								<option value="info">{m.ALERT_SEVERITY_INFO}</option>
								<option value="warning">{m.ALERT_SEVERITY_WARNING}</option>
								<option value="critical">{m.ALERT_SEVERITY_CRITICAL}</option>
							</select>
						</Field>
						<Field label={m.ONCALL_POLICY_SERVICES} help={m.ONCALL_POLICY_SERVICES_HELP}>
							<Input value={form.services} onChange={(e) => set("services", e.target.value)} />
						</Field>
						<Field label={m.ONCALL_POLICY_GROUP_BY} help={m.ONCALL_POLICY_GROUP_BY_HELP}>
							<select className={SELECT_CLASSES} value={form.groupBy} onChange={(e) => set("groupBy", e.target.value as PolicyForm["groupBy"])}>
								{INCIDENT_GROUP_BY.map((g) => (
									<option key={g} value={g}>
										{m.ONCALL_GROUP_BY_LABELS[g]}
									</option>
								))}
							</select>
						</Field>
						<Field label={m.ONCALL_POLICY_GROUP_WINDOW} help={m.ONCALL_POLICY_GROUP_WINDOW_HELP}>
							<Input
								type="number"
								inputMode="numeric"
								min={INCIDENT_LIMITS.minGroupWindowMinutes}
								max={INCIDENT_LIMITS.maxGroupWindowMinutes}
								value={form.groupWindowMinutes}
								onChange={(e) => set("groupWindowMinutes", e.target.value)}
							/>
						</Field>
					</div>
					<div className="space-y-2">
						{form.levels.map((level, i) => (
							<LevelEditor
								key={i}
								meta={meta}
								level={level}
								index={i}
								onChange={(l) => set("levels", form.levels.map((x, j) => (j === i ? l : x)))}
								onRemove={form.levels.length > 1 ? () => set("levels", form.levels.filter((_, j) => j !== i)) : undefined}
							/>
						))}
						{form.levels.length < INCIDENT_LIMITS.maxLevels ? (
							<Button size="sm" variant="outline" onClick={() => set("levels", [...form.levels, { delayMinutes: 15, targets: [] }])}>
								<Plus className="mr-1 h-4 w-4" aria-hidden />
								{m.ONCALL_LEVEL_ADD}
							</Button>
						) : null}
					</div>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label={m.ONCALL_POLICY_REPEAT} help={m.ONCALL_POLICY_REPEAT_HELP}>
							<Input type="number" min={0} max={INCIDENT_LIMITS.maxRepeat} value={form.repeat} onChange={(e) => set("repeat", Number(e.target.value))} />
						</Field>
						<div className="space-y-3 pt-6">
							<label className="flex items-center gap-2 text-sm text-stone-800 dark:text-stone-200">
								<Switch checked={form.autoResolve} onCheckedChange={(v) => set("autoResolve", v)} />
								{m.ONCALL_POLICY_AUTO_RESOLVE}
							</label>
							<label className="flex items-center gap-2 text-sm text-stone-800 dark:text-stone-200">
								<Switch checked={form.enabled} onCheckedChange={(v) => set("enabled", v)} />
								{m.ONCALL_POLICY_ENABLED}
							</label>
						</div>
					</div>
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						{m.ALERTS_CANCEL}
					</Button>
					<Button onClick={save} disabled={saving || !form.name.trim() || form.levels.some((l) => !l.targets.length)}>
						{m.ALERTS_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

type ScheduleForm = { name: string; timeZone: string; rotationStart: string; rotationDays: number; participants: string[] };

const localInput = (date: Date) => {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const browserZone = () => {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
	} catch {
		return "UTC";
	}
};

function ScheduleDialog({ meta, initial, onClose, onSaved }: { meta: OnCallMeta; initial: OnCallScheduleView | null; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const [form, setForm] = useState<ScheduleForm>(
		initial
			? { name: initial.name, timeZone: initial.timeZone, rotationStart: localInput(new Date(initial.rotationStart)), rotationDays: initial.rotationDays, participants: initial.participants }
			: { name: "", timeZone: browserZone(), rotationStart: localInput(new Date()), rotationDays: 7, participants: [] }
	);
	const [pick, setPick] = useState("");
	const [saving, setSaving] = useState(false);
	const name = (id: string) => targetName(meta, "user", id);

	const save = async () => {
		setSaving(true);
		try {
			const start = new Date(form.rotationStart);
			const body = JSON.stringify({ ...form, rotationStart: Number.isNaN(start.getTime()) ? form.rotationStart : start.toISOString() });
			if (initial) await alertsApi(`/api/alerting/schedules/${encodeURIComponent(initial.id)}`, { method: "PATCH", body });
			else await alertsApi("/api/alerting/schedules", { method: "POST", body });
			toast.success(m.ONCALL_SCHEDULE_SAVED);
			onSaved();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{initial ? m.ONCALL_SCHEDULE_EDIT : m.ONCALL_SCHEDULE_NEW}</DialogTitle>
					<DialogDescription>{m.ONCALL_SCHEDULE_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="space-y-3">
					<Field label={m.ONCALL_SCHEDULE_NAME}>
						<Input value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} />
					</Field>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label={m.ONCALL_SCHEDULE_START}>
							<Input type="datetime-local" value={form.rotationStart} onChange={(e) => setForm({ ...form, rotationStart: e.target.value })} />
						</Field>
						<Field label={m.ONCALL_SCHEDULE_DAYS} help={m.ONCALL_SCHEDULE_DAYS_HELP}>
							<Input type="number" min={1} max={28} value={form.rotationDays} onChange={(e) => setForm({ ...form, rotationDays: Number(e.target.value) })} />
						</Field>
					</div>
					<Field label={m.ONCALL_SCHEDULE_ZONE}>
						<Input value={form.timeZone} onChange={(e) => setForm({ ...form, timeZone: e.target.value })} />
					</Field>
					<Field label={m.ONCALL_SCHEDULE_PARTICIPANTS} help={m.ONCALL_SCHEDULE_PARTICIPANTS_HELP}>
						<ol className="space-y-1">
							{form.participants.map((id, i) => (
								<li key={id} className="flex items-center justify-between rounded-sm border border-stone-200 px-2 py-1 text-sm dark:border-stone-800">
									<span>
										{i + 1}. {name(id)}
									</span>
									<button type="button" aria-label={m.ONCALL_TARGET_REMOVE} onClick={() => setForm({ ...form, participants: form.participants.filter((p) => p !== id) })}>
										<X className="h-3 w-3" aria-hidden />
									</button>
								</li>
							))}
						</ol>
					</Field>
					<div className="flex gap-2">
						<select className={SELECT_CLASSES} value={pick} onChange={(e) => setPick(e.target.value)} aria-label={m.ONCALL_SCHEDULE_ADD_PERSON}>
							<option value="">{m.ONCALL_TARGET_CHOOSE}</option>
							{meta.members
								.filter((u) => !form.participants.includes(u.id))
								.map((u) => (
									<option key={u.id} value={u.id}>
										{u.name || u.email}
									</option>
								))}
						</select>
						<Button
							size="sm"
							variant="outline"
							disabled={!pick}
							onClick={() => {
								setForm({ ...form, participants: [...form.participants, pick] });
								setPick("");
							}}
						>
							{m.ONCALL_SCHEDULE_ADD_PERSON}
						</Button>
					</div>
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						{m.ALERTS_CANCEL}
					</Button>
					<Button onClick={save} disabled={saving || !form.name.trim()}>
						{m.ALERTS_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function OverrideDialog({ meta, schedule, onClose, onSaved }: { meta: OnCallMeta; schedule: OnCallScheduleView; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const now = new Date();
	const [userId, setUserId] = useState("");
	const [startsAt, setStartsAt] = useState(localInput(now));
	const [endsAt, setEndsAt] = useState(localInput(new Date(now.getTime() + 8 * 3_600_000)));
	const [saving, setSaving] = useState(false);
	const save = async () => {
		setSaving(true);
		try {
			await alertsApi(`/api/alerting/schedules/${encodeURIComponent(schedule.id)}/overrides`, {
				method: "POST",
				body: JSON.stringify({ userId, startsAt: new Date(startsAt).toISOString(), endsAt: new Date(endsAt).toISOString() }),
			});
			toast.success(m.ONCALL_OVERRIDE_SAVED);
			onSaved();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setSaving(false);
		}
	};
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{m.ONCALL_OVERRIDE_NEW(schedule.name)}</DialogTitle>
					<DialogDescription>{m.ONCALL_OVERRIDE_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="space-y-3">
					<Field label={m.ONCALL_OVERRIDE_WHO}>
						<select className={SELECT_CLASSES} value={userId} onChange={(e) => setUserId(e.target.value)}>
							<option value="">{m.ONCALL_TARGET_CHOOSE}</option>
							{meta.members.map((u) => (
								<option key={u.id} value={u.id}>
									{u.name || u.email}
								</option>
							))}
						</select>
					</Field>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label={m.ONCALL_OVERRIDE_FROM}>
							<Input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
						</Field>
						<Field label={m.ONCALL_OVERRIDE_TO}>
							<Input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
						</Field>
					</div>
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						{m.ALERTS_CANCEL}
					</Button>
					<Button onClick={save} disabled={saving || !userId}>
						{m.ALERTS_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export default function OnCall() {
	const m = getMessage();
	const [meta, reloadMeta] = useAlertsData<OnCallMeta>("/api/alerting/on-call");
	const [policies, reloadPolicies] = useAlertsData<EscalationPolicyView[]>("/api/alerting/escalation-policies");
	const [schedules, reloadSchedules] = useAlertsData<OnCallScheduleView[]>("/api/alerting/schedules");
	const [policyDialog, setPolicyDialog] = useState<EscalationPolicyView | "new" | null>(null);
	const [scheduleDialog, setScheduleDialog] = useState<OnCallScheduleView | "new" | null>(null);
	const [overrideFor, setOverrideFor] = useState<OnCallScheduleView | null>(null);

	if (meta.state === "loading") return <Loading />;
	if (meta.state === "forbidden") return <Forbidden message={meta.message} />;
	if (meta.state === "error") return <Failed message={meta.message} onRetry={reloadMeta} />;
	const data = meta.data;
	const canManage = data.canManage;

	const remove = async (url: string, reload: () => void) => {
		if (!window.confirm(m.ONCALL_CONFIRM_DELETE)) return;
		try {
			await alertsApi(url, { method: "DELETE" });
			reload();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		}
	};

	return (
		<div className="space-y-6">
			{!canManage ? <ReadOnlyNote /> : null}
			<section className="space-y-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div>
						<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.ONCALL_POLICIES_HEADING}</h2>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.ONCALL_POLICIES_HELP}</p>
					</div>
					{canManage ? (
						<Button size="sm" onClick={() => setPolicyDialog("new")}>
							<Plus className="mr-1 h-4 w-4" aria-hidden />
							{m.ONCALL_POLICY_NEW}
						</Button>
					) : null}
				</div>
				{policies.state === "loading" ? <Loading /> : null}
				{policies.state === "error" ? <Failed message={policies.message} onRetry={reloadPolicies} /> : null}
				{policies.state === "forbidden" ? <Forbidden message={policies.message} /> : null}
				{policies.state === "ready" && !policies.data.length ? <Empty>{m.ONCALL_POLICIES_EMPTY}</Empty> : null}
				{policies.state === "ready"
					? policies.data.map((p) => (
							<div key={p.id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-stone-200 bg-white p-3 dark:border-stone-800 dark:bg-stone-900">
								<div className="min-w-0 space-y-1">
									<div className="flex flex-wrap items-center gap-2">
										<span className="font-medium text-stone-900 dark:text-stone-100">{p.name}</span>
										<SeverityBadge severity={p.minSeverity} />
										{!p.enabled ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.ONCALL_DISABLED}</span> : null}
									</div>
									<p className="text-xs text-stone-500 dark:text-stone-400">{m.ONCALL_POLICY_SUMMARY(p.kinds.join(", "), m.ONCALL_GROUP_BY_LABELS[p.groupBy], p.levels.length, p.repeat)}</p>
									<ol className="text-xs text-stone-600 dark:text-stone-300">
										{p.levels.map((l, i) => (
											<li key={i}>
												{m.ONCALL_LEVEL_LABEL(i + 1)}: {l.targets.map((t) => targetName(data, t.type, t.id)).join(", ")} · {m.ONCALL_LEVEL_AFTER(l.delayMinutes)}
											</li>
										))}
									</ol>
								</div>
								{canManage ? (
									<div className="flex gap-1">
										<Button size="sm" variant="ghost" aria-label={m.ONCALL_POLICY_EDIT} onClick={() => setPolicyDialog(p)}>
											<Pencil className="h-4 w-4" aria-hidden />
										</Button>
										<Button size="sm" variant="ghost" aria-label={m.ONCALL_DELETE} onClick={() => remove(`/api/alerting/escalation-policies/${encodeURIComponent(p.id)}`, reloadPolicies)}>
											<Trash2 className="h-4 w-4" aria-hidden />
										</Button>
									</div>
								) : null}
							</div>
						))
					: null}
			</section>

			<section className="space-y-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div>
						<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.ONCALL_SCHEDULES_HEADING}</h2>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.ONCALL_SCHEDULES_HELP}</p>
					</div>
					{canManage ? (
						<Button size="sm" onClick={() => setScheduleDialog("new")}>
							<Plus className="mr-1 h-4 w-4" aria-hidden />
							{m.ONCALL_SCHEDULE_NEW}
						</Button>
					) : null}
				</div>
				{schedules.state === "loading" ? <Loading /> : null}
				{schedules.state === "error" ? <Failed message={schedules.message} onRetry={reloadSchedules} /> : null}
				{schedules.state === "forbidden" ? <Forbidden message={schedules.message} /> : null}
				{schedules.state === "ready" && !schedules.data.length ? <Empty>{m.ONCALL_SCHEDULES_EMPTY}</Empty> : null}
				{schedules.state === "ready"
					? schedules.data.map((s) => (
							<div key={s.id} className="space-y-2 rounded-lg border border-stone-200 bg-white p-3 dark:border-stone-800 dark:bg-stone-900">
								<div className="flex flex-wrap items-start justify-between gap-2">
									<div>
										<span className="font-medium text-stone-900 dark:text-stone-100">{s.name}</span>
										<p className="text-xs text-stone-500 dark:text-stone-400">{m.ONCALL_SCHEDULE_SUMMARY(s.participants.length, s.rotationDays, s.timeZone)}</p>
									</div>
									{canManage ? (
										<div className="flex gap-1">
											<Button size="sm" variant="outline" onClick={() => setOverrideFor(s)}>
												<UserRoundCheck className="mr-1 h-4 w-4" aria-hidden />
												{m.ONCALL_OVERRIDE_ADD}
											</Button>
											<Button size="sm" variant="ghost" aria-label={m.ONCALL_SCHEDULE_EDIT} onClick={() => setScheduleDialog(s)}>
												<Pencil className="h-4 w-4" aria-hidden />
											</Button>
											<Button size="sm" variant="ghost" aria-label={m.ONCALL_DELETE} onClick={() => remove(`/api/alerting/schedules/${encodeURIComponent(s.id)}`, reloadSchedules)}>
												<Trash2 className="h-4 w-4" aria-hidden />
											</Button>
										</div>
									) : null}
								</div>
								<p className="text-sm text-stone-800 dark:text-stone-200">
									{s.onCall
										? m.ONCALL_NOW(s.onCall.email || s.onCall.userId, s.onCall.until ? formatDateTime(s.onCall.until) : null, s.onCall.override)
										: m.ONCALL_NOBODY}
								</p>
								{s.overrides.length ? (
									<ul className="space-y-1 text-xs text-stone-600 dark:text-stone-300">
										{s.overrides.map((o) => (
											<li key={o.id} className="flex items-center justify-between gap-2">
												<span>{m.ONCALL_OVERRIDE_ROW(o.email || o.userId, formatDateTime(o.startsAt), formatDateTime(o.endsAt))}</span>
												{canManage ? (
													<button
														type="button"
														aria-label={m.ONCALL_DELETE}
														onClick={() =>
															remove(`/api/alerting/schedules/${encodeURIComponent(s.id)}/overrides?overrideId=${encodeURIComponent(o.id)}`, reloadSchedules)
														}
													>
														<X className="h-3 w-3" aria-hidden />
													</button>
												) : null}
											</li>
										))}
									</ul>
								) : null}
							</div>
						))
					: null}
			</section>

			{policyDialog ? (
				<PolicyDialog
					meta={data}
					initial={policyDialog === "new" ? null : policyDialog}
					onClose={() => setPolicyDialog(null)}
					onSaved={() => {
						setPolicyDialog(null);
						reloadPolicies();
					}}
				/>
			) : null}
			{scheduleDialog ? (
				<ScheduleDialog
					meta={data}
					initial={scheduleDialog === "new" ? null : scheduleDialog}
					onClose={() => setScheduleDialog(null)}
					onSaved={() => {
						setScheduleDialog(null);
						reloadSchedules();
						reloadMeta();
					}}
				/>
			) : null}
			{overrideFor ? (
				<OverrideDialog
					meta={data}
					schedule={overrideFor}
					onClose={() => setOverrideFor(null)}
					onSaved={() => {
						setOverrideFor(null);
						reloadSchedules();
					}}
				/>
			) : null}
		</div>
	);
}
