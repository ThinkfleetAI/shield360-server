"use client";

// SHIELD: trace funnels — Engineering's Traces → Funnels: ordered span
// filters, a window, and per step how many traces reached it, how many
// dropped off, the time from the step before (p50/p95) and example traces.
// Saved funnels belong to the environment. Links stay in Engineering: the
// examples open Engineering's own trace page.

import { useCallback, useEffect, useState } from "react";
import { Filter, Play, Plus, Save, Trash2, X } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Select } from "@/components/base/select/select";
import { Toggle } from "@/components/base/toggle/toggle";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import getMessage from "@/constants/messages";
import { FUNNEL_ATTR_OPS, FUNNEL_LIMITS, FUNNEL_RANGES, FUNNEL_STATUSES, type FunnelRange, type FunnelResult, type FunnelStep } from "@/lib/platform/traces/funnel";
import type { SavedFunnel } from "@/lib/platform/traces/funnel-store";

const blankStep = (n: number): FunnelStep => ({ name: getMessage().TRACE_FUNNEL_STEP_N(n), service: "", operation: "", attributes: [], status: "any" });

async function api<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await fetch(url, { ...init, headers: { "content-type": "application/json", ...(init?.headers || {}) } });
	const json = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(typeof json?.err === "string" ? json.err : getMessage().TRACE_FUNNEL_FAILED);
	return json.data as T;
}

const pct = (v: number | null) => (v === null ? "—" : `${(v * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`);
const ms = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v >= 1000 ? `${(v / 1000).toLocaleString("en-US", { maximumFractionDigits: 2 })} s` : `${Math.round(v)} ms`);

function StepEditor({ step, index, count, onChange, onRemove }: { step: FunnelStep; index: number; count: number; onChange: (s: FunnelStep) => void; onRemove: () => void }) {
	const m = getMessage();
	const set = (patch: Partial<FunnelStep>) => onChange({ ...step, ...patch });
	return (
		<li className="space-y-2 rounded-xl bg-bg-primary p-3 ring-1 ring-border-secondary">
			<div className="flex items-center gap-2">
				<Badge size="sm" color="brand">
					{index + 1}
				</Badge>
				<Input size="sm" aria-label={m.TRACE_FUNNEL_STEP_NAME} value={step.name} onChange={(v) => set({ name: v })} maxLength={FUNNEL_LIMITS.maxName} className="min-w-0 flex-1" />
				{count > FUNNEL_LIMITS.minSteps ? <Button size="xs" color="tertiary" iconLeading={Trash2} aria-label={m.TRACE_FUNNEL_REMOVE_STEP(index + 1)} onPress={onRemove} /> : null}
			</div>
			<div className="grid grid-cols-1 gap-2 md:grid-cols-3">
				<Input size="sm" label={m.TRACE_FUNNEL_SERVICE} placeholder={m.TRACE_FUNNEL_ANY} value={step.service} onChange={(v) => set({ service: v })} maxLength={FUNNEL_LIMITS.maxValue} />
				<Input size="sm" label={m.TRACE_FUNNEL_OPERATION} placeholder={m.TRACE_FUNNEL_ANY} value={step.operation} onChange={(v) => set({ operation: v })} maxLength={FUNNEL_LIMITS.maxValue} />
				<Select size="sm" label={m.TRACE_FUNNEL_STATUS} selectedKey={step.status} onSelectionChange={(k) => k && set({ status: String(k) as FunnelStep["status"] })} items={FUNNEL_STATUSES.map((s) => ({ id: s, label: m.TRACE_FUNNEL_STATUS_LABEL[s] }))}>
					{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
				</Select>
			</div>
			{step.attributes.map((a, k) => (
				<div key={k} className="grid grid-cols-[1fr_9rem_1fr_auto] items-end gap-2">
					<Input size="sm" aria-label={m.TRACE_FUNNEL_ATTR_KEY} placeholder="http.route" value={a.key} onChange={(v) => set({ attributes: step.attributes.map((x, j) => (j === k ? { ...x, key: v } : x)) })} maxLength={120} />
					<Select
						size="sm"
						aria-label={m.TRACE_FUNNEL_ATTR_OP}
						selectedKey={a.op}
						onSelectionChange={(key) => key && set({ attributes: step.attributes.map((x, j) => (j === k ? { ...x, op: String(key) as typeof a.op } : x)) })}
						items={FUNNEL_ATTR_OPS.map((op) => ({ id: op, label: m.TRACE_FUNNEL_OP_LABEL[op] }))}
					>
						{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
					</Select>
					<Input size="sm" aria-label={m.TRACE_FUNNEL_ATTR_VALUE} isDisabled={a.op === "exists"} value={a.value} onChange={(v) => set({ attributes: step.attributes.map((x, j) => (j === k ? { ...x, value: v } : x)) })} maxLength={FUNNEL_LIMITS.maxValue} />
					<Button size="xs" color="tertiary" iconLeading={X} aria-label={m.TRACE_FUNNEL_REMOVE_ATTR} onPress={() => set({ attributes: step.attributes.filter((_, j) => j !== k) })} />
				</div>
			))}
			{step.attributes.length < FUNNEL_LIMITS.maxConditions ? (
				<Button size="xs" color="link-color" iconLeading={Plus} onPress={() => set({ attributes: [...step.attributes, { key: "", op: "equals", value: "" }] })}>
					{m.TRACE_FUNNEL_ADD_ATTR}
				</Button>
			) : null}
		</li>
	);
}

function Results({ result }: { result: FunnelResult }) {
	const m = getMessage();
	const top = Math.max(1, result.entered);
	return (
		<section aria-label={m.TRACE_FUNNEL_RESULTS} className="space-y-3 rounded-xl bg-bg-primary p-4 ring-1 ring-border-secondary">
			<div className="flex flex-wrap items-center gap-2 text-sm text-tertiary">
				<span>{m.TRACE_FUNNEL_SUMMARY(result.entered, result.completed)}</span>
				{result.sample > 1 ? (
					<Badge size="sm" color="warning">
						{m.TRACE_FUNNEL_SAMPLED(result.sample)}
					</Badge>
				) : null}
				{result.capped ? (
					<Badge size="sm" color="warning">
						{m.TRACE_FUNNEL_CAPPED(FUNNEL_LIMITS.maxTraces)}
					</Badge>
				) : null}
			</div>
			{result.entered === 0 ? <p className="text-sm text-tertiary">{m.TRACE_FUNNEL_NO_TRACES}</p> : null}
			<ol className="space-y-3">
				{result.steps.map((s, i) => (
					<li key={i} className="space-y-1">
						<div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
							<span className="font-medium text-text-primary">
								{i + 1}. {s.name}
							</span>
							<span className="text-tertiary tabular-nums">
								{m.TRACE_FUNNEL_REACHED(s.reached)} · {pct(s.conversion)}
								{i > 0 ? ` · ${m.TRACE_FUNNEL_FROM_PREVIOUS(pct(s.fromPrevious))}` : ""}
							</span>
						</div>
						<div className="h-3 w-full overflow-hidden rounded-full bg-bg-secondary" role="img" aria-label={m.TRACE_FUNNEL_BAR_LABEL(s.name, pct(s.conversion))}>
							<div className="h-full rounded-full bg-brand-600 dark:bg-brand-400" style={{ width: `${(s.reached / top) * 100}%` }} />
						</div>
						<div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-tertiary">
							{s.gapMs ? <span>{m.TRACE_FUNNEL_GAP(ms(s.gapMs.p50), ms(s.gapMs.p95))}</span> : null}
							{i + 1 < result.steps.length ? <span className={s.dropped ? "text-error-primary" : ""}>{m.TRACE_FUNNEL_DROPPED(s.dropped)}</span> : null}
							{s.examples.length ? (
								<span className="flex flex-wrap items-center gap-1">
									{i + 1 < result.steps.length ? m.TRACE_FUNNEL_DROP_EXAMPLES : m.TRACE_FUNNEL_DONE_EXAMPLES}
									{s.examples.map((id) => (
										<Link key={id} href={`/telemetry/traces/${encodeURIComponent(id)}?traceId=${encodeURIComponent(id)}`} className="font-mono text-brand-secondary underline-offset-2 hover:underline">
											{id.slice(0, 8)}
										</Link>
									))}
								</span>
							) : null}
						</div>
					</li>
				))}
			</ol>
		</section>
	);
}

export default function TraceFunnelsPage() {
	const m = getMessage();
	const [steps, setSteps] = useState<FunnelStep[]>(() => [blankStep(1), blankStep(2)]);
	const [range, setRange] = useState<FunnelRange>("24h");
	const [saved, setSaved] = useState<SavedFunnel[] | null>(null);
	const [savedError, setSavedError] = useState<string | null>(null);
	const [current, setCurrent] = useState<SavedFunnel | null>(null);
	const [name, setName] = useState("");
	const [shared, setShared] = useState(false);
	const [result, setResult] = useState<FunnelResult | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState<"run" | "save" | null>(null);

	const loadSaved = useCallback(async () => {
		try {
			setSaved(await api<SavedFunnel[]>("/api/telemetry/traces/funnels"));
			setSavedError(null);
		} catch (err) {
			setSavedError(err instanceof Error ? err.message : m.TRACE_FUNNEL_FAILED);
		}
	}, [m.TRACE_FUNNEL_FAILED]);
	useEffect(() => {
		void loadSaved();
	}, [loadSaved]);

	const run = async () => {
		setBusy("run");
		setError(null);
		try {
			setResult(await api<FunnelResult>("/api/telemetry/traces/funnels/run", { method: "POST", body: JSON.stringify({ definition: { steps }, window: { range } }) }));
		} catch (err) {
			setResult(null);
			setError(err instanceof Error ? err.message : m.TRACE_FUNNEL_FAILED);
		} finally {
			setBusy(null);
		}
	};

	const save = async () => {
		setBusy("save");
		setError(null);
		try {
			const body = JSON.stringify({ name: name.trim(), definition: { steps }, shared });
			const next = current?.mine
				? await api<SavedFunnel>(`/api/telemetry/traces/funnels/${encodeURIComponent(current.id)}`, { method: "PATCH", body })
				: await api<SavedFunnel>("/api/telemetry/traces/funnels", { method: "POST", body });
			setCurrent(next);
			await loadSaved();
		} catch (err) {
			setError(err instanceof Error ? err.message : m.TRACE_FUNNEL_FAILED);
		} finally {
			setBusy(null);
		}
	};

	const remove = async () => {
		if (!current?.mine || !window.confirm(m.TRACE_FUNNEL_CONFIRM_DELETE(current.name))) return;
		try {
			await api(`/api/telemetry/traces/funnels/${encodeURIComponent(current.id)}`, { method: "DELETE" });
			setCurrent(null);
			setName("");
			await loadSaved();
		} catch (err) {
			setError(err instanceof Error ? err.message : m.TRACE_FUNNEL_FAILED);
		}
	};

	const open = (id: string) => {
		const f = saved?.find((x) => x.id === id);
		if (!f) return;
		setCurrent(f);
		setName(f.name);
		setShared(f.shared);
		setSteps(f.definition.steps);
		setResult(null);
	};

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader title={m.TRACE_FUNNEL_TITLE} description={m.TRACE_FUNNEL_DESCRIPTION} icon={<Filter className="size-4" />} />
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<div className="flex flex-wrap items-end gap-3">
					<Select
						size="sm"
						label={m.TRACE_FUNNEL_SAVED}
						placeholder={saved === null && !savedError ? m.TRACE_FUNNEL_LOADING : saved?.length ? m.TRACE_FUNNEL_PICK : m.TRACE_FUNNEL_NONE_SAVED}
						isDisabled={!saved?.length}
						selectedKey={current?.id ?? null}
						onSelectionChange={(k) => k && open(String(k))}
						items={(saved || []).map((f) => ({ id: f.id, label: f.shared && !f.mine ? m.TRACE_FUNNEL_SHARED_NAME(f.name) : f.name }))}
						className="w-64"
					>
						{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
					</Select>
					<Select size="sm" label={m.TRACE_FUNNEL_WINDOW} selectedKey={range} onSelectionChange={(k) => k && setRange(String(k) as FunnelRange)} items={Object.keys(FUNNEL_RANGES).map((r) => ({ id: r, label: m.TRACE_FUNNEL_RANGE_LABEL[r] }))} className="w-40">
						{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
					</Select>
					<Button size="sm" color="primary" iconLeading={Play} isLoading={busy === "run"} onPress={run}>
						{m.TRACE_FUNNEL_RUN}
					</Button>
				</div>
				{savedError ? (
					<p role="alert" className="text-sm text-error-primary">
						{savedError}
					</p>
				) : null}
				<ol className="space-y-3" aria-label={m.TRACE_FUNNEL_STEPS}>
					{steps.map((s, i) => (
						<StepEditor key={i} step={s} index={i} count={steps.length} onChange={(next) => setSteps((all) => all.map((x, k) => (k === i ? next : x)))} onRemove={() => setSteps((all) => all.filter((_, k) => k !== i))} />
					))}
				</ol>
				<div className="flex flex-wrap items-end gap-3">
					<Button size="sm" color="secondary" iconLeading={Plus} isDisabled={steps.length >= FUNNEL_LIMITS.maxSteps} onPress={() => setSteps((all) => [...all, blankStep(all.length + 1)])}>
						{m.TRACE_FUNNEL_ADD_STEP}
					</Button>
					<Input size="sm" label={m.TRACE_FUNNEL_NAME} value={name} onChange={setName} maxLength={120} className="w-64" />
					<Toggle size="sm" label={m.TRACE_FUNNEL_SHARE} isSelected={shared} onChange={setShared} className="pb-2" />
					<Button size="sm" color="secondary" iconLeading={Save} isDisabled={!name.trim() || (current !== null && !current.mine && current.name === name.trim())} isLoading={busy === "save"} onPress={save}>
						{current?.mine ? m.TRACE_FUNNEL_UPDATE : m.TRACE_FUNNEL_SAVE}
					</Button>
					{current?.mine ? (
						<Button size="sm" color="tertiary-destructive" iconLeading={Trash2} onPress={remove}>
							{m.TRACE_FUNNEL_DELETE}
						</Button>
					) : null}
				</div>
				{error ? (
					<p role="alert" className="text-sm text-error-primary">
						{error}
					</p>
				) : null}
				{busy === "run" ? (
					<div role="status" className="h-40 animate-pulse rounded-xl bg-bg-secondary">
						<span className="sr-only">{m.TRACE_FUNNEL_LOADING}</span>
					</div>
				) : result ? (
					<Results result={result} />
				) : (
					<p className="text-sm text-tertiary">{m.TRACE_FUNNEL_EMPTY}</p>
				)}
				<p className="text-xs text-tertiary">{m.TRACE_FUNNEL_LIMITS_NOTE}</p>
			</div>
		</div>
	);
}
