"use client";

/**
 * SHIELD: seasonal forecasting — Telemetry → Behavior → Forecast. Where one
 * app's requests, errors, latency, logs or AI spend are heading over the next
 * hours, from the behavior engine's hourly series: the last two weeks, the
 * forecast with its 80% band, when it crosses a threshold (capacity, cost),
 * and for error rate with a target, how fast the error budget burns.
 *
 * Presentation only: the route checks the permission and the environment.
 */

import { useEffect, useMemo, useState } from "react";
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import ChartFrame, { type ChartState } from "@/components/charts/chart-frame";
import { Field, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { FORECAST_SIGNALS, type ForecastResult, type ForecastSignal } from "@/lib/behavior/forecast";
import { getRequestHeaders } from "@/utils/api";

type Query = { app: string; signal: ForecastSignal; horizonHours: number; threshold: string; sloTarget: string };

const HORIZONS = [6, 24, 48, 168];

export default function ForecastPanel({ scopeKey, initialApp = "", initialSignal }: { scopeKey: string; initialApp?: string; initialSignal?: string }) {
	const m = getMessage();
	const [form, setForm] = useState<Query>({
		app: initialApp,
		signal: (FORECAST_SIGNALS as readonly string[]).includes(initialSignal ?? "") ? (initialSignal as ForecastSignal) : "request_rate",
		horizonHours: 48,
		threshold: "",
		sloTarget: "",
	});
	const [query, setQuery] = useState<Query | null>(initialApp ? form : null);
	const [state, setState] = useState<{ status: ChartState; data: ForecastResult | null; error: string | null }>({ status: "empty", data: null, error: null });
	const [nonce, setNonce] = useState(0);

	useEffect(() => {
		if (!query) return;
		let live = true;
		const params = new URLSearchParams({ app: query.app, signal: query.signal, horizonHours: String(query.horizonHours) });
		if (query.threshold.trim()) params.set("threshold", query.threshold.trim());
		if (query.signal === "error_rate" && query.sloTarget.trim()) params.set("sloTarget", query.sloTarget.trim());
		setState((s) => ({ ...s, status: "loading", error: null }));
		fetch(`/api/telemetry/behavior/forecast?${params}`, { cache: "no-store", headers: getRequestHeaders() })
			.then(async (res) => {
				const body = await res.json().catch(() => ({}));
				if (!live) return;
				if (res.status === 403) return setState({ status: "unavailable", data: null, error: null });
				if (!res.ok) return setState({ status: "error", data: null, error: typeof body?.err === "string" ? body.err : m.FORECAST_LOAD_FAILED });
				const data = body.data as ForecastResult;
				setState({ status: data.history.some((p) => p.value > 0) ? "ready" : "empty", data, error: null });
			})
			.catch(() => live && setState({ status: "error", data: null, error: m.FORECAST_LOAD_FAILED }));
		return () => {
			live = false;
		};
	}, [query, scopeKey, nonce, m.FORECAST_LOAD_FAILED]);

	const rows = useMemo(() => {
		const data = state.data;
		if (!data) return [];
		const hist = data.history.map((p) => ({ at: p.at, actual: p.value }));
		const fc = data.forecast.map((p) => ({ at: p.at, forecast: p.value, band: [p.low, p.high] as [number, number] }));
		return [...hist, ...fc];
	}, [state.data]);

	const label = (s: string) => m.FORECAST_SIGNAL_LABELS[s] || s;
	const data = state.data;
	const summary: string[] = [];
	if (data?.crossing) summary.push(data.crossing.etaHours === null ? m.FORECAST_NO_CROSSING(data.crossing.threshold) : m.FORECAST_CROSSING(data.crossing.threshold, data.crossing.etaHours));
	if (data?.slo)
		summary.push(
			m.FORECAST_SLO_SUMMARY(data.slo.target, Math.round(data.slo.budgetUsed * 1000) / 10, data.slo.burnRate),
			data.slo.hoursToExhaustion === null ? m.FORECAST_SLO_SAFE : m.FORECAST_SLO_EXHAUSTION(data.slo.hoursToExhaustion)
		);
	if (data?.cost) summary.push(m.FORECAST_COST(data.cost.next24h, data.cost.horizon, query?.horizonHours ?? 0));

	return (
		<div className="space-y-3">
			<form
				className="grid grid-cols-2 gap-2 md:grid-cols-6"
				onSubmit={(e) => {
					e.preventDefault();
					if (form.app.trim()) setQuery({ ...form, app: form.app.trim() });
				}}
			>
				<Field label={m.FORECAST_FIELD_APP}>
					<Input value={form.app} maxLength={256} placeholder={m.FORECAST_FIELD_APP_PLACEHOLDER} onChange={(e) => setForm({ ...form, app: e.target.value })} />
				</Field>
				<Field label={m.FORECAST_FIELD_SIGNAL}>
					<select className={SELECT_CLASSES} value={form.signal} onChange={(e) => setForm({ ...form, signal: e.target.value as ForecastSignal })}>
						{FORECAST_SIGNALS.map((s) => (
							<option key={s} value={s}>
								{label(s)}
							</option>
						))}
					</select>
				</Field>
				<Field label={m.FORECAST_FIELD_HORIZON}>
					<select className={SELECT_CLASSES} value={form.horizonHours} onChange={(e) => setForm({ ...form, horizonHours: Number(e.target.value) })}>
						{HORIZONS.map((h) => (
							<option key={h} value={h}>
								{m.FORECAST_HORIZON_LABEL(h)}
							</option>
						))}
					</select>
				</Field>
				<Field label={m.FORECAST_FIELD_THRESHOLD}>
					<Input type="number" min={0} step="any" value={form.threshold} onChange={(e) => setForm({ ...form, threshold: e.target.value })} />
				</Field>
				<Field label={m.FORECAST_FIELD_SLO}>
					<Input type="number" min={50} max={99.999} step="any" value={form.sloTarget} disabled={form.signal !== "error_rate"} placeholder={m.FORECAST_FIELD_SLO_PLACEHOLDER} onChange={(e) => setForm({ ...form, sloTarget: e.target.value })} />
				</Field>
				<div className="flex items-end">
					<Button type="submit" size="sm" disabled={!form.app.trim()}>
						{m.FORECAST_RUN}
					</Button>
				</div>
			</form>
			{query ? (
				<ChartFrame
					title={m.FORECAST_CHART_TITLE(label(query.signal), query.app)}
					measure={label(query.signal)}
					period={m.FORECAST_PERIOD(query.horizonHours)}
					scope={query.app}
					state={state.status}
					error={state.error}
					onRetry={() => setNonce((n) => n + 1)}
					empty={m.FORECAST_EMPTY}
					hint={data ? m.FORECAST_METHOD(data.method) : undefined}
					table={
						<table className="w-full text-xs">
							<thead>
								<tr>
									<th className="text-left">{m.FORECAST_COL_HOUR}</th>
									<th className="text-right">{m.FORECAST_COL_ACTUAL}</th>
									<th className="text-right">{m.FORECAST_COL_FORECAST}</th>
									<th className="text-right">{m.FORECAST_COL_BAND}</th>
								</tr>
							</thead>
							<tbody>
								{rows.slice(-72).map((r) => (
									<tr key={r.at}>
										<td>{new Date(r.at).toLocaleString()}</td>
										<td className="text-right tabular-nums">{"actual" in r ? r.actual : ""}</td>
										<td className="text-right tabular-nums">{"forecast" in r ? r.forecast : ""}</td>
										<td className="text-right tabular-nums">{"band" in r && r.band ? `${r.band[0]} – ${r.band[1]}` : ""}</td>
									</tr>
								))}
							</tbody>
						</table>
					}
				>
					<div className="h-64 w-full">
						<ResponsiveContainer width="100%" height="100%">
							{/* noDrill: a model's forecast and band, not records; the findings it raised are listed and open their evidence. */}
							<ComposedChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
								<CartesianGrid strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
								<XAxis dataKey="at" tickFormatter={(v: string) => new Date(v).toLocaleDateString(undefined, { month: "short", day: "numeric" })} minTickGap={40} fontSize={11} />
								<YAxis fontSize={11} width={56} />
								<Tooltip labelFormatter={(v: string) => new Date(v).toLocaleString()} />
								<Area dataKey="band" name={m.FORECAST_COL_BAND} stroke="none" fill="currentColor" className="text-sky-500/20" isAnimationActive={false} />
								<Line dataKey="actual" name={m.FORECAST_COL_ACTUAL} dot={false} stroke="currentColor" className="text-stone-700 dark:text-stone-300" strokeWidth={1.5} isAnimationActive={false} />
								<Line dataKey="forecast" name={m.FORECAST_COL_FORECAST} dot={false} stroke="currentColor" className="text-sky-600 dark:text-sky-400" strokeDasharray="4 3" strokeWidth={2} isAnimationActive={false} />
							</ComposedChart>
						</ResponsiveContainer>
					</div>
				</ChartFrame>
			) : (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.FORECAST_PICK_APP}</p>
			)}
			{summary.length && state.status === "ready" ? (
				<ul className="space-y-1 text-sm text-stone-700 dark:text-stone-300">
					{summary.map((s) => (
						<li key={s}>{s}</li>
					))}
				</ul>
			) : null}
		</div>
	);
}
