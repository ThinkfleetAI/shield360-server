"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { LIMITS, type AccessRecord, type AccessRecordDetail } from "@/lib/platform/data-gateway/types";
import { Chip, MUTED, SELECT_CLASSES, callGateway } from "./shared";

// SHIELD: agent data gateway — the access log: filters (agent,
// table, outcome, period), pages, one record's detail and the export.
// Presentation only: the routes check the permissions and the environment.

type AccessPage = {
	records: AccessRecord[];
	total: number;
	page: number;
	pageSize: number;
	agents: { id: string; name: string }[];
	tables: string[];
	canExport: boolean;
	retentionDays: number;
};

type Filters = { agent: string; table: string; outcome: string; from: string; to: string };

const NO_FILTERS: Filters = { agent: "", table: "", outcome: "", from: "", to: "" };
const OUTCOMES = ["ok", "denied", "error"];

/** The filters as the routes read them: dates as the start and end of the chosen local days. */
function queryOf(filters: Filters, extra: Record<string, string> = {}): string {
	const params = new URLSearchParams();
	if (filters.agent) params.set("agent", filters.agent);
	if (filters.table) params.set("table", filters.table);
	if (filters.outcome) params.set("outcome", filters.outcome);
	if (filters.from) params.set("from", new Date(`${filters.from}T00:00:00`).toISOString());
	if (filters.to) params.set("to", new Date(`${filters.to}T23:59:59.999`).toISOString());
	for (const [k, v] of Object.entries(extra)) params.set(k, v);
	return params.toString();
}

const tone = (outcome: string) => (outcome === "ok" ? "ok" : outcome === "denied" ? "bad" : "warn");

function Detail({ id, onClose }: { id: string | null; onClose: () => void }) {
	const m = getMessage();
	const [record, setRecord] = useState<AccessRecordDetail | null>(null);
	const [failed, setFailed] = useState<string | null>(null);

	useEffect(() => {
		if (!id) return;
		setRecord(null);
		setFailed(null);
		callGateway<AccessRecordDetail>(`/api/data-gateway/access/${encodeURIComponent(id)}`)
			.then(setRecord)
			.catch((e: Error) => setFailed(e.message || m.DATA_GATEWAY_ACCESS_DETAIL_FAILED));
	}, [id, m.DATA_GATEWAY_ACCESS_DETAIL_FAILED]);

	const list = (values: string[]) => (values.length ? values.join(", ") : m.DATA_GATEWAY_ACCESS_DETAIL_NONE);
	const rows: [string, string][] = record
		? [
				[m.DATA_GATEWAY_ACCESS_WHEN, new Date(record.createdAt).toLocaleString()],
				[m.DATA_GATEWAY_ACCESS_WHO, record.principalName],
				[m.DATA_GATEWAY_ACCESS_DETAIL_AGENT_ID, record.principalId],
				[m.DATA_GATEWAY_ACCESS_DETAIL_CHANNEL, m.DATA_GATEWAY_ACCESS_CHANNEL[record.channel] ?? record.channel],
				...(record.runBy ? ([[m.DATA_GATEWAY_ACCESS_DETAIL_RUN_BY, record.runBy]] as [string, string][]) : []),
				[
					m.DATA_GATEWAY_RECEIPT_AUTH,
					record.authorizationName ?? (record.authorizationId ? m.DATA_GATEWAY_ACCESS_DETAIL_AUTHORIZATION_GONE : m.DATA_GATEWAY_ACCESS_DETAIL_NONE),
				],
				[m.DATA_GATEWAY_TRY_PURPOSE, record.purpose || m.DATA_GATEWAY_ACCESS_DETAIL_NONE],
				[m.DATA_GATEWAY_TRY_TABLE, record.tableName || m.DATA_GATEWAY_ACCESS_DETAIL_NONE],
				[m.DATA_GATEWAY_RECEIPT_CLEAR, list(record.fieldsClear)],
				[m.DATA_GATEWAY_RECEIPT_MASKED, list(record.fieldsMasked)],
				[m.DATA_GATEWAY_RECEIPT_DENIED, list(record.fieldsDenied)],
				[m.DATA_GATEWAY_ACCESS_DETAIL_FILTERS, list(record.filterFields)],
				[m.DATA_GATEWAY_ACCESS_DETAIL_AGGREGATE, record.aggregate ? m.DATA_GATEWAY_ACCESS_DETAIL_YES : m.DATA_GATEWAY_ACCESS_DETAIL_NO],
				[m.DATA_GATEWAY_RECEIPT_ROWS, String(record.rowCount)],
				[m.DATA_GATEWAY_ACCESS_DETAIL_DURATION_LABEL, m.DATA_GATEWAY_ACCESS_DETAIL_DURATION(record.durationMs)],
				[m.DATA_GATEWAY_ACCESS_DETAIL_REASON, record.reason || m.DATA_GATEWAY_ACCESS_DETAIL_NONE],
				[m.DATA_GATEWAY_ACCESS_DETAIL_ID, record.id],
			]
		: [];

	return (
		<Dialog open={!!id} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-w-lg">
				<DialogHeader>
					<DialogTitle>{m.DATA_GATEWAY_ACCESS_DETAIL_TITLE}</DialogTitle>
					<DialogDescription>{m.DATA_GATEWAY_ACCESS_DETAIL_NO_VALUES}</DialogDescription>
				</DialogHeader>
				{failed ? (
					<p className="text-sm text-red-700 dark:text-red-300">{failed}</p>
				) : !record ? (
					<p className={MUTED}>{m.DATA_GATEWAY_ACCESS_LOADING}</p>
				) : (
					<div className="flex flex-col gap-2">
						<div>
							<Chip tone={tone(record.outcome)}>{m.DATA_GATEWAY_RECEIPT_OUTCOME[record.outcome] ?? record.outcome}</Chip>
						</div>
						<dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-xs">
							{rows.map(([label, value]) => (
								<div key={label} className="contents">
									<dt className="text-stone-500 dark:text-stone-400">{label}</dt>
									<dd className="wrap-break-word font-mono text-stone-800 dark:text-stone-100">{value}</dd>
								</div>
							))}
						</dl>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}

export default function AccessLog() {
	const m = getMessage();
	const [filters, setFilters] = useState<Filters>(NO_FILTERS);
	const [page, setPage] = useState(1);
	const [data, setData] = useState<AccessPage | null>(null);
	const [loading, setLoading] = useState(true);
	const [failed, setFailed] = useState<string | null>(null);
	const [openId, setOpenId] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		setFailed(null);
		try {
			setData(await callGateway<AccessPage>(`/api/data-gateway/access?${queryOf(filters, { page: String(page) })}`));
		} catch (e) {
			setFailed((e as Error).message || m.DATA_GATEWAY_ACCESS_LOAD_FAILED);
		} finally {
			setLoading(false);
		}
	}, [filters, page, m.DATA_GATEWAY_ACCESS_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	const set = (key: keyof Filters, value: string) => {
		setFilters((f) => ({ ...f, [key]: value }));
		setPage(1);
	};
	const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
	const filtered = useMemo(() => Object.values(filters).some(Boolean), [filters]);
	const invalidPeriod = !!filters.from && !!filters.to && filters.from > filters.to;

	return (
		<div className="flex flex-col gap-3">
			<p className={MUTED}>{m.DATA_GATEWAY_ACCESS_HINT}</p>
			{data && <p className={MUTED}>{m.DATA_GATEWAY_ACCESS_RETENTION(data.retentionDays)}</p>}

			<div className="flex flex-wrap items-end gap-2">
				<label className="flex w-44 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.DATA_GATEWAY_ACCESS_FILTER_AGENT}
					<select className={SELECT_CLASSES} value={filters.agent} onChange={(e) => set("agent", e.target.value)}>
						<option value="">{m.DATA_GATEWAY_ACCESS_FILTER_ANY}</option>
						{(data?.agents ?? []).map((a) => (
							<option key={a.id} value={a.id}>
								{a.name}
							</option>
						))}
					</select>
				</label>
				<label className="flex w-44 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.DATA_GATEWAY_ACCESS_FILTER_TABLE}
					<select className={SELECT_CLASSES} value={filters.table} onChange={(e) => set("table", e.target.value)}>
						<option value="">{m.DATA_GATEWAY_ACCESS_FILTER_ANY}</option>
						{(data?.tables ?? []).map((t) => (
							<option key={t} value={t}>
								{t}
							</option>
						))}
					</select>
				</label>
				<label className="flex w-32 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.DATA_GATEWAY_ACCESS_FILTER_OUTCOME}
					<select className={SELECT_CLASSES} value={filters.outcome} onChange={(e) => set("outcome", e.target.value)}>
						<option value="">{m.DATA_GATEWAY_ACCESS_FILTER_ANY}</option>
						{OUTCOMES.map((o) => (
							<option key={o} value={o}>
								{m.DATA_GATEWAY_RECEIPT_OUTCOME[o] ?? o}
							</option>
						))}
					</select>
				</label>
				<label className="flex w-40 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.DATA_GATEWAY_ACCESS_FILTER_FROM}
					<Input type="date" className="h-9" value={filters.from} onChange={(e) => set("from", e.target.value)} />
				</label>
				<label className="flex w-40 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.DATA_GATEWAY_ACCESS_FILTER_TO}
					<Input type="date" className="h-9" value={filters.to} onChange={(e) => set("to", e.target.value)} />
				</label>
				<Button size="sm" variant="ghost" disabled={!filtered} onClick={() => { setFilters(NO_FILTERS); setPage(1); }}>
					{m.DATA_GATEWAY_ACCESS_FILTER_CLEAR}
				</Button>
				{data?.canExport && (
					<div className="ml-auto flex items-center gap-2" title={m.DATA_GATEWAY_ACCESS_EXPORT_HINT(LIMITS.accessExportRecords)}>
						{(["csv", "json"] as const).map((format) => {
							const label = format === "csv" ? m.DATA_GATEWAY_ACCESS_EXPORT_CSV : m.DATA_GATEWAY_ACCESS_EXPORT_JSON;
							return invalidPeriod || !data.total ? (
								<Button key={format} size="sm" variant="outline" disabled>
									{label}
								</Button>
							) : (
								<Button key={format} size="sm" variant="outline" asChild>
									<a href={`/api/data-gateway/access/export?${queryOf(filters, { format })}`} download>
										{label}
									</a>
								</Button>
							);
						})}
					</div>
				)}
			</div>

			{failed ? (
				<div className="flex items-center gap-3 rounded-md border border-red-200 p-3 text-sm text-red-700 dark:border-red-900 dark:text-red-300">
					{failed}
					<Button size="sm" variant="outline" onClick={load}>
						{m.DATA_GATEWAY_RETRY}
					</Button>
				</div>
			) : !data ? (
				<p className={MUTED}>{m.DATA_GATEWAY_ACCESS_LOADING}</p>
			) : !data.records.length ? (
				<p className={MUTED}>{filtered ? m.DATA_GATEWAY_ACCESS_NO_MATCH : m.DATA_GATEWAY_ACCESS_EMPTY}</p>
			) : (
				<div className={`overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800 ${loading ? "opacity-60" : ""}`}>
					<table className="w-full text-left text-xs">
						<thead className="bg-stone-50 text-stone-600 dark:bg-stone-900 dark:text-stone-300">
							<tr>
								<th className="px-2 py-1 font-medium">{m.DATA_GATEWAY_ACCESS_WHEN}</th>
								<th className="px-2 py-1 font-medium">{m.DATA_GATEWAY_ACCESS_WHO}</th>
								<th className="px-2 py-1 font-medium">{m.DATA_GATEWAY_TRY_PURPOSE}</th>
								<th className="px-2 py-1 font-medium">{m.DATA_GATEWAY_TRY_TABLE}</th>
								<th className="px-2 py-1 font-medium">{m.DATA_GATEWAY_ACCESS_FIELDS}</th>
								<th className="px-2 py-1 font-medium">{m.DATA_GATEWAY_ACCESS_ROWS}</th>
								<th className="px-2 py-1 font-medium">{m.DATA_GATEWAY_ACCESS_OUTCOME}</th>
								<th className="px-2 py-1 font-medium" />
							</tr>
						</thead>
						<tbody>
							{data.records.map((r) => (
								<tr key={r.id} className="border-t border-stone-100 align-top dark:border-stone-800">
									<td className="whitespace-nowrap px-2 py-1 text-stone-600 dark:text-stone-300">{new Date(r.createdAt).toLocaleString()}</td>
									<td className="px-2 py-1 text-stone-800 dark:text-stone-100">
										{r.principalName}
										<div className={MUTED}>{m.DATA_GATEWAY_ACCESS_CHANNEL[r.channel] ?? r.channel}</div>
									</td>
									<td className="px-2 py-1 text-stone-800 dark:text-stone-100">{r.purpose}</td>
									<td className="px-2 py-1 font-mono text-stone-800 dark:text-stone-100">{r.tableName}</td>
									<td className="px-2 py-1 text-stone-800 dark:text-stone-100">
										{m.DATA_GATEWAY_ACCESS_FIELDS_SUMMARY(r.fieldsClear.length, r.fieldsMasked.length, r.fieldsDenied.length)}
									</td>
									<td className="px-2 py-1 text-stone-800 dark:text-stone-100">{r.rowCount}</td>
									<td className="px-2 py-1">
										<Chip tone={tone(r.outcome)} title={r.reason}>
											{m.DATA_GATEWAY_RECEIPT_OUTCOME[r.outcome] ?? r.outcome}
										</Chip>
										{r.reason && <div className={`mt-1 max-w-xs ${MUTED}`}>{r.reason}</div>}
									</td>
									<td className="px-2 py-1 text-right">
										<Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setOpenId(r.id)}>
											{m.DATA_GATEWAY_ACCESS_DETAILS}
										</Button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}

			{data && data.total > 0 && (
				<div className="flex items-center justify-between gap-2">
					<span className={MUTED}>{m.DATA_GATEWAY_ACCESS_PAGE(data.page, pages, data.total)}</span>
					<div className="flex gap-2">
						<Button size="sm" variant="outline" disabled={loading || page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
							{m.DATA_GATEWAY_ACCESS_PREVIOUS}
						</Button>
						<Button size="sm" variant="outline" disabled={loading || page >= pages} onClick={() => setPage((p) => p + 1)}>
							{m.DATA_GATEWAY_ACCESS_NEXT}
						</Button>
					</div>
				</div>
			)}

			<Detail id={openId} onClose={() => setOpenId(null)} />
		</div>
	);
}
