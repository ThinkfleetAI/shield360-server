"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { columnKind } from "@/lib/platform/data-gateway/classify";
import { DATA_CLASSES, type DataClass, type DictionaryColumn, type DictionaryTable } from "@/lib/platform/data-gateway/types";
import { Chip, ClassChip, MUTED, SECTION_CLASSES, SELECT_CLASSES, callGateway } from "./shared";
import { cn } from "@/lib/utils";

// SHIELD: agent data gateway — the dictionary: import tables from
// the connected database (only when asked), then confirm or change each
// column's suggested data class, and name the table's owner.

type SourceTable = { name: string; rows: number; columns: number };

function ImportPanel({ existing, onImported, onClose }: { existing: Set<string>; onImported: () => void; onClose: () => void }) {
	const m = getMessage();
	const [tables, setTables] = useState<SourceTable[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [picked, setPicked] = useState<Set<string>>(new Set());
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		callGateway<SourceTable[]>("/api/data-gateway/dictionary/source")
			.then(setTables)
			.catch((e: Error) => setError(e.message));
	}, []);

	const importNow = async () => {
		setBusy(true);
		try {
			const saved = await callGateway<DictionaryTable[]>("/api/data-gateway/dictionary/source", { method: "POST", body: JSON.stringify({ tables: Array.from(picked) }) });
			toast.success(m.DATA_GATEWAY_IMPORT_DONE(saved.length));
			onImported();
			onClose();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};

	return (
		<section className={SECTION_CLASSES}>
			<div className="flex items-start justify-between gap-3">
				<p className={MUTED}>{m.DATA_GATEWAY_IMPORT_HINT}</p>
				<Button size="sm" variant="ghost" onClick={onClose}>
					{m.DATA_GATEWAY_IMPORT_CLOSE}
				</Button>
			</div>
			{error && <p className="text-sm text-red-700 dark:text-red-300">{error}</p>}
			{!error && !tables && <p className={MUTED}>{m.DATA_GATEWAY_IMPORT_LOADING}</p>}
			{tables && !tables.length && <p className={MUTED}>{m.DATA_GATEWAY_IMPORT_EMPTY}</p>}
			{tables && tables.length > 0 && (
				<>
					<div className="grid max-h-64 grid-cols-1 gap-1 overflow-y-auto md:grid-cols-2">
						{tables.map((t) => (
							<label key={t.name} className="flex items-center gap-2 rounded-sm px-2 py-1 text-sm hover:bg-stone-50 dark:hover:bg-stone-900">
								<Checkbox
									checked={picked.has(t.name)}
									onCheckedChange={(v) => {
										const next = new Set(picked);
										if (v) next.add(t.name);
										else next.delete(t.name);
										setPicked(next);
									}}
								/>
								<span className="font-mono text-xs text-stone-800 dark:text-stone-100">{t.name}</span>
								{existing.has(t.name) && <Chip>{m.DATA_GATEWAY_IMPORT_IN_DICTIONARY}</Chip>}
								<span className={`ml-auto ${MUTED}`}>{m.DATA_GATEWAY_IMPORT_ROWS(t.rows, t.columns)}</span>
							</label>
						))}
					</div>
					<div>
						<Button size="sm" disabled={!picked.size || picked.size > 50 || busy} onClick={importNow}>
							{m.DATA_GATEWAY_IMPORT_SELECTED(picked.size)}
						</Button>
					</div>
				</>
			)}
		</section>
	);
}

function TableEditor({ table, canManage, onChanged }: { table: DictionaryTable; canManage: boolean; onChanged: () => void }) {
	const m = getMessage();
	const [owner, setOwner] = useState(table.owner);
	const [description, setDescription] = useState(table.description);
	const [columns, setColumns] = useState<DictionaryColumn[]>(table.columns);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		setOwner(table.owner);
		setDescription(table.description);
		setColumns(table.columns);
	}, [table]);

	const unconfirmed = columns.filter((c) => !c.confirmed).length;
	const setColumn = (name: string, patch: Partial<DictionaryColumn>) => setColumns(columns.map((c) => (c.name === name ? { ...c, ...patch } : c)));

	const save = async (cols = columns) => {
		setBusy(true);
		try {
			await callGateway("/api/data-gateway/dictionary", {
				method: "PUT",
				body: JSON.stringify({
					id: table.id,
					owner,
					description,
					columns: cols.map((c) => ({ name: c.name, dataClass: c.dataClass, confirmed: c.confirmed, description: c.description })),
				}),
			});
			toast.success(m.DATA_GATEWAY_SAVED);
			onChanged();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};

	const remove = async () => {
		setBusy(true);
		try {
			await callGateway(`/api/data-gateway/dictionary?id=${encodeURIComponent(table.id)}`, { method: "DELETE" });
			toast.success(m.DATA_GATEWAY_REMOVED);
			onChanged();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};

	return (
		<section className={SECTION_CLASSES}>
			<div className="flex flex-wrap items-center gap-2">
				<h3 className="font-mono text-sm font-semibold text-stone-900 dark:text-stone-100">{table.tableName}</h3>
				{unconfirmed > 0 ? <Chip tone="warn">{m.DATA_GATEWAY_UNCONFIRMED(unconfirmed)}</Chip> : <Chip tone="ok">{m.DATA_GATEWAY_CONFIRMED}</Chip>}
				{canManage && (
					<div className="ml-auto flex gap-2">
						{unconfirmed > 0 && (
							<Button size="sm" variant="outline" disabled={busy} onClick={() => save(columns.map((c) => ({ ...c, confirmed: true })))}>
								{m.DATA_GATEWAY_CONFIRM_ALL}
							</Button>
						)}
						<Button size="sm" disabled={busy} onClick={() => save()}>
							{m.DATA_GATEWAY_SAVE}
						</Button>
						<Button size="sm" variant="ghost" disabled={busy} onClick={remove}>
							{m.DATA_GATEWAY_REMOVE}
						</Button>
					</div>
				)}
			</div>
			<div className="grid grid-cols-1 gap-2 md:grid-cols-2">
				<label className="flex flex-col gap-1">
					<span className={MUTED}>{m.DATA_GATEWAY_OWNER}</span>
					<Input value={owner} disabled={!canManage} maxLength={200} onChange={(e) => setOwner(e.target.value)} />
				</label>
				<label className="flex flex-col gap-1">
					<span className={MUTED}>{m.DATA_GATEWAY_TABLE_DESCRIPTION}</span>
					<Input value={description} disabled={!canManage} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
				</label>
			</div>
			<div className="overflow-x-auto">
				<table className="w-full text-left text-sm">
					<thead className={MUTED}>
						<tr>
							<th className="py-1 pr-3 font-medium">{m.DATA_GATEWAY_COLUMN}</th>
							<th className="py-1 pr-3 font-medium">{m.DATA_GATEWAY_TYPE}</th>
							<th className="py-1 pr-3 font-medium">{m.DATA_GATEWAY_CLASS}</th>
							<th className="py-1 pr-3 font-medium">{m.DATA_GATEWAY_STATUS}</th>
						</tr>
					</thead>
					<tbody>
						{columns.map((c) => {
							const offered = columnKind(c.type) !== "unsupported";
							return (
								<tr key={c.name} className="border-t border-stone-100 dark:border-stone-800">
									<td className="py-1 pr-3 font-mono text-xs text-stone-800 dark:text-stone-100">{c.name}</td>
									<td className="py-1 pr-3 font-mono text-xs text-stone-500 dark:text-stone-400">{c.type}</td>
									<td className="py-1 pr-3">
										{canManage ? (
											<select
												aria-label={`${m.DATA_GATEWAY_CLASS} ${c.name}`}
												className={cn(SELECT_CLASSES, "h-8 w-48 text-xs")}
												value={c.dataClass}
												onChange={(e) => setColumn(c.name, { dataClass: e.target.value as DataClass, confirmed: true })}
											>
												{DATA_CLASSES.map((cls) => (
													<option key={cls} value={cls}>
														{m.DATA_GATEWAY_CLASS_LABELS[cls]}
													</option>
												))}
											</select>
										) : (
											<ClassChip dataClass={c.dataClass} />
										)}
									</td>
									<td className="py-1 pr-3">
										<div className="flex flex-wrap gap-1">
											{c.confirmed ? <Chip tone="ok">{m.DATA_GATEWAY_CONFIRMED}</Chip> : <Chip tone="warn">{m.DATA_GATEWAY_SUGGESTED(m.DATA_GATEWAY_CLASS_LABELS[c.suggestedClass || c.dataClass])}</Chip>}
											{!offered && <Chip>{m.DATA_GATEWAY_UNSUPPORTED}</Chip>}
										</div>
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
		</section>
	);
}

export default function Dictionary({ tables, canManage, onChanged }: { tables: DictionaryTable[]; canManage: boolean; onChanged: () => void }) {
	const m = getMessage();
	const [importing, setImporting] = useState(false);
	return (
		<div className="flex flex-col gap-4">
			{canManage && !importing && (
				<div>
					<Button size="sm" variant="outline" onClick={() => setImporting(true)}>
						{m.DATA_GATEWAY_IMPORT}
					</Button>
				</div>
			)}
			{importing && <ImportPanel existing={new Set(tables.map((t) => t.tableName))} onImported={onChanged} onClose={() => setImporting(false)} />}
			{!tables.length && <p className={MUTED}>{m.DATA_GATEWAY_EMPTY}</p>}
			{tables.map((t) => (
				<TableEditor key={t.id} table={t} canManage={canManage} onChanged={onChanged} />
			))}
		</div>
	);
}
