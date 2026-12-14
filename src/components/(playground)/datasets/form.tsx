"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { MUTED, SECTION_CLASSES, SELECT_CLASSES, callGateway } from "@/components/(playground)/data-gateway/shared";
import { AI_GUARD_KINDS } from "@/lib/platform/collector/ai-guard";
import { DATA_CLASSES } from "@/lib/platform/data-gateway/types";
import { DATASET_PURPOSES, LEGAL_BASES, QUALITY_KEYS, SOURCE_TYPES, type Dataset } from "@/lib/platform/datasets/types";
import { SENSITIVE_ATTRIBUTES } from "@/lib/platform/datasets/naic";
import { classificationLabel } from "@/components/(playground)/data-lineage/labels";
import { LABEL_CLASSES, TEXTAREA_CLASSES, type DatasetList, type DatasetOptions, type Prefill } from "./shared";

// SHIELD: dataset registry — the form that registers a dataset or changes
// one. Presentation only: the route validates every field again, scrubs the
// free text and checks owners, systems and tables against this environment.

type Draft = {
	name: string;
	purpose: string;
	description: string;
	ownerUserId: string;
	sourceType: string;
	origin: string;
	collectionMethod: string;
	collectedFrom: string;
	collectedTo: string;
	license: string;
	legalBasis: string;
	legalNotes: string;
	dataClasses: string[];
	sensitiveKinds: string[];
	specialCategories: boolean;
	quality: Record<string, string>;
	preparation: string;
	qualityExaminedAt: string;
	retention: string;
	version: string;
	checksum: string;
	location: string;
	systemKeys: string[];
	dictionaryTables: string[];
	lineageSources: string;
	externalConsumerData: boolean;
	sensitiveAttributes: string[];
	privacyNotice: string;
	/** "" not recorded, "yes", "no". */
	npiPresent: string;
};

export function draftOf(d: Dataset | null, prefill: Prefill = {}): Draft {
	return {
		name: d?.name ?? prefill.name ?? "",
		purpose: d?.purpose ?? prefill.purpose ?? "training",
		description: d?.description ?? "",
		ownerUserId: d?.ownerUserId ?? "",
		sourceType: d?.sourceType ?? prefill.sourceType ?? "internal",
		origin: d?.origin ?? prefill.origin ?? "",
		collectionMethod: d?.collectionMethod ?? "",
		collectedFrom: d?.collectedFrom ?? "",
		collectedTo: d?.collectedTo ?? "",
		license: d?.license ?? "",
		legalBasis: d?.legalBasis ?? "",
		legalNotes: d?.legalNotes ?? "",
		dataClasses: d?.dataClasses ?? [],
		sensitiveKinds: d?.sensitiveKinds ?? [],
		specialCategories: d?.specialCategories ?? false,
		quality: { ...(d?.quality ?? {}) } as Record<string, string>,
		preparation: d?.preparation ?? "",
		qualityExaminedAt: d?.qualityExaminedAt ?? "",
		retention: d?.retention ?? "",
		version: d?.version ?? "",
		checksum: d?.checksum ?? "",
		location: d?.location ?? "",
		systemKeys: d?.systems.map((s) => s.key) ?? [],
		dictionaryTables: d?.dictionaryTables ?? prefill.dictionaryTables ?? [],
		lineageSources: (d?.lineageSources ?? prefill.lineageSources ?? []).join("\n"),
		externalConsumerData: d?.externalConsumerData ?? false,
		sensitiveAttributes: d?.sensitiveAttributes ?? [],
		privacyNotice: d?.privacyNotice ?? "",
		npiPresent: d?.npiPresent === true ? "yes" : d?.npiPresent === false ? "no" : "",
	};
}

/** The request body: every field, as the route expects it. */
export function bodyOf(draft: Draft) {
	const quality = Object.fromEntries(QUALITY_KEYS.map((k) => [k, draft.quality[k] ?? ""]));
	return {
		...draft,
		ownerUserId: draft.ownerUserId || null,
		legalBasis: draft.legalBasis || null,
		quality,
		npiPresent: draft.npiPresent === "yes" ? true : draft.npiPresent === "no" ? false : null,
		lineageSources: draft.lineageSources
			.split(/[\n,]/)
			.map((s) => s.trim())
			.filter(Boolean),
	};
}

const toggle = (list: string[], value: string) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
	return (
		<label className={LABEL_CLASSES}>
			{label}
			{children}
			{hint && <span className={MUTED}>{hint}</span>}
		</label>
	);
}

function Checks({ label, items, selected, onToggle }: { label: string; items: { value: string; label: string }[]; selected: string[]; onToggle: (v: string) => void }) {
	return (
		<fieldset className="flex flex-col gap-1">
			<legend className="text-xs text-stone-600 dark:text-stone-300">{label}</legend>
			<div className="flex flex-wrap gap-x-3 gap-y-1">
				{items.map((i) => (
					<label key={i.value} className="flex items-center gap-1 text-xs text-stone-700 dark:text-stone-200">
						<input type="checkbox" checked={selected.includes(i.value)} onChange={() => onToggle(i.value)} />
						{i.label}
					</label>
				))}
			</div>
		</fieldset>
	);
}

export default function DatasetForm({
	dataset,
	prefill,
	onSaved,
	onCancel,
}: {
	dataset: Dataset | null;
	prefill?: Prefill;
	onSaved: (saved: Dataset, notice: string) => void;
	onCancel: () => void;
}) {
	const m = getMessage();
	const [draft, setDraft] = useState<Draft>(() => draftOf(dataset, prefill));
	const [options, setOptions] = useState<DatasetOptions | null>(null);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let live = true;
		callGateway<DatasetList>("/api/data-gateway/datasets?options=1")
			.then((list) => live && setOptions(list.options))
			.catch(() => live && setOptions({ systems: [], tables: [], members: [] }));
		return () => {
			live = false;
		};
	}, []);

	const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

	const save = async () => {
		setSaving(true);
		setError(null);
		try {
			if (dataset) {
				const result = await callGateway<{ dataset: Dataset; reproposed: boolean }>(`/api/data-gateway/datasets/${encodeURIComponent(dataset.id)}`, { method: "PATCH", body: JSON.stringify(bodyOf(draft)) });
				onSaved(result.dataset, result.reproposed ? m.DATASETS_REPROPOSED : m.DATASETS_SAVED);
			} else {
				onSaved(await callGateway<Dataset>("/api/data-gateway/datasets", { method: "POST", body: JSON.stringify(bodyOf(draft)) }), m.DATASETS_SAVED);
			}
		} catch (e) {
			setError((e as Error).message || m.DATASETS_SAVE_FAILED);
		} finally {
			setSaving(false);
		}
	};

	// Linked systems and owners the environment no longer offers stay choosable, so a save keeps them.
	const systems = [...(options?.systems ?? [])];
	for (const s of dataset?.systems ?? []) if (!systems.some((o) => o.key === s.key)) systems.push({ key: s.key, name: s.name, type: "" });
	const tables = Array.from(new Set([...(options?.tables ?? []), ...draft.dictionaryTables])).sort();
	const section = (title: string, children: ReactNode) => (
		<fieldset className="flex flex-col gap-2 border-t border-stone-100 pt-3 dark:border-stone-800">
			<legend className="pr-2 text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{title}</legend>
			{children}
		</fieldset>
	);
	const grid = "grid gap-2 sm:grid-cols-2";

	return (
		<section aria-label={dataset ? m.DATASETS_EDIT : m.DATASETS_NEW} className={SECTION_CLASSES}>
			<h3 className="text-sm font-medium text-stone-900 dark:text-stone-100">{dataset ? `${m.DATASETS_EDIT}: ${dataset.name}` : m.DATASETS_NEW}</h3>
			<p className={MUTED}>{m.DATASETS_HINT}</p>
			{section(
				m.DATASETS_SECTION_PURPOSE,
				<div className={grid}>
					<Field label={m.DATASETS_FIELD_NAME}>
						<Input value={draft.name} maxLength={120} onChange={(e) => set("name", e.target.value)} />
					</Field>
					<Field label={m.DATASETS_FIELD_PURPOSE}>
						<select className={SELECT_CLASSES} value={draft.purpose} onChange={(e) => set("purpose", e.target.value)}>
							{DATASET_PURPOSES.map((p) => (
								<option key={p} value={p}>
									{m.DATASETS_PURPOSES[p]}
								</option>
							))}
						</select>
					</Field>
					<Field label={m.DATASETS_FIELD_OWNER}>
						<select className={SELECT_CLASSES} value={draft.ownerUserId} onChange={(e) => set("ownerUserId", e.target.value)} disabled={!options}>
							<option value="">{m.DATASETS_NO_OWNER}</option>
							{(options?.members ?? []).map((p) => (
								<option key={p.id} value={p.id}>
									{p.name}
								</option>
							))}
							{draft.ownerUserId && !(options?.members ?? []).some((p) => p.id === draft.ownerUserId) && <option value={draft.ownerUserId}>{m.DATASETS_OWNER_INACTIVE}</option>}
						</select>
					</Field>
					<Field label={m.DATASETS_FIELD_DESCRIPTION}>
						<Input value={draft.description} maxLength={500} onChange={(e) => set("description", e.target.value)} />
					</Field>
				</div>
			)}
			{section(
				m.DATASETS_SECTION_PROVENANCE,
				<div className={grid}>
					<Field label={m.DATASETS_FIELD_SOURCE_TYPE}>
						<select className={SELECT_CLASSES} value={draft.sourceType} onChange={(e) => set("sourceType", e.target.value)}>
							{SOURCE_TYPES.map((s) => (
								<option key={s} value={s}>
									{m.DATASETS_SOURCE_TYPES[s]}
								</option>
							))}
						</select>
					</Field>
					<Field label={m.DATASETS_FIELD_ORIGIN}>
						<Input value={draft.origin} maxLength={300} onChange={(e) => set("origin", e.target.value)} />
					</Field>
					<Field label={m.DATASETS_FIELD_COLLECTION_METHOD}>
						<Input value={draft.collectionMethod} maxLength={300} onChange={(e) => set("collectionMethod", e.target.value)} />
					</Field>
					<div className="grid grid-cols-2 gap-2">
						<Field label={m.DATASETS_FIELD_COLLECTED_FROM}>
							<Input type="date" value={draft.collectedFrom} onChange={(e) => set("collectedFrom", e.target.value)} />
						</Field>
						<Field label={m.DATASETS_FIELD_COLLECTED_TO}>
							<Input type="date" value={draft.collectedTo} onChange={(e) => set("collectedTo", e.target.value)} />
						</Field>
					</div>
				</div>
			)}
			{section(
				m.DATASETS_SECTION_LEGAL,
				<div className={grid}>
					<Field label={m.DATASETS_FIELD_LICENSE}>
						<Input value={draft.license} maxLength={200} onChange={(e) => set("license", e.target.value)} />
					</Field>
					<Field label={m.DATASETS_FIELD_LEGAL_BASIS}>
						<select className={SELECT_CLASSES} value={draft.legalBasis} onChange={(e) => set("legalBasis", e.target.value)}>
							<option value="">{m.DATASETS_NOT_RECORDED}</option>
							{LEGAL_BASES.map((b) => (
								<option key={b} value={b}>
									{m.DATASETS_LEGAL_BASES[b]}
								</option>
							))}
						</select>
					</Field>
					<div className="sm:col-span-2">
						<Field label={m.DATASETS_FIELD_LEGAL_NOTES} hint={m.DATASETS_FIELD_LEGAL_NOTES_HINT}>
							<Input value={draft.legalNotes} maxLength={500} onChange={(e) => set("legalNotes", e.target.value)} />
						</Field>
					</div>
				</div>
			)}
			{section(
				m.DATASETS_SECTION_CLASSIFICATION,
				<div className="flex flex-col gap-2">
					<Checks label={m.DATASETS_FIELD_CLASSES} items={DATA_CLASSES.map((c) => ({ value: c, label: classificationLabel(c) }))} selected={draft.dataClasses} onToggle={(v) => set("dataClasses", toggle(draft.dataClasses, v))} />
					<Checks label={m.DATASETS_FIELD_KINDS} items={AI_GUARD_KINDS.map((k) => ({ value: k, label: classificationLabel(k) }))} selected={draft.sensitiveKinds} onToggle={(v) => set("sensitiveKinds", toggle(draft.sensitiveKinds, v))} />
					<label className="flex items-center gap-2 text-xs text-stone-700 dark:text-stone-200">
						<input type="checkbox" checked={draft.specialCategories} onChange={(e) => set("specialCategories", e.target.checked)} />
						{m.DATASETS_FIELD_SPECIAL}
					</label>
				</div>
			)}
			{section(
				m.NAIC_DATA_SECTION_FLAGS,
				<div className="flex flex-col gap-2">
					<label className="flex items-center gap-2 text-xs text-stone-700 dark:text-stone-200">
						<input type="checkbox" checked={draft.externalConsumerData} onChange={(e) => set("externalConsumerData", e.target.checked)} />
						{m.NAIC_DATA_FIELD_EXTERNAL_CONSUMER}
					</label>
					<Checks
						label={m.NAIC_DATA_FIELD_SENSITIVE_ATTRIBUTES}
						items={SENSITIVE_ATTRIBUTES.map((a) => ({ value: a, label: m.NAIC_DATA_SENSITIVE_ATTRIBUTE_LABELS[a] ?? a }))}
						selected={draft.sensitiveAttributes}
						onToggle={(v) => set("sensitiveAttributes", toggle(draft.sensitiveAttributes, v))}
					/>
					<div className={grid}>
						<Field label={m.NAIC_DATA_FIELD_PRIVACY_NOTICE} hint={m.NAIC_DATA_FIELD_PRIVACY_NOTICE_HINT}>
							<Input value={draft.privacyNotice} maxLength={500} onChange={(e) => set("privacyNotice", e.target.value)} />
						</Field>
						<Field label={m.NAIC_DATA_FIELD_NPI}>
							<select className={SELECT_CLASSES} value={draft.npiPresent} onChange={(e) => set("npiPresent", e.target.value)}>
								<option value="">{m.NAIC_DATA_NPI_OPTIONS.unknown}</option>
								<option value="yes">{m.NAIC_DATA_NPI_OPTIONS.yes}</option>
								<option value="no">{m.NAIC_DATA_NPI_OPTIONS.no}</option>
							</select>
						</Field>
					</div>
				</div>
			)}
			{section(
				m.DATASETS_SECTION_QUALITY,
				<div className="flex flex-col gap-2">
					<p className={MUTED}>{m.DATASETS_QUALITY_HINT}</p>
					<div className={grid}>
						{QUALITY_KEYS.map((k) => (
							<Field key={k} label={m.DATASETS_QUALITY_LABELS[k]}>
								<textarea className={TEXTAREA_CLASSES} maxLength={1000} value={draft.quality[k] ?? ""} onChange={(e) => set("quality", { ...draft.quality, [k]: e.target.value })} />
							</Field>
						))}
						<Field label={m.DATASETS_FIELD_PREPARATION}>
							<textarea className={TEXTAREA_CLASSES} maxLength={1000} value={draft.preparation} onChange={(e) => set("preparation", e.target.value)} />
						</Field>
						<Field label={m.DATASETS_FIELD_EXAMINED_AT}>
							<Input type="date" value={draft.qualityExaminedAt} onChange={(e) => set("qualityExaminedAt", e.target.value)} />
						</Field>
					</div>
				</div>
			)}
			{section(
				m.DATASETS_SECTION_REFERENCE,
				<div className={grid}>
					<Field label={m.DATASETS_FIELD_RETENTION}>
						<Input value={draft.retention} maxLength={300} onChange={(e) => set("retention", e.target.value)} />
					</Field>
					<Field label={m.DATASETS_FIELD_VERSION}>
						<Input value={draft.version} maxLength={100} onChange={(e) => set("version", e.target.value)} />
					</Field>
					<Field label={m.DATASETS_FIELD_HASH}>
						<Input value={draft.checksum} maxLength={71} spellCheck={false} onChange={(e) => set("checksum", e.target.value)} />
					</Field>
					<Field label={m.DATASETS_FIELD_LOCATION} hint={m.DATASETS_FIELD_LOCATION_HINT}>
						<Input value={draft.location} maxLength={500} spellCheck={false} onChange={(e) => set("location", e.target.value)} />
					</Field>
				</div>
			)}
			{section(
				m.DATASETS_SECTION_LINKS,
				<div className="flex flex-col gap-2">
					{!options ? (
						<p className={MUTED}>{m.DATASETS_LOADING}</p>
					) : (
						<>
							<Checks label={m.DATASETS_FIELD_SYSTEMS} items={systems.map((s) => ({ value: s.key, label: s.name }))} selected={draft.systemKeys} onToggle={(v) => set("systemKeys", toggle(draft.systemKeys, v))} />
							<p className={MUTED}>{systems.length ? m.DATASETS_FIELD_SYSTEMS_HINT : m.DATASETS_NONE}</p>
							{tables.length > 0 && (
								<Checks label={m.DATASETS_FIELD_TABLES} items={tables.map((t) => ({ value: t, label: t }))} selected={draft.dictionaryTables} onToggle={(v) => set("dictionaryTables", toggle(draft.dictionaryTables, v))} />
							)}
						</>
					)}
					<Field label={m.DATASETS_FIELD_SOURCES}>
						<textarea className={TEXTAREA_CLASSES} spellCheck={false} value={draft.lineageSources} onChange={(e) => set("lineageSources", e.target.value)} />
					</Field>
				</div>
			)}
			{error && (
				<p role="alert" className="text-xs text-red-700 dark:text-red-300">
					{error}
				</p>
			)}
			<div className="flex gap-2">
				<Button size="sm" onClick={save} disabled={saving || !draft.name.trim()}>
					{m.DATASETS_SAVE}
				</Button>
				<Button size="sm" variant="outline" onClick={onCancel} disabled={saving}>
					{m.DATASETS_CANCEL}
				</Button>
			</div>
		</section>
	);
}
