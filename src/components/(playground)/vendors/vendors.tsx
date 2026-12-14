"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { Chip, MUTED, SELECT_CLASSES, callGateway } from "@/components/(playground)/data-gateway/shared";
import { DUE_DILIGENCE_STATUSES, VENDOR_CATEGORIES, type Vendor, type VendorFilters } from "@/lib/platform/governance/vendors/types";
import type { VendorRow } from "@/lib/platform/governance/vendors/assess";
import VendorDetail from "./detail";
import VendorForm from "./form";
import ProcurementStandardPanel from "./standard";
import { DueDiligenceChip, type Prefill, type VendorList } from "./shared";

// SHIELD: Compliance program → Vendors — the current environment's vendors:
// those recorded and those the AI inventory saw with nothing recorded yet,
// each judged against the organisation's procurement standard; one vendor's
// detail, the form, the export, and the standard. Presentation only: every
// route checks the caller's permission and environment again.

export function vendorQuery(filters: VendorFilters): string {
	const params = new URLSearchParams();
	if (filters.status) params.set("status", filters.status);
	if (filters.category) params.set("category", filters.category);
	if (filters.unrecorded) params.set("unrecorded", "1");
	if (filters.q) params.set("q", filters.q);
	return params.toString();
}

type Editing = { vendor: Vendor | null; prefill?: Prefill } | null;

export default function Vendors() {
	const m = getMessage();
	const [filters, setFilters] = useState<VendorFilters>({});
	const [list, setList] = useState<VendorList | null>(null);
	const [loading, setLoading] = useState(true);
	const [failed, setFailed] = useState<string | null>(null);
	const [selected, setSelected] = useState<string | null>(null);
	const [editing, setEditing] = useState<Editing>(null);
	const [showStandard, setShowStandard] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const [refresh, setRefresh] = useState(0);

	// A reminder links to one vendor: /compliance/vendors?vendor=<id>.
	useEffect(() => {
		const id = new URLSearchParams(window.location.search).get("vendor");
		if (id) setSelected(id);
	}, []);

	const query = vendorQuery(filters);
	const load = useCallback(async () => {
		setLoading(true);
		setFailed(null);
		try {
			setList(await callGateway<VendorList>(`/api/governance/vendors?options=1${query ? `&${query}` : ""}`));
		} catch (e) {
			setFailed((e as Error).message || m.VENDORS_LOAD_FAILED);
		} finally {
			setLoading(false);
		}
	}, [query, m.VENDORS_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load, refresh]);

	const set = <K extends keyof VendorFilters>(key: K, value: VendorFilters[K] | "") => setFilters((f) => ({ ...f, [key]: value || undefined }));
	const anyFilter = Object.values(filters).some(Boolean);
	const changed = () => setRefresh((n) => n + 1);
	const canManage = !!list?.canManage;
	const standard = list?.standard;

	const open = (row: VendorRow) => {
		setNotice(null);
		if (row.vendor) setSelected(row.vendor.id);
		else if (canManage) setEditing({ vendor: null, prefill: { vendorKey: row.vendorKey, name: row.name, category: "ai_provider" } });
	};

	return (
		<div className="flex flex-col gap-3">
			<p className={MUTED}>{m.VENDORS_HINT}</p>
			{list && !canManage && <p className={MUTED}>{m.VENDORS_READ_ONLY}</p>}
			{list && !list.inventoryRead && <p className="text-xs text-amber-700 dark:text-amber-300">{m.VENDORS_INVENTORY_UNAVAILABLE}</p>}

			{standard && (
				<div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-stone-200 px-3 py-2 text-xs text-stone-700 dark:border-stone-800 dark:text-stone-200">
					<span>
						{standard.version === null ? m.VENDORS_STANDARD_DEFAULT_IN_FORCE : m.VENDORS_STANDARD_IN_FORCE(standard.version, standard.effectiveDate ?? "")}
						{" · "}
						{m.VENDORS_STANDARD_REQUIRES(standard.requirements.map((r) => m.VENDORS_REQUIREMENT_LABELS[r] ?? r).join(", "))}
					</span>
					<Button size="sm" variant="outline" onClick={() => setShowStandard((s) => !s)}>
						{showStandard ? m.VENDORS_STANDARD_HIDE : m.VENDORS_STANDARD_SHOW}
					</Button>
				</div>
			)}
			{showStandard && <ProcurementStandardPanel onChanged={changed} />}

			<div className="flex flex-wrap items-end gap-2">
				<label className="flex min-w-36 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.VENDORS_FILTER_STATUS}
					<select className={SELECT_CLASSES} value={filters.status ?? ""} onChange={(e) => set("status", e.target.value as VendorFilters["status"])}>
						<option value="">{m.VENDORS_FILTER_ANY}</option>
						{DUE_DILIGENCE_STATUSES.map((s) => (
							<option key={s} value={s}>
								{m.VENDORS_DD_STATUS_LABELS[s]}
							</option>
						))}
					</select>
				</label>
				<label className="flex min-w-40 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.VENDORS_FILTER_CATEGORY}
					<select className={SELECT_CLASSES} value={filters.category ?? ""} onChange={(e) => set("category", e.target.value as VendorFilters["category"])}>
						<option value="">{m.VENDORS_FILTER_ANY}</option>
						{VENDOR_CATEGORIES.map((c) => (
							<option key={c} value={c}>
								{m.VENDORS_CATEGORY_LABELS[c]}
							</option>
						))}
					</select>
				</label>
				<label className="flex min-w-40 flex-1 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.VENDORS_FILTER_SEARCH}
					<Input value={filters.q ?? ""} maxLength={100} onChange={(e) => set("q", e.target.value)} />
				</label>
				<label className="flex items-center gap-1 pb-2 text-xs text-stone-600 dark:text-stone-300">
					<input type="checkbox" checked={!!filters.unrecorded} onChange={(e) => set("unrecorded", e.target.checked)} />
					{m.VENDORS_FILTER_UNRECORDED}
				</label>
				{anyFilter && (
					<Button size="sm" variant="outline" onClick={() => setFilters({})}>
						{m.VENDORS_FILTER_CLEAR}
					</Button>
				)}
			</div>

			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-xs text-stone-600 dark:text-stone-300">
					{list ? m.VENDORS_SUMMARY(list.summary.total, list.summary.current, list.summary.expiring, list.summary.missing, list.summary.unrecorded, list.summary.reviewOverdue) : ""}
				</span>
				<div className="flex flex-wrap gap-1">
					{canManage && (
						<Button size="sm" onClick={() => setEditing({ vendor: null })} disabled={!!editing}>
							{m.VENDORS_NEW}
						</Button>
					)}
					{list && (
						<>
							<Button size="sm" variant="outline" asChild>
								<a href={`/api/governance/vendors/export?format=csv${query ? `&${query}` : ""}`} download>
									{m.VENDORS_EXPORT_CSV}
								</a>
							</Button>
							<Button size="sm" variant="outline" asChild>
								<a href={`/api/governance/vendors/export?format=json${query ? `&${query}` : ""}`} download>
									{m.VENDORS_EXPORT_JSON}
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

			{editing && list && (
				<VendorForm
					key={editing.vendor?.id ?? editing.prefill?.vendorKey ?? "new"}
					vendor={editing.vendor}
					prefill={editing.prefill}
					options={list.options}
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
						{m.VENDORS_RETRY}
					</Button>
				</div>
			) : loading && !list ? (
				<p className={MUTED}>{m.VENDORS_LOADING}</p>
			) : list && !list.rows.length ? (
				<p className="rounded-md border border-dashed border-stone-200 p-6 text-center text-sm text-stone-500 dark:border-stone-800 dark:text-stone-400">
					{anyFilter ? m.VENDORS_EMPTY_FILTERED : m.VENDORS_EMPTY}
				</p>
			) : list ? (
				<div className={`overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800 ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
					<table className="w-full text-left text-xs">
						<thead className="bg-stone-50 text-stone-600 dark:bg-stone-900 dark:text-stone-300">
							<tr>
								<th className="px-2 py-1 font-medium">{m.VENDORS_COL_NAME}</th>
								<th className="px-2 py-1 font-medium">{m.VENDORS_COL_CATEGORY}</th>
								<th className="px-2 py-1 font-medium">{m.VENDORS_COL_DUE_DILIGENCE}</th>
								<th className="px-2 py-1 font-medium">{m.VENDORS_COL_GAPS}</th>
								<th className="px-2 py-1 font-medium">{m.VENDORS_COL_RISK}</th>
								<th className="px-2 py-1 font-medium">{m.VENDORS_COL_NEXT_REVIEW}</th>
								<th className="px-2 py-1 font-medium">{m.VENDORS_COL_SYSTEMS}</th>
							</tr>
						</thead>
						<tbody>
							{list.rows.map((r) => (
								<tr
									key={r.vendorKey}
									tabIndex={0}
									onClick={() => open(r)}
									onKeyDown={(e) => e.key === "Enter" && open(r)}
									className={`cursor-pointer border-t border-stone-100 align-top hover:bg-stone-50 dark:border-stone-800 dark:hover:bg-stone-900 ${r.vendor && selected === r.vendor.id ? "bg-stone-50 dark:bg-stone-900" : ""}`}
								>
									<td className="max-w-56 px-2 py-1">
										<div className="truncate text-stone-800 dark:text-stone-100">{r.name}</div>
										{!r.vendor && <div className={MUTED}>{canManage ? m.VENDORS_UNRECORDED_ACTION : m.VENDORS_UNRECORDED}</div>}
										{r.vendor?.material && <Chip tone="warn">{m.VENDORS_MATERIAL}</Chip>}
									</td>
									<td className="px-2 py-1 text-stone-700 dark:text-stone-200">
										{m.VENDORS_CATEGORY_LABELS[r.category]}
										{r.vendor?.professionalService && <div className={MUTED}>{m.VENDORS_PROFESSIONAL_LABELS[r.vendor.professionalService]}</div>}
									</td>
									<td className="px-2 py-1">
										<DueDiligenceChip status={r.assessment.status} />
									</td>
									<td className="max-w-xs px-2 py-1">
										<div className="flex flex-wrap gap-1">
											{r.assessment.failing.slice(0, 4).map((x) => (
												<Chip key={x} tone="bad">
													{m.VENDORS_REQUIREMENT_LABELS[x] ?? x}
												</Chip>
											))}
											{r.assessment.expiring.slice(0, 3).map((x) => (
												<Chip key={x} tone="warn">
													{m.VENDORS_REQUIREMENT_LABELS[x] ?? x}
												</Chip>
											))}
											{r.assessment.failing.length > 4 && <span className={MUTED}>{`+${r.assessment.failing.length - 4}`}</span>}
										</div>
									</td>
									<td className="px-2 py-1 text-stone-700 dark:text-stone-200">{r.vendor?.riskRating ? m.VENDORS_RISK_LABELS[r.vendor.riskRating] : <span className={MUTED}>{m.VENDORS_NOT_RATED}</span>}</td>
									<td className="whitespace-nowrap px-2 py-1">
										{r.vendor?.nextReviewAt ? (
											<span className={r.reviewOverdue ? "text-red-700 dark:text-red-300" : "text-stone-700 dark:text-stone-200"}>{r.vendor.nextReviewAt}</span>
										) : (
											<span className={MUTED}>{m.VENDORS_NEVER_REVIEWED}</span>
										)}
									</td>
									<td className="px-2 py-1 text-stone-700 dark:text-stone-200">{r.vendor?.assetKeys.length ?? 0}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : null}

			{selected && !editing && (
				<VendorDetail
					key={`${selected}-${refresh}`}
					id={selected}
					onClose={() => setSelected(null)}
					onChanged={() => {
						setSelected(null);
						changed();
					}}
					onEdit={(v) => {
						setNotice(null);
						setEditing({ vendor: v });
					}}
				/>
			)}
		</div>
	);
}
