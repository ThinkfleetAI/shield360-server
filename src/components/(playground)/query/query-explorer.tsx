"use client";

// SHIELD: query engine — the Query page every workspace has: named queries
// (PromQL with highlighting and completion, or the builder's form), formulas
// over them, and the result as a time series chart and a table.
//
// One component for all four workspaces. The editor (query-editor.tsx) is
// shared with the dashboard panel editor. No page links here except the one
// each workspace's page passes in (its own dashboards page): the page belongs
// to the workspace that renders it.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SquareFunction, Play, LayoutDashboard } from "lucide-react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/base/buttons/button";
import { Select } from "@/components/base/select/select";
import { Table } from "@/components/application/table/table";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import getMessage from "@/constants/messages";
import { decodePanelQueryParam, formulaToRow, queryToRow, rowToFormula, rowToQuery, type FormulaRow, type QueryRow } from "@/lib/query-dashboards/definition";
import { RANGES, STEP_FOR, type RangeId } from "@/lib/query-dashboards/time";
import type { WorkspaceId } from "@/lib/workspaces/catalog";
import { QueryEditor, compileRow, defaultBuilder, useQueryCatalog } from "./query-editor";
// SHIELD: query dashboards — "Add to dashboard".
import AddToDashboard from "@/components/(playground)/query-dashboards/add-to-dashboard";

type ResultValue = number | null | "NaN" | "+Inf" | "-Inf";
type Result = { times: number[]; step: number; results: { name: string; kind: "query" | "formula"; expr: string; series: { labels: Record<string, string>; values: ResultValue[] }[] }[] };

/** Series colors from the app's palette, light and dark. */
const SERIES_CLASSES = [
	"text-brand-600 dark:text-brand-400",
	"text-sky-600 dark:text-sky-400",
	"text-emerald-600 dark:text-emerald-400",
	"text-violet-600 dark:text-violet-400",
	"text-amber-600 dark:text-amber-400",
	"text-rose-600 dark:text-rose-400",
	"text-teal-600 dark:text-teal-400",
	"text-stone-600 dark:text-stone-300",
];

const numberOf = (v: ResultValue): number | null => (v === null ? null : typeof v === "number" ? v : v === "NaN" ? NaN : v === "+Inf" ? Infinity : -Infinity);

function format(v: number | null): string {
	if (v === null) return "—";
	if (!Number.isFinite(v)) return String(v);
	const abs = Math.abs(v);
	if (abs !== 0 && (abs < 0.001 || abs >= 1e9)) return v.toExponential(2);
	return v.toLocaleString(undefined, { maximumFractionDigits: abs < 1 ? 4 : 2 });
}

const seriesLabel = (name: string, labels: Record<string, string>) => {
	const parts = Object.entries(labels)
		.filter(([k]) => k !== "__name__")
		.map(([k, v]) => `${k}="${v}"`);
	return parts.length ? `${name} {${parts.join(", ")}}` : name;
};

export default function QueryExplorer({ workspace, dashboardsPath }: { workspace: WorkspaceId; /** This workspace's dashboards page, for "Add to dashboard". */ dashboardsPath?: string }) {
	const m = getMessage();
	const { catalog, sources, error: catalogError } = useQueryCatalog(workspace);
	const [range, setRange] = useState<RangeId>("1h");
	const [rows, setRows] = useState<QueryRow[]>([]);
	const [formulas, setFormulas] = useState<FormulaRow[]>([]);
	const [result, setResult] = useState<Result | null>(null);
	const [error, setError] = useState<{ message: string; ref?: string } | null>(null);
	const [loading, setLoading] = useState(false);
	const [view, setView] = useState<"chart" | "table">("chart");
	const [adding, setAdding] = useState(false);
	const abort = useRef<AbortController | null>(null);

	useEffect(() => () => abort.current?.abort(), []);

	// SHIELD: drill-down (E17) — ?panel= (a dashboard panel's "Open in Query") opens that panel's queries and formulas.
	useEffect(() => {
		const linked = decodePanelQueryParam(new URLSearchParams(globalThis.location?.search || "").get("panel"));
		if (!linked) return;
		setRows(linked.queries.map((q) => queryToRow(q, range)));
		setFormulas(linked.formulas.map(formulaToRow));
		// Once, on arrival.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// The first query: the workspace's first source, in the builder.
	useEffect(() => {
		if (!sources.length || rows.length) return;
		setRows([{ name: "A", mode: "builder", expr: "", builder: defaultBuilder(sources[0], range), hidden: false }]);
	}, [sources, rows.length, range]);

	const run = useCallback(async () => {
		const compiled = rows.map((r) => ({ row: r, ...compileRow(r) }));
		const broken = compiled.find((c) => c.error);
		if (broken) return setError({ message: broken.error as string, ref: broken.row.name });
		abort.current?.abort();
		const controller = new AbortController();
		abort.current = controller;
		setLoading(true);
		setError(null);
		const end = Date.now();
		const span = RANGES.find((r) => r.id === range)?.ms ?? 3_600_000;
		try {
			const res = await fetch("/api/query", {
				method: "POST",
				headers: { "content-type": "application/json" },
				signal: controller.signal,
				body: JSON.stringify({
					start: (end - span) / 1000,
					end: end / 1000,
					step: STEP_FOR[range],
					queries: compiled.map((c) => ({ name: c.row.name, type: "promql", expr: c.expr, hidden: c.row.hidden })),
					formulas: formulas.map((f) => ({ name: f.name, expr: f.expr, fill: f.fill, hidden: f.hidden })),
				}),
			});
			const body = await res.json().catch(() => ({}));
			if (!res.ok) {
				setResult(null);
				setError({ message: body?.err || m.QUERY_FAILED, ref: body?.ref });
			} else setResult(body.data as Result);
		} catch (err) {
			if ((err as Error)?.name !== "AbortError") setError({ message: m.QUERY_FAILED });
		} finally {
			if (abort.current === controller) setLoading(false);
		}
	}, [rows, formulas, range, m.QUERY_FAILED]);

	const series = useMemo(() => {
		if (!result) return [];
		return result.results.flatMap((r) => r.series.map((s) => ({ key: seriesLabel(r.name, s.labels), values: s.values.map(numberOf) })));
	}, [result]);

	const chartData = useMemo(() => {
		if (!result) return [];
		return result.times.map((t, k) => {
			const point: Record<string, number | null> = { t };
			series.forEach((s, i) => {
				const v = s.values[k];
				point[`s${i}`] = v !== null && Number.isFinite(v) ? v : null;
			});
			return point;
		});
	}, [result, series]);

	const empty = !!result && series.length === 0;

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg-secondary">
			<FeaturePageHeader
				title={m.QE_TITLE}
				description={m.QE_DESCRIPTION}
				icon={<SquareFunction className="size-4" />}
				actions={
					<div className="flex items-center gap-2">
						<div className="w-28">
							<Select size="sm" aria-label={m.QE_RANGE} selectedKey={range} onSelectionChange={(k) => k && setRange(String(k) as RangeId)} items={RANGES.map((r) => ({ id: r.id, label: m.QE_RANGE_LABEL[r.id] }))}>
								{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
							</Select>
						</div>
						{dashboardsPath ? (
							<Button size="sm" color="secondary" iconLeading={LayoutDashboard} isDisabled={!rows.length || rows.some((r) => !!compileRow(r).error)} onPress={() => setAdding(true)}>
								{m.QD_ADD_TO_DASHBOARD}
							</Button>
						) : null}
						<Button size="sm" color="primary" iconLeading={Play} isLoading={loading} isDisabled={!rows.length} onPress={run}>
							{m.QE_RUN}
						</Button>
					</div>
				}
			/>
			<div className="flex flex-col gap-4 p-4">
				{catalogError ? (
					<p role="alert" className="rounded-lg bg-bg-primary p-4 text-sm text-error-primary ring-1 ring-border-secondary">
						{catalogError}
					</p>
				) : !catalog ? (
					<p role="status" className="text-sm text-tertiary">
						{m.QE_LOADING_SOURCES}
					</p>
				) : !sources.length ? (
					<p className="rounded-lg bg-bg-primary p-4 text-sm text-tertiary ring-1 ring-border-secondary">{m.QE_NO_SOURCES}</p>
				) : (
					<QueryEditor
						workspace={workspace}
						sources={sources}
						rows={rows}
						formulas={formulas}
						onRowsChange={setRows}
						onFormulasChange={setFormulas}
						range={range}
						errorRef={error?.ref}
					/>
				)}

				{error ? (
					<p role="alert" className="rounded-lg bg-bg-primary p-3 text-sm text-error-primary ring-1 ring-border-secondary">
						{error.ref ? `${error.ref}: ` : ""}
						{error.message}
					</p>
				) : null}

				<section aria-label={m.QE_RESULT} className="rounded-xl bg-bg-primary p-4 ring-1 ring-border-secondary">
					<div className="mb-3 flex items-center justify-between gap-2">
						<h2 className="text-sm font-semibold text-text-primary">{m.QE_RESULT}</h2>
						<div className="flex gap-1">
							<Button size="xs" color={view === "chart" ? "secondary" : "tertiary"} aria-pressed={view === "chart"} onPress={() => setView("chart")}>
								{m.QE_VIEW_CHART}
							</Button>
							<Button size="xs" color={view === "table" ? "secondary" : "tertiary"} aria-pressed={view === "table"} onPress={() => setView("table")}>
								{m.QE_VIEW_TABLE}
							</Button>
						</div>
					</div>
					{loading ? (
						<p role="status" className="flex h-40 items-center justify-center text-sm text-tertiary">
							{m.QE_RUNNING}
						</p>
					) : !result ? (
						<p className="flex h-40 items-center justify-center text-sm text-tertiary">{m.QE_NOT_RUN}</p>
					) : empty ? (
						<p className="flex h-40 items-center justify-center text-sm text-tertiary">{m.QE_EMPTY}</p>
					) : view === "chart" ? (
						<div className="h-72 w-full">
							<ResponsiveContainer width="100%" height="100%">
								{/* noDrill: the chart of the query just run; the table view shows every series and value. */}
								<LineChart data={chartData} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
									<CartesianGrid strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
									<XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} scale="time" tickFormatter={(t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} tick={{ fontSize: 11 }} className="text-tertiary" />
									<YAxis tick={{ fontSize: 11 }} width={56} tickFormatter={(v: number) => format(v)} />
									<Tooltip labelFormatter={(t: number) => new Date(t).toLocaleString()} formatter={(v: number, key: string) => [format(v), series[Number(key.slice(1))]?.key ?? key]} />
									{series.map((s, i) => (
										<Line key={s.key} dataKey={`s${i}`} name={s.key} dot={false} stroke="currentColor" className={SERIES_CLASSES[i % SERIES_CLASSES.length]} strokeWidth={1.5} isAnimationActive={false} connectNulls={false} />
									))}
								</LineChart>
							</ResponsiveContainer>
						</div>
					) : (
						<Table aria-label={m.QE_RESULT} size="sm">
							<Table.Header>
								<Table.Head id="series" label={m.QE_COL_SERIES} isRowHeader className="px-3" />
								<Table.Head id="last" label={m.QE_COL_LAST} className="px-3 text-right [&>div]:justify-end" />
								<Table.Head id="min" label={m.QE_COL_MIN} className="px-3 text-right [&>div]:justify-end" />
								<Table.Head id="max" label={m.QE_COL_MAX} className="px-3 text-right [&>div]:justify-end" />
								<Table.Head id="avg" label={m.QE_COL_AVG} className="px-3 text-right [&>div]:justify-end" />
							</Table.Header>
							<Table.Body>
								{series.map((s) => {
									const xs = s.values.filter((v): v is number => v !== null && Number.isFinite(v));
									const last = [...s.values].reverse().find((v) => v !== null) ?? null;
									return (
										<Table.Row key={s.key} id={s.key}>
											<Table.Cell className="px-3 py-2 font-mono text-xs break-all">{s.key}</Table.Cell>
											<Table.Cell className="px-3 py-2 text-right text-xs tabular-nums">{format(last)}</Table.Cell>
											<Table.Cell className="px-3 py-2 text-right text-xs tabular-nums">{format(xs.length ? Math.min(...xs) : null)}</Table.Cell>
											<Table.Cell className="px-3 py-2 text-right text-xs tabular-nums">{format(xs.length ? Math.max(...xs) : null)}</Table.Cell>
											<Table.Cell className="px-3 py-2 text-right text-xs tabular-nums">{format(xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)}</Table.Cell>
										</Table.Row>
									);
								})}
							</Table.Body>
						</Table>
					)}
				</section>
			</div>
			{adding && dashboardsPath ? (
				<AddToDashboard
					workspace={workspace}
					dashboardsPath={dashboardsPath}
					query={{ queries: rows.map(rowToQuery), formulas: formulas.map(rowToFormula) }}
					onClose={() => setAdding(false)}
				/>
			) : null}
		</div>
	);
}
