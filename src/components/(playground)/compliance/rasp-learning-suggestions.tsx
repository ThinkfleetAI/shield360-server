"use client";

/**
 * SHIELD: Detections → RASP decisions → Suggested.
 *
 * Learning mode's suggestions for the caller's current environment: allow
 * entries, custom rules and block modes learned from what the apps reported,
 * each with its evidence and reasoning. Accepting goes through the decision
 * queue (so it is signed into the config, audited and undoable from the
 * Decided view); dismissing hides a suggestion until its evidence changes
 * materially. Nothing here shows an input value.
 *
 * Whether the caller may decide comes from the server, which checks it again
 * on every change.
 */

import { useCallback, useEffect, useState } from "react";
import { Lightbulb } from "lucide-react";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import type { LearningResponse, LearningSuggestionView, LearningThresholds } from "@/lib/security/rasp/learning";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";

type Load = { state: "loading" } | { state: "forbidden"; message: string } | { state: "error" } | { state: "ready"; data: LearningResponse };

const HINT = "text-xs text-stone-500 dark:text-stone-400";
const LABEL = "text-xs font-medium text-stone-600 dark:text-stone-300";

async function send(url: string, method: "GET" | "POST" | "PUT", body?: unknown): Promise<{ ok: boolean; status: number; err?: string; data?: unknown }> {
	try {
		const response = await fetch(url, {
			method,
			headers: getRequestHeaders(body === undefined ? {} : { "Content-Type": "application/json" }),
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		const json = (await response.json().catch(() => ({}))) as { err?: string; data?: unknown };
		return { ok: response.ok, status: response.status, err: json.err, data: json.data };
	} catch {
		return { ok: false, status: 0 };
	}
}

/** The suggestion's headline and why it was made, from its evidence only. */
export function describeSuggestion(s: LearningSuggestionView): { title: string; reasons: string[] } {
	const m = getMessage();
	const e = s.evidence;
	const p = s.proposal;
	const route = e.exampleRoute || m.RASP_QUEUE_NO_ROUTE;
	if (p.kind === "allow") {
		const reasons = [m.RASP_LEARN_REASON_ALLOW(e.observations, e.distinctDays, e.windowDays, route)];
		reasons.push(p.value ? m.RASP_LEARN_REASON_ALLOW_REPORTED : m.RASP_LEARN_REASON_ALLOW_NO_VALUE);
		return { title: m.RASP_LEARN_TITLE_ALLOW(p.value, m.RASP_LEARN_ALLOW_LIST_LABELS[p.list] || p.list), reasons };
	}
	if (p.kind === "mode") {
		const attack = m.RASP_ATTACK_LABELS[p.attack] || p.attack;
		return { title: m.RASP_LEARN_TITLE_MODE(attack, s.app), reasons: [m.RASP_LEARN_REASON_MODE(e.observations, e.distinctDays, e.windowDays, e.routes || 1), m.RASP_LEARN_REASON_MODE_EFFECT] };
	}
	const reasons = [m.RASP_LEARN_REASON_METHOD(e.normalRequests || 0, (e.normalMethods || []).join(", "), (e.methods || []).join(", ")), m.RASP_LEARN_RULE_MODE_NOTE];
	return { title: m.RASP_LEARN_TITLE_RULE(p.name), reasons };
}

function Suggestion({ s, canManage, onChanged }: { s: LearningSuggestionView; canManage: boolean; onChanged: () => void }) {
	const m = getMessage();
	const { title, reasons } = describeSuggestion(s);
	const needsValue = s.proposal.kind === "allow";
	const [value, setValue] = useState(s.proposal.kind === "allow" ? s.proposal.value || "" : "");
	const [note, setNote] = useState("");
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const e = s.evidence;

	const act = async (path: "accept" | "dismiss") => {
		setBusy(true);
		setError(null);
		const body = path === "accept" ? { ...(needsValue && value.trim() ? { value: value.trim() } : {}), note } : {};
		const result = await send(`/api/app-security/rasp/learning/suggestions/${encodeURIComponent(s.id)}/${path}`, "POST", body);
		setBusy(false);
		if (result.ok) onChanged();
		else setError(result.err || (path === "accept" ? m.RASP_QUEUE_DECIDE_FAILED : m.RASP_LEARN_DISMISS_FAILED));
	};

	const facts = [
		{ label: m.RASP_LEARN_EVIDENCE_COUNT, value: e.observations.toLocaleString() },
		{ label: m.RASP_LEARN_EVIDENCE_DAYS, value: `${e.distinctDays} / ${e.windowDays}` },
		e.firstSeen || e.lastSeen ? { label: m.RASP_LEARN_EVIDENCE_SEEN, value: `${e.firstSeen ? formatDateTime(e.firstSeen) : "–"} / ${e.lastSeen ? formatDateTime(e.lastSeen) : "–"}` } : null,
		{ label: m.RASP_LEARN_EVIDENCE_ROUTE, value: e.exampleRoute || m.RASP_QUEUE_NO_ROUTE },
		e.sinks?.length ? { label: m.RASP_LEARN_EVIDENCE_SINKS, value: e.sinks.join(", ") } : null,
		e.candidates?.length ? { label: m.RASP_LEARN_EVIDENCE_CANDIDATES, value: e.candidates.map((c) => c.host).join(", ") } : null,
		e.targets?.length ? { label: m.RASP_LEARN_EVIDENCE_TARGETS, value: e.targets.join(", ") } : null,
	].filter((f): f is { label: string; value: string } => !!f);

	return (
		<li className="px-4 py-3" aria-label={title}>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0 space-y-0.5">
					<p className="text-xs font-medium uppercase tracking-wide text-amber-700 dark:text-amber-400">{m.RASP_LEARN_KIND_LABELS[s.kind] || s.kind}</p>
					<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{title}</p>
					<p className="text-xs text-stone-600 dark:text-stone-300">
						<span className="font-medium">{s.app}</span> · <span className="font-mono">{s.rule}</span>
					</p>
					{reasons.map((r) => (
						<p key={r} className="text-xs text-stone-700 dark:text-stone-300">
							{r}
						</p>
					))}
				</div>
				{canManage ? (
					<div className="flex flex-wrap gap-1.5">
						<Button size="sm" variant={open ? "default" : "outline"} disabled={busy} onClick={() => setOpen(!open)} aria-label={m.RASP_LEARN_ACCEPT_FOR(title)}>
							{m.RASP_LEARN_ACCEPT}
						</Button>
						<Button size="sm" variant="outline" disabled={busy} onClick={() => void act("dismiss")}>
							{m.RASP_LEARN_DISMISS}
						</Button>
					</div>
				) : null}
			</div>
			<div className="mt-2 space-y-1">
				<h4 className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.RASP_LEARN_EVIDENCE}</h4>
				<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
					{facts.map((f) => (
						<div key={f.label} className="contents">
							<dt className="text-stone-500 dark:text-stone-400">{f.label}</dt>
							<dd className="break-all font-mono text-stone-800 dark:text-stone-200">{f.value}</dd>
						</div>
					))}
					{s.proposal.kind === "rule" ? (
						<div className="contents">
							<dt className="text-stone-500 dark:text-stone-400">{m.RASP_LEARN_EXPRESSION}</dt>
							<dd className="break-all font-mono text-stone-800 dark:text-stone-200">{s.proposal.expression}</dd>
						</div>
					) : null}
				</dl>
			</div>
			{open ? (
				<div className="mt-2 space-y-3 rounded-md border border-stone-200 bg-stone-50 p-3 dark:border-stone-700 dark:bg-stone-950">
					{needsValue && s.proposal.kind === "allow" ? (
						<div>
							<label htmlFor={`learn-value-${s.id}`} className={LABEL}>
								{m.RASP_LEARN_VALUE_LABEL}
							</label>
							<p className={HINT}>{m.RASP_QUEUE_FP_HELP_ALLOW[s.proposal.list]}</p>
							<Input
								id={`learn-value-${s.id}`}
								value={value}
								placeholder={m.RASP_QUEUE_FP_PLACEHOLDER[s.proposal.list]}
								onChange={(ev) => setValue(ev.target.value)}
								className="mt-1 h-8 font-mono text-xs"
							/>
						</div>
					) : null}
					<div>
						<label htmlFor={`learn-note-${s.id}`} className={LABEL}>
							{m.RASP_QUEUE_NOTE}
						</label>
						<Textarea id={`learn-note-${s.id}`} rows={2} maxLength={500} value={note} onChange={(ev) => setNote(ev.target.value)} className="text-xs" />
					</div>
					<div className="flex justify-end gap-2">
						<Button size="sm" variant="outline" onClick={() => setOpen(false)} disabled={busy}>
							{m.RASP_QUEUE_ACTION_CANCEL}
						</Button>
						<Button size="sm" onClick={() => void act("accept")} disabled={busy || (needsValue && !value.trim())}>
							{m.RASP_QUEUE_ACTION_CONFIRM}
						</Button>
					</div>
				</div>
			) : null}
			{error ? (
				<p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">
					{error}
				</p>
			) : null}
		</li>
	);
}

function Thresholds({ thresholds, onSaved }: { thresholds: LearningThresholds; onSaved: () => void }) {
	const m = getMessage();
	const [draft, setDraft] = useState(thresholds);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const fields: { key: "windowDays" | "minObservations" | "minDistinctDays"; label: string }[] = [
		{ key: "windowDays", label: m.RASP_LEARN_FIELD_WINDOW },
		{ key: "minObservations", label: m.RASP_LEARN_FIELD_MIN_OBSERVATIONS },
		{ key: "minDistinctDays", label: m.RASP_LEARN_FIELD_MIN_DAYS },
	];
	const save = async () => {
		setSaving(true);
		setError(null);
		const result = await send("/api/app-security/rasp/learning/settings", "PUT", draft);
		setSaving(false);
		if (result.ok) onSaved();
		else setError(result.err || m.RASP_LEARN_SETTINGS_FAILED);
	};
	return (
		<div className="space-y-3 rounded-md border border-stone-200 bg-stone-50 p-3 dark:border-stone-700 dark:bg-stone-950">
			<label className="flex items-center gap-2 text-xs text-stone-800 dark:text-stone-200">
				<input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
				{m.RASP_LEARN_FIELD_ENABLED}
			</label>
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
				{fields.map((f) => (
					<div key={f.key}>
						<label htmlFor={`learn-${f.key}`} className={LABEL}>
							{f.label}
						</label>
						<Input
							id={`learn-${f.key}`}
							type="number"
							min={1}
							value={String(draft[f.key])}
							onChange={(e) => setDraft({ ...draft, [f.key]: Number(e.target.value) })}
							className="mt-1 h-8 text-xs"
						/>
					</div>
				))}
			</div>
			{error ? (
				<p role="alert" className="text-sm text-red-600 dark:text-red-400">
					{error}
				</p>
			) : null}
			<div className="flex justify-end">
				<Button size="sm" onClick={() => void save()} disabled={saving}>
					{m.RASP_LEARN_SAVE}
				</Button>
			</div>
		</div>
	);
}

export default function RaspLearningSuggestions({ onDecided }: { onDecided?: () => void }) {
	const m = getMessage();
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const [editing, setEditing] = useState(false);
	const [running, setRunning] = useState(false);
	const [runError, setRunError] = useState<string | null>(null);

	const fetchData = useCallback(async () => {
		setLoad({ state: "loading" });
		const result = await send("/api/app-security/rasp/learning", "GET");
		if (result.status === 401 || result.status === 403) return setLoad({ state: "forbidden", message: result.err || m.UNAUTHORIZED_USER });
		const data = result.data as LearningResponse | undefined;
		if (!result.ok || !data || !Array.isArray(data.suggestions)) return setLoad({ state: "error" });
		setLoad({ state: "ready", data });
	}, [m]);

	useEffect(() => {
		void fetchData();
	}, [fetchData]);

	const run = async () => {
		setRunning(true);
		setRunError(null);
		const result = await send("/api/app-security/rasp/learning/run", "POST", {});
		setRunning(false);
		if (result.ok) void fetchData();
		else setRunError(result.err || m.RASP_LEARN_RUN_FAILED);
	};

	if (load.state === "loading") return <IntermediateState type="loading" />;
	if (load.state === "forbidden") {
		return <p className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">{load.message}</p>;
	}
	if (load.state === "error") {
		return (
			<div role="alert" className="flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
				{m.RASP_LEARN_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={() => void fetchData()}>
					{m.RASP_QUEUE_RETRY}
				</Button>
			</div>
		);
	}
	const data = load.data;
	const t = data.thresholds;

	return (
		<div className="flex flex-col gap-3">
			<p className={HINT}>{m.RASP_LEARN_INTRO}</p>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="space-y-0.5">
					<p className="text-xs text-stone-700 dark:text-stone-300">{m.RASP_LEARN_SETTINGS_SUMMARY(t.windowDays, t.minObservations, t.minDistinctDays)}</p>
					<p className={HINT}>{m.RASP_LEARN_LAST_RUN(data.lastRunAt ? formatDateTime(data.lastRunAt) : null)}</p>
				</div>
				{data.canManage ? (
					<div className="flex flex-wrap gap-1.5">
						<Button size="sm" variant="outline" onClick={() => setEditing(!editing)}>
							{m.RASP_LEARN_EDIT}
						</Button>
						<Button size="sm" onClick={() => void run()} disabled={running || !t.enabled}>
							{running ? m.RASP_LEARN_RUNNING : m.RASP_LEARN_RUN_NOW}
						</Button>
					</div>
				) : null}
			</div>
			{!data.canManage ? <p className={HINT}>{m.RASP_LEARN_READ_ONLY}</p> : null}
			{runError ? (
				<p role="alert" className="text-sm text-red-600 dark:text-red-400">
					{runError}
				</p>
			) : null}
			{editing && data.canManage ? (
				<Thresholds
					thresholds={t}
					onSaved={() => {
						setEditing(false);
						void fetchData();
					}}
				/>
			) : null}
			{!t.enabled ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.RASP_LEARN_DISABLED}</p> : null}
			{data.suggestions.length ? (
				<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
					{data.suggestions.map((s) => (
						<Suggestion
							key={s.id}
							s={s}
							canManage={data.canManage}
							onChanged={() => {
								void fetchData();
								onDecided?.();
							}}
						/>
					))}
				</ul>
			) : (
				<div className="rounded-lg border border-dashed border-stone-300 p-6 text-center dark:border-stone-700">
					<Lightbulb className="mx-auto h-7 w-7 text-stone-400 dark:text-stone-500" />
					<p className="mt-2 text-sm font-medium text-stone-900 dark:text-stone-100">{m.RASP_LEARN_EMPTY_TITLE}</p>
					<p className="mx-auto mt-1 max-w-xl text-sm text-stone-500 dark:text-stone-400">{m.RASP_LEARN_EMPTY_BODY}</p>
				</div>
			)}
		</div>
	);
}
