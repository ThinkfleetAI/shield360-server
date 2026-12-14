"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { Chip, MUTED, SELECT_CLASSES, callGateway } from "@/components/(playground)/data-gateway/shared";
import { NAIC_ELEMENTS, elementLabel, elementRef, type DictionaryField, type NaicElement } from "@/lib/platform/datasets/naic";
import { cn } from "@/lib/utils";

// SHIELD: NAIC Exhibit D — one dataset's data dictionary: its fields, a row
// that adds one, CSV import (replace or merge) and export. Saving sends the
// whole list; the route validates every field again. Presentation only.

type FieldsView = { fields: DictionaryField[]; canManage: boolean; canExport: boolean };

const BLANK: DictionaryField = { name: "", description: "", dataType: "", source: "", element: null, sensitive: false };
const CELL = "h-7 text-xs";

export default function DataDictionary({ datasetId, onChanged }: { datasetId: string; onChanged?: () => void }) {
	const m = getMessage();
	const [view, setView] = useState<FieldsView | null>(null);
	const [fields, setFields] = useState<DictionaryField[]>([]);
	const [draft, setDraft] = useState<DictionaryField>(BLANK);
	const [mode, setMode] = useState<"replace" | "merge">("merge");
	const [failed, setFailed] = useState<string | null>(null);
	const [dirty, setDirty] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const file = useRef<HTMLInputElement>(null);
	const base = `/api/data-gateway/datasets/${encodeURIComponent(datasetId)}/fields`;

	const load = useCallback(async () => {
		setFailed(null);
		try {
			const v = await callGateway<FieldsView>(base);
			setView(v);
			setFields(v.fields ?? []);
			setDirty(false);
		} catch (e) {
			setFailed((e as Error).message || m.NAIC_DATA_DICTIONARY_FAILED);
		}
	}, [base, m.NAIC_DATA_DICTIONARY_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	const run = async (request: () => Promise<{ fields: DictionaryField[]; imported?: number }>) => {
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			const result = await request();
			setFields(result.fields);
			setDirty(false);
			setNotice(result.imported !== undefined ? m.NAIC_DATA_DICT_IMPORTED(result.imported) : m.NAIC_DATA_DICTIONARY_SAVED);
			onChanged?.();
		} catch (e) {
			setError((e as Error).message || m.NAIC_DATA_DICTIONARY_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const save = () => run(() => callGateway(base, { method: "PUT", body: JSON.stringify({ fields }) }));
	const importCsv = async (f: File | undefined) => {
		if (!f) return;
		const csv = await f.text();
		if (file.current) file.current.value = "";
		await run(() => callGateway(base, { method: "POST", body: JSON.stringify({ csv, mode }) }));
	};
	const change = (next: DictionaryField[]) => {
		setFields(next);
		setDirty(true);
		setNotice(null);
	};
	const add = () => {
		if (!draft.name.trim()) return;
		change([...fields, { ...draft, name: draft.name.trim() }]);
		setDraft(BLANK);
	};

	const heading = <h4 className="text-xs font-medium text-stone-700 dark:text-stone-200">{m.NAIC_DATA_DICTIONARY_TITLE}</h4>;
	if (failed) {
		return (
			<div className="flex flex-col gap-1 border-t border-stone-100 pt-2 dark:border-stone-800">
				{heading}
				<p className="text-xs text-red-700 dark:text-red-300">{failed}</p>
				<Button size="sm" variant="outline" className="self-start" onClick={load}>
					{m.DATA_GATEWAY_RETRY}
				</Button>
			</div>
		);
	}
	if (!view) {
		return (
			<div className="flex flex-col gap-1 border-t border-stone-100 pt-2 dark:border-stone-800">
				{heading}
				<p className={MUTED}>{m.NAIC_DATA_DICTIONARY_LOADING}</p>
			</div>
		);
	}

	const elementSelect = (value: NaicElement | null, onChange: (v: NaicElement | null) => void) => (
		<select aria-label={m.NAIC_DATA_DICT_COL_ELEMENT} className={cn(SELECT_CLASSES, "max-w-48")} value={value ?? ""} onChange={(e) => onChange((e.target.value || null) as NaicElement | null)}>
			<option value="">{m.NAIC_DATA_DICT_NO_ELEMENT}</option>
			{NAIC_ELEMENTS.map((el) => (
				<option key={el} value={el}>{`${elementRef(el)}. ${elementLabel(el)}`}</option>
			))}
		</select>
	);

	return (
		<div className="flex flex-col gap-2 border-t border-stone-100 pt-2 dark:border-stone-800">
			<div className="flex flex-wrap items-center justify-between gap-2">
				{heading}
				{view.canExport && fields.length > 0 && (
					<div className="flex gap-1">
						<Button size="sm" variant="outline" asChild>
							<a href={`${base}/export?format=csv`} download>
								{m.NAIC_DATA_DICT_EXPORT_CSV}
							</a>
						</Button>
						<Button size="sm" variant="outline" asChild>
							<a href={`${base}/export?format=json`} download>
								{m.NAIC_DATA_DICT_EXPORT_JSON}
							</a>
						</Button>
					</div>
				)}
			</div>
			<p className={MUTED}>{m.NAIC_DATA_DICTIONARY_HINT}</p>
			{!fields.length && !view.canManage ? (
				<p className={MUTED}>{m.NAIC_DATA_DICTIONARY_EMPTY}</p>
			) : (
				<div className="overflow-x-auto">
					<table className="w-full text-left text-xs">
						<thead className="text-stone-600 dark:text-stone-300">
							<tr>
								<th className="px-2 py-1 font-medium">{m.NAIC_DATA_DICT_COL_NAME}</th>
								<th className="px-2 py-1 font-medium">{m.NAIC_DATA_DICT_COL_DESCRIPTION}</th>
								<th className="px-2 py-1 font-medium">{m.NAIC_DATA_DICT_COL_TYPE}</th>
								<th className="px-2 py-1 font-medium">{m.NAIC_DATA_DICT_COL_SOURCE}</th>
								<th className="px-2 py-1 font-medium">{m.NAIC_DATA_DICT_COL_ELEMENT}</th>
								<th className="px-2 py-1 font-medium">{m.NAIC_DATA_DICT_COL_SENSITIVE}</th>
								{view.canManage && <th className="px-2 py-1" />}
							</tr>
						</thead>
						<tbody>
							{fields.map((f, i) => (
								<tr key={f.name} className="border-t border-stone-100 align-top dark:border-stone-800">
									<td className="px-2 py-1 font-mono text-stone-800 dark:text-stone-100">{f.name}</td>
									<td className="max-w-[16rem] px-2 py-1 text-stone-700 dark:text-stone-200">{f.description}</td>
									<td className="px-2 py-1 text-stone-700 dark:text-stone-200">{f.dataType}</td>
									<td className="px-2 py-1 text-stone-700 dark:text-stone-200">{f.source}</td>
									<td className="px-2 py-1">
										{view.canManage
											? elementSelect(f.element, (v) => change(fields.map((x, j) => (j === i ? { ...x, element: v } : x))))
											: f.element
												? `${elementRef(f.element)}. ${elementLabel(f.element)}`
												: ""}
									</td>
									<td className="px-2 py-1">
										{view.canManage ? (
											<input
												type="checkbox"
												aria-label={`${m.NAIC_DATA_DICT_COL_SENSITIVE}: ${f.name}`}
												checked={f.sensitive}
												onChange={(e) => change(fields.map((x, j) => (j === i ? { ...x, sensitive: e.target.checked } : x)))}
											/>
										) : (
											f.sensitive && <Chip tone="warn">{m.NAIC_DATA_DICT_COL_SENSITIVE}</Chip>
										)}
									</td>
									{view.canManage && (
										<td className="px-2 py-1">
											<Button size="sm" variant="outline" disabled={busy} onClick={() => change(fields.filter((_, j) => j !== i))}>
												{m.NAIC_DATA_REMOVE}
											</Button>
										</td>
									)}
								</tr>
							))}
							{view.canManage && (
								<tr className="border-t border-stone-100 align-top dark:border-stone-800">
									<td className="px-2 py-1">
										<Input aria-label={m.NAIC_DATA_DICT_COL_NAME} className={CELL} value={draft.name} maxLength={128} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
									</td>
									<td className="px-2 py-1">
										<Input aria-label={m.NAIC_DATA_DICT_COL_DESCRIPTION} className={CELL} value={draft.description} maxLength={500} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
									</td>
									<td className="px-2 py-1">
										<Input aria-label={m.NAIC_DATA_DICT_COL_TYPE} className={CELL} value={draft.dataType} maxLength={40} onChange={(e) => setDraft({ ...draft, dataType: e.target.value })} />
									</td>
									<td className="px-2 py-1">
										<Input aria-label={m.NAIC_DATA_DICT_COL_SOURCE} className={CELL} value={draft.source} maxLength={200} onChange={(e) => setDraft({ ...draft, source: e.target.value })} />
									</td>
									<td className="px-2 py-1">{elementSelect(draft.element, (v) => setDraft({ ...draft, element: v }))}</td>
									<td className="px-2 py-1">
										<input type="checkbox" aria-label={m.NAIC_DATA_DICT_COL_SENSITIVE} checked={draft.sensitive} onChange={(e) => setDraft({ ...draft, sensitive: e.target.checked })} />
									</td>
									<td className="px-2 py-1">
										<Button size="sm" variant="outline" disabled={busy || !draft.name.trim() || fields.some((f) => f.name.toLowerCase() === draft.name.trim().toLowerCase())} onClick={add}>
											{m.NAIC_DATA_DICT_ADD}
										</Button>
									</td>
								</tr>
							)}
						</tbody>
					</table>
				</div>
			)}
			{error && (
				<p role="alert" className="text-xs text-red-700 dark:text-red-300">
					{error}
				</p>
			)}
			{notice && (
				<p role="status" className="text-xs text-emerald-700 dark:text-emerald-300">
					{notice}
				</p>
			)}
			{view.canManage && (
				<div className="flex flex-wrap items-center gap-2">
					{dirty && (
						<>
							<Button size="sm" disabled={busy} onClick={save}>
								{m.DATASETS_SAVE}
							</Button>
							<Button size="sm" variant="outline" disabled={busy} onClick={load}>
								{m.DATASETS_CANCEL}
							</Button>
							<span className={MUTED}>{m.NAIC_DATA_UNSAVED}</span>
						</>
					)}
					<select aria-label={m.NAIC_DATA_DICT_IMPORT} className={cn(SELECT_CLASSES, "max-w-48")} value={mode} disabled={busy || dirty} onChange={(e) => setMode(e.target.value as "replace" | "merge")}>
						{(["merge", "replace"] as const).map((v) => (
							<option key={v} value={v}>
								{m.NAIC_DATA_DICT_IMPORT_MODES[v]}
							</option>
						))}
					</select>
					<Button size="sm" variant="outline" disabled={busy || dirty} onClick={() => file.current?.click()}>
						{m.NAIC_DATA_DICT_IMPORT}
					</Button>
					<input ref={file} type="file" accept=".csv,text/csv" className="hidden" data-testid="dictionary-csv" onChange={(e) => importCsv(e.target.files?.[0])} />
					<span className={MUTED}>{m.NAIC_DATA_DICT_IMPORT_HINT}</span>
				</div>
			)}
		</div>
	);
}
