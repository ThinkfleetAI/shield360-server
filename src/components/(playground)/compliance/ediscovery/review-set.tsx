"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { formatDateTime } from "@/utils/date";
import { getRequestHeaders } from "@/utils/api";
import getMessage from "@/constants/messages";
import { api, BASE, errorText, type CaseDetail, type ReviewItem, type ReviewPage } from "@/components/(playground)/compliance/ediscovery/api";

const PAGE_SIZE = 25;
const TAG_TONE: Record<string, string> = {
	responsive: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	not_responsive: "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
	privileged: "bg-violet-50 text-violet-800 ring-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-900",
};
const CUSTOM_TONE = "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900";

function TagBadge({ tag }: { tag: string }) {
	return (
		<span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TAG_TONE[tag] || CUSTOM_TONE}`}>
			{getMessage().EDISCOVERY_TAG_LABEL(tag)}
		</span>
	);
}

function ItemRow({
	item,
	selected,
	onSelect,
	canReview,
	onNote,
}: {
	item: ReviewItem;
	selected: boolean;
	onSelect: (on: boolean) => void;
	canReview: boolean;
	onNote: (note: string) => Promise<void>;
}) {
	const m = getMessage();
	const [shown, setShown] = useState(false);
	const [note, setNote] = useState(item.note || "");
	return (
		<li className="space-y-2 py-3">
			<div className="flex items-start gap-3">
				{canReview ? <input type="checkbox" className="mt-1" checked={selected} onChange={(e) => onSelect(e.target.checked)} /> : null}
				<div className="min-w-0 flex-1 space-y-1">
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-500 dark:text-stone-400">
						<span>{formatDateTime(item.occurredAt)}</span>
						<span>{m.EDISCOVERY_SOURCE_LABEL(item.source)}</span>
						{item.userName || item.hostName ? <span>{item.userName || item.hostName}</span> : null}
						{item.tags.map((t) => (
							<TagBadge key={t} tag={t} />
						))}
					</div>
					{item.missing ? (
						<p className="text-xs text-amber-700 dark:text-amber-400">{m.EDISCOVERY_RECORD_MISSING}</p>
					) : (
						<button type="button" className="text-xs underline text-stone-700 dark:text-stone-300" onClick={() => setShown((s) => !s)}>
							{shown ? m.EDISCOVERY_HIDE_RECORD : m.EDISCOVERY_SHOW_RECORD}
						</button>
					)}
					{shown && !item.missing ? (
						<pre className="max-h-80 overflow-auto rounded-md bg-stone-50 p-2 font-mono text-xs text-stone-800 dark:bg-stone-950 dark:text-stone-200">
							{JSON.stringify(item.record, null, 2)}
						</pre>
					) : null}
					{canReview ? (
						<div className="flex items-start gap-2">
							<Textarea className="min-h-0 text-xs" rows={1} value={note} onChange={(e) => setNote(e.target.value)} placeholder={m.EDISCOVERY_NOTE} />
							<Button size="sm" variant="outline" disabled={note === (item.note || "")} onClick={() => onNote(note)}>
								{m.EDISCOVERY_NOTE_SAVE}
							</Button>
						</div>
					) : item.note ? (
						<p className="text-xs text-stone-600 dark:text-stone-300">{item.note}</p>
					) : null}
				</div>
			</div>
		</li>
	);
}

export default function ReviewSetView({ detail, setId, onBack }: { detail: CaseDetail; setId: string; onBack: () => void }) {
	const m = getMessage();
	const url = `${BASE}/cases/${detail.case.id}/review-sets/${setId}`;
	const closed = detail.case.status === "closed";
	const canReview = detail.canReview && !closed;
	const [page, setPage] = useState(1);
	const [filter, setFilter] = useState("");
	const [data, setData] = useState<ReviewPage | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [selected, setSelected] = useState<string[]>([]);
	const [busy, setBusy] = useState(false);
	const [exportTags, setExportTags] = useState<string[]>([]);

	const load = useCallback(async () => {
		const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
		if (filter === "unreviewed") params.set("unreviewed", "1");
		else if (filter) params.set("tag", filter);
		try {
			setData(await api<ReviewPage>(`${url}?${params}`));
			setError(null);
		} catch (e) {
			setError(errorText(e, m.EDISCOVERY_LOAD_FAILED));
		}
	}, [url, page, filter, m.EDISCOVERY_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	const change = async (body: Record<string, unknown>) => {
		setBusy(true);
		try {
			await api(`${url}/items`, { method: "PATCH", body: JSON.stringify(body) });
			await load();
		} catch (e) {
			toast.error(errorText(e, m.OPERATION_FAILED));
		} finally {
			setBusy(false);
		}
	};

	const exportSet = async () => {
		setBusy(true);
		try {
			const res = await fetch(`${url}/export`, { method: "POST", headers: getRequestHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ tags: exportTags }) });
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as { err?: string };
				throw new Error(body.err || m.EDISCOVERY_EXPORT_FAILED);
			}
			const blob = await res.blob();
			const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") || "")?.[1] || `shield360-ediscovery_${setId}.zip`;
			const href = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = href;
			a.download = name;
			a.click();
			URL.revokeObjectURL(href);
			toast.success(m.EDISCOVERY_EXPORTED(res.headers.get("X-Manifest-SHA256") || ""));
		} catch (e) {
			toast.error(errorText(e, m.EDISCOVERY_EXPORT_FAILED));
		} finally {
			setBusy(false);
		}
	};

	const pages = data ? Math.max(1, Math.ceil(data.matching / PAGE_SIZE)) : 1;
	const pageIds = data?.items.map((i) => i.id) || [];

	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center gap-3">
				<Button size="sm" variant="ghost" onClick={onBack}>
					<ArrowLeft className="mr-1 h-3.5 w-3.5" />
					{m.EDISCOVERY_TAB_REVIEW}
				</Button>
				{data ? (
					<>
						<h3 className="font-semibold text-stone-900 dark:text-stone-100">{data.reviewSet.name}</h3>
						<span className="text-sm text-stone-500 dark:text-stone-400">{m.EDISCOVERY_PROGRESS(data.progress.reviewed, data.progress.total)}</span>
					</>
				) : null}
			</div>

			<div className="flex flex-wrap items-center gap-2 rounded-lg border border-stone-200 bg-white p-3 text-sm dark:border-stone-800 dark:bg-stone-900">
				<select
					className="h-9 rounded-md border border-stone-300 bg-white px-2 text-sm dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
					value={filter}
					onChange={(e) => {
						setFilter(e.target.value);
						setPage(1);
						setSelected([]);
					}}
				>
					<option value="">{m.EDISCOVERY_FILTER_ALL}</option>
					<option value="unreviewed">{m.EDISCOVERY_FILTER_UNREVIEWED}</option>
					{detail.tags.map((t) => (
						<option key={t} value={t}>
							{m.EDISCOVERY_TAG_LABEL(t)} ({(data?.progress.byTag[t] || 0).toLocaleString()})
						</option>
					))}
				</select>
				{canReview ? (
					<>
						<label className="flex items-center gap-1 text-stone-700 dark:text-stone-300">
							<input
								type="checkbox"
								checked={!!pageIds.length && pageIds.every((i) => selected.includes(i))}
								onChange={(e) => setSelected(e.target.checked ? pageIds : [])}
							/>
							{m.EDISCOVERY_SELECT_PAGE}
						</label>
						<span className="text-xs text-stone-500 dark:text-stone-400">{m.EDISCOVERY_SELECTED(selected.length)}</span>
						<span className="text-stone-700 dark:text-stone-300">{m.EDISCOVERY_TAG_AS}</span>
						{detail.tags.map((t) => (
							<Button key={t} size="sm" variant="outline" disabled={!selected.length || busy} onClick={() => change({ itemIds: selected, add: [t] })}>
								{m.EDISCOVERY_TAG_LABEL(t)}
							</Button>
						))}
						<select
							className="h-9 rounded-md border border-stone-300 bg-white px-2 text-sm dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
							value=""
							disabled={!selected.length || busy}
							onChange={(e) => e.target.value && change({ itemIds: selected, remove: [e.target.value] })}
						>
							<option value="">{m.EDISCOVERY_UNTAG}</option>
							{detail.tags.map((t) => (
								<option key={t} value={t}>
									{m.EDISCOVERY_TAG_LABEL(t)}
								</option>
							))}
						</select>
					</>
				) : null}
				{detail.canExport ? (
					<div className="ml-auto flex flex-wrap items-center gap-2">
						<span className="text-xs text-stone-500 dark:text-stone-400">{m.EDISCOVERY_EXPORT_TAGGED}</span>
						{detail.tags.map((t) => (
							<label key={t} className="flex items-center gap-1 text-xs text-stone-700 dark:text-stone-300">
								<input
									type="checkbox"
									checked={exportTags.includes(t)}
									onChange={(e) => setExportTags((l) => (e.target.checked ? [...l, t] : l.filter((x) => x !== t)))}
								/>
								{m.EDISCOVERY_TAG_LABEL(t)}
							</label>
						))}
						<Button size="sm" variant="outline" disabled={busy || !data?.progress.total} onClick={exportSet}>
							<Download className="mr-1.5 h-3.5 w-3.5" />
							{busy ? m.EDISCOVERY_EXPORTING : m.EDISCOVERY_EXPORT}
						</Button>
					</div>
				) : null}
			</div>

			{error ? <p className="text-sm text-red-600 dark:text-red-400">{error}</p> : null}
			{!data && !error ? <IntermediateState type="loading" /> : null}
			{data ? (
				data.items.length ? (
					<div className="rounded-lg border border-stone-200 bg-white px-4 dark:border-stone-800 dark:bg-stone-900">
						<ul className="divide-y divide-stone-100 dark:divide-stone-800">
							{data.items.map((item) => (
								<ItemRow
									key={item.id}
									item={item}
									canReview={canReview}
									selected={selected.includes(item.id)}
									onSelect={(on) => setSelected((l) => (on ? [...l, item.id] : l.filter((x) => x !== item.id)))}
									onNote={(note) => change({ itemIds: [item.id], note })}
								/>
							))}
						</ul>
					</div>
				) : (
					<p className="text-sm text-stone-500 dark:text-stone-400">{data.progress.total ? m.EDISCOVERY_NO_MATCHING_ITEMS : m.EDISCOVERY_EMPTY_SET}</p>
				)
			) : null}

			{data && pages > 1 ? (
				<div className="flex items-center justify-end gap-2 text-sm">
					<Button size="sm" variant="outline" disabled={page <= 1} onClick={() => (setPage((p) => p - 1), setSelected([]))}>
						{m.EDISCOVERY_PREVIOUS}
					</Button>
					<span className="text-stone-600 dark:text-stone-300">{m.EDISCOVERY_PAGE(page, pages)}</span>
					<Button size="sm" variant="outline" disabled={page >= pages} onClick={() => (setPage((p) => p + 1), setSelected([]))}>
						{m.EDISCOVERY_NEXT}
					</Button>
				</div>
			) : null}
		</div>
	);
}
