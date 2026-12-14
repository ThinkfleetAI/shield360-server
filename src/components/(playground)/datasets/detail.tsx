"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { Chip, MUTED, SECTION_CLASSES, callGateway } from "@/components/(playground)/data-gateway/shared";
import { classificationLabel } from "@/components/(playground)/data-lineage/labels";
import { nodeId } from "@/lib/platform/data-lineage/types";
import { QUALITY_KEYS, type Dataset, type DatasetAction } from "@/lib/platform/datasets/types";
import type { DatasetDetail as Detail } from "./shared";
import DataDictionary from "./data-dictionary";
import NaicElements from "./naic-elements";

// SHIELD: dataset registry — one dataset: what is recorded, what it lacks,
// its history, and the steps open to the caller (the route checks again:
// nobody approves a dataset they proposed).

const STATUS_TONE = { proposed: "warn", approved: "ok", retired: "neutral" } as const;

export function StatusChip({ status }: { status: Dataset["status"] }) {
	return <Chip tone={STATUS_TONE[status]}>{getMessage().DATASETS_STATUSES[status] ?? status}</Chip>;
}

export function MissingChips({ dataset }: { dataset: Dataset }) {
	const m = getMessage();
	if (!dataset.missing.length) return <Chip tone="ok">{m.DATASETS_COMPLETE}</Chip>;
	return (
		<span className="flex flex-wrap gap-1" title={m.DATASETS_MISSING(dataset.missing.map((i) => m.DATASET_MISSING_LABELS[i] ?? i).join(", "))}>
			{dataset.missing.map((i) => (
				<Chip key={i} tone="warn">
					{m.DATASET_MISSING_LABELS[i] ?? i}
				</Chip>
			))}
		</span>
	);
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "");

export default function DatasetDetail({ id, onEdit, onChanged, onClose }: { id: string; onEdit: (d: Dataset) => void; onChanged: () => void; onClose: () => void }) {
	const m = getMessage();
	const [detail, setDetail] = useState<Detail | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		setFailed(null);
		try {
			setDetail(await callGateway<Detail>(`/api/data-gateway/datasets/${encodeURIComponent(id)}`));
		} catch (e) {
			setFailed((e as Error).message || m.DATASETS_LOAD_FAILED);
		}
	}, [id, m.DATASETS_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	const step = async (action: DatasetAction) => {
		setBusy(true);
		setError(null);
		try {
			await callGateway(`/api/data-gateway/datasets/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify({ action }) });
			await load();
			onChanged();
		} catch (e) {
			setError((e as Error).message || m.DATASETS_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const remove = async () => {
		if (typeof window !== "undefined" && !window.confirm(m.DATASETS_DELETE_CONFIRM)) return;
		setBusy(true);
		setError(null);
		try {
			await callGateway(`/api/data-gateway/datasets/${encodeURIComponent(id)}`, { method: "DELETE" });
			onChanged();
			onClose();
		} catch (e) {
			setError((e as Error).message || m.DATASETS_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	if (failed) {
		return (
			<section className={SECTION_CLASSES}>
				<p className="text-sm text-red-700 dark:text-red-300">{failed}</p>
				<div className="flex gap-2">
					<Button size="sm" variant="outline" onClick={load}>
						{m.DATA_GATEWAY_RETRY}
					</Button>
					<Button size="sm" variant="outline" onClick={onClose}>
						{m.DATASETS_CLOSE}
					</Button>
				</div>
			</section>
		);
	}
	if (!detail) return <p className={MUTED}>{m.DATASETS_LOADING}</p>;

	const d = detail.dataset;
	const name = (userId: string | null) => (userId ? detail.people[userId] ?? userId : "");
	const none = <span className={MUTED}>{m.DATASETS_NOT_RECORDED}</span>;
	const row = (label: string, value: ReactNode) => (
		<div className="grid grid-cols-1 gap-1 py-1 text-xs sm:grid-cols-[12rem_1fr] sm:gap-2">
			<div className="text-stone-500 dark:text-stone-400">{label}</div>
			<div className="flex min-w-0 flex-wrap gap-1 wrap-break-word text-stone-800 dark:text-stone-100">{value}</div>
		</div>
	);
	const text = (v: string) => (v.trim() ? v : none);
	const deletable = d.status === "proposed" && !detail.events.some((e) => e.action === "approve");

	return (
		<section aria-label={d.name} className={SECTION_CLASSES}>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex min-w-0 items-center gap-2">
					<h3 className="truncate text-sm font-medium text-stone-900 dark:text-stone-100">{d.name}</h3>
					<StatusChip status={d.status} />
				</div>
				<div className="flex flex-wrap gap-1">
					{detail.actions.map((a) => (
						<Button key={a} size="sm" variant={a === "approve" ? "default" : "outline"} disabled={busy} onClick={() => step(a)}>
							{m.DATASETS_ACTIONS[a]}
						</Button>
					))}
					{detail.canManage && d.status !== "retired" && (
						<Button size="sm" variant="outline" disabled={busy} onClick={() => onEdit(d)}>
							{m.DATASETS_EDIT}
						</Button>
					)}
					{detail.canManage && deletable && (
						<Button size="sm" variant="outline" disabled={busy} onClick={remove}>
							{m.DATASETS_DELETE}
						</Button>
					)}
					<Button size="sm" variant="outline" onClick={onClose}>
						{m.DATASETS_CLOSE}
					</Button>
				</div>
			</div>
			{detail.canManage && d.status === "proposed" && !detail.actions.includes("approve") && <p className={MUTED}>{m.DATASETS_SELF_APPROVAL_HINT}</p>}
			{error && (
				<p role="alert" className="text-xs text-red-700 dark:text-red-300">
					{error}
				</p>
			)}
			{row(m.DATASETS_COL_GOVERNED, <MissingChips dataset={d} />)}
			{row(m.DATASETS_FIELD_PURPOSE, `${m.DATASETS_PURPOSES[d.purpose]} · ${m.DATASETS_USAGES[d.usage]}`)}
			{d.description && row(m.DATASETS_FIELD_DESCRIPTION, d.description)}
			{row(m.DATASETS_FIELD_OWNER, d.ownerUserId ? name(d.ownerUserId) : <span className={MUTED}>{m.DATASETS_NO_OWNER}</span>)}
			{row(m.DATASETS_FIELD_SOURCE_TYPE, m.DATASETS_SOURCE_TYPES[d.sourceType])}
			{row(m.DATASETS_FIELD_ORIGIN, text(d.origin))}
			{row(m.DATASETS_FIELD_COLLECTION_METHOD, text(d.collectionMethod))}
			{row(`${m.DATASETS_FIELD_COLLECTED_FROM} – ${m.DATASETS_FIELD_COLLECTED_TO}`, d.collectedFrom || d.collectedTo ? `${d.collectedFrom ?? ""} – ${d.collectedTo ?? ""}` : none)}
			{row(m.DATASETS_FIELD_LICENSE, text(d.license))}
			{row(m.DATASETS_FIELD_LEGAL_BASIS, d.legalBasis ? m.DATASETS_LEGAL_BASES[d.legalBasis] : none)}
			{d.legalNotes && row(m.DATASETS_FIELD_LEGAL_NOTES, d.legalNotes)}
			{row(
				m.DATASETS_COL_CLASSES,
				d.dataClasses.length || d.sensitiveKinds.length ? (
					<>
						{d.dataClasses.map((c) => (
							<Chip key={c}>{classificationLabel(c)}</Chip>
						))}
						{d.sensitiveKinds.map((k) => (
							<Chip key={k} tone="warn">
								{classificationLabel(k)}
							</Chip>
						))}
						{d.personalData && <Chip tone="warn">{m.DATASETS_PERSONAL_DATA}</Chip>}
						{d.specialCategories && <Chip tone="bad">{m.DATASETS_SPECIAL_CATEGORIES}</Chip>}
					</>
				) : (
					none
				)
			)}
			{QUALITY_KEYS.map((k) => row(m.DATASETS_QUALITY_LABELS[k], text(d.quality[k] ?? "")))}
			{row(m.DATASETS_FIELD_PREPARATION, text(d.preparation))}
			{row(m.DATASETS_FIELD_EXAMINED_AT, d.qualityExaminedAt ?? none)}
			{row(m.DATASETS_FIELD_RETENTION, text(d.retention))}
			{/* SHIELD: NAIC — consumer data flags and Exhibit B 3i privacy. */}
			{row(m.NAIC_DATA_FLAG_EXTERNAL_CONSUMER, d.externalConsumerData ? <Chip tone="warn">{m.NAIC_DATA_YES}</Chip> : m.NAIC_DATA_NO)}
			{row(
				m.NAIC_DATA_FIELD_SENSITIVE_ATTRIBUTES,
				d.sensitiveAttributes.length
					? d.sensitiveAttributes.map((a) => (
							<Chip key={a} tone="bad">
								{m.NAIC_DATA_SENSITIVE_ATTRIBUTE_LABELS[a] ?? a}
							</Chip>
						))
					: none
			)}
			{row(m.NAIC_DATA_FIELD_PRIVACY_NOTICE, text(d.privacyNotice))}
			{row(m.NAIC_DATA_FIELD_NPI, m.NAIC_DATA_NPI_OPTIONS[d.npiPresent === null ? "unknown" : d.npiPresent ? "yes" : "no"])}
			{row(m.DATASETS_FIELD_VERSION, text(d.version))}
			{row(m.DATASETS_FIELD_HASH, d.checksum ? <code className="break-all text-[11px]">{d.checksum}</code> : none)}
			{row(m.DATASETS_FIELD_LOCATION, text(d.location))}
			{row(m.DATASETS_FIELD_SYSTEMS, d.systems.length ? d.systems.map((s) => <Chip key={s.key}>{s.name}</Chip>) : none)}
			{d.dictionaryTables.length > 0 && row(m.DATASETS_FIELD_TABLES, d.dictionaryTables.map((t) => <Chip key={t}>{t}</Chip>))}
			{d.lineageSources.length > 0 && row(m.DATASETS_FIELD_SOURCES, d.lineageSources.map((s) => <Chip key={s}>{s}</Chip>))}
			{d.status !== "retired" && d.systems.length > 0 && (
				<Link className="text-xs text-stone-700 underline dark:text-stone-300" href={`/compliance/data-lineage?source=${encodeURIComponent(nodeId({ type: "registered_dataset", name: d.name }))}`}>
					{m.DATASETS_SHOW_LINEAGE}
				</Link>
			)}
			<div className="flex flex-wrap gap-x-4 text-xs text-stone-500 dark:text-stone-400">
				{d.proposedByUserId && <span>{m.DATASETS_PROPOSED_BY(name(d.proposedByUserId))}</span>}
				{d.approvedByUserId && d.approvedAt && <span>{m.DATASETS_APPROVED_BY(name(d.approvedByUserId), day(d.approvedAt))}</span>}
			</div>
			<NaicElements datasetId={d.id} onChanged={load} />
			<DataDictionary datasetId={d.id} onChanged={load} />
			<div className="flex flex-col gap-1 border-t border-stone-100 pt-2 dark:border-stone-800">
				<h4 className="text-xs font-medium text-stone-700 dark:text-stone-200">{m.DATASETS_HISTORY}</h4>
				<ol className="flex flex-col gap-1">
					{detail.events.map((e) => (
						<li key={e.id} className="text-xs text-stone-600 dark:text-stone-300">
							{`${new Date(e.createdAt).toLocaleString()} · ${m.DATASETS_EVENT_ACTIONS[e.action] ?? e.action} · ${name(e.actorUserId)}`}
							{e.changed.length > 0 && <span className={MUTED}>{` · ${m.DATASETS_EVENT_CHANGED(e.changed.join(", "))}`}</span>}
						</li>
					))}
				</ol>
			</div>
		</section>
	);
}
