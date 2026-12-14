"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { Chip, MUTED, SELECT_CLASSES, callGateway } from "@/components/(playground)/data-gateway/shared";
import { NAIC_ELEMENTS, NAIC_USES, elementLabel, elementRef, type DataElementTag, type ElementInput, type NaicElement, type NaicUse } from "@/lib/platform/datasets/naic";
import { LABEL_CLASSES, TEXTAREA_CLASSES } from "./shared";

// SHIELD: NAIC Exhibit D — one dataset's data element tags: the list, and a
// form that adds or changes one. Saving sends the whole list; the route
// validates every tag again, checks the AI system against the dataset's links
// and the vendor against the AI inventory. Presentation only.

type ElementsView = {
	elements: DataElementTag[];
	systems: { key: string; name: string }[];
	vendors: { key: string; name: string }[];
	canManage: boolean;
};

type Draft = { element: NaicElement; otherLabel: string; assetKey: string; uses: NaicUse[]; usage: string; outputUse: string; internalSource: string; vendorName: string; vendorKey: string; lines: string };

const EMPTY: Draft = { element: "aerial_imagery", otherLabel: "", assetKey: "", uses: ["operational"], usage: "", outputUse: "", internalSource: "", vendorName: "", vendorKey: "", lines: "" };

const draftOf = (t: ElementInput): Draft => ({ ...t, vendorKey: t.vendorKey ?? "", lines: t.linesOfBusiness.join(", ") });

/** A draft as the route reads it. */
export function tagOf(d: Draft): ElementInput {
	return {
		element: d.element,
		otherLabel: d.element === "other" ? d.otherLabel.trim() : "",
		assetKey: d.assetKey,
		uses: d.uses,
		usage: d.usage.trim(),
		outputUse: d.outputUse.trim(),
		internalSource: d.internalSource.trim(),
		vendorName: d.vendorName.trim(),
		vendorKey: d.vendorKey || null,
		linesOfBusiness: d.lines
			.split(/[,;\n]/)
			.map((l) => l.trim())
			.filter(Boolean),
	};
}

const strip = ({ id: _id, datasetId: _dataset, ...rest }: DataElementTag): ElementInput => rest;

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
	return (
		<label className={LABEL_CLASSES}>
			{label}
			{children}
			{hint && <span className={MUTED}>{hint}</span>}
		</label>
	);
}

export default function NaicElements({ datasetId, onChanged }: { datasetId: string; onChanged?: () => void }) {
	const m = getMessage();
	const [view, setView] = useState<ElementsView | null>(null);
	const [list, setList] = useState<ElementInput[]>([]);
	const [failed, setFailed] = useState<string | null>(null);
	const [editing, setEditing] = useState<{ index: number; draft: Draft } | null>(null);
	const [dirty, setDirty] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const path = `/api/data-gateway/datasets/${encodeURIComponent(datasetId)}/elements`;

	const load = useCallback(async () => {
		setFailed(null);
		try {
			const v = await callGateway<ElementsView>(path);
			setView({ ...v, elements: v.elements ?? [], systems: v.systems ?? [], vendors: v.vendors ?? [] });
			setList((v.elements ?? []).map(strip));
			setDirty(false);
		} catch (e) {
			setFailed((e as Error).message || m.NAIC_DATA_ELEMENTS_FAILED);
		}
	}, [path, m.NAIC_DATA_ELEMENTS_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	const save = async () => {
		setSaving(true);
		setError(null);
		setNotice(null);
		try {
			const result = await callGateway<{ elements: DataElementTag[] }>(path, { method: "PUT", body: JSON.stringify({ elements: list }) });
			setList(result.elements.map(strip));
			setDirty(false);
			setNotice(m.NAIC_DATA_ELEMENTS_SAVED);
			onChanged?.();
		} catch (e) {
			setError((e as Error).message || m.NAIC_DATA_ELEMENTS_SAVE_FAILED);
		} finally {
			setSaving(false);
		}
	};

	const apply = () => {
		if (!editing) return;
		const tag = tagOf(editing.draft);
		setList((l) => (editing.index < 0 ? [...l, tag] : l.map((t, i) => (i === editing.index ? tag : t))));
		setEditing(null);
		setDirty(true);
		setNotice(null);
	};
	const remove = (index: number) => {
		setList((l) => l.filter((_, i) => i !== index));
		setDirty(true);
		setNotice(null);
	};

	const heading = <h4 className="text-xs font-medium text-stone-700 dark:text-stone-200">{m.NAIC_DATA_ELEMENTS_TITLE}</h4>;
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
				<p className={MUTED}>{m.NAIC_DATA_ELEMENTS_LOADING}</p>
			</div>
		);
	}

	const systemName = (key: string) => (key ? view.systems.find((s) => s.key === key)?.name ?? key : m.NAIC_DATA_ALL_SYSTEMS);
	const d = editing?.draft;
	const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setEditing((e) => (e ? { ...e, draft: { ...e.draft, [key]: value } } : e));
	const grid = "grid gap-2 sm:grid-cols-2";

	return (
		<div className="flex flex-col gap-2 border-t border-stone-100 pt-2 dark:border-stone-800">
			{heading}
			<p className={MUTED}>{m.NAIC_DATA_ELEMENTS_HINT}</p>
			{!list.length ? (
				<p className={MUTED}>{m.NAIC_DATA_ELEMENTS_EMPTY}</p>
			) : (
				<div className="overflow-x-auto">
					<table className="w-full text-left text-xs">
						<thead className="text-stone-600 dark:text-stone-300">
							<tr>
								<th className="px-2 py-1 font-medium">{m.NAIC_DATA_COL_ELEMENT}</th>
								<th className="px-2 py-1 font-medium">{m.NAIC_DATA_COL_SYSTEM}</th>
								<th className="px-2 py-1 font-medium">{m.NAIC_DATA_COL_USES}</th>
								<th className="px-2 py-1 font-medium">{m.NAIC_DATA_COL_SOURCE}</th>
								<th className="px-2 py-1 font-medium">{m.NAIC_DATA_COL_LINES}</th>
								{view.canManage && <th className="px-2 py-1" />}
							</tr>
						</thead>
						<tbody>
							{list.map((t, i) => (
								<tr key={`${t.element}-${t.otherLabel}-${t.assetKey}`} className="border-t border-stone-100 align-top dark:border-stone-800">
									<td className="max-w-[16rem] px-2 py-1 text-stone-800 dark:text-stone-100">{`${elementRef(t.element)}. ${elementLabel(t.element, t.otherLabel)}`}</td>
									<td className="px-2 py-1 text-stone-700 dark:text-stone-200">{systemName(t.assetKey)}</td>
									<td className="px-2 py-1">
										<div className="flex flex-wrap gap-1">
											{t.uses.map((u) => (
												<Chip key={u}>{m.NAIC_DATA_USE_LABELS[u]}</Chip>
											))}
										</div>
									</td>
									<td className="max-w-56 px-2 py-1 text-stone-700 dark:text-stone-200">
										{t.internalSource && <div>{`${m.NAIC_DATA_INTERNAL}: ${t.internalSource}`}</div>}
										{(t.vendorName || t.vendorKey) && <div>{`${m.NAIC_DATA_THIRD_PARTY}: ${t.vendorName || t.vendorKey}`}</div>}
									</td>
									<td className="px-2 py-1 text-stone-700 dark:text-stone-200">{t.linesOfBusiness.length ? t.linesOfBusiness.join(", ") : <span className={MUTED}>{m.NAIC_DATA_EVERY_LINE}</span>}</td>
									{view.canManage && (
										<td className="whitespace-nowrap px-2 py-1">
											<Button size="sm" variant="outline" disabled={!!editing || saving} onClick={() => setEditing({ index: i, draft: draftOf(t) })}>
												{m.DATASETS_EDIT}
											</Button>{" "}
											<Button size="sm" variant="outline" disabled={!!editing || saving} onClick={() => remove(i)}>
												{m.NAIC_DATA_REMOVE}
											</Button>
										</td>
									)}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			{view.canManage && !view.systems.length && <p className={MUTED}>{m.NAIC_DATA_ELEMENTS_NO_SYSTEMS}</p>}
			{view.canManage && d && (
				<fieldset aria-label={m.NAIC_DATA_ELEMENTS_ADD} className="flex flex-col gap-2 border-t border-dashed border-stone-200 pt-2 dark:border-stone-800">
					<div className={grid}>
						<Field label={m.NAIC_DATA_FIELD_ELEMENT}>
							<select className={SELECT_CLASSES} value={d.element} onChange={(e) => set("element", e.target.value as NaicElement)}>
								{NAIC_ELEMENTS.map((el) => (
									<option key={el} value={el}>{`${elementRef(el)}. ${elementLabel(el)}`}</option>
								))}
							</select>
						</Field>
						{d.element === "other" ? (
							<Field label={m.NAIC_DATA_FIELD_OTHER_LABEL}>
								<Input value={d.otherLabel} maxLength={120} onChange={(e) => set("otherLabel", e.target.value)} />
							</Field>
						) : (
							<span />
						)}
						<Field label={m.NAIC_DATA_FIELD_SYSTEM}>
							<select className={SELECT_CLASSES} value={d.assetKey} onChange={(e) => set("assetKey", e.target.value)}>
								<option value="">{m.NAIC_DATA_ALL_SYSTEMS}</option>
								{view.systems.map((s) => (
									<option key={s.key} value={s.key}>
										{s.name}
									</option>
								))}
							</select>
						</Field>
						<fieldset className="flex flex-col gap-1">
							<legend className="text-xs text-stone-600 dark:text-stone-300">{m.NAIC_DATA_FIELD_USES}</legend>
							<div className="flex flex-wrap gap-x-3 gap-y-1">
								{NAIC_USES.map((u) => (
									<label key={u} className="flex items-center gap-1 text-xs text-stone-700 dark:text-stone-200">
										<input type="checkbox" checked={d.uses.includes(u)} onChange={() => set("uses", d.uses.includes(u) ? d.uses.filter((x) => x !== u) : [...d.uses, u])} />
										{m.NAIC_DATA_USE_LABELS[u]}
									</label>
								))}
							</div>
						</fieldset>
						<Field label={m.NAIC_DATA_FIELD_USAGE}>
							<textarea className={TEXTAREA_CLASSES} maxLength={1000} value={d.usage} onChange={(e) => set("usage", e.target.value)} />
						</Field>
						<Field label={m.NAIC_DATA_FIELD_OUTPUT_USE}>
							<textarea className={TEXTAREA_CLASSES} maxLength={1000} value={d.outputUse} onChange={(e) => set("outputUse", e.target.value)} />
						</Field>
						<Field label={m.NAIC_DATA_FIELD_INTERNAL_SOURCE}>
							<Input value={d.internalSource} maxLength={300} onChange={(e) => set("internalSource", e.target.value)} />
						</Field>
						<Field label={m.NAIC_DATA_FIELD_VENDOR_NAME}>
							<Input value={d.vendorName} maxLength={200} onChange={(e) => set("vendorName", e.target.value)} />
						</Field>
						<Field label={m.NAIC_DATA_FIELD_VENDOR_KEY}>
							<select className={SELECT_CLASSES} value={d.vendorKey} onChange={(e) => set("vendorKey", e.target.value)}>
								<option value="">{m.NAIC_DATA_NO_VENDOR_KEY}</option>
								{view.vendors.map((v) => (
									<option key={v.key} value={v.key}>
										{v.name}
									</option>
								))}
								{d.vendorKey && !view.vendors.some((v) => v.key === d.vendorKey) && <option value={d.vendorKey}>{d.vendorKey}</option>}
							</select>
						</Field>
						<Field label={m.NAIC_DATA_FIELD_LINES} hint={m.NAIC_DATA_FIELD_LINES_HINT}>
							<Input value={d.lines} maxLength={1700} onChange={(e) => set("lines", e.target.value)} />
						</Field>
					</div>
					<div className="flex gap-2">
						<Button size="sm" onClick={apply} disabled={!d.uses.length || (d.element === "other" && !d.otherLabel.trim()) || !(d.internalSource.trim() || d.vendorName.trim() || d.vendorKey)}>
							{m.NAIC_DATA_DONE}
						</Button>
						<Button size="sm" variant="outline" onClick={() => setEditing(null)}>
							{m.DATASETS_CANCEL}
						</Button>
					</div>
				</fieldset>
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
					<Button size="sm" variant="outline" disabled={!!editing || saving} onClick={() => setEditing({ index: -1, draft: { ...EMPTY } })}>
						{m.NAIC_DATA_ELEMENTS_ADD}
					</Button>
					{dirty && (
						<>
							<Button size="sm" disabled={!!editing || saving} onClick={save}>
								{m.DATASETS_SAVE}
							</Button>
							<Button size="sm" variant="outline" disabled={saving} onClick={load}>
								{m.DATASETS_CANCEL}
							</Button>
							<span className={MUTED}>{m.NAIC_DATA_UNSAVED}</span>
						</>
					)}
				</div>
			)}
		</div>
	);
}
