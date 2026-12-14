"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { Chip, MUTED, SELECT_CLASSES, callGateway } from "@/components/(playground)/data-gateway/shared";
import {
	LINEAGE_ORIGINS,
	LINEAGE_OUTCOMES,
	nodeId,
	type LineageFilters,
	type LineageFlow,
	type LineageLink,
	type LineageNode,
	type LineageNodeRef,
	type LineageReport,
} from "@/lib/platform/data-lineage/types";
import LineageGraph, { linkKey } from "./graph";
import { classificationLabel, nodeLabel, nodeTypeLabel } from "./labels";

// SHIELD: data lineage — the Lineage tab: filters, the graph or the table,
// one flow's detail, and the export. Presentation only: the route checks the
// caller's permission and environment again.

export const PERIODS = ["7d", "30d", "90d"] as const;
export type Period = (typeof PERIODS)[number];

const FILTER_KEYS = ["source", "consumer", "destination", "classification", "origin"] as const;

export function lineageQuery(period: Period, filters: LineageFilters): string {
	const params = new URLSearchParams({ period });
	for (const key of FILTER_KEYS) {
		const value = filters[key];
		if (value) params.set(key, value);
	}
	return params.toString();
}

const ROLE_FILTER = { source: "source", consumer: "consumer", destination: "destination" } as const;

function outcomeChips(flow: LineageFlow) {
	const m = getMessage();
	const tone = { allowed: "ok", warned: "warn", masked: "neutral", blocked: "bad", error: "warn" } as const;
	return LINEAGE_OUTCOMES.filter((o) => flow.outcomes[o] > 0).map((o) => (
		<Chip key={o} tone={tone[o]}>
			{`${m.DATA_LINEAGE_OUTCOMES[o]} ${flow.outcomes[o].toLocaleString()}`}
		</Chip>
	));
}

function classificationChips(flow: LineageFlow) {
	const m = getMessage();
	const keys = [...flow.classes, ...Object.keys(flow.kinds)];
	if (!keys.length) return <span className={MUTED}>{m.DATA_LINEAGE_UNCLASSIFIED}</span>;
	return keys.map((k) => (
		<Chip key={k} tone={flow.classes.includes(k as never) ? "neutral" : "warn"}>
			{classificationLabel(k)}
		</Chip>
	));
}

function NodeCell({ node }: { node: LineageNodeRef | null }) {
	return (
		<div className="min-w-0">
			<div className="truncate text-stone-800 dark:text-stone-100">{nodeLabel(node)}</div>
			{node && <div className={MUTED}>{nodeTypeLabel(node)}</div>}
		</div>
	);
}

function FlowDetail({ flow, onClose }: { flow: LineageFlow; onClose: () => void }) {
	const m = getMessage();
	const kinds = Object.entries(flow.kinds).sort((a, b) => b[1] - a[1]);
	const row = (label: string, value: React.ReactNode) => (
		<div className="grid grid-cols-[10rem_1fr] gap-2 py-1 text-xs">
			<div className="text-stone-500 dark:text-stone-400">{label}</div>
			<div className="flex flex-wrap gap-1 text-stone-800 dark:text-stone-100">{value}</div>
		</div>
	);
	return (
		<section aria-label={m.DATA_LINEAGE_DETAIL_TITLE} className="flex flex-col gap-2 rounded-md border border-stone-200 p-4 dark:border-stone-800">
			<div className="flex items-center justify-between gap-2">
				<h3 className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.DATA_LINEAGE_DETAIL_TITLE}</h3>
				<Button size="sm" variant="outline" onClick={onClose}>
					{m.DATA_LINEAGE_DETAIL_CLOSE}
				</Button>
			</div>
			<p className={MUTED}>{m.DATA_LINEAGE_DETAIL_HINT}</p>
			{row(m.DATA_LINEAGE_COL_ORIGIN, m.DATA_LINEAGE_ORIGINS[flow.origin] ?? flow.origin)}
			{/* SHIELD: dataset registry — a declared flow says so, how the dataset feeds the system, and what it corresponds to. */}
			{flow.declared && row(m.DATA_LINEAGE_DECLARED, m.DATA_LINEAGE_DECLARED_HINT)}
			{flow.usage && row(m.DATA_LINEAGE_DETAIL_USAGE, m.DATASETS_USAGES[flow.usage] ?? flow.usage)}
			{flow.corresponds?.length ? row(m.DATA_LINEAGE_DETAIL_CORRESPONDS, flow.corresponds.map((c) => <Chip key={c}>{c}</Chip>)) : null}
			{row(m.DATA_LINEAGE_COL_SOURCE, `${nodeLabel(flow.source)}${flow.source ? ` (${nodeTypeLabel(flow.source)})` : ""}`)}
			{row(m.DATA_LINEAGE_COL_CONSUMER, `${nodeLabel(flow.consumer)} (${nodeTypeLabel(flow.consumer)})`)}
			{row(m.DATA_LINEAGE_COL_DESTINATION, `${nodeLabel(flow.destination)}${flow.destination ? ` (${nodeTypeLabel(flow.destination)})` : ""}`)}
			{row(m.DATA_LINEAGE_DETAIL_CLASSES, flow.classes.length ? flow.classes.map((c) => <Chip key={c}>{classificationLabel(c)}</Chip>) : m.DATA_LINEAGE_DETAIL_NONE)}
			{row(
				m.DATA_LINEAGE_DETAIL_KINDS,
				kinds.length ? kinds.map(([k, n]) => <Chip key={k} tone="warn">{`${classificationLabel(k)} · ${n.toLocaleString()}`}</Chip>) : m.DATA_LINEAGE_DETAIL_NONE
			)}
			{row(m.DATA_LINEAGE_COL_EVENTS, flow.events.toLocaleString())}
			{flow.origin === "data_gateway" && row(m.DATA_LINEAGE_DETAIL_ROWS, flow.rows.toLocaleString())}
			{flow.origin === "guard" && row(m.DATA_LINEAGE_DETAIL_PEOPLE, flow.people.toLocaleString())}
			{row(m.DATA_LINEAGE_COL_OUTCOME, outcomeChips(flow))}
			{row(m.DATA_LINEAGE_DETAIL_FIRST, flow.firstSeen ? new Date(flow.firstSeen).toLocaleString() : "")}
			{row(m.DATA_LINEAGE_COL_LAST_SEEN, flow.lastSeen ? new Date(flow.lastSeen).toLocaleString() : "")}
		</section>
	);
}

function FlowTable({ flows, onSelect, selected }: { flows: LineageFlow[]; onSelect: (flow: LineageFlow) => void; selected: string | null }) {
	const m = getMessage();
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<table className="w-full text-left text-xs">
				<thead className="bg-stone-50 text-stone-600 dark:bg-stone-900 dark:text-stone-300">
					<tr>
						<th className="px-2 py-1 font-medium">{m.DATA_LINEAGE_COL_SOURCE}</th>
						<th className="px-2 py-1 font-medium">{m.DATA_LINEAGE_COL_CONSUMER}</th>
						<th className="px-2 py-1 font-medium">{m.DATA_LINEAGE_COL_DESTINATION}</th>
						<th className="px-2 py-1 font-medium">{m.DATA_LINEAGE_COL_CLASSIFICATION}</th>
						<th className="px-2 py-1 text-right font-medium">{m.DATA_LINEAGE_COL_EVENTS}</th>
						<th className="px-2 py-1 font-medium">{m.DATA_LINEAGE_COL_OUTCOME}</th>
						<th className="px-2 py-1 font-medium">{m.DATA_LINEAGE_COL_LAST_SEEN}</th>
					</tr>
				</thead>
				<tbody>
					{flows.map((f) => (
						<tr
							key={f.id}
							tabIndex={0}
							onClick={() => onSelect(f)}
							onKeyDown={(e) => e.key === "Enter" && onSelect(f)}
							className={`cursor-pointer border-t border-stone-100 align-top hover:bg-stone-50 dark:border-stone-800 dark:hover:bg-stone-900 ${
								selected === f.id ? "bg-stone-50 dark:bg-stone-900" : ""
							}`}
						>
							<td className="max-w-56 px-2 py-1">
								<NodeCell node={f.source} />
							</td>
							<td className="max-w-56 px-2 py-1">
								<NodeCell node={f.consumer} />
							</td>
							<td className="max-w-56 px-2 py-1">
								<NodeCell node={f.destination} />
							</td>
							<td className="px-2 py-1">
								<div className="flex max-w-xs flex-wrap gap-1">{classificationChips(f)}</div>
							</td>
							<td className="px-2 py-1 text-right tabular-nums text-stone-800 dark:text-stone-100">
								{f.declared ? <Chip title={m.DATA_LINEAGE_DECLARED_HINT}>{m.DATA_LINEAGE_DECLARED}</Chip> : f.events.toLocaleString()}
							</td>
							<td className="px-2 py-1">
								<div className="flex flex-wrap gap-1">{outcomeChips(f)}</div>
							</td>
							<td className="whitespace-nowrap px-2 py-1 text-stone-600 dark:text-stone-300">{f.lastSeen ? new Date(f.lastSeen).toLocaleString() : ""}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

/** Flows behind one line of the graph. */
export function flowsOfLink(flows: LineageFlow[], link: Pick<LineageLink, "from" | "to">): LineageFlow[] {
	return flows.filter((f) => {
		const source = f.source ? `source/${nodeId(f.source)}` : null;
		const consumer = `consumer/${nodeId(f.consumer)}`;
		const destination = f.destination ? `destination/${nodeId(f.destination)}` : null;
		return (link.from === source && link.to === consumer) || (link.from === consumer && link.to === destination);
	});
}

export default function Lineage({ focusClassification }: { focusClassification?: { key: string; nonce: number } }) {
	const m = getMessage();
	const [period, setPeriod] = useState<Period>("30d");
	const [filters, setFilters] = useState<LineageFilters>({});
	const [view, setView] = useState<"graph" | "table">("graph");
	const [report, setReport] = useState<LineageReport | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [selectedLink, setSelectedLink] = useState<string | null>(null);
	const [selectedFlow, setSelectedFlow] = useState<string | null>(null);

	// A link from the catalog, controls or a bookmark may name a classification.
	useEffect(() => {
		try {
			const params = new URLSearchParams(window.location.search);
			const classification = params.get("classification");
			if (classification) setFilters((f) => ({ ...f, classification }));
			// SHIELD: dataset registry — "Show in lineage" on a dataset names it as the source.
			const source = params.get("source");
			if (source) setFilters((f) => ({ ...f, source }));
		} catch {
			// No location (tests): nothing to read.
		}
	}, []);

	useEffect(() => {
		if (focusClassification) setFilters({ classification: focusClassification.key });
	}, [focusClassification]);

	const query = lineageQuery(period, filters);
	const load = useCallback(async () => {
		setLoading(true);
		setFailed(null);
		try {
			setReport(await callGateway<LineageReport>(`/api/data-gateway/lineage?${query}`));
			setSelectedLink(null);
			setSelectedFlow(null);
		} catch (e) {
			setFailed((e as Error).message || m.DATA_LINEAGE_LOAD_FAILED);
		} finally {
			setLoading(false);
		}
	}, [query, m.DATA_LINEAGE_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	const visibleFlows = useMemo(() => {
		if (!report) return [];
		if (!selectedLink) return report.flows;
		const [from, to] = selectedLink.split(">");
		return flowsOfLink(report.flows, { from, to });
	}, [report, selectedLink]);
	const flow = report?.flows.find((f) => f.id === selectedFlow) ?? null;

	const setFilter = (key: keyof LineageFilters, value: string) => setFilters((f) => ({ ...f, [key]: value || undefined }));
	const onNode = (node: LineageNode) => setFilter(ROLE_FILTER[node.role], nodeId(node));
	const onLink = (l: LineageLink) => {
		const key = linkKey(l);
		setSelectedLink((current) => (current === key ? null : key));
		setSelectedFlow(null);
	};
	const anyFilter = FILTER_KEYS.some((k) => filters[k]);

	const refSelect = (key: "source" | "consumer" | "destination", label: string, refs: LineageNodeRef[]) => (
		<label className="flex min-w-40 flex-1 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
			{label}
			<select className={SELECT_CLASSES} value={filters[key] ?? ""} onChange={(e) => setFilter(key, e.target.value)}>
				<option value="">{m.DATA_LINEAGE_FILTER_ANY}</option>
				{refs.map((r) => (
					<option key={nodeId(r)} value={nodeId(r)}>
						{`${nodeLabel(r)} · ${nodeTypeLabel(r)}`}
					</option>
				))}
			</select>
		</label>
	);

	return (
		<div className="flex flex-col gap-3">
			<p className={MUTED}>{m.DATA_LINEAGE_LIMITS_NOTE}</p>
			<div className="flex flex-wrap items-end gap-2">
				<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.DATA_LINEAGE_PERIOD}
					<select className={SELECT_CLASSES} value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
						{PERIODS.map((p) => (
							<option key={p} value={p}>
								{m.DATA_LINEAGE_PERIODS[p]}
							</option>
						))}
					</select>
				</label>
				{refSelect("source", m.DATA_LINEAGE_FILTER_SOURCE, report?.options.sources ?? [])}
				{refSelect("consumer", m.DATA_LINEAGE_FILTER_CONSUMER, report?.options.consumers ?? [])}
				{refSelect("destination", m.DATA_LINEAGE_FILTER_DESTINATION, report?.options.destinations ?? [])}
				<label className="flex min-w-36 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.DATA_LINEAGE_FILTER_CLASSIFICATION}
					<select className={SELECT_CLASSES} value={filters.classification ?? ""} onChange={(e) => setFilter("classification", e.target.value)}>
						<option value="">{m.DATA_LINEAGE_FILTER_ANY}</option>
						{[...(report?.options.classifications ?? []), "unclassified"].map((c) => (
							<option key={c} value={c}>
								{classificationLabel(c)}
							</option>
						))}
						{filters.classification && !report?.options.classifications.includes(filters.classification) && filters.classification !== "unclassified" && (
							<option value={filters.classification}>{classificationLabel(filters.classification)}</option>
						)}
					</select>
				</label>
				<label className="flex min-w-32 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.DATA_LINEAGE_FILTER_ORIGIN}
					<select className={SELECT_CLASSES} value={filters.origin ?? ""} onChange={(e) => setFilter("origin", e.target.value)}>
						<option value="">{m.DATA_LINEAGE_FILTER_ANY}</option>
						{LINEAGE_ORIGINS.map((o) => (
							<option key={o} value={o}>
								{m.DATA_LINEAGE_ORIGINS[o]}
							</option>
						))}
					</select>
				</label>
				{anyFilter && (
					<Button size="sm" variant="outline" onClick={() => setFilters({})}>
						{m.DATA_LINEAGE_FILTER_CLEAR}
					</Button>
				)}
			</div>

			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex gap-1" role="group">
					<Button size="sm" variant={view === "graph" ? "default" : "outline"} onClick={() => setView("graph")} aria-pressed={view === "graph"}>
						{m.DATA_LINEAGE_VIEW_GRAPH}
					</Button>
					<Button size="sm" variant={view === "table" ? "default" : "outline"} onClick={() => setView("table")} aria-pressed={view === "table"}>
						{m.DATA_LINEAGE_VIEW_TABLE}
					</Button>
				</div>
				<div className="flex gap-1">
					<Button size="sm" variant="outline" asChild>
						<a href={`/api/data-gateway/lineage/export?format=csv&${query}`} download>
							{m.DATA_LINEAGE_EXPORT_CSV}
						</a>
					</Button>
					<Button size="sm" variant="outline" asChild>
						<a href={`/api/data-gateway/lineage/export?format=json&${query}`} download>
							{m.DATA_LINEAGE_EXPORT_JSON}
						</a>
					</Button>
				</div>
			</div>

			{failed ? (
				<div className="flex items-center gap-3 rounded-md border border-red-200 p-4 text-sm text-red-700 dark:border-red-900 dark:text-red-300">
					{failed}
					<Button size="sm" variant="outline" onClick={load}>
						{m.DATA_GATEWAY_RETRY}
					</Button>
				</div>
			) : loading && !report ? (
				<p className={MUTED}>{m.DATA_LINEAGE_LOADING}</p>
			) : report && !report.flows.length ? (
				<p className="rounded-md border border-dashed border-stone-200 p-6 text-center text-sm text-stone-500 dark:border-stone-800 dark:text-stone-400">
					{anyFilter ? m.DATA_LINEAGE_EMPTY_FILTERED : m.DATA_LINEAGE_EMPTY}
				</p>
			) : report ? (
				<div className={`flex flex-col gap-3 ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
					<div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-stone-600 dark:text-stone-300">
						<span>{m.DATA_LINEAGE_SUMMARY(report.summary.flows, report.summary.sources, report.summary.consumers, report.summary.destinations, report.summary.events)}</span>
						{report.summary.sensitiveFlows > 0 && <span className="text-amber-700 dark:text-amber-300">{m.DATA_LINEAGE_SENSITIVE(report.summary.sensitiveFlows)}</span>}
					</div>
					{report.truncated && <p className={MUTED}>{m.DATA_LINEAGE_TRUNCATED(report.flows.length)}</p>}
					{report.unavailable.length > 0 && (
						<p className="text-xs text-amber-700 dark:text-amber-300">{m.DATA_LINEAGE_UNAVAILABLE(report.unavailable.map((o) => m.DATA_LINEAGE_ORIGINS[o] ?? o).join(", "))}</p>
					)}
					{view === "graph" && (
						<>
							<p className={MUTED}>{m.DATA_LINEAGE_GRAPH_HINT}</p>
							<LineageGraph nodes={report.nodes} links={report.links} selectedLink={selectedLink} onNode={onNode} onLink={onLink} />
						</>
					)}
					{(view === "table" || selectedLink) && <FlowTable flows={visibleFlows} selected={selectedFlow} onSelect={(f) => setSelectedFlow(f.id)} />}
					{flow && <FlowDetail flow={flow} onClose={() => setSelectedFlow(null)} />}
				</div>
			) : null}
		</div>
	);
}
