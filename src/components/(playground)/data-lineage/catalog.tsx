"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { Chip, MUTED, SELECT_CLASSES, callGateway } from "@/components/(playground)/data-gateway/shared";
import { ENFORCEMENT_CHANNEL_KEYS, SENSITIVITY_LEVELS, type CatalogEntry, type CatalogReport } from "@/lib/platform/data-lineage/catalog-model";
import { classificationLabel } from "./labels";
import type { Period } from "./lineage";

// SHIELD: data classification catalog — one row per data class and per kind
// of sensitive data: owner, sensitivity, handling, where it was seen. Owners,
// sensitivity and descriptions are edited here (the route checks the
// permission again); handling is the enforcement policy's, linked, not set.

type Draft = { owner: string; sensitivity: string; description: string };

const ACTION_TONE = { off: "neutral", warn: "warn", mask: "ok", block: "ok" } as const;

function Handling({ entry }: { entry: CatalogEntry }) {
	const m = getMessage();
	if (entry.handling) {
		return (
			<div className="flex flex-wrap gap-1">
				{ENFORCEMENT_CHANNEL_KEYS.map((channel) => {
					const action = entry.handling?.[channel] ?? "off";
					return (
						<Chip key={channel} tone={ACTION_TONE[action]}>
							{`${m.DATA_CATALOG_CHANNELS[channel]}: ${m.DATA_CATALOG_ACTIONS[action] ?? action}`}
						</Chip>
					);
				})}
			</div>
		);
	}
	if (entry.gateway) {
		return (
			<div className="flex flex-col gap-1">
				<span className="text-stone-800 dark:text-stone-100">{m.DATA_CATALOG_GATEWAY_DEFAULTS[entry.gateway.default]}</span>
				<span className={MUTED}>{m.DATA_CATALOG_GATEWAY_SUMMARY(entry.gateway.columns, entry.gateway.clear, entry.gateway.masked)}</span>
			</div>
		);
	}
	return null;
}

function Row({ entry, canManage, onSaved, onShowLineage }: { entry: CatalogEntry; canManage: boolean; onSaved: () => void; onShowLineage: (key: string) => void }) {
	const m = getMessage();
	const [draft, setDraft] = useState<Draft | null>(null);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const save = async () => {
		if (!draft) return;
		setSaving(true);
		setError(null);
		try {
			await callGateway("/api/data-gateway/classifications", {
				method: "PUT",
				body: JSON.stringify({ key: entry.key, owner: draft.owner, description: draft.description, sensitivity: draft.sensitivity || null }),
			});
			setDraft(null);
			onSaved();
		} catch (e) {
			setError((e as Error).message || m.DATA_CATALOG_SAVE_FAILED);
		} finally {
			setSaving(false);
		}
	};

	return (
		<tr className="border-t border-stone-100 align-top dark:border-stone-800">
			<td className="px-2 py-2">
				<div className="font-medium text-stone-800 dark:text-stone-100">{classificationLabel(entry.key)}</div>
				<div className={MUTED}>
					{m.DATA_CATALOG_FAMILIES[entry.family]}
					{entry.parentClass ? ` · ${m.DATA_CATALOG_PARENT(classificationLabel(entry.parentClass))}` : ""}
				</div>
				<div className="font-mono text-[11px] text-stone-400 dark:text-stone-500">{entry.key}</div>
			</td>
			<td className="px-2 py-2">
				{draft ? (
					<Input aria-label={m.DATA_CATALOG_COL_OWNER} value={draft.owner} maxLength={200} onChange={(e) => setDraft({ ...draft, owner: e.target.value })} className="h-8 text-xs" />
				) : entry.owner ? (
					<span className="text-stone-800 dark:text-stone-100">{entry.owner}</span>
				) : (
					<span className={entry.seen ? "text-xs text-amber-700 dark:text-amber-300" : MUTED}>{m.DATA_CATALOG_NO_OWNER}</span>
				)}
			</td>
			<td className="px-2 py-2">
				{draft ? (
					<select aria-label={m.DATA_CATALOG_COL_SENSITIVITY} className={SELECT_CLASSES} value={draft.sensitivity} onChange={(e) => setDraft({ ...draft, sensitivity: e.target.value })}>
						<option value="">{m.DATA_CATALOG_SENSITIVITY_DEFAULT(m.DATA_CATALOG_SENSITIVITY_LABELS[entry.sensitivity] ?? entry.sensitivity)}</option>
						{SENSITIVITY_LEVELS.map((level) => (
							<option key={level} value={level}>
								{m.DATA_CATALOG_SENSITIVITY_LABELS[level]}
							</option>
						))}
					</select>
				) : (
					<Chip tone={entry.sensitivity === "restricted" ? "bad" : entry.sensitivity === "confidential" ? "warn" : "neutral"}>
						{m.DATA_CATALOG_SENSITIVITY_LABELS[entry.sensitivity] ?? entry.sensitivity}
					</Chip>
				)}
			</td>
			<td className="px-2 py-2">
				<Handling entry={entry} />
			</td>
			<td className="px-2 py-2">
				{entry.seen ? (
					<div className="flex flex-col items-start gap-1">
						<span className="text-stone-800 dark:text-stone-100">{m.DATA_CATALOG_SEEN(entry.seen.events, entry.seen.consumers, entry.seen.destinations)}</span>
						<Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => onShowLineage(entry.key)}>
							{m.DATA_CATALOG_SHOW_LINEAGE}
						</Button>
					</div>
				) : (
					<span className={MUTED}>{m.DATA_CATALOG_NOT_SEEN}</span>
				)}
			</td>
			<td className="px-2 py-2">
				{draft ? (
					<Input aria-label={m.DATA_CATALOG_COL_DESCRIPTION} value={draft.description} maxLength={500} onChange={(e) => setDraft({ ...draft, description: e.target.value })} className="h-8 text-xs" />
				) : (
					<span className="text-stone-700 dark:text-stone-200">{entry.description}</span>
				)}
				{error && <div className="mt-1 text-xs text-red-700 dark:text-red-300">{error}</div>}
			</td>
			<td className="whitespace-nowrap px-2 py-2 text-right">
				{canManage &&
					(draft ? (
						<div className="flex justify-end gap-1">
							<Button size="sm" onClick={save} disabled={saving}>
								{m.DATA_CATALOG_SAVE}
							</Button>
							<Button size="sm" variant="outline" onClick={() => setDraft(null)} disabled={saving}>
								{m.DATA_CATALOG_CANCEL}
							</Button>
						</div>
					) : (
						<Button size="sm" variant="outline" onClick={() => setDraft({ owner: entry.owner, sensitivity: entry.sensitivityIsDefault ? "" : entry.sensitivity, description: entry.description })}>
							{m.DATA_CATALOG_EDIT}
						</Button>
					))}
			</td>
		</tr>
	);
}

export default function Catalog({ onShowLineage, period = "30d" }: { onShowLineage: (key: string) => void; period?: Period }) {
	const m = getMessage();
	const [report, setReport] = useState<CatalogReport | null>(null);
	const [failed, setFailed] = useState<string | null>(null);

	const load = useCallback(async () => {
		setFailed(null);
		try {
			setReport(await callGateway<CatalogReport>(`/api/data-gateway/classifications?period=${period}`));
		} catch (e) {
			setFailed((e as Error).message || m.DATA_CATALOG_LOAD_FAILED);
		}
	}, [period, m.DATA_CATALOG_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	if (failed) {
		return (
			<div className="flex items-center gap-3 rounded-md border border-red-200 p-4 text-sm text-red-700 dark:border-red-900 dark:text-red-300">
				{failed}
				<Button size="sm" variant="outline" onClick={load}>
					{m.DATA_GATEWAY_RETRY}
				</Button>
			</div>
		);
	}
	if (!report) return <p className={MUTED}>{m.DATA_CATALOG_LOADING}</p>;

	const { summary } = report;
	return (
		<div className="flex flex-col gap-3">
			<p className={MUTED}>{m.DATA_CATALOG_HINT}</p>
			{!report.canManage && (
				<p className="rounded-md border border-stone-200 bg-stone-50 p-3 text-xs text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300">{m.DATA_CATALOG_READ_ONLY}</p>
			)}
			<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-600 dark:text-stone-300">
				<span>{m.DATA_CATALOG_SUMMARY(summary.entries, summary.owned, summary.seen, summary.seenUnowned)}</span>
				{/* SHIELD: workspace isolation — the data-handling policy is Security's page. */}
			</div>
			<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
				<table className="w-full text-left text-xs">
					<thead className="bg-stone-50 text-stone-600 dark:bg-stone-900 dark:text-stone-300">
						<tr>
							<th className="px-2 py-1 font-medium">{m.DATA_CATALOG_COL_CLASSIFICATION}</th>
							<th className="px-2 py-1 font-medium">{m.DATA_CATALOG_COL_OWNER}</th>
							<th className="px-2 py-1 font-medium">{m.DATA_CATALOG_COL_SENSITIVITY}</th>
							<th className="px-2 py-1 font-medium">{m.DATA_CATALOG_COL_HANDLING}</th>
							<th className="px-2 py-1 font-medium">{m.DATA_CATALOG_COL_SEEN}</th>
							<th className="px-2 py-1 font-medium">{m.DATA_CATALOG_COL_DESCRIPTION}</th>
							<th className="px-2 py-1" />
						</tr>
					</thead>
					<tbody>
						{report.entries.map((entry) => (
							<Row key={entry.key} entry={entry} canManage={report.canManage} onSaved={load} onShowLineage={onShowLineage} />
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}
