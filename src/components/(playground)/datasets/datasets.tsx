"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { Chip, MUTED, SELECT_CLASSES, callGateway } from "@/components/(playground)/data-gateway/shared";
import { classificationLabel } from "@/components/(playground)/data-lineage/labels";
import { DATASET_PURPOSES, DATASET_STATUSES, type Dataset, type DatasetFilters } from "@/lib/platform/datasets/types";
import DatasetDetail, { MissingChips, StatusChip } from "./detail";
import DatasetForm from "./form";
import ExhibitD from "./exhibit-d";
import Suggestions from "./suggestions";
import type { DatasetList, Prefill } from "./shared";

// SHIELD: Govern → Datasets — the current environment's dataset registry:
// filters, the list, one dataset's detail and steps, the form, the export and
// suggestions from the lineage. Presentation only: every route checks the
// caller's permission and environment again.

export function datasetQuery(filters: DatasetFilters): string {
	const params = new URLSearchParams();
	if (filters.status) params.set("status", filters.status);
	if (filters.purpose) params.set("purpose", filters.purpose);
	if (filters.system) params.set("system", filters.system);
	if (filters.owner) params.set("owner", filters.owner);
	if (filters.incomplete) params.set("incomplete", "1");
	if (filters.q) params.set("q", filters.q);
	return params.toString();
}

type Editing = { dataset: Dataset | null; prefill?: Prefill } | null;

// SHIELD: NAIC Exhibit D — the registry, or the Exhibit D grid filled from it.
export default function Datasets() {
	const m = getMessage();
	const [view, setView] = useState<"register" | "exhibit_d">("register");
	const views = [
		{ key: "register" as const, label: m.NAIC_DATA_VIEW_REGISTER },
		{ key: "exhibit_d" as const, label: m.NAIC_DATA_VIEW_EXHIBIT_D },
	];
	return (
		<div className="flex flex-col gap-3">
			<div role="tablist" aria-label={m.DATASETS_TITLE} className="flex gap-1 border-b border-stone-200 dark:border-stone-800">
				{views.map((v) => (
					<button
						key={v.key}
						type="button"
						role="tab"
						aria-selected={view === v.key}
						onClick={() => setView(v.key)}
						className={`-mb-px border-b-2 px-3 py-1.5 text-xs font-medium ${view === v.key ? "border-stone-900 text-stone-900 dark:border-stone-100 dark:text-stone-100" : "border-transparent text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200"}`}
					>
						{v.label}
					</button>
				))}
			</div>
			{view === "register" ? <Register /> : <ExhibitD />}
		</div>
	);
}

function Register() {
	const m = getMessage();
	const [filters, setFilters] = useState<DatasetFilters>({});
	const [list, setList] = useState<DatasetList | null>(null);
	const [loading, setLoading] = useState(true);
	const [failed, setFailed] = useState<string | null>(null);
	const [selected, setSelected] = useState<string | null>(null);
	const [editing, setEditing] = useState<Editing>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [refresh, setRefresh] = useState(0);

	const query = datasetQuery(filters);
	const load = useCallback(async () => {
		setLoading(true);
		setFailed(null);
		try {
			setList(await callGateway<DatasetList>(`/api/data-gateway/datasets${query ? `?${query}` : ""}`));
		} catch (e) {
			setFailed((e as Error).message || m.DATASETS_LOAD_FAILED);
		} finally {
			setLoading(false);
		}
	}, [query, m.DATASETS_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load, refresh]);

	const systems = useMemo(() => {
		const seen = new Map<string, string>();
		for (const d of list?.datasets ?? []) for (const s of d.systems) seen.set(s.key, s.name);
		return Array.from(seen.entries()).sort((a, b) => a[1].localeCompare(b[1]));
	}, [list]);

	const set = <K extends keyof DatasetFilters>(key: K, value: DatasetFilters[K] | "") => setFilters((f) => ({ ...f, [key]: value || undefined }));
	const anyFilter = Object.values(filters).some(Boolean);
	const changed = () => setRefresh((n) => n + 1);
	const canManage = !!list?.canManage;
	const name = (userId: string | null) => (userId ? list?.people[userId] ?? userId : "");

	return (
		<div className="flex flex-col gap-3">
			<p className={MUTED}>{m.DATASETS_HINT}</p>
			{list && !canManage && <p className={MUTED}>{m.DATASETS_READ_ONLY}</p>}
			<div className="flex flex-wrap items-end gap-2">
				<label className="flex min-w-32 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.DATASETS_FILTER_STATUS}
					<select className={SELECT_CLASSES} value={filters.status ?? ""} onChange={(e) => set("status", e.target.value as DatasetFilters["status"])}>
						<option value="">{m.DATASETS_FILTER_ANY}</option>
						{DATASET_STATUSES.map((s) => (
							<option key={s} value={s}>
								{m.DATASETS_STATUSES[s]}
							</option>
						))}
					</select>
				</label>
				<label className="flex min-w-36 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.DATASETS_FILTER_PURPOSE}
					<select className={SELECT_CLASSES} value={filters.purpose ?? ""} onChange={(e) => set("purpose", e.target.value as DatasetFilters["purpose"])}>
						<option value="">{m.DATASETS_FILTER_ANY}</option>
						{DATASET_PURPOSES.map((p) => (
							<option key={p} value={p}>
								{m.DATASETS_PURPOSES[p]}
							</option>
						))}
					</select>
				</label>
				<label className="flex min-w-40 flex-1 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.DATASETS_FILTER_SYSTEM}
					<select className={SELECT_CLASSES} value={filters.system ?? ""} onChange={(e) => set("system", e.target.value)}>
						<option value="">{m.DATASETS_FILTER_ANY}</option>
						{systems.map(([key, label]) => (
							<option key={key} value={key}>
								{label}
							</option>
						))}
						{filters.system && !systems.some(([k]) => k === filters.system) && <option value={filters.system}>{filters.system}</option>}
					</select>
				</label>
				<label className="flex min-w-32 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.DATASETS_FILTER_OWNER}
					<select className={SELECT_CLASSES} value={filters.owner ?? ""} onChange={(e) => set("owner", e.target.value)}>
						<option value="">{m.DATASETS_FILTER_ANY}</option>
						<option value="unassigned">{m.DATASETS_FILTER_UNASSIGNED}</option>
					</select>
				</label>
				<label className="flex min-w-40 flex-1 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.DATASETS_FILTER_SEARCH}
					<Input value={filters.q ?? ""} maxLength={100} onChange={(e) => set("q", e.target.value)} />
				</label>
				<label className="flex items-center gap-1 pb-2 text-xs text-stone-600 dark:text-stone-300">
					<input type="checkbox" checked={!!filters.incomplete} onChange={(e) => set("incomplete", e.target.checked)} />
					{m.DATASETS_FILTER_INCOMPLETE}
				</label>
				{anyFilter && (
					<Button size="sm" variant="outline" onClick={() => setFilters({})}>
						{m.DATASETS_FILTER_CLEAR}
					</Button>
				)}
			</div>

			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-xs text-stone-600 dark:text-stone-300">
					{list ? m.DATASETS_SUMMARY(list.summary.total, list.summary.approved, list.summary.proposed, list.summary.incomplete, list.summary.linkedSystems) : ""}
				</span>
				<div className="flex flex-wrap gap-1">
					{canManage && (
						<Button size="sm" onClick={() => setEditing({ dataset: null })} disabled={!!editing}>
							{m.DATASETS_NEW}
						</Button>
					)}
					{list?.canExport && (
						<>
							<Button size="sm" variant="outline" asChild>
								<a href={`/api/data-gateway/datasets/export?format=csv${query ? `&${query}` : ""}`} download>
									{m.DATASETS_EXPORT_CSV}
								</a>
							</Button>
							<Button size="sm" variant="outline" asChild>
								<a href={`/api/data-gateway/datasets/export?format=json${query ? `&${query}` : ""}`} download>
									{m.DATASETS_EXPORT_JSON}
								</a>
							</Button>
						</>
					)}
				</div>
			</div>
			{notice && (
				<p role="status" className="text-xs text-emerald-700 dark:text-emerald-300">
					{notice}
				</p>
			)}

			{editing && (
				<DatasetForm
					key={editing.dataset?.id ?? "new"}
					dataset={editing.dataset}
					prefill={editing.prefill}
					onCancel={() => setEditing(null)}
					onSaved={(saved, message) => {
						setEditing(null);
						setNotice(message);
						setSelected(saved.id);
						changed();
					}}
				/>
			)}

			{failed ? (
				<div className="flex items-center gap-3 rounded-md border border-red-200 p-4 text-sm text-red-700 dark:border-red-900 dark:text-red-300">
					{failed}
					<Button size="sm" variant="outline" onClick={load}>
						{m.DATA_GATEWAY_RETRY}
					</Button>
				</div>
			) : loading && !list ? (
				<p className={MUTED}>{m.DATASETS_LOADING}</p>
			) : list && !list.datasets.length ? (
				<p className="rounded-md border border-dashed border-stone-200 p-6 text-center text-sm text-stone-500 dark:border-stone-800 dark:text-stone-400">
					{anyFilter ? m.DATASETS_EMPTY_FILTERED : m.DATASETS_EMPTY}
				</p>
			) : list ? (
				<div className={`overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800 ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
					<table className="w-full text-left text-xs">
						<thead className="bg-stone-50 text-stone-600 dark:bg-stone-900 dark:text-stone-300">
							<tr>
								<th className="px-2 py-1 font-medium">{m.DATASETS_COL_NAME}</th>
								<th className="px-2 py-1 font-medium">{m.DATASETS_COL_PURPOSE}</th>
								<th className="px-2 py-1 font-medium">{m.DATASETS_COL_STATUS}</th>
								<th className="px-2 py-1 font-medium">{m.DATASETS_COL_OWNER}</th>
								<th className="px-2 py-1 font-medium">{m.DATASETS_COL_SYSTEMS}</th>
								<th className="px-2 py-1 font-medium">{m.DATASETS_COL_CLASSES}</th>
								<th className="px-2 py-1 font-medium">{m.DATASETS_COL_GOVERNED}</th>
								<th className="px-2 py-1 font-medium">{m.DATASETS_COL_UPDATED}</th>
							</tr>
						</thead>
						<tbody>
							{list.datasets.map((d) => (
								<tr
									key={d.id}
									tabIndex={0}
									onClick={() => setSelected(d.id)}
									onKeyDown={(e) => e.key === "Enter" && setSelected(d.id)}
									className={`cursor-pointer border-t border-stone-100 align-top hover:bg-stone-50 dark:border-stone-800 dark:hover:bg-stone-900 ${selected === d.id ? "bg-stone-50 dark:bg-stone-900" : ""}`}
								>
									<td className="max-w-56 px-2 py-1">
										<div className="truncate text-stone-800 dark:text-stone-100">{d.name}</div>
										{d.version && <div className={MUTED}>{d.version}</div>}
									</td>
									<td className="px-2 py-1 text-stone-700 dark:text-stone-200">{m.DATASETS_PURPOSES[d.purpose]}</td>
									<td className="px-2 py-1">
										<StatusChip status={d.status} />
									</td>
									<td className="px-2 py-1 text-stone-700 dark:text-stone-200">{d.ownerUserId ? name(d.ownerUserId) : <span className={MUTED}>{m.DATASETS_NO_OWNER}</span>}</td>
									<td className="max-w-56 px-2 py-1">
										<div className="flex flex-wrap gap-1">
											{d.systems.length ? d.systems.slice(0, 3).map((s) => <Chip key={s.key}>{s.name}</Chip>) : <span className={MUTED}>{m.DATASETS_NONE}</span>}
											{d.systems.length > 3 && <span className={MUTED}>{`+${d.systems.length - 3}`}</span>}
										</div>
									</td>
									<td className="px-2 py-1">
										<div className="flex max-w-xs flex-wrap gap-1">
											{d.dataClasses.map((c) => (
												<Chip key={c}>{classificationLabel(c)}</Chip>
											))}
											{d.personalData && <Chip tone="warn">{m.DATASETS_PERSONAL_DATA}</Chip>}
										</div>
									</td>
									<td className="px-2 py-1">
										<MissingChips dataset={d} />
									</td>
									<td className="whitespace-nowrap px-2 py-1 text-stone-600 dark:text-stone-300">{new Date(d.updatedAt).toLocaleDateString()}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : null}

			{selected && !editing && (
				<DatasetDetail
					key={`${selected}-${refresh}`}
					id={selected}
					onClose={() => setSelected(null)}
					onChanged={changed}
					onEdit={(d) => {
						setNotice(null);
						setEditing({ dataset: d });
					}}
				/>
			)}

			{list && (
				<Suggestions
					canManage={canManage}
					refreshKey={refresh}
					onRegister={(prefill) => {
						setNotice(null);
						setEditing({ dataset: null, prefill });
					}}
				/>
			)}
		</div>
	);
}
