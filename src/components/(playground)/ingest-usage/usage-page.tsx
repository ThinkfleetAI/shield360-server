"use client";

// SHIELD: ingest caps — Engineering's "Usage & ingest" page: the usage meter
// (telemetry counted at ingest this month, by signal, day and service, with the
// plan's included amounts and a labeled projection), the caps and label rules
// (opt-in), and the cardinality view with "drop this label". Links stay on
// this page; the server enforces every change (lib/ingest-controls/server.ts).

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Gauge, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Select } from "@/components/base/select/select";
import { Toggle } from "@/components/base/toggle/toggle";
import { Badge } from "@/components/base/badges/badges";
import { SlideoutMenu } from "@/components/application/slideout-menus/slideout-menu";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import getMessage from "@/constants/messages";
import { INGEST_SIGNALS, type Cap, type IngestSignal, type LabelRule } from "@/lib/ingest-controls/model";
import type { UsageMeterView } from "@/lib/ingest-controls/usage";
import type { CardinalityView, LabelCardinality } from "@/lib/ingest-controls/cardinality";

type Tab = "usage" | "caps" | "cardinality";
const TABS: Tab[] = ["usage", "caps", "cardinality"];

type Result<T> = { ok: true; data: T } | { ok: false; err: string };

async function call<T>(url: string, init?: RequestInit): Promise<Result<T>> {
	try {
		const res = await fetch(url, { ...init, headers: { "content-type": "application/json", ...(init?.headers || {}) } });
		const body = await res.json().catch(() => ({}));
		return res.ok ? { ok: true, data: body.data as T } : { ok: false, err: body?.err || getMessage().INGEST_FAILED };
	} catch {
		return { ok: false, err: getMessage().INGEST_FAILED };
	}
}

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const compact = (n: number) => Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);

function Notice({ text, error }: { text: string; error?: boolean }) {
	return (
		<p role={error ? "alert" : "status"} className={`rounded-lg bg-bg-primary p-3 text-sm ring-1 ring-border-secondary ${error ? "text-error-primary" : "text-tertiary"}`}>
			{text}
		</p>
	);
}

// ------------------------------------------------------------------ usage

function DailyBars({ daily }: { daily: UsageMeterView["signals"][number]["daily"] }) {
	const m = getMessage();
	const max = Math.max(1, ...daily.map((d) => d.received));
	return (
		<div className="flex h-24 items-end gap-0.5" role="img" aria-label={m.INGUI_DAILY_CHART}>
			{daily.map((d) => (
				<div key={d.day} className="flex flex-1 flex-col justify-end" title={m.INGUI_DAY_TIP(d.day, fmt(d.kept), fmt(d.capped + d.sampled))}>
					<div className="w-full rounded-t-sm bg-error-secondary" style={{ height: `${((d.capped + d.sampled) / max) * 100}%` }} />
					<div className="w-full bg-brand-solid" style={{ height: `${(d.kept / max) * 100}%` }} />
				</div>
			))}
		</div>
	);
}

function UsagePanel() {
	const m = getMessage();
	const [state, setState] = useState<{ status: "loading" } | { status: "error"; err: string } | { status: "ready"; data: UsageMeterView }>({ status: "loading" });
	useEffect(() => {
		let live = true;
		call<UsageMeterView>("/api/telemetry/ingest/usage").then((r) => live && setState(r.ok ? { status: "ready", data: r.data } : { status: "error", err: r.err }));
		return () => {
			live = false;
		};
	}, []);
	if (state.status === "loading") return <Notice text={m.INGUI_LOADING} />;
	if (state.status === "error") return <Notice text={state.err} error />;
	const v = state.data;
	return (
		<div className="flex flex-col gap-4">
			<p className="text-xs text-tertiary">{v.since ? m.INGUI_USAGE_SINCE(v.month, v.since) : m.INGUI_USAGE_NONE}</p>
			<div className="grid gap-4 lg:grid-cols-3">
				{v.signals.map((s) => (
					<section key={s.signal} className="flex flex-col gap-3 rounded-xl bg-bg-primary p-4 ring-1 ring-border-secondary">
						<div className="flex items-center justify-between gap-2">
							<h2 className="text-sm font-semibold text-text-primary">{m.INGEST_SIGNAL_LABELS[s.signal]}</h2>
							{s.usedPercent !== null ? (
								<Badge size="sm" color={s.usedPercent >= 100 ? "error" : s.usedPercent >= 80 ? "warning" : "gray"}>
									{m.INGUI_PERCENT_OF_PLAN(s.usedPercent)}
								</Badge>
							) : null}
						</div>
						<p className="text-2xl font-semibold text-text-primary tabular-nums">{compact(s.kept)}</p>
						<dl className="grid grid-cols-2 gap-1 text-xs">
							<dt className="text-tertiary">{m.INGUI_RECEIVED}</dt>
							<dd className="text-right text-text-secondary tabular-nums">{fmt(s.received)}</dd>
							<dt className="text-tertiary">{m.INGUI_CAPPED}</dt>
							<dd className="text-right text-text-secondary tabular-nums">{fmt(s.capped)}</dd>
							<dt className="text-tertiary">{m.INGUI_SAMPLED}</dt>
							<dd className="text-right text-text-secondary tabular-nums">{fmt(s.sampled)}</dd>
							<dt className="text-tertiary">{m.INGUI_LABELS_DROPPED}</dt>
							<dd className="text-right text-text-secondary tabular-nums">{fmt(s.labelsDropped)}</dd>
							<dt className="text-tertiary">{m.INGUI_PROJECTED}</dt>
							<dd className="text-right text-text-secondary tabular-nums">{s.projected === null ? "—" : fmt(s.projected)}</dd>
							<dt className="text-tertiary">{m.INGUI_INCLUDED}</dt>
							<dd className="text-right text-text-secondary tabular-nums">{s.included === null ? m.INGUI_NO_ALLOWANCE : s.includedUnit === "gb" ? m.INGUI_GB(s.included) : fmt(s.included)}</dd>
							{s.signal === "logs" ? (
								<>
									<dt className="text-tertiary">{m.INGUI_LOG_GB}</dt>
									<dd className="text-right text-text-secondary tabular-nums">{m.INGUI_GB(Math.round((s.bytes / 1e9) * 100) / 100)}</dd>
								</>
							) : null}
						</dl>
						<DailyBars daily={s.daily} />
						{s.projectedPercent !== null ? <p className="text-xs text-tertiary">{m.INGUI_PROJECTED_PERCENT(s.projectedPercent)}</p> : null}
					</section>
				))}
			</div>
			<p className="text-xs text-tertiary">{m.INGUI_USAGE_LABEL}</p>
			<section className="overflow-hidden rounded-xl bg-bg-primary ring-1 ring-border-secondary">
				<h2 className="px-4 py-3 text-sm font-semibold text-text-primary">{m.INGUI_TOP_SERVICES}</h2>
				{v.services.length ? (
					<table className="w-full text-sm">
						<thead>
							<tr className="border-t border-border-secondary text-left text-xs text-tertiary">
								<th className="px-4 py-2 font-medium">{m.INGUI_SERVICE}</th>
								<th className="px-4 py-2 font-medium">{m.INGUI_SIGNAL}</th>
								<th className="px-4 py-2 text-right font-medium">{m.INGUI_KEPT}</th>
								<th className="px-4 py-2 text-right font-medium">{m.INGUI_RECEIVED}</th>
							</tr>
						</thead>
						<tbody>
							{v.services.map((s) => (
								<tr key={`${s.signal}|${s.service}`} className="border-t border-border-secondary">
									<td className="px-4 py-2 text-text-primary">{s.service}</td>
									<td className="px-4 py-2 text-text-secondary">{m.INGEST_SIGNAL_LABELS[s.signal]}</td>
									<td className="px-4 py-2 text-right text-text-secondary tabular-nums">{fmt(s.kept)}</td>
									<td className="px-4 py-2 text-right text-tertiary tabular-nums">{fmt(s.received)}</td>
								</tr>
							))}
						</tbody>
					</table>
				) : (
					<p className="border-t border-border-secondary px-4 py-6 text-sm text-tertiary">{m.INGUI_USAGE_NONE}</p>
				)}
			</section>
		</div>
	);
}

// ------------------------------------------------------------------ caps

type CapForm = { id?: string; signal: IngestSignal; service: string; dailyLimit: string; keepPercent: string; overflowKeepPercent: string; keepErrors: boolean; enabled: boolean };
const blankCap = (): CapForm => ({ signal: "logs", service: "", dailyLimit: "", keepPercent: "100", overflowKeepPercent: "0", keepErrors: true, enabled: true });

function CapEditor({ initial, onClose, onSaved }: { initial: CapForm; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const [form, setForm] = useState(initial);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const set = (patch: Partial<CapForm>) => setForm((f) => ({ ...f, ...patch }));
	const save = async () => {
		setBusy(true);
		setError(null);
		const body = {
			signal: form.signal,
			service: form.service.trim(),
			dailyLimit: form.dailyLimit.trim() ? Number(form.dailyLimit) : null,
			keepPercent: Number(form.keepPercent || 100),
			overflowKeepPercent: Number(form.overflowKeepPercent || 0),
			keepErrors: form.keepErrors,
			enabled: form.enabled,
		};
		const res = await call<{ id: string }>(form.id ? `/api/telemetry/ingest/caps/${encodeURIComponent(form.id)}` : "/api/telemetry/ingest/caps", { method: form.id ? "PUT" : "POST", body: JSON.stringify(body) });
		setBusy(false);
		if (!res.ok) return setError(res.err);
		onSaved();
	};
	return (
		<SlideoutMenu isOpen isDismissable onOpenChange={(open) => (open ? undefined : onClose())} className="max-w-md" dialogClassName="gap-4" aria-label={form.id ? m.INGUI_EDIT_CAP : m.INGUI_ADD_CAP}>
			<SlideoutMenu.Header onClose={onClose} closeLabel={m.QD_CLOSE} className="pr-12">
				<h2 className="text-md font-semibold text-text-primary">{form.id ? m.INGUI_EDIT_CAP : m.INGUI_ADD_CAP}</h2>
			</SlideoutMenu.Header>
			<SlideoutMenu.Content className="gap-4">
				<Select size="sm" label={m.INGUI_SIGNAL} selectedKey={form.signal} onSelectionChange={(k) => k && set({ signal: String(k) as IngestSignal })} items={INGEST_SIGNALS.map((s) => ({ id: s, label: m.INGEST_SIGNAL_LABELS[s] }))}>
					{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
				</Select>
				<Input size="sm" label={m.INGUI_SERVICE} hint={m.INGUI_SERVICE_HINT} value={form.service} onChange={(v) => set({ service: v })} maxLength={256} />
				<Input size="sm" type="number" label={m.INGUI_DAILY_LIMIT} hint={m.INGUI_DAILY_LIMIT_HINT} value={form.dailyLimit} onChange={(v) => set({ dailyLimit: v })} />
				<Input size="sm" type="number" label={m.INGUI_KEEP_PERCENT} hint={m.INGUI_KEEP_PERCENT_HINT} value={form.keepPercent} onChange={(v) => set({ keepPercent: v })} />
				<Input size="sm" type="number" label={m.INGUI_OVERFLOW_PERCENT} hint={m.INGUI_OVERFLOW_PERCENT_HINT} value={form.overflowKeepPercent} onChange={(v) => set({ overflowKeepPercent: v })} />
				<Toggle size="sm" label={m.INGUI_KEEP_ERRORS} isSelected={form.keepErrors} onChange={(v) => set({ keepErrors: v })} />
				<Toggle size="sm" label={m.INGUI_ENABLED} isSelected={form.enabled} onChange={(v) => set({ enabled: v })} />
				{error ? (
					<p role="alert" className="text-sm text-error-primary">
						{error}
					</p>
				) : null}
			</SlideoutMenu.Content>
			<SlideoutMenu.Footer className="flex justify-end gap-2">
				<Button size="sm" color="secondary" onPress={onClose}>
					{m.QD_CANCEL}
				</Button>
				<Button size="sm" color="primary" isLoading={busy} onPress={save}>
					{m.INGUI_SAVE}
				</Button>
			</SlideoutMenu.Footer>
		</SlideoutMenu>
	);
}

function CapsPanel() {
	const m = getMessage();
	const [state, setState] = useState<{ status: "loading" } | { status: "error"; err: string } | { status: "ready"; caps: Cap[]; labels: LabelRule[] }>({ status: "loading" });
	const [editing, setEditing] = useState<CapForm | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const load = useCallback(async () => {
		const r = await call<{ caps: Cap[]; labels: LabelRule[] }>("/api/telemetry/ingest/caps");
		setState(r.ok ? { status: "ready", ...r.data } : { status: "error", err: r.err });
	}, []);
	useEffect(() => {
		load();
	}, [load]);
	const remove = async (url: string) => {
		const r = await call(url, { method: "DELETE" });
		setNotice(r.ok ? null : r.err);
		load();
	};
	if (state.status === "loading") return <Notice text={m.INGUI_LOADING} />;
	if (state.status === "error") return <Notice text={state.err} error />;
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="max-w-3xl text-sm text-tertiary">{m.INGUI_CAPS_HINT}</p>
				<Button size="sm" color="primary" iconLeading={Plus} onPress={() => setEditing(blankCap())}>
					{m.INGUI_ADD_CAP}
				</Button>
			</div>
			{notice ? <Notice text={notice} error /> : null}
			<section className="overflow-hidden rounded-xl bg-bg-primary ring-1 ring-border-secondary">
				<h2 className="px-4 py-3 text-sm font-semibold text-text-primary">{m.INGUI_CAPS}</h2>
				{state.caps.length ? (
					<table className="w-full text-sm">
						<thead>
							<tr className="border-t border-border-secondary text-left text-xs text-tertiary">
								<th className="px-4 py-2 font-medium">{m.INGUI_SIGNAL}</th>
								<th className="px-4 py-2 font-medium">{m.INGUI_SERVICE}</th>
								<th className="px-4 py-2 text-right font-medium">{m.INGUI_DAILY_LIMIT}</th>
								<th className="px-4 py-2 text-right font-medium">{m.INGUI_KEEP_PERCENT}</th>
								<th className="px-4 py-2 text-right font-medium">{m.INGUI_OVERFLOW_PERCENT}</th>
								<th className="px-4 py-2 font-medium" />
							</tr>
						</thead>
						<tbody>
							{state.caps.map((c) => (
								<tr key={c.id} className={`border-t border-border-secondary ${c.enabled ? "" : "opacity-60"}`}>
									<td className="px-4 py-2 text-text-primary">{m.INGEST_SIGNAL_LABELS[c.signal]}</td>
									<td className="px-4 py-2 text-text-secondary">{c.service || m.INGUI_EVERY_SERVICE}</td>
									<td className="px-4 py-2 text-right tabular-nums text-text-secondary">{c.dailyLimit === null ? m.INGUI_NO_LIMIT : fmt(c.dailyLimit)}</td>
									<td className="px-4 py-2 text-right tabular-nums text-text-secondary">{c.keepPercent}%</td>
									<td className="px-4 py-2 text-right tabular-nums text-text-secondary">{c.dailyLimit === null ? "—" : `${c.overflowKeepPercent}%`}</td>
									<td className="px-4 py-2 text-right">
										<div className="flex justify-end gap-1">
											<Button
												size="sm"
												color="link-gray"
												onPress={() => setEditing({ id: c.id, signal: c.signal, service: c.service, dailyLimit: c.dailyLimit === null ? "" : String(c.dailyLimit), keepPercent: String(c.keepPercent), overflowKeepPercent: String(c.overflowKeepPercent), keepErrors: c.keepErrors, enabled: c.enabled })}
											>
												{m.INGUI_EDIT}
											</Button>
											<Button size="sm" color="link-destructive" iconLeading={Trash2} aria-label={m.INGUI_REMOVE} onPress={() => remove(`/api/telemetry/ingest/caps/${encodeURIComponent(c.id)}`)} />
										</div>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				) : (
					<p className="border-t border-border-secondary px-4 py-6 text-sm text-tertiary">{m.INGUI_NO_CAPS}</p>
				)}
			</section>
			<section className="overflow-hidden rounded-xl bg-bg-primary ring-1 ring-border-secondary">
				<h2 className="px-4 py-3 text-sm font-semibold text-text-primary">{m.INGUI_LABEL_RULES}</h2>
				{state.labels.length ? (
					<ul>
						{state.labels.map((r) => (
							<li key={r.id} className="flex items-center justify-between gap-2 border-t border-border-secondary px-4 py-2 text-sm">
								<span className="text-text-primary">{m.INGUI_LABEL_RULE(r.label, m.INGEST_SIGNAL_LABELS[r.signal], r.metric)}</span>
								<Button size="sm" color="link-destructive" iconLeading={Trash2} aria-label={m.INGUI_REMOVE} onPress={() => remove(`/api/telemetry/ingest/labels/${encodeURIComponent(r.id)}`)} />
							</li>
						))}
					</ul>
				) : (
					<p className="border-t border-border-secondary px-4 py-6 text-sm text-tertiary">{m.INGUI_NO_LABEL_RULES}</p>
				)}
			</section>
			{editing ? (
				<CapEditor
					initial={editing}
					onClose={() => setEditing(null)}
					onSaved={() => {
						setEditing(null);
						load();
					}}
				/>
			) : null}
		</div>
	);
}

// ------------------------------------------------------------------ cardinality

function LabelsTable({ title, rows, onDrop }: { title: string; rows: LabelCardinality[]; onDrop?: (label: string) => void }) {
	const m = getMessage();
	return (
		<section className="overflow-hidden rounded-xl bg-bg-primary ring-1 ring-border-secondary">
			<h2 className="px-4 py-3 text-sm font-semibold text-text-primary">{title}</h2>
			{rows.length ? (
				<table className="w-full text-sm">
					<thead>
						<tr className="border-t border-border-secondary text-left text-xs text-tertiary">
							<th className="px-4 py-2 font-medium">{m.INGUI_LABEL}</th>
							<th className="px-4 py-2 text-right font-medium">{m.INGUI_VALUES}</th>
							<th className="px-4 py-2 font-medium">{m.INGUI_EXAMPLES}</th>
							{onDrop ? <th className="px-4 py-2" /> : null}
						</tr>
					</thead>
					<tbody>
						{rows.map((r) => (
							<tr key={r.label} className="border-t border-border-secondary">
								<td className="px-4 py-2 font-mono text-xs text-text-primary">{r.label}</td>
								<td className="px-4 py-2 text-right tabular-nums text-text-secondary">{fmt(r.values)}</td>
								<td className="max-w-xs truncate px-4 py-2 text-xs text-tertiary">{r.top.join(", ")}</td>
								{onDrop ? (
									<td className="px-4 py-2 text-right">
										<Button size="sm" color="link-gray" onPress={() => onDrop(r.label)}>
											{m.INGUI_DROP_LABEL}
										</Button>
									</td>
								) : null}
							</tr>
						))}
					</tbody>
				</table>
			) : (
				<p className="border-t border-border-secondary px-4 py-6 text-sm text-tertiary">{m.INGUI_NO_DATA}</p>
			)}
		</section>
	);
}

function CardinalityPanel() {
	const m = getMessage();
	const [hours, setHours] = useState("1");
	const [state, setState] = useState<{ status: "loading" } | { status: "error"; err: string } | { status: "ready"; data: CardinalityView }>({ status: "loading" });
	const [metric, setMetric] = useState<string | null>(null);
	const [detail, setDetail] = useState<LabelCardinality[] | null>(null);
	const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
	useEffect(() => {
		let live = true;
		setState({ status: "loading" });
		call<CardinalityView>(`/api/telemetry/ingest/cardinality?hours=${encodeURIComponent(hours)}`).then((r) => live && setState(r.ok ? { status: "ready", data: r.data } : { status: "error", err: r.err }));
		return () => {
			live = false;
		};
	}, [hours]);
	useEffect(() => {
		if (!metric) return setDetail(null);
		let live = true;
		setDetail(null);
		call<{ labels: LabelCardinality[] }>(`/api/telemetry/ingest/cardinality?hours=${encodeURIComponent(hours)}&metric=${encodeURIComponent(metric)}`).then((r) => live && setDetail(r.ok ? r.data.labels : []));
		return () => {
			live = false;
		};
	}, [metric, hours]);
	const drop = async (signal: "metrics" | "logs", label: string, onMetric: string) => {
		const r = await call("/api/telemetry/ingest/labels", { method: "POST", body: JSON.stringify({ signal, label, metric: onMetric }) });
		setNotice(r.ok ? { text: m.INGUI_DROPPED(label), error: false } : { text: r.err, error: true });
	};
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-end justify-between gap-3">
				<p className="max-w-3xl text-sm text-tertiary">{m.INGUI_CARDINALITY_HINT}</p>
				<Select size="sm" aria-label={m.INGUI_WINDOW} selectedKey={hours} onSelectionChange={(k) => k && setHours(String(k))} items={["1", "6"].map((h) => ({ id: h, label: m.INGUI_LAST_HOURS(Number(h)) }))} className="w-40">
					{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
				</Select>
			</div>
			{notice ? <Notice text={notice.text} error={notice.error} /> : null}
			{state.status === "loading" ? <Notice text={m.INGUI_LOADING} /> : null}
			{state.status === "error" ? <Notice text={state.err} error /> : null}
			{state.status === "ready" ? (
				<>
					{state.data.partial ? <Notice text={m.INGUI_PARTIAL} /> : null}
					{state.data.suggestions.length ? (
						<section className="overflow-hidden rounded-xl bg-bg-primary ring-1 ring-border-secondary">
							<h2 className="px-4 py-3 text-sm font-semibold text-text-primary">{m.INGUI_SUGGESTIONS}</h2>
							<ul>
								{state.data.suggestions.map((s) => (
									<li key={`${s.signal}|${s.metric}|${s.label}`} className="flex flex-wrap items-center justify-between gap-2 border-t border-border-secondary px-4 py-2 text-sm">
										<span className="text-text-secondary">{m.INGUI_SUGGESTION(s.label, s.metric, fmt(s.values))}</span>
										<Button size="sm" color="secondary" onPress={() => drop(s.signal, s.label, s.metric)}>
											{m.INGUI_DROP_LABEL}
										</Button>
									</li>
								))}
							</ul>
						</section>
					) : null}
					<section className="overflow-hidden rounded-xl bg-bg-primary ring-1 ring-border-secondary">
						<h2 className="px-4 py-3 text-sm font-semibold text-text-primary">{m.INGUI_TOP_METRICS}</h2>
						{state.data.metrics.length ? (
							<table className="w-full text-sm">
								<thead>
									<tr className="border-t border-border-secondary text-left text-xs text-tertiary">
										<th className="px-4 py-2 font-medium">{m.INGUI_METRIC}</th>
										<th className="px-4 py-2 text-right font-medium">{m.INGUI_SERIES}</th>
										<th className="px-4 py-2 text-right font-medium">{m.INGUI_POINTS}</th>
									</tr>
								</thead>
								<tbody>
									{state.data.metrics.map((x) => (
										<tr key={`${x.type}|${x.metric}`} className={`cursor-pointer border-t border-border-secondary hover:bg-bg-secondary ${metric === x.metric ? "bg-bg-secondary" : ""}`} onClick={() => setMetric(x.metric === metric ? null : x.metric)}>
											<td className="px-4 py-2 font-mono text-xs text-text-primary">{x.metric}</td>
											<td className="px-4 py-2 text-right tabular-nums text-text-secondary">{fmt(x.series)}</td>
											<td className="px-4 py-2 text-right tabular-nums text-tertiary">{fmt(x.points)}</td>
										</tr>
									))}
								</tbody>
							</table>
						) : (
							<p className="border-t border-border-secondary px-4 py-6 text-sm text-tertiary">{m.INGUI_NO_DATA}</p>
						)}
					</section>
					{metric ? detail ? <LabelsTable title={m.INGUI_METRIC_LABELS(metric)} rows={detail} onDrop={(label) => drop("metrics", label, metric)} /> : <Notice text={m.INGUI_LOADING} /> : null}
					<LabelsTable title={m.INGUI_TOP_LABELS} rows={state.data.labels} onDrop={(label) => drop("metrics", label, "")} />
					<LabelsTable title={m.INGUI_LOG_ATTRIBUTES} rows={state.data.logAttributes} onDrop={(label) => drop("logs", label, "")} />
				</>
			) : null}
		</div>
	);
}

function UsagePageInner() {
	const m = getMessage();
	const router = useRouter();
	const params = useSearchParams();
	const raw = params.get("tab");
	const tab: Tab = useMemo(() => (TABS.includes(raw as Tab) ? (raw as Tab) : "usage"), [raw]);
	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg-secondary">
			<FeaturePageHeader title={m.INGUI_TITLE} description={m.INGUI_DESCRIPTION} icon={<Gauge className="size-4" />} />
			<div className="flex flex-col gap-4 p-4">
				<div className="flex flex-wrap gap-2" aria-label={m.INGUI_TITLE}>
					{TABS.map((t) => (
						<Button key={t} size="sm" color={tab === t ? "primary" : "secondary"} onPress={() => router.replace(`/telemetry/usage?tab=${t}`)}>
							{m.INGUI_TABS[t]}
						</Button>
					))}
				</div>
				{tab === "usage" ? <UsagePanel /> : tab === "caps" ? <CapsPanel /> : <CardinalityPanel />}
			</div>
		</div>
	);
}

export default function UsagePage() {
	return (
		<Suspense fallback={null}>
			<UsagePageInner />
		</Suspense>
	);
}
