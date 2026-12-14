"use client";

/**
 * SHIELD: Compliance → Prompt injection.
 *
 * Every time a coding agent's hooks or the MCP gateway found text trying to
 * take over an agent: what kind of attack, where it was found (a prompt, a
 * tool result, a file, a tool description…), and whether it was blocked or
 * passed on with a warning. Snippets are masked on the device or the gateway
 * that found them; the content itself never reaches Shield360.
 */

import { useNarrowToBucket } from "@/components/charts/narrow-bucket";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ShieldAlert, ShieldCheck, X } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { downloadCsv, ExportButton, Panel, Tile } from "@/components/(playground)/compliance/parts";
import { clientLabel } from "@/components/(playground)/compliance/labels";
import EntityLink from "@/components/(playground)/collector/entity-link";
import AppPicker, { linkedApp } from "@/components/(playground)/security/app-picker";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { InjectionEventRow, InjectionEventsReport } from "@/lib/platform/compliance/injection-events";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type Report = InjectionEventsReport & { modes?: { agents: string; gateway: string } };

const ALL = "__all__";
const SERIES = { blocked: "#dc2626", warned: "#a8a29e" };

type Filters = { action: string; origin: string; source: string; category: string; rule: string; client: string; app: string; userName: string; agentName: string; fingerprint: string };
const NO_FILTERS: Filters = { action: "", origin: "", source: "", category: "", rule: "", client: "", app: "", userName: "", agentName: "", fingerprint: "" };

const sourceLabel = (s: string) => getMessage().INJECTION_SOURCE_LABELS[s] || s;
const categoryLabel = (c: string) => getMessage().INJECTION_CATEGORY_LABELS[c] || c;
// SHIELD: guard check API and AI proxy origins.
const originLabel = (o: string) =>
	o === "gateway"
		? getMessage().INJECTION_ORIGIN_GATEWAY
		: o === "api"
			? getMessage().INJECTION_ORIGIN_API
			: o === "proxy"
				? getMessage().INJECTION_ORIGIN_PROXY
				: getMessage().INJECTION_ORIGIN_CODING_AGENT;
const actionLabel = (a: string) => (a === "block" ? getMessage().INJECTION_ACTION_BLOCK : getMessage().INJECTION_ACTION_WARN);

function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
	return (
		<Select value={value || ALL} onValueChange={(v) => onChange(v === ALL ? "" : v)}>
			<SelectTrigger className="h-8 w-[170px] text-xs" aria-label={label}>
				<SelectValue placeholder={label} />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value={ALL}>{getMessage().INJECTION_FILTER_ALL(label)}</SelectItem>
				{options.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function ActionBadge({ row }: { row: InjectionEventRow }) {
	const m = getMessage();
	const blocked = row.action === "block";
	return (
		<span className="inline-flex flex-col gap-0.5">
			<span
				className={`inline-flex w-fit rounded px-1.5 py-0.5 text-xs font-medium ${
					blocked ? "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300" : "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300"
				}`}
			>
				{actionLabel(row.action)}
			</span>
			{!blocked && row.mode === "block" ? <span className="text-[11px] text-amber-700 dark:text-amber-400">{m.INJECTION_UNENFORCED_BADGE}</span> : null}
		</span>
	);
}

function EventsTable({ rows, onPick }: { rows: InjectionEventRow[]; onPick: (key: keyof Filters, value: string) => void }) {
	const m = getMessage();
	if (!rows.length) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.INJECTION_NO_MATCHES}</p>;
	const chip =
		"rounded-sm bg-stone-100 px-1.5 py-0.5 text-xs text-stone-700 hover:bg-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700";
	return (
		<div className="overflow-x-auto">
			<table className="w-full text-left text-sm">
				<thead className="text-xs text-stone-500 dark:text-stone-400">
					<tr className="border-b border-stone-200 dark:border-stone-800">
						<th className="py-2 pr-3 font-medium">{m.INJECTION_COL_WHEN}</th>
						<th className="py-2 pr-3 font-medium">{m.INJECTION_COL_OUTCOME}</th>
						<th className="py-2 pr-3 font-medium">{m.INJECTION_COL_FOUND}</th>
						<th className="py-2 pr-3 font-medium">{m.INJECTION_COL_WHERE}</th>
						<th className="py-2 pr-3 font-medium">{m.INJECTION_COL_WHO}</th>
						<th className="py-2 pr-3 text-right font-medium">{m.INJECTION_COL_SCORE}</th>
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">
					{rows.map((r) => (
						<tr key={r.eventId} className="border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60">
							<td className="whitespace-nowrap py-2 pr-3 tabular-nums">{formatDateTime(r.occurredAt)}</td>
							<td className="py-2 pr-3">
								<ActionBadge row={r} />
							</td>
							<td className="py-2 pr-3">
								<div className="flex flex-wrap gap-1">
									{r.categories.map((c) => (
										<button key={c} type="button" onClick={() => onPick("category", c)} className={chip}>
											{categoryLabel(c)}
										</button>
									))}
								</div>
								<div className="mt-1 flex flex-wrap gap-1">
									{r.findings.slice(0, 3).map((f, i) => (
										<button
											key={`${f.rule}-${i}`}
											type="button"
											title={f.rule}
											onClick={() => (f.fingerprint ? onPick("fingerprint", f.fingerprint) : onPick("rule", f.rule))}
											className="max-w-xs truncate text-left font-mono text-xs text-stone-500 hover:underline dark:text-stone-400"
										>
											{f.snippet || f.rule}
										</button>
									))}
									{r.findings.length > 3 ? <span className="text-xs text-stone-500">+{r.findings.length - 3}</span> : null}
								</div>
								{r.subject ? <div className="mt-1 max-w-md truncate font-mono text-xs text-stone-500 dark:text-stone-400">{r.subject}</div> : null}
							</td>
							<td className="py-2 pr-3">
								<button type="button" onClick={() => onPick("client", r.client)} className="hover:underline">
									{r.origin === "gateway" ? originLabel(r.origin) : clientLabel(r.client)}
								</button>
								<div className="text-xs text-stone-500 dark:text-stone-400">
									<button type="button" onClick={() => onPick("source", r.source)} className="hover:underline">
										{sourceLabel(r.source)}
									</button>
									{r.tool ? ` · ${r.tool}` : ""}
									{r.llmChecked ? ` · ${m.INJECTION_MODEL_CHECKED}` : ""}
								</div>
							</td>
							<td className="py-2 pr-3">
								{r.agentName ? (
									<button type="button" onClick={() => onPick("agentName", r.agentName)} className="hover:underline">
										{r.agentName}
									</button>
								) : (
									<EntityLink kind="person" name={r.userName} isolate />
								)}
								{r.hostName ? (
									<div className="text-xs">
										<EntityLink kind="computer" name={r.hostName} isolate />
									</div>
								) : null}
							</td>
							<td className="py-2 pr-3 text-right tabular-nums">{r.score.toFixed(2)}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

/**
 * The "Agents and tools" rows, one per client. The report counts each client
 * once per origin (coding agent, gateway, API), so the same agent would
 * otherwise be listed twice under one name; picking a row filters by client.
 */
export function clientBreakdown(rows: { client: string; origin: string; events: number; blocked: number }[]) {
	const merged = new Map<string, { key: string; label: string; events: number; blocked: number }>();
	for (const row of rows) {
		const item = merged.get(row.client) ?? { key: row.client, label: row.client ? clientLabel(row.client) : originLabel("gateway"), events: 0, blocked: 0 };
		item.events += row.events;
		item.blocked += row.blocked;
		merged.set(row.client, item);
	}
	return Array.from(merged.values()).sort((x, y) => y.events - x.events);
}

function Breakdown({ items, label, onPick }: { items: { key: string; label: string; events: number; blocked: number }[]; label: string; onPick: (key: string) => void }) {
	return (
		<Panel title={label}>
			<ul className="space-y-1.5 text-sm">
				{items.map((item) => (
					<li key={item.key} className="flex items-center justify-between gap-2">
						<button type="button" onClick={() => onPick(item.key)} className="truncate text-left text-stone-800 hover:underline dark:text-stone-200">
							{item.label}
						</button>
						<span className="tabular-nums text-stone-500 dark:text-stone-400">
							{item.events.toLocaleString()}
							{item.blocked ? <span className="ml-1 text-red-600 dark:text-red-400">({item.blocked})</span> : null}
						</span>
					</li>
				))}
			</ul>
		</Panel>
	);
}

export default function PromptInjection() {
	// SHIELD: drill-down (drill3) — a trend bar narrows the shared time range to its bucket.
	const narrowToBucket = useNarrowToBucket();
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<Report>();
	const [filters, setFilters] = useState<Filters>(NO_FILTERS);
	const [exporting, setExporting] = useState(false);

	// SHIELD: security per app — an app's Security tab links here with ?app=<service.name>.
	useEffect(() => {
		const app = linkedApp();
		if (app) setFilters((current) => ({ ...current, app }));
	}, []);

	const body = useCallback(() => {
		const scoped = Object.fromEntries(Object.entries(filters).filter(([, v]) => v));
		return JSON.stringify({ ...getFilterParamsForDashboard(filter), ...scoped });
	}, [filter, filters]);

	useEffect(() => {
		if (!filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		fireRequest({ body: body(), requestType: "POST", url: "/api/compliance/injection-events", responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [body, filter, pingStatus]);

	const pick = (key: keyof Filters, value: string) => setFilters((current) => ({ ...current, [key]: current[key] === value ? "" : value }));

	const exportCsv = async () => {
		setExporting(true);
		try {
			await downloadCsv("/api/compliance/injection-events/export", body(), "shield360-prompt-injection.csv");
		} finally {
			setExporting(false);
		}
	};

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error) return <p className="text-sm text-red-600 dark:text-red-400">{m.INJECTION_LOAD_FAILED}</p>;

	const report = data as Report | undefined;
	const s = report?.summary;
	const allOff = report?.modes?.agents === "off" && report?.modes?.gateway === "off";
	const active = (Object.entries(filters) as [keyof Filters, string][]).filter(([key, v]) => v && key !== "action" && key !== "origin" && key !== "source" && key !== "app");
	const activeLabel = (key: keyof Filters, value: string) =>
		key === "category" ? categoryLabel(value) : key === "fingerprint" ? `${value.slice(0, 6)}…` : key === "client" ? clientLabel(value) : value;

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-2">
				<FilterSelect
					label={m.INJECTION_FILTER_ACTIONS}
					value={filters.action}
					options={[
						{ value: "block", label: m.INJECTION_ACTION_BLOCK },
						{ value: "warn", label: m.INJECTION_ACTION_WARN },
					]}
					onChange={(v) => setFilters((f) => ({ ...f, action: v }))}
				/>
				<FilterSelect
					label={m.INJECTION_FILTER_ORIGINS}
					value={filters.origin}
					options={[
						{ value: "coding_agent", label: m.INJECTION_ORIGIN_CODING_AGENT },
						{ value: "gateway", label: m.INJECTION_ORIGIN_GATEWAY },
						{ value: "api", label: m.INJECTION_ORIGIN_API },
						{ value: "proxy", label: m.INJECTION_ORIGIN_PROXY },
					]}
					onChange={(v) => setFilters((f) => ({ ...f, origin: v }))}
				/>
				<FilterSelect
					label={m.INJECTION_FILTER_SOURCES}
					value={filters.source}
					options={Object.keys(m.INJECTION_SOURCE_LABELS).map((value) => ({ value, label: sourceLabel(value) }))}
					onChange={(v) => setFilters((f) => ({ ...f, source: v }))}
				/>
				<AppPicker value={filters.app} onChange={(app) => setFilters((f) => ({ ...f, app }))} />
				{active.map(([key, value]) => (
					<button
						key={key}
						type="button"
						aria-label={m.INJECTION_CLEAR_FILTER}
						onClick={() => pick(key, value)}
						className="inline-flex items-center gap-1 rounded-full border border-stone-300 px-2.5 py-1 text-xs text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
					>
						{activeLabel(key, value)}
						<X className="h-3 w-3" />
					</button>
				))}
				<div className="ml-auto">
					<ExportButton onClick={exportCsv} busy={exporting} disabled={!s?.events} label={exporting ? m.INJECTION_EXPORTING : m.INJECTION_EXPORT} />
				</div>
			</div>

			<div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
				<Tile label={m.INJECTION_TILE_EVENTS} value={s?.events || 0} />
				<Tile label={m.INJECTION_TILE_BLOCKED} value={s?.blocked || 0} hint={m.INJECTION_TILE_BLOCKED_HINT} tone="text-red-600 dark:text-red-400" />
				<Tile label={m.INJECTION_TILE_WARNED} value={s?.warned || 0} hint={m.INJECTION_TILE_WARNED_HINT} />
				<Tile label={m.INJECTION_TILE_UNENFORCED} value={s?.unenforced || 0} hint={m.INJECTION_TILE_UNENFORCED_HINT} tone={s?.unenforced ? "text-amber-600 dark:text-amber-400" : undefined} />
				{/* SHIELD: security per app — an app's records carry its servers' user, not people: not counted. */}
				{filters.app ? null : <Tile label={m.INJECTION_TILE_AGENTS} value={(s?.people || 0) + (s?.agents || 0)} />}
			</div>

			{!s?.events ? (
				<div className="rounded-lg border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
					{allOff ? (
						<ShieldAlert className="mx-auto h-8 w-8 text-amber-600 dark:text-amber-400" />
					) : (
						<ShieldCheck className="mx-auto h-8 w-8 text-emerald-600 dark:text-emerald-400" />
					)}
					<p className="mt-2 text-sm font-medium text-stone-900 dark:text-stone-100">{allOff ? m.INJECTION_EMPTY_OFF : m.INJECTION_EMPTY_TITLE}</p>
					<p className="mx-auto mt-1 max-w-xl text-sm text-stone-500 dark:text-stone-400">
						{m.INJECTION_EMPTY_BODY}{" "}
						<Link href="/compliance/policies?tab=coding-agents" className="underline">
							{m.INJECTION_EMPTY_LINK}
						</Link>
					</p>
				</div>
			) : (
				<>
					<Panel title={m.INJECTION_PANEL_TREND}>
						<div className="h-56">
							<ResponsiveContainer width="100%" height="100%">
								<BarChart data={report?.trend || []} className="cursor-pointer" onClick={narrowToBucket((report?.trend || []).map((t) => t.bucket))}>
									<CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" vertical={false} />
									<XAxis dataKey="bucket" tick={{ fontSize: 11 }} />
									<YAxis allowDecimals={false} tick={{ fontSize: 11 }} width={32} />
									<Tooltip />
									<Legend wrapperStyle={{ fontSize: 12 }} />
									<Bar dataKey="blocked" name={m.INJECTION_ACTION_BLOCK} stackId="a" fill={SERIES.blocked} />
									<Bar dataKey="warned" name={m.INJECTION_ACTION_WARN} stackId="a" fill={SERIES.warned} />
								</BarChart>
							</ResponsiveContainer>
						</div>
					</Panel>

					<div className="grid gap-4 lg:grid-cols-3">
						<Breakdown
							label={m.INJECTION_PANEL_CATEGORIES}
							items={(report?.byCategory || []).map((c) => ({ key: c.category, label: categoryLabel(c.category), events: c.events, blocked: c.blocked }))}
							onPick={(v) => pick("category", v)}
						/>
						<Breakdown
							label={m.INJECTION_PANEL_SOURCES}
							items={(report?.bySource || []).map((c) => ({ key: c.source, label: sourceLabel(c.source), events: c.events, blocked: c.blocked }))}
							onPick={(v) => setFilters((f) => ({ ...f, source: f.source === v ? "" : v }))}
						/>
						<Breakdown
							label={m.INJECTION_PANEL_CLIENTS}
							items={clientBreakdown(report?.byClient || [])}
							onPick={(v) => pick("client", v)}
						/>
					</div>

					<Panel
						title={m.INJECTION_PANEL_EVENTS}
						actions={report?.truncated ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.INJECTION_TRUNCATED}</span> : undefined}
					>
						<EventsTable rows={report?.events || []} onPick={pick} />
					</Panel>
				</>
			)}

			<p className="text-xs text-stone-500 dark:text-stone-400">{m.INJECTION_FOOTNOTE}</p>
		</div>
	);
}
