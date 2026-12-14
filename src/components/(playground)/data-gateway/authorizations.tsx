"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import { DATA_CLASSES, NEVER_RELEASED, type Authorization, type DataClass, type DictionaryTable } from "@/lib/platform/data-gateway/types";
import { Chip, ClassChip, MUTED, SECTION_CLASSES, SELECT_CLASSES, callGateway, type AgentOption } from "./shared";

// SHIELD: agent data gateway — authorization objects: which agent
// may read which data classes, for which purposes, from which tables.
// Anything not allowed is denied; the server checks every field again.

type Draft = {
	id?: string;
	name: string;
	agentId: string;
	purposes: string;
	tables: string[];
	clearClasses: DataClass[];
	maskedClasses: DataClass[];
	deniedFields: string;
	rowTable: string;
	rowColumn: string;
	rowValue: string;
	maxRows: number;
	aggregateOnly: boolean;
	enabled: boolean;
};

const RELEASABLE = DATA_CLASSES.filter((c) => !NEVER_RELEASED.includes(c));

function draftOf(auth: Authorization | null, agents: AgentOption[]): Draft {
	if (!auth) {
		return { name: "", agentId: agents[0]?.id ?? "", purposes: "", tables: [], clearClasses: ["public", "internal"], maskedClasses: [], deniedFields: "", rowTable: "", rowColumn: "", rowValue: "", maxRows: 50, aggregateOnly: false, enabled: true };
	}
	return {
		id: auth.id,
		name: auth.name,
		agentId: auth.agentId,
		purposes: auth.purposes.join(", "),
		tables: auth.tables,
		clearClasses: auth.clearClasses,
		maskedClasses: auth.maskedClasses,
		deniedFields: auth.deniedFields.join(", "),
		rowTable: auth.rowFilter?.table ?? "",
		rowColumn: auth.rowFilter?.column ?? "",
		rowValue: auth.rowFilter?.value ?? "",
		maxRows: auth.maxRows,
		aggregateOnly: auth.aggregateOnly,
		enabled: auth.enabled,
	};
}

const list = (text: string) =>
	text
		.split(",")
		.map((t) => t.trim())
		.filter(Boolean);

function Editor({ initial, agents, dictionary, onDone }: { initial: Draft; agents: AgentOption[]; dictionary: DictionaryTable[]; onDone: (saved: boolean) => void }) {
	const m = getMessage();
	const [d, setD] = useState<Draft>(initial);
	const [busy, setBusy] = useState(false);
	const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setD({ ...d, [key]: value });
	const toggle = (key: "tables" | "clearClasses" | "maskedClasses", value: string, on: boolean) => {
		const current = d[key] as string[];
		const next = on ? Array.from(new Set([...current, value])) : current.filter((v) => v !== value);
		// A class is either clear or masked, not both.
		if (key === "clearClasses" && on) return setD({ ...d, clearClasses: next as DataClass[], maskedClasses: d.maskedClasses.filter((c) => c !== value) });
		if (key === "maskedClasses" && on) return setD({ ...d, maskedClasses: next as DataClass[], clearClasses: d.clearClasses.filter((c) => c !== value) });
		setD({ ...d, [key]: next });
	};
	const rowColumns = dictionary.find((t) => t.tableName === d.rowTable)?.columns ?? [];

	const save = async () => {
		setBusy(true);
		try {
			await callGateway("/api/data-gateway/authorizations", {
				method: "POST",
				body: JSON.stringify({
					...(d.id ? { id: d.id } : {}),
					name: d.name,
					agentId: d.agentId,
					purposes: list(d.purposes),
					tables: d.tables,
					clearClasses: d.clearClasses,
					maskedClasses: d.maskedClasses,
					deniedFields: list(d.deniedFields),
					rowFilter: d.rowTable && d.rowColumn ? { table: d.rowTable, column: d.rowColumn, value: d.rowValue } : null,
					maxRows: Number(d.maxRows),
					aggregateOnly: d.aggregateOnly,
					enabled: d.enabled,
				}),
			});
			toast.success(m.DATA_GATEWAY_SAVED);
			onDone(true);
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};

	return (
		<section className={SECTION_CLASSES}>
			<p className={MUTED}>{m.DATA_GATEWAY_AUTH_DEFAULT_DENY}</p>
			<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
				<label className="flex flex-col gap-1">
					<span className={MUTED}>{m.DATA_GATEWAY_AUTH_NAME}</span>
					<Input value={d.name} maxLength={100} onChange={(e) => set("name", e.target.value)} />
				</label>
				<label className="flex flex-col gap-1">
					<span className={MUTED}>{m.DATA_GATEWAY_AUTH_AGENT}</span>
					<select className={SELECT_CLASSES} value={d.agentId} onChange={(e) => set("agentId", e.target.value)}>
						{agents.map((a) => (
							<option key={a.id} value={a.id}>
								{a.name}
							</option>
						))}
					</select>
				</label>
				<label className="flex flex-col gap-1">
					<span className={MUTED}>{m.DATA_GATEWAY_AUTH_PURPOSES}</span>
					<Input value={d.purposes} onChange={(e) => set("purposes", e.target.value)} />
				</label>
			</div>
			<div className="flex flex-col gap-1">
				<span className={MUTED}>{m.DATA_GATEWAY_AUTH_TABLES}</span>
				<div className="flex flex-wrap gap-3">
					{dictionary.map((t) => (
						<label key={t.id} className="flex items-center gap-2 font-mono text-xs text-stone-800 dark:text-stone-100">
							<Checkbox checked={d.tables.includes(t.tableName)} onCheckedChange={(v) => toggle("tables", t.tableName, !!v)} />
							{t.tableName}
						</label>
					))}
				</div>
			</div>
			<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
				{(["clearClasses", "maskedClasses"] as const).map((key) => (
					<div key={key} className="flex flex-col gap-1">
						<span className={MUTED}>{key === "clearClasses" ? m.DATA_GATEWAY_AUTH_CLEAR : m.DATA_GATEWAY_AUTH_MASKED}</span>
						<div className="flex flex-wrap gap-3">
							{RELEASABLE.map((cls) => (
								<label key={cls} className="flex items-center gap-2 text-xs">
									<Checkbox checked={d[key].includes(cls)} onCheckedChange={(v) => toggle(key, cls, !!v)} />
									<ClassChip dataClass={cls} />
								</label>
							))}
						</div>
					</div>
				))}
			</div>
			<label className="flex flex-col gap-1">
				<span className={MUTED}>{m.DATA_GATEWAY_AUTH_DENIED_FIELDS}</span>
				<Input value={d.deniedFields} placeholder="customers.phone" onChange={(e) => set("deniedFields", e.target.value)} />
			</label>
			<div className="flex flex-col gap-1">
				<span className={MUTED}>{m.DATA_GATEWAY_AUTH_ROW_FILTER}</span>
				<div className="grid grid-cols-1 gap-2 md:grid-cols-4">
					<select aria-label={m.DATA_GATEWAY_TRY_TABLE} className={SELECT_CLASSES} value={d.rowTable} onChange={(e) => setD({ ...d, rowTable: e.target.value, rowColumn: "" })}>
						<option value="">—</option>
						{dictionary.map((t) => (
							<option key={t.id} value={t.tableName}>
								{t.tableName}
							</option>
						))}
					</select>
					<select aria-label={m.DATA_GATEWAY_COLUMN} className={SELECT_CLASSES} value={d.rowColumn} disabled={!d.rowTable} onChange={(e) => set("rowColumn", e.target.value)}>
						<option value="">—</option>
						{rowColumns.map((c) => (
							<option key={c.name} value={c.name}>
								{c.name}
							</option>
						))}
					</select>
					<span className={`self-center ${MUTED}`}>{m.DATA_GATEWAY_AUTH_ROW_FILTER_VALUE}</span>
					<Input aria-label={m.DATA_GATEWAY_AUTH_ROW_FILTER_VALUE} value={d.rowValue} disabled={!d.rowColumn} onChange={(e) => set("rowValue", e.target.value)} />
				</div>
			</div>
			<div className="flex flex-wrap items-center gap-6">
				<label className="flex items-center gap-2">
					<span className={MUTED}>{m.DATA_GATEWAY_AUTH_MAX_ROWS}</span>
					<Input className="w-24" type="number" min={1} max={200} value={d.maxRows} onChange={(e) => set("maxRows", Number(e.target.value))} />
				</label>
				<label className="flex items-center gap-2">
					<Switch checked={d.aggregateOnly} onCheckedChange={(v) => set("aggregateOnly", v)} />
					<span className="text-sm">{m.DATA_GATEWAY_AUTH_AGGREGATE_ONLY}</span>
				</label>
				<label className="flex items-center gap-2">
					<Switch checked={d.enabled} onCheckedChange={(v) => set("enabled", v)} />
					<span className="text-sm">{m.DATA_GATEWAY_AUTH_ENABLED}</span>
				</label>
			</div>
			<div className="flex gap-2">
				<Button size="sm" disabled={busy || !d.name.trim() || !d.agentId} onClick={save}>
					{m.DATA_GATEWAY_SAVE}
				</Button>
				<Button size="sm" variant="ghost" disabled={busy} onClick={() => onDone(false)}>
					{m.DATA_GATEWAY_AUTH_CANCEL}
				</Button>
			</div>
		</section>
	);
}

export default function Authorizations({
	authorizations,
	agents,
	dictionary,
	canManage,
	onChanged,
}: {
	authorizations: Authorization[];
	agents: AgentOption[];
	dictionary: DictionaryTable[];
	canManage: boolean;
	onChanged: () => void;
}) {
	const m = getMessage();
	const [editing, setEditing] = useState<Draft | null>(null);
	const none = m.DATA_GATEWAY_AUTH_NONE;

	const remove = async (id: string) => {
		try {
			await callGateway(`/api/data-gateway/authorizations?id=${encodeURIComponent(id)}`, { method: "DELETE" });
			toast.success(m.DATA_GATEWAY_REMOVED);
			onChanged();
		} catch (e) {
			toast.error((e as Error).message);
		}
	};

	return (
		<div className="flex flex-col gap-4">
			{canManage && !editing && (
				<div>
					<Button size="sm" variant="outline" disabled={!agents.length} onClick={() => setEditing(draftOf(null, agents))}>
						{m.DATA_GATEWAY_AUTH_NEW}
					</Button>
				</div>
			)}
			{!agents.length && <p className={MUTED}>{m.DATA_GATEWAY_AUTH_NO_AGENTS}</p>}
			{editing && (
				<Editor
					initial={editing}
					agents={agents}
					dictionary={dictionary}
					onDone={(saved) => {
						setEditing(null);
						if (saved) onChanged();
					}}
				/>
			)}
			{!authorizations.length && <p className={MUTED}>{m.DATA_GATEWAY_AUTH_EMPTY}</p>}
			{authorizations.map((a) => (
				<section key={a.id} className={SECTION_CLASSES}>
					<div className="flex flex-wrap items-center gap-2">
						<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{a.name}</h3>
						<Chip>{a.agentName ?? a.agentId}</Chip>
						{a.enabled ? <Chip tone="ok">{m.DATA_GATEWAY_AUTH_ENABLED}</Chip> : <Chip>{m.DATA_GATEWAY_AUTH_DISABLED}</Chip>}
						{a.aggregateOnly && <Chip tone="warn">{m.DATA_GATEWAY_AUTH_AGGREGATE_ONLY}</Chip>}
						{canManage && (
							<div className="ml-auto flex gap-2">
								<Button size="sm" variant="outline" onClick={() => setEditing(draftOf(a, agents))}>
									{m.DATA_GATEWAY_AUTH_EDIT}
								</Button>
								<Button size="sm" variant="ghost" onClick={() => remove(a.id)}>
									{m.DATA_GATEWAY_REMOVE}
								</Button>
							</div>
						)}
					</div>
					<dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-xs md:grid-cols-2">
						<div className="flex gap-2">
							<dt className={MUTED}>{m.DATA_GATEWAY_AUTH_PURPOSES}</dt>
							<dd className="text-stone-800 dark:text-stone-100">{a.purposes.join(", ") || none}</dd>
						</div>
						<div className="flex gap-2">
							<dt className={MUTED}>{m.DATA_GATEWAY_AUTH_TABLES}</dt>
							<dd className="font-mono text-stone-800 dark:text-stone-100">{a.tables.join(", ") || none}</dd>
						</div>
						<div className="flex flex-wrap items-center gap-1">
							<dt className={MUTED}>{m.DATA_GATEWAY_AUTH_CLEAR}</dt>
							{a.clearClasses.length ? a.clearClasses.map((c) => <ClassChip key={c} dataClass={c} />) : <dd>{none}</dd>}
						</div>
						<div className="flex flex-wrap items-center gap-1">
							<dt className={MUTED}>{m.DATA_GATEWAY_AUTH_MASKED}</dt>
							{a.maskedClasses.length ? a.maskedClasses.map((c) => <ClassChip key={c} dataClass={c} />) : <dd>{none}</dd>}
						</div>
						<div className="flex gap-2">
							<dt className={MUTED}>{m.DATA_GATEWAY_RECEIPT_DENIED}</dt>
							<dd className="font-mono text-stone-800 dark:text-stone-100">{a.deniedFields.join(", ") || none}</dd>
						</div>
						<div className="flex gap-2">
							<dt className={MUTED}>{m.DATA_GATEWAY_RECEIPT_ROW_FILTER}</dt>
							<dd className="font-mono text-stone-800 dark:text-stone-100">{a.rowFilter ? `${a.rowFilter.table}.${a.rowFilter.column} = ${a.rowFilter.value}` : none}</dd>
						</div>
						<div className="flex gap-2">
							<dt className={MUTED}>{m.DATA_GATEWAY_AUTH_MAX_ROWS}</dt>
							<dd className="text-stone-800 dark:text-stone-100">{a.maxRows}</dd>
						</div>
					</dl>
				</section>
			))}
		</div>
	);
}
