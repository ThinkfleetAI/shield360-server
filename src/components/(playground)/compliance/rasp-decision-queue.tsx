"use client";

/**
 * SHIELD: Detections → RASP decisions.
 *
 * Runtime protection runs in monitor mode by default: it reports attacks and
 * lets the calls through. This queue groups what was reported (never what was
 * blocked) by app, attack type, rule and route and lets a reviewer decide
 * each group: block the attack type in the app, patch the route, allow-list
 * a false positive (or dismiss it), or snooze it. Every decision can be
 * undone from the Decided view.
 *
 * Whether the caller may decide comes from the server, which checks it again
 * on every change. Nothing here shows an input value; a snippet appears only
 * where the organisation stores content, masked by the server.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AlertTriangle, ShieldCheck } from "lucide-react";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Tile } from "@/components/(playground)/compliance/parts";
import RaspLearningSuggestions from "@/components/(playground)/compliance/rasp-learning-suggestions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { explainRaspGroup } from "@/lib/security/rasp/explain";
import { raspGroupHref, raspGroupKey } from "@/lib/security/rasp/group-links";
import { raspRuleDraftLink } from "@/lib/security/waf-rasp-links";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { QueueAction, RaspQueueDecisionView, RaspQueueItem, RaspQueueResponse } from "@/lib/security/rasp/queue";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";

type Load = { state: "loading" } | { state: "forbidden"; message: string } | { state: "error" } | { state: "ready"; data: RaspQueueResponse };
// SHIELD: RASP learning mode — suggestions are a third kind of item, decided here too.
type View = "open" | "suggested" | "decided";

const SELECT =
	"h-8 rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 disabled:cursor-not-allowed disabled:opacity-60 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100";
const HINT = "text-xs text-stone-500 dark:text-stone-400";
const SNOOZE_DAYS = [1, 7, 30, 90];

const lines = (text: string) =>
	text
		.split("\n")
		.map((l) => l.trim())
		.filter(Boolean);

async function postJson(url: string, body: unknown): Promise<{ ok: boolean; status: number; err?: string; data?: unknown }> {
	try {
		const response = await fetch(url, { method: "POST", headers: getRequestHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(body) });
		const json = (await response.json().catch(() => ({}))) as { err?: string; data?: unknown };
		return { ok: response.ok, status: response.status, err: json.err, data: json.data };
	} catch {
		return { ok: false, status: 0 };
	}
}

function Example({ item }: { item: RaspQueueItem }) {
	const m = getMessage();
	const e = item.example;
	const rows = [
		{ label: m.RASP_QUEUE_EXAMPLE_SINK, value: e.sink },
		{ label: m.RASP_QUEUE_EXAMPLE_INPUT, value: e.inputKey },
		{ label: m.RASP_QUEUE_EXAMPLE_SOURCE, value: e.source ? m.RASP_SOURCE_LABELS[e.source] || e.source : "" },
	].filter((r) => r.value);
	return (
		<div className="space-y-1">
			<h4 className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.RASP_QUEUE_EXAMPLE}</h4>
			<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
				{rows.map((r) => (
					<div key={r.label} className="contents">
						<dt className="text-stone-500 dark:text-stone-400">{r.label}</dt>
						<dd className="font-mono text-stone-800 dark:text-stone-200">{r.value}</dd>
					</div>
				))}
				{e.snippet ? (
					<div className="contents">
						<dt className="text-stone-500 dark:text-stone-400">{m.RASP_QUEUE_EXAMPLE_SNIPPET}</dt>
						<dd className="break-all font-mono text-stone-800 dark:text-stone-200">{e.snippet}</dd>
					</div>
				) : null}
			</dl>
			{e.snippet ? null : <p className={HINT}>{m.RASP_QUEUE_EXAMPLE_NO_SNIPPET}</p>}
		</div>
	);
}

/** The form for one decision on one group. */
function DecisionForm({ item, action, onDone, onCancel }: { item: RaspQueueItem; action: QueueAction; onDone: () => void; onCancel: () => void }) {
	const m = getMessage();
	const [methods, setMethods] = useState<string[]>(item.methods);
	const [markers, setMarkers] = useState("");
	// Off by default: the mode it raises applies to every virtual patch in the app.
	const [enforce, setEnforce] = useState(false);
	const [value, setValue] = useState("");
	const [days, setDays] = useState(7);
	const [note, setNote] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const attackLabel = m.RASP_ATTACK_LABELS[item.attack] || item.attack;

	const submit = async () => {
		setSaving(true);
		setError(null);
		// SHIELD: decisions in one place — the source says which control Block changes.
		const body: Record<string, unknown> = { app: item.app, attack: item.attack, rule: item.rule, route: item.route, action, note, source: item.source };
		if (action === "patch") Object.assign(body, { methods, markers: lines(markers), enforce });
		if (action === "false_positive" && value.trim()) body.value = value.trim();
		if (action === "snooze") body.days = days;
		const result = await postJson("/api/app-security/rasp/queue/decisions", body);
		setSaving(false);
		if (result.ok) onDone();
		else setError(result.err || m.RASP_QUEUE_DECIDE_FAILED);
	};

	return (
		<div className="mt-2 space-y-3 rounded-md border border-stone-200 bg-stone-50 p-3 dark:border-stone-700 dark:bg-stone-950">
			{action === "block" ? (
				<p className="text-sm text-stone-800 dark:text-stone-200">
					{item.attack !== "deception"
						? m.RASP_QUEUE_BLOCK_CONFIRM(attackLabel, item.app)
						: item.source === "edge"
							? m.RASP_QUEUE_BLOCK_CONFIRM_EDGE_DECEPTION
							: m.RASP_QUEUE_BLOCK_CONFIRM_APP_DECEPTION(item.app)}
				</p>
			) : null}
			{action === "patch" ? (
				<>
					<p className={HINT}>{m.RASP_QUEUE_PATCH_HELP}</p>
					{item.methods.length ? (
						<fieldset>
							<legend className="text-xs font-medium text-stone-600 dark:text-stone-300">{m.RASP_QUEUE_PATCH_METHODS}</legend>
							<div className="mt-1 flex flex-wrap gap-3">
								{item.methods.map((method) => (
									<label key={method} className="flex items-center gap-1.5 font-mono text-xs text-stone-800 dark:text-stone-200">
										<input
											type="checkbox"
											checked={methods.includes(method)}
											onChange={(e) => setMethods(e.target.checked ? [...methods, method] : methods.filter((x) => x !== method))}
										/>
										{method}
									</label>
								))}
							</div>
						</fieldset>
					) : null}
					<div>
						<label htmlFor={`markers-${item.key}`} className="text-xs font-medium text-stone-600 dark:text-stone-300">
							{m.RASP_QUEUE_PATCH_MARKERS}
						</label>
						<Textarea id={`markers-${item.key}`} rows={2} value={markers} onChange={(e) => setMarkers(e.target.value)} className="font-mono text-xs" spellCheck={false} />
					</div>
					<label className="flex items-center gap-2 text-xs text-stone-800 dark:text-stone-200">
						<input type="checkbox" checked={enforce} onChange={(e) => setEnforce(e.target.checked)} aria-describedby={`enforce-warning-${item.key}`} />
						{m.RASP_QUEUE_PATCH_ENFORCE}
					</label>
					<p
						id={`enforce-warning-${item.key}`}
						className={`flex items-start gap-1 text-xs ${enforce ? "text-amber-700 dark:text-amber-400" : "text-stone-500 dark:text-stone-400"}`}
					>
						<AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
						{m.RASP_QUEUE_PATCH_ENFORCE_WARNING}
					</p>
				</>
			) : null}
			{action === "false_positive" ? (
				item.allowList ? (
					<div>
						<label htmlFor={`allow-${item.key}`} className={HINT}>
							{m.RASP_QUEUE_FP_HELP_ALLOW[item.allowList]}
						</label>
						<Input id={`allow-${item.key}`} value={value} placeholder={m.RASP_QUEUE_FP_PLACEHOLDER[item.allowList]} onChange={(e) => setValue(e.target.value)} className="mt-1 h-8 font-mono text-xs" />
					</div>
				) : (
					<p className={HINT}>{m.RASP_QUEUE_FP_HELP_DISMISS}</p>
				)
			) : null}
			{action === "snooze" ? (
				<div className="flex items-center gap-2">
					<label htmlFor={`snooze-${item.key}`} className="text-xs font-medium text-stone-600 dark:text-stone-300">
						{m.RASP_QUEUE_SNOOZE_DAYS}
					</label>
					<select id={`snooze-${item.key}`} className={SELECT} value={days} onChange={(e) => setDays(Number(e.target.value))}>
						{SNOOZE_DAYS.map((d) => (
							<option key={d} value={d}>
								{m.RASP_QUEUE_SNOOZE_OPTION(d)}
							</option>
						))}
					</select>
				</div>
			) : null}
			<div>
				<label htmlFor={`note-${item.key}`} className="text-xs font-medium text-stone-600 dark:text-stone-300">
					{m.RASP_QUEUE_NOTE}
				</label>
				<Textarea id={`note-${item.key}`} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} className="text-xs" />
			</div>
			{error ? (
				<p role="alert" className="text-sm text-red-600 dark:text-red-400">
					{error}
				</p>
			) : null}
			<div className="flex justify-end gap-2">
				<Button size="sm" variant="outline" onClick={onCancel} disabled={saving}>
					{m.RASP_QUEUE_ACTION_CANCEL}
				</Button>
				<Button size="sm" onClick={() => void submit()} disabled={saving}>
					{m.RASP_QUEUE_ACTION_CONFIRM}
				</Button>
			</div>
		</div>
	);
}

function OpenItem({ item, canManage, onChanged }: { item: RaspQueueItem; canManage: boolean; onChanged: () => void }) {
	const m = getMessage();
	const [action, setAction] = useState<QueueAction | null>(null);
	// SHIELD: RASP decisions in plain words — a title, what happened and what to do.
	const explained = explainRaspGroup(item);
	const attackLabel = m.RASP_ATTACK_LABELS[item.attack] || item.attack;
	const route = item.route
		? `${item.methods.length ? `${item.methods.join(", ")} ` : ""}${item.route}`
		: item.example.sink === "startup"
			? m.RASP_QUEUE_AT_STARTUP
			: m.RASP_QUEUE_NO_ROUTE;
	const posture = item.attack === "baseline";
	// Only the decisions that can apply to this group are offered.
	const buttons = (
		[
			{ action: "block", label: m.RASP_QUEUE_ACTION_BLOCK, shown: item.canBlock },
			{ action: "patch", label: m.RASP_QUEUE_ACTION_PATCH, shown: item.canPatch },
			{ action: "false_positive", label: item.allowList ? m.RASP_QUEUE_ACTION_FALSE_POSITIVE : m.RASP_QUEUE_ACTION_DISMISS, shown: true },
			{ action: "snooze", label: m.RASP_QUEUE_ACTION_SNOOZE, shown: true },
		] as { action: QueueAction; label: string; shown: boolean }[]
	).filter((b) => b.shown);
	return (
		<li className="px-4 py-3" aria-label={m.RASP_QUEUE_DECIDE_FOR(attackLabel, route)}>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0 flex-1 space-y-1">
					<p className="flex flex-wrap items-center gap-2 text-sm font-medium text-stone-900 dark:text-stone-100">
						{explained.title}
						{explained.title !== attackLabel && !explained.title.startsWith(attackLabel) ? (
							<span className="rounded-sm border border-stone-200 px-1.5 py-0.5 text-[11px] font-normal text-stone-500 dark:border-stone-700 dark:text-stone-400">{attackLabel}</span>
						) : null}
					</p>
					<p className="text-xs text-stone-600 dark:text-stone-300">
						<span className="font-medium">{item.app}</span> · <span className={item.route ? "font-mono" : ""}>{route}</span>
						{item.source === "edge" ? <span className="ml-1 text-stone-500 dark:text-stone-400">· {m.RASP_QUEUE_SOURCE_EDGE}</span> : null}
					</p>
					{explained.what ? (
						<p className="max-w-3xl text-sm text-stone-700 dark:text-stone-300">
							<span className="font-medium">{m.RASP_QUEUE_WHAT}: </span>
							{explained.what}
						</p>
					) : null}
					{explained.fix ? (
						<p className="max-w-3xl text-sm text-stone-700 dark:text-stone-300">
							<span className="font-medium">{m.RASP_QUEUE_FIX}: </span>
							{explained.fix}
						</p>
					) : null}
					<p className={HINT}>{m.RASP_QUEUE_REPORTS_LINE(item.events, formatDateTime(item.firstSeen), formatDateTime(item.lastSeen))}</p>
				</div>
				{canManage ? (
					<div className="flex flex-wrap gap-1.5">
						{buttons.map((b) => (
							<Button key={b.action} size="sm" variant={action === b.action ? "default" : "outline"} onClick={() => setAction(action === b.action ? null : b.action)}>
								{b.label}
							</Button>
						))}
						{posture ? null : item.source === "app" ? (
							<Button asChild size="sm" variant="ghost">
								<Link href={raspRuleDraftLink(item.app, { route: item.route, attack: item.attack })}>{m.RASP_QUEUE_CREATE_RULE}</Link>
							</Button>
						) : (
							<Button asChild size="sm" variant="ghost">
								<Link href={raspGroupHref(item)}>{m.RASP_QUEUE_SEE_REQUESTS}</Link>
							</Button>
						)}
					</div>
				) : null}
			</div>
			<details className="mt-2 text-xs">
				<summary className="cursor-pointer text-stone-500 hover:text-stone-700 dark:text-stone-400 dark:hover:text-stone-200">{m.RASP_QUEUE_DETAILS}</summary>
				<div className="mt-1 space-y-1">
					<p className={HINT}>
						{m.RASP_QUEUE_RULE_ID}: <span className="font-mono">{item.rule}</span>
					</p>
					<Example item={item} />
				</div>
			</details>
			{action ? (
				<DecisionForm
					item={item}
					action={action}
					onCancel={() => setAction(null)}
					onDone={() => {
						setAction(null);
						onChanged();
					}}
				/>
			) : null}
		</li>
	);
}

function DecidedItem({ decision, item, canManage, onChanged }: { decision: RaspQueueDecisionView; item: RaspQueueItem | undefined; canManage: boolean; onChanged: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const attackLabel = m.RASP_ATTACK_LABELS[decision.attack] || decision.attack;
	const change = decision.change;
	const detail =
		change.kind === "allow"
			? m.RASP_QUEUE_CHANGE_ALLOW(change.value)
			: change.kind === "patch"
				? m.RASP_QUEUE_CHANGE_PATCH(change.patchId)
				: change.kind === "custom_rule"
					? m.RASP_QUEUE_CHANGE_RULE(change.ruleId)
					: change.kind === "edge_deception"
						? m.RASP_QUEUE_CHANGE_EDGE_DECEPTION
					: // SHIELD: behavior profiles — what changed in the app's behavior profile.
						change.kind === "behavior"
						? [m.RASP_BEHAVIOR_HISTORY_OP_LABELS[change.op] || change.op, change.key?.shape].filter(Boolean).join(": ")
					: decision.snoozeUntil
						? m.RASP_QUEUE_SNOOZED_UNTIL(formatDateTime(decision.snoozeUntil))
						: "";
	const undo = async () => {
		setBusy(true);
		setError(null);
		const result = await postJson(`/api/app-security/rasp/queue/decisions/${encodeURIComponent(decision.id)}/undo`, {});
		setBusy(false);
		if (result.ok) onChanged();
		else setError(result.err || m.RASP_QUEUE_UNDO_FAILED);
	};
	return (
		<li className="px-4 py-3">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0 space-y-0.5">
					<p className="text-sm font-medium text-stone-900 dark:text-stone-100">
						{m.RASP_QUEUE_DECISION_LABELS[decision.action] || decision.action}: {explainRaspGroup({ attack: decision.attack, rule: decision.rule, example: { cve: "" } }).title}{" "}
						<span className="font-mono text-xs text-stone-500 dark:text-stone-400">{decision.rule}</span>
					</p>
					<p className="text-xs text-stone-600 dark:text-stone-300">
						<span className="font-medium">{decision.app}</span> · <span className="font-mono">{decision.route || m.RASP_QUEUE_NO_ROUTE}</span>
						{detail ? <> · <span className="font-mono">{detail}</span></> : null}
					</p>
					<p className={HINT}>{m.RASP_QUEUE_DECISION_BY(decision.decidedBy, formatDateTime(decision.decidedAt))}</p>
					{decision.note ? <p className="text-xs text-stone-700 dark:text-stone-300">{decision.note}</p> : null}
					{item?.stillReported ? (
						<p className="flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
							<AlertTriangle className="h-3.5 w-3.5" />
							{item.source === "edge" ? m.RASP_QUEUE_STILL_REPORTED_EDGE : m.RASP_QUEUE_STILL_REPORTED}
						</p>
					) : null}
					{error ? (
						<p role="alert" className="text-sm text-red-600 dark:text-red-400">
							{error}
						</p>
					) : null}
				</div>
				{canManage ? (
					<Button size="sm" variant="outline" disabled={busy} onClick={() => void undo()}>
						{m.RASP_QUEUE_ACTION_UNDO}
					</Button>
				) : null}
			</div>
		</li>
	);
}

export default function RaspDecisionQueue() {
	const m = getMessage();
	const search = useSearchParams();
	const [focus, setFocus] = useState(() => search?.get("group") ?? "");
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const [view, setView] = useState<View>("open");
	const [app, setApp] = useState("");

	const fetchData = useCallback(async (quiet = false) => {
		if (!quiet) setLoad({ state: "loading" });
		const params = filter.timeLimit?.start && filter.timeLimit?.end ? getFilterParamsForDashboard(filter) : null;
		const result = await postJson("/api/app-security/rasp/queue", params ? { timeLimit: params.timeLimit } : {});
		if (result.status === 401 || result.status === 403) return setLoad({ state: "forbidden", message: result.err || m.UNAUTHORIZED_USER });
		const data = result.data as RaspQueueResponse | undefined;
		if (!result.ok || !data || !Array.isArray(data.items)) return setLoad({ state: "error" });
		setLoad({ state: "ready", data });
		// The filter object is re-created often; its window is what matters.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter.timeLimit?.start, filter.timeLimit?.end, m]);

	useEffect(() => {
		if (pingStatus !== "success") return;
		void fetchData();
	}, [fetchData, pingStatus]);

	const data = load.state === "ready" ? load.data : null;
	// SHIELD: a link to a group that already has a decision opens the Decided view.
	const loaded = load.state === "ready" ? load.data : null;
	useEffect(() => {
		if (focus && loaded?.decisions.some((d) => raspGroupKey(d) === focus)) setView("decided");
	}, [focus, loaded]);

	const apps = useMemo(() => {
		if (!data) return [];
		return Array.from(new Set([...data.items.map((i) => i.app), ...data.decisions.map((d) => d.app)])).sort();
	}, [data]);

	if (pingStatus !== "success" || load.state === "loading") return <IntermediateState type="loading" />;
	if (load.state === "forbidden") {
		return <p className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">{load.message}</p>;
	}
	if (load.state === "error" || !data) {
		return (
			<div role="alert" className="flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
				{m.RASP_QUEUE_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={() => void fetchData()}>
					{m.RASP_QUEUE_RETRY}
				</Button>
			</div>
		);
	}

	const forApp = <T extends { app: string }>(rows: T[]) => (app ? rows.filter((r) => r.app === app) : rows);
	const focused = (k: string) => !focus || k === focus;
	const open = forApp(data.items.filter((i) => !i.decision && focused(i.key)));
	const decided = forApp(data.decisions.filter((d) => focused(raspGroupKey(d))));
	const focusFound = !focus || data.items.some((i) => i.key === focus) || data.decisions.some((d) => raspGroupKey(d) === focus);
	const itemsByKey = new Map(data.items.map((i) => [i.key, i]));
	const keyOf = (d: RaspQueueDecisionView) => JSON.stringify([d.app, d.attack, d.rule, d.route]);
	const reported = open.reduce((sum, i) => sum + i.events, 0);

	return (
		<div className="flex flex-col gap-4">
			{data.unavailable ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.RASP_QUEUE_UNAVAILABLE}</p> : null}
			{!data.canManage ? <p className={HINT}>{m.RASP_QUEUE_READ_ONLY}</p> : null}
			{focus ? (
				<p className="flex items-center gap-2 text-xs text-stone-700 dark:text-stone-300">
					{focusFound ? m.RASP_QUEUE_FOCUS : m.RASP_QUEUE_FOCUS_GONE}
					<Button size="sm" variant="outline" onClick={() => setFocus("")}>
						{m.RASP_QUEUE_FOCUS_CLEAR}
					</Button>
				</p>
			) : null}
			<div className="grid grid-cols-2 gap-3 md:grid-cols-3">
				<Tile label={m.RASP_QUEUE_TILE_OPEN} value={open.length} tone="text-amber-600 dark:text-amber-400" />
				<Tile label={m.RASP_QUEUE_TILE_REPORTED} value={reported} />
				<Tile label={m.RASP_QUEUE_TILE_DECIDED} value={decided.length} />
			</div>

			<div className="flex flex-wrap items-center justify-between gap-2">
				<div role="tablist" aria-label={m.RASP_QUEUE_TABS_LABEL} className="flex gap-1">
					{(["open", "suggested", "decided"] as View[]).map((v) => (
						<button
							key={v}
							type="button"
							role="tab"
							aria-selected={view === v}
							onClick={() => setView(v)}
							className={`rounded-md px-3 py-1.5 text-sm font-medium ${
								view === v ? "bg-stone-900 text-white dark:bg-white dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
							}`}
						>
							{v === "open" ? m.RASP_QUEUE_TAB_OPEN : v === "suggested" ? m.RASP_QUEUE_TAB_SUGGESTED : m.RASP_QUEUE_TAB_DECIDED}
						</button>
					))}
				</div>
				{apps.length > 1 ? (
					<label className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
						{m.RASP_QUEUE_APP_FILTER}
						<select className={SELECT} value={app} onChange={(e) => setApp(e.target.value)}>
							<option value="">{m.RASP_QUEUE_APP_ALL}</option>
							{apps.map((a) => (
								<option key={a} value={a}>
									{a}
								</option>
							))}
						</select>
					</label>
				) : null}
			</div>

			{view === "suggested" ? (
				<RaspLearningSuggestions onDecided={() => void fetchData(true)} />
			) : view === "open" ? (
				open.length ? (
					<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
						{open.map((item) => (
							<OpenItem key={item.key} item={item} canManage={data.canManage} onChanged={() => void fetchData()} />
						))}
					</ul>
				) : (
					<div className="rounded-lg border border-dashed border-stone-300 p-6 text-center dark:border-stone-700">
						<ShieldCheck className="mx-auto h-7 w-7 text-emerald-600 dark:text-emerald-400" />
						<p className="mt-2 text-sm font-medium text-stone-900 dark:text-stone-100">{m.RASP_QUEUE_EMPTY_TITLE}</p>
						<p className="mx-auto mt-1 max-w-xl text-sm text-stone-500 dark:text-stone-400">{m.RASP_QUEUE_EMPTY_BODY}</p>
					</div>
				)
			) : decided.length ? (
				<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
					{decided.map((d) => (
						<DecidedItem key={d.id} decision={d} item={itemsByKey.get(keyOf(d))} canManage={data.canManage} onChanged={() => void fetchData()} />
					))}
				</ul>
			) : (
				<p className="rounded-lg border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">{m.RASP_QUEUE_DECIDED_EMPTY}</p>
			)}
		</div>
	);
}
