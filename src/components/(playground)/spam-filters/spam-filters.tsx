"use client";

// SHIELD: spam filters — Settings → Spam filters. The rules that drop noisy
// telemetry before it is stored, what each caught in the last 24 hours (kept
// against dropped), suggestions from the last hour's noisiest sources, and an
// editor with a live preview. The server checks permissions and scope; this
// page only shows what it was answered.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Filter, Loader2, Plus, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";
import {
	FIELDS_BY_SIGNAL,
	KEYED_FIELDS,
	SEVERITY_OPS,
	SPAM_FILTER_SEVERITIES,
	SPAM_FILTER_SIGNALS,
	TEXT_OPS,
	type SpamFilterCondition,
	type SpamFilterField,
	type SpamFilterRuleInput,
	type SpamFilterSignal,
} from "@/lib/platform/spam-filters/model";
import type { SpamFilterList, SpamFilterRuleView, SpamFilterHourPoint } from "@/lib/platform/spam-filters/store";
import type { SpamFilterPreview, SpamFilterSuggestion } from "@/lib/platform/spam-filters/preview";

const URL = "/api/spam-filters";
const SELECT = "h-9 rounded-md border border-stone-200 bg-white px-2 text-sm dark:border-stone-800 dark:bg-stone-950";

type ListFilter = "all" | "enforce" | "monitor" | "off";

async function call<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await fetch(url, { ...init, headers: init?.body ? { "Content-Type": "application/json" } : undefined });
	const json = await res.json().catch(() => ({}));
	if (!res.ok || json?.err) throw new Error(typeof json?.err === "string" ? json.err : getMessage().SPAM_FILTER_FAILED);
	return json.data as T;
}

const fmt = (n: number) => Math.round(n).toLocaleString();
export function formatBytes(n: number): string {
	const units = ["B", "KB", "MB", "GB", "TB"];
	let v = n;
	let i = 0;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i += 1;
	}
	return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

const removed = (r: SpamFilterRuleView) => (r.mode === "monitor" ? r.totals.wouldDrop : r.totals.dropped);
const dropShare = (r: SpamFilterRuleView) => (r.totals.matched ? removed(r) / r.totals.matched : 0);

function emptyRule(signal: SpamFilterSignal = "spans"): SpamFilterRuleInput {
	return {
		name: "",
		signal,
		conditions: [{ field: "service.name", op: "equals", value: "" }],
		action: "drop",
		keepErrors: true,
		mode: "monitor",
		enabled: true,
	};
}

/** Kept against dropped (or would-drop) per hour, as stacked bars. */
function Sparkline({ series, monitor }: { series: SpamFilterHourPoint[]; monitor: boolean }) {
	const m = getMessage();
	const max = Math.max(1, ...series.map((p) => p.matched));
	const w = 4;
	const h = 28;
	return (
		<svg role="img" aria-label={m.SPAM_FILTER_CHART_LABEL} width={series.length * (w + 1)} height={h} className="shrink-0">
			{series.map((p, i) => {
				const gone = monitor ? p.wouldDrop : p.dropped;
				const dh = (gone / max) * h;
				const kh = (p.kept / max) * h;
				return (
					<g key={p.hour}>
						<title>{m.SPAM_FILTER_CHART_POINT(new Date(p.hour).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), p.kept, gone, monitor)}</title>
						<rect x={i * (w + 1)} y={h - kh - dh} width={w} height={kh} className="fill-stone-300 dark:fill-stone-600" />
						<rect x={i * (w + 1)} y={h - dh} width={w} height={dh} className={monitor ? "fill-amber-400 dark:fill-amber-500" : "fill-emerald-500 dark:fill-emerald-400"} />
					</g>
				);
			})}
		</svg>
	);
}

function ModeBadge({ rule }: { rule: Pick<SpamFilterRuleInput, "mode" | "enabled"> }) {
	const m = getMessage();
	if (!rule.enabled) return <Badge variant="outline">{m.SPAM_FILTER_STATE_OFF}</Badge>;
	if (rule.mode === "monitor") return <Badge className="border-transparent bg-amber-100 text-amber-900 hover:bg-amber-100 dark:bg-amber-950 dark:text-amber-200">{m.SPAM_FILTER_STATE_MONITOR}</Badge>;
	return <Badge className="border-transparent bg-emerald-100 text-emerald-900 hover:bg-emerald-100 dark:bg-emerald-950 dark:text-emerald-200">{m.SPAM_FILTER_STATE_ENFORCE}</Badge>;
}

function Tile({ label, value, active, onClick }: { label: string; value: string; active: boolean; onClick: () => void }) {
	return (
		<button
			type="button"
			onClick={onClick}
			aria-pressed={active}
			className={`flex min-w-36 flex-1 flex-col items-start rounded-lg border p-3 text-left transition-colors ${active ? "border-stone-900 dark:border-stone-200" : "border-stone-200 hover:border-stone-400 dark:border-stone-800 dark:hover:border-stone-600"}`}
		>
			<span className="text-xs text-stone-500 dark:text-stone-400">{label}</span>
			<span className="text-lg font-semibold text-stone-900 dark:text-stone-100">{value}</span>
		</button>
	);
}

function ConditionsEditor({ rule, set }: { rule: SpamFilterRuleInput; set: (next: Partial<SpamFilterRuleInput>) => void }) {
	const m = getMessage();
	const list = rule.conditions;
	const update = (index: number, next: Partial<SpamFilterCondition>) => set({ conditions: list.map((c, i) => (i === index ? { ...c, ...next } : c)) });
	return (
		<div className="flex flex-col gap-2">
			<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.SPAM_FILTER_WHEN}</span>
			{list.map((c, i) => {
				const ops = c.field === "severity" ? SEVERITY_OPS : TEXT_OPS;
				return (
					<div key={i} className="flex flex-wrap items-center gap-2">
						<select
							aria-label={m.SPAM_FILTER_FIELD}
							className={SELECT}
							value={c.field}
							onChange={(e) => {
								const field = e.target.value as SpamFilterField;
								update(i, field === "severity" ? { field, op: "at_most", value: "DEBUG", key: undefined, values: undefined } : { field, op: c.op === "at_most" ? "equals" : c.op, value: c.field === "severity" ? "" : c.value });
							}}
						>
							{FIELDS_BY_SIGNAL[rule.signal].map((f) => (
								<option key={f} value={f}>
									{m.SPAM_FILTER_FIELDS[f]}
								</option>
							))}
						</select>
						{KEYED_FIELDS.includes(c.field) ? <Input aria-label={m.SPAM_FILTER_KEY} placeholder={m.SPAM_FILTER_KEY} className="w-40" value={c.key || ""} onChange={(e) => update(i, { key: e.target.value })} /> : null}
						<select aria-label={m.SPAM_FILTER_OPERATOR} className={SELECT} value={c.op} onChange={(e) => update(i, { op: e.target.value as SpamFilterCondition["op"] })}>
							{ops.map((op) => (
								<option key={op} value={op}>
									{m.SPAM_FILTER_OPS[op]}
								</option>
							))}
						</select>
						{c.field === "severity" ? (
							<select aria-label={m.SPAM_FILTER_VALUE} className={SELECT} value={c.value || "DEBUG"} onChange={(e) => update(i, { value: e.target.value })}>
								{SPAM_FILTER_SEVERITIES.map((s) => (
									<option key={s} value={s}>
										{s}
									</option>
								))}
							</select>
						) : c.op === "in" ? (
							<Input
								aria-label={m.SPAM_FILTER_VALUES}
								placeholder={m.SPAM_FILTER_VALUES}
								className="w-56"
								value={(c.values || []).join(", ")}
								onChange={(e) => update(i, { values: e.target.value.split(",").map((v) => v.trim()).filter(Boolean) })}
							/>
						) : c.op !== "exists" ? (
							<Input aria-label={m.SPAM_FILTER_VALUE} placeholder={m.SPAM_FILTER_VALUE} className="w-56" value={c.value || ""} onChange={(e) => update(i, { value: e.target.value })} />
						) : null}
						{list.length > 1 ? (
							<Button type="button" size="icon" variant="ghost" aria-label={m.SPAM_FILTER_REMOVE_CONDITION} onClick={() => set({ conditions: list.filter((_, j) => j !== i) })}>
								<Trash2 className="h-4 w-4" />
							</Button>
						) : null}
					</div>
				);
			})}
			<div>
				<Button type="button" size="sm" variant="outline" onClick={() => set({ conditions: [...list, { field: FIELDS_BY_SIGNAL[rule.signal][0], op: "equals", value: "" }] })}>
					<Plus className="mr-1 h-4 w-4" />
					{m.SPAM_FILTER_ADD_CONDITION}
				</Button>
			</div>
		</div>
	);
}

function PreviewLine({ rule }: { rule: SpamFilterRuleInput }) {
	const m = getMessage();
	const [state, setState] = useState<{ loading: boolean; data?: SpamFilterPreview; err?: string }>({ loading: false });
	const body = JSON.stringify(rule);
	const seq = useRef(0);
	useEffect(() => {
		const mine = ++seq.current;
		setState((s) => ({ ...s, loading: true, err: undefined }));
		const timer = setTimeout(() => {
			call<SpamFilterPreview>(`${URL}/preview`, { method: "POST", body })
				.then((data) => mine === seq.current && setState({ loading: false, data }))
				.catch((e: Error) => mine === seq.current && setState({ loading: false, err: e.message }));
		}, 600);
		return () => clearTimeout(timer);
	}, [body]);
	return (
		<div className="rounded-md border border-stone-200 bg-stone-50 p-3 text-sm dark:border-stone-800 dark:bg-stone-900" aria-live="polite">
			{state.loading ? (
				<span className="flex items-center gap-2 text-stone-500 dark:text-stone-400">
					<Loader2 className="h-4 w-4 animate-spin" />
					{m.SPAM_FILTER_PREVIEW_LOADING}
				</span>
			) : state.err ? (
				<span className="text-stone-600 dark:text-stone-400">{state.err}</span>
			) : state.data ? (
				<div className="flex flex-col gap-1">
					<span className="font-medium text-stone-900 dark:text-stone-100">{m.SPAM_FILTER_PREVIEW_MATCHED(state.data.matched, rule.signal, state.data.windowMinutes)}</span>
					<span className="text-stone-600 dark:text-stone-400">{m.SPAM_FILTER_PREVIEW_WOULD_DROP(state.data.wouldDrop, state.data.matchedErrors, rule.keepErrors)}</span>
					<span className="text-xs text-stone-500 dark:text-stone-400">{m.SPAM_FILTER_PREVIEW_SAMPLE(state.data.scanned, state.data.capped)}</span>
				</div>
			) : null}
		</div>
	);
}

function RuleEditor({ open, initial, id, onClose, onSaved }: { open: boolean; initial: SpamFilterRuleInput; id?: string; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const [rule, setRule] = useState<SpamFilterRuleInput>(initial);
	const [saving, setSaving] = useState(false);
	useEffect(() => setRule(initial), [initial]);
	const set = (next: Partial<SpamFilterRuleInput>) => setRule((r) => ({ ...r, ...next }));
	const save = async () => {
		setSaving(true);
		try {
			await call(id ? `${URL}/${id}` : URL, { method: id ? "PUT" : "POST", body: JSON.stringify(rule) });
			toast.success(m.SPAM_FILTER_SAVED);
			onSaved();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setSaving(false);
		}
	};
	const remove = async () => {
		if (!id || !window.confirm(m.SPAM_FILTER_DELETE_CONFIRM)) return;
		setSaving(true);
		try {
			await call(`${URL}/${id}`, { method: "DELETE" });
			toast.success(m.SPAM_FILTER_DELETED);
			onSaved();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setSaving(false);
		}
	};
	return (
		<Sheet open={open} onOpenChange={(o) => !o && onClose()}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-xl">
				<SheetHeader>
					<SheetTitle>{id ? m.SPAM_FILTER_EDIT : m.SPAM_FILTER_NEW}</SheetTitle>
					<SheetDescription>{m.SPAM_FILTER_EDITOR_HELP}</SheetDescription>
				</SheetHeader>
				<div className="mt-4 flex flex-col gap-4">
					<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-400">
						<span>{m.SPAM_FILTER_NAME}</span>
						<Input value={rule.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />
					</label>
					<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-400">
						<span>{m.SPAM_FILTER_SIGNAL}</span>
						<select
							className={SELECT}
							value={rule.signal}
							onChange={(e) => {
								const signal = e.target.value as SpamFilterSignal;
								set({ signal, conditions: emptyRule(signal).conditions, ...(signal === "metrics" ? { action: "drop", keepPercent: undefined } : {}) });
							}}
						>
							{SPAM_FILTER_SIGNALS.map((s) => (
								<option key={s} value={s}>
									{m.SPAM_FILTER_SIGNALS[s]}
								</option>
							))}
						</select>
					</label>
					<ConditionsEditor rule={rule} set={set} />
					<div className="flex flex-wrap items-end gap-3">
						<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-400">
							<span>{m.SPAM_FILTER_ACTION}</span>
							<select className={SELECT} value={rule.action} onChange={(e) => set(e.target.value === "sample" ? { action: "sample", keepPercent: rule.keepPercent ?? 10 } : { action: "drop", keepPercent: undefined })}>
								<option value="drop">{m.SPAM_FILTER_ACTION_DROP}</option>
								{rule.signal !== "metrics" ? <option value="sample">{m.SPAM_FILTER_ACTION_SAMPLE}</option> : null}
							</select>
						</label>
						{rule.action === "sample" ? (
							<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-400">
								<span>{m.SPAM_FILTER_KEEP_PERCENT}</span>
								<Input type="number" min={1} max={99} className="w-24" value={rule.keepPercent ?? 10} onChange={(e) => set({ keepPercent: Number(e.target.value) })} />
							</label>
						) : null}
					</div>
					{rule.action === "sample" && rule.signal === "spans" ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.SPAM_FILTER_SAMPLE_HELP}</p> : null}
					{rule.signal !== "metrics" ? (
						<label className="flex items-center justify-between gap-3 text-sm">
							<span>
								{m.SPAM_FILTER_KEEP_ERRORS}
								<span className="block text-xs text-stone-500 dark:text-stone-400">{m.SPAM_FILTER_KEEP_ERRORS_HELP}</span>
							</span>
							<Switch checked={rule.keepErrors} onCheckedChange={(v) => set({ keepErrors: v })} />
						</label>
					) : null}
					<label className="flex items-center justify-between gap-3 text-sm">
						<span>
							{m.SPAM_FILTER_MONITOR_ONLY}
							<span className="block text-xs text-stone-500 dark:text-stone-400">{m.SPAM_FILTER_MONITOR_HELP}</span>
						</span>
						<Switch checked={rule.mode === "monitor"} onCheckedChange={(v) => set({ mode: v ? "monitor" : "enforce" })} />
					</label>
					<label className="flex items-center justify-between gap-3 text-sm">
						<span>{m.SPAM_FILTER_ENABLED}</span>
						<Switch checked={rule.enabled} onCheckedChange={(v) => set({ enabled: v })} />
					</label>
					{rule.mode === "enforce" && rule.signal === "spans" ? (
						<p className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
							<AlertTriangle className="h-4 w-4 shrink-0" />
							{m.SPAM_FILTER_APM_WARNING}
						</p>
					) : null}
					<PreviewLine rule={rule} />
					<div className="flex flex-wrap justify-between gap-2">
						{id ? (
							<FeatureAccess access="spam_filters.manage" hideWhenDenied>
								<Button type="button" variant="ghost" onClick={remove} disabled={saving}>
									<Trash2 className="mr-1 h-4 w-4" />
									{m.SPAM_FILTER_DELETE}
								</Button>
							</FeatureAccess>
						) : (
							<span />
						)}
						<FeatureAccess access="spam_filters.manage" hideWhenDenied>
							<Button type="button" onClick={save} disabled={saving}>
								{saving ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}
								{m.SPAM_FILTER_SAVE}
							</Button>
						</FeatureAccess>
					</div>
				</div>
			</SheetContent>
		</Sheet>
	);
}

function Suggestions({ onCreated }: { onCreated: () => void }) {
	const m = getMessage();
	const [state, setState] = useState<{ loading: boolean; items: SpamFilterSuggestion[]; err?: string }>({ loading: true, items: [] });
	const [busy, setBusy] = useState<number | null>(null);
	useEffect(() => {
		call<SpamFilterSuggestion[]>(`${URL}/suggestions`)
			.then((items) => setState({ loading: false, items }))
			.catch((e: Error) => setState({ loading: false, items: [], err: e.message }));
	}, []);
	const create = async (s: SpamFilterSuggestion, i: number) => {
		setBusy(i);
		try {
			await call(URL, { method: "POST", body: JSON.stringify(s.rule) });
			toast.success(m.SPAM_FILTER_SUGGEST_CREATED);
			onCreated();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(null);
		}
	};
	return (
		<Card>
			<CardHeader className="pb-2">
				<CardTitle className="flex items-center gap-2 text-base">
					<Sparkles className="h-4 w-4" />
					{m.SPAM_FILTER_SUGGEST_TITLE}
				</CardTitle>
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.SPAM_FILTER_SUGGEST_HELP}</p>
			</CardHeader>
			<CardContent>
				{state.loading ? (
					<span className="flex items-center gap-2 text-sm text-stone-500">
						<Loader2 className="h-4 w-4 animate-spin" />
						{m.SPAM_FILTER_SUGGEST_LOADING}
					</span>
				) : state.err ? (
					<p className="text-sm text-stone-600 dark:text-stone-400">{state.err}</p>
				) : !state.items.length ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.SPAM_FILTER_SUGGEST_EMPTY}</p>
				) : (
					<ul className="divide-y divide-stone-200 dark:divide-stone-800">
						{state.items.map((s, i) => (
							<li key={`${s.signal}-${s.service}-${s.label}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
								<div className="min-w-0">
									<div className="flex flex-wrap items-center gap-2 text-sm">
										<Badge variant="secondary">{m.SPAM_FILTER_SUGGEST_KINDS[s.kind]}</Badge>
										<span className="truncate font-medium text-stone-900 dark:text-stone-100">{s.label}</span>
									</div>
									<p className="text-xs text-stone-500 dark:text-stone-400">{m.SPAM_FILTER_SUGGEST_LINE(s.service, s.count, s.share, s.signal)}</p>
								</div>
								<FeatureAccess access="spam_filters.manage" hideWhenDenied>
									<Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => create(s, i)}>
										{busy === i ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Plus className="mr-1 h-4 w-4" />}
										{m.SPAM_FILTER_SUGGEST_CREATE}
									</Button>
								</FeatureAccess>
							</li>
						))}
					</ul>
				)}
			</CardContent>
		</Card>
	);
}

export default function SpamFilters() {
	const m = getMessage();
	const [state, setState] = useState<{ loading: boolean; data?: SpamFilterList; err?: string }>({ loading: true });
	const [filter, setFilter] = useState<ListFilter>("all");
	const [editing, setEditing] = useState<{ id?: string; rule: SpamFilterRuleInput } | null>(null);
	const [suggestKey, setSuggestKey] = useState(0);

	const load = useCallback(() => {
		setState((s) => ({ ...s, loading: true, err: undefined }));
		call<SpamFilterList>(URL)
			.then((data) => setState({ loading: false, data }))
			.catch((e: Error) => setState({ loading: false, err: e.message }));
	}, []);
	useEffect(load, [load]);

	const rules = useMemo(() => state.data?.rules ?? [], [state.data]);
	const shown = rules.filter((r) => (filter === "all" ? true : filter === "off" ? !r.enabled : r.enabled && r.mode === filter));
	const totals = useMemo(
		() =>
			rules.reduce(
				(t, r) => ({ dropped: t.dropped + r.totals.dropped, wouldDrop: t.wouldDrop + r.totals.wouldDrop, bytes: t.bytes + (r.mode === "enforce" ? r.totals.bytes : 0) }),
				{ dropped: 0, wouldDrop: 0, bytes: 0 }
			),
		[rules]
	);

	const saved = () => {
		setEditing(null);
		load();
	};

	return (
		<div className="flex flex-col gap-4">
			<p className="flex items-start gap-2 text-sm text-stone-600 dark:text-stone-400">
				<Filter className="mt-0.5 h-4 w-4 shrink-0" />
				{m.SPAM_FILTER_PURPOSE}
			</p>
			<div className="flex flex-wrap gap-2">
				<Tile label={m.SPAM_FILTER_TILE_RULES} value={fmt(rules.length)} active={filter === "all"} onClick={() => setFilter("all")} />
				<Tile label={m.SPAM_FILTER_TILE_DROPPED} value={fmt(totals.dropped)} active={filter === "enforce"} onClick={() => setFilter("enforce")} />
				<Tile label={m.SPAM_FILTER_TILE_WOULD_DROP} value={fmt(totals.wouldDrop)} active={filter === "monitor"} onClick={() => setFilter("monitor")} />
				<Tile label={m.SPAM_FILTER_TILE_SAVED} value={formatBytes(totals.bytes)} active={false} onClick={() => setFilter("enforce")} />
				<Tile label={m.SPAM_FILTER_TILE_OFF} value={fmt(rules.filter((r) => !r.enabled).length)} active={filter === "off"} onClick={() => setFilter("off")} />
			</div>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.SPAM_FILTER_RED_NOTE}</p>

			<Card>
				<CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
					<CardTitle className="text-base">{m.SPAM_FILTER_RULES_TITLE}</CardTitle>
					<FeatureAccess access="spam_filters.manage" hideWhenDenied>
						<Button type="button" size="sm" onClick={() => setEditing({ rule: emptyRule() })} disabled={!!state.data && rules.length >= state.data.limit}>
							<Plus className="mr-1 h-4 w-4" />
							{m.SPAM_FILTER_NEW}
						</Button>
					</FeatureAccess>
				</CardHeader>
				<CardContent>
					{state.loading && !state.data ? (
						<span className="flex items-center gap-2 text-sm text-stone-500">
							<Loader2 className="h-4 w-4 animate-spin" />
							{m.SPAM_FILTER_LOADING}
						</span>
					) : state.err ? (
						<div className="flex flex-wrap items-center gap-2 text-sm text-stone-600 dark:text-stone-400">
							{state.err}
							<Button type="button" size="sm" variant="outline" onClick={load}>
								{m.SPAM_FILTER_RETRY}
							</Button>
						</div>
					) : !rules.length ? (
						<p className="text-sm text-stone-500 dark:text-stone-400">{m.SPAM_FILTER_EMPTY}</p>
					) : !shown.length ? (
						<p className="text-sm text-stone-500 dark:text-stone-400">{m.SPAM_FILTER_EMPTY_FILTERED}</p>
					) : (
						<ul className="divide-y divide-stone-200 dark:divide-stone-800">
							{shown.map((r) => (
								<li key={r.id}>
									<button
										type="button"
										className="flex w-full flex-wrap items-center gap-3 py-3 text-left hover:bg-stone-50 dark:hover:bg-stone-900"
										onClick={() => setEditing({ id: r.id, rule: { name: r.name, signal: r.signal, conditions: r.conditions, action: r.action, keepPercent: r.keepPercent, keepErrors: r.keepErrors, mode: r.mode, enabled: r.enabled } })}
									>
										<div className="min-w-0 flex-1">
											<div className="flex flex-wrap items-center gap-2">
												<span className="truncate text-sm font-medium text-stone-900 dark:text-stone-100">{r.name}</span>
												<Badge variant="secondary">{m.SPAM_FILTER_SIGNALS[r.signal]}</Badge>
												<ModeBadge rule={r} />
												{r.invalid ? <Badge variant="destructive">{m.SPAM_FILTER_INVALID}</Badge> : null}
											</div>
											<p className="text-xs text-stone-500 dark:text-stone-400">
												{r.action === "sample" ? m.SPAM_FILTER_SUMMARY_SAMPLE(r.keepPercent ?? 0) : m.SPAM_FILTER_SUMMARY_DROP}
												{r.keepErrors && r.signal !== "metrics" ? ` · ${m.SPAM_FILTER_SUMMARY_KEEPS_ERRORS}` : ""}
											</p>
										</div>
										<Sparkline series={r.series} monitor={r.mode === "monitor"} />
										<div className="w-28 text-right text-xs text-stone-600 dark:text-stone-400">
											<div className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.SPAM_FILTER_DROP_SHARE(dropShare(r), r.mode === "monitor")}</div>
											<div>{m.SPAM_FILTER_SAVING(formatBytes(r.totals.bytes), r.mode === "monitor")}</div>
										</div>
									</button>
								</li>
							))}
						</ul>
					)}
				</CardContent>
			</Card>

			<Suggestions key={suggestKey} onCreated={() => {
				load();
				setSuggestKey((k) => k + 1);
			}} />

			{editing ? <RuleEditor open initial={editing.rule} id={editing.id} onClose={() => setEditing(null)} onSaved={saved} /> : null}
		</div>
	);
}
