"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { columnKind } from "@/lib/platform/data-gateway/classify";
import { formatCell, fractionalColumns } from "@/lib/platform/data-gateway/display";
import { AGGREGATE_FNS, FILTER_OPS, LIMITS, type AggregateFn, type Authorization, type DictionaryTable, type FilterOp, type GovernedQuery, type QueryAnswer } from "@/lib/platform/data-gateway/types";
import { Chip, ClassChip, MUTED, SECTION_CLASSES, SELECT_CLASSES, callGateway, type AgentOption } from "./shared";

// SHIELD: agent data gateway — "Try it": one governed query, run as
// the chosen agent through the same planner, authorization and masking the
// MCP gateway uses. Read-only and capped; it leaves an access record.

type Form = {
	agentId: string;
	purpose: string;
	table: string;
	fields: string[];
	mode: "rows" | "aggregate";
	filterField: string;
	filterOp: FilterOp;
	filterValue: string;
	limit: number;
	groupBy: string;
	metricFn: AggregateFn;
	metricField: string;
};

function presetOf(auth: Authorization, dictionary: DictionaryTable[]): Form {
	const table = auth.tables.map((name) => dictionary.find((t) => t.tableName === name)).find(Boolean);
	const columns = table?.columns ?? [];
	const groupable = columns.find((c) => auth.clearClasses.includes(c.dataClass) && columnKind(c.type) === "string" && !/_id$/.test(c.name));
	const numeric = columns.find((c) => columnKind(c.type) === "number" && (auth.maskedClasses.includes(c.dataClass) || auth.clearClasses.includes(c.dataClass)) && !/_id$/.test(c.name));
	return {
		agentId: auth.agentId,
		purpose: auth.purposes[0] ?? "",
		table: table?.tableName ?? "",
		fields: [],
		mode: auth.aggregateOnly ? "aggregate" : "rows",
		filterField: "",
		filterOp: "eq",
		filterValue: "",
		limit: 10,
		groupBy: groupable?.name ?? "",
		metricFn: numeric ? "sum" : "count",
		metricField: numeric?.name ?? "",
	};
}

export function queryOf(form: Form): GovernedQuery {
	const filters = form.filterField && form.filterValue !== "" ? [{ field: form.filterField, op: form.filterOp, value: form.filterOp === "in" ? form.filterValue.split(",").map((v) => v.trim()).filter(Boolean) : form.filterValue }] : undefined;
	const base = { table: form.table, purpose: form.purpose, limit: form.limit, ...(filters ? { filters } : {}) };
	if (form.mode === "aggregate") {
		const metrics = [{ fn: "count" as AggregateFn }, ...(form.metricFn !== "count" && form.metricField ? [{ fn: form.metricFn, field: form.metricField }] : [])];
		return { ...base, aggregate: { groupBy: form.groupBy ? [form.groupBy] : [], metrics } };
	}
	return { ...base, ...(form.fields.length ? { fields: form.fields } : {}) };
}

function Receipt({ answer }: { answer: QueryAnswer }) {
	const m = getMessage();
	const r = answer.receipt;
	const tone = r.outcome === "ok" ? "ok" : r.outcome === "denied" ? "bad" : "warn";
	return (
		<section className={SECTION_CLASSES} aria-label={m.DATA_GATEWAY_RECEIPT}>
			<div className="flex flex-wrap items-center gap-2">
				<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.DATA_GATEWAY_RECEIPT}</h3>
				<Chip tone={tone}>{m.DATA_GATEWAY_RECEIPT_OUTCOME[r.outcome]}</Chip>
				{r.reason && <span className="text-sm text-stone-700 dark:text-stone-200">{r.reason}</span>}
				{r.reasonCode && (
					<code className="font-mono text-xs text-stone-500 dark:text-stone-400" title={m.DATA_GATEWAY_RECEIPT_REASON_CODE}>
						{r.reasonCode}
					</code>
				)}
			</div>
			<dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-xs md:grid-cols-2">
				<div className="flex gap-2">
					<dt className={MUTED}>{m.DATA_GATEWAY_RECEIPT_AUTH}</dt>
					<dd className="text-stone-800 dark:text-stone-100">{r.authorization ?? m.DATA_GATEWAY_AUTH_NONE}</dd>
				</div>
				<div className="flex gap-2">
					<dt className={MUTED}>{m.DATA_GATEWAY_RECEIPT_ROWS}</dt>
					<dd className="text-stone-800 dark:text-stone-100">{r.rowCount}</dd>
				</div>
				{r.contractVersion !== undefined && (
					<div className="flex gap-2">
						<dt className={MUTED}>{m.DATA_GATEWAY_RECEIPT_CONTRACT}</dt>
						<dd className="text-stone-800 dark:text-stone-100">{m.DATA_GATEWAY_RECEIPT_CONTRACT_VERSION(r.contractVersion)}</dd>
					</div>
				)}
				<div className="flex flex-wrap items-center gap-1">
					<dt className={MUTED}>{m.DATA_GATEWAY_RECEIPT_CLEAR}</dt>
					{r.clear.length ? r.clear.map((f) => <Chip key={f}>{f}</Chip>) : <dd>{m.DATA_GATEWAY_AUTH_NONE}</dd>}
				</div>
				<div className="flex flex-wrap items-center gap-1">
					<dt className={MUTED}>{m.DATA_GATEWAY_RECEIPT_MASKED}</dt>
					{r.masked.length
						? r.masked.map((x) => (
								<span key={x.field} className="inline-flex items-center gap-1">
									<Chip tone="warn">{`${x.field} (${x.method})`}</Chip>
									<ClassChip dataClass={x.dataClass} />
								</span>
							))
						: <dd>{m.DATA_GATEWAY_AUTH_NONE}</dd>}
				</div>
				<div className="flex flex-col gap-1 md:col-span-2">
					<dt className={MUTED}>{m.DATA_GATEWAY_RECEIPT_DENIED}</dt>
					{r.denied.length ? (
						<dd className="flex flex-wrap gap-1">
							{r.denied.map((x) => (
								<Chip key={x.field} tone="bad" title={x.reason}>{`${x.field}: ${x.reason}`}</Chip>
							))}
						</dd>
					) : (
						<dd>{m.DATA_GATEWAY_AUTH_NONE}</dd>
					)}
				</div>
				{r.rowFilter && (
					<div className="flex gap-2">
						<dt className={MUTED}>{m.DATA_GATEWAY_RECEIPT_ROW_FILTER}</dt>
						<dd className="font-mono text-stone-800 dark:text-stone-100">{r.rowFilter}</dd>
					</div>
				)}
				{r.limit.applied > 0 && (
					<div className="flex gap-2">
						<dt className={MUTED}>{m.DATA_GATEWAY_RECEIPT_LIMIT_LABEL}</dt>
						<dd className="text-stone-800 dark:text-stone-100">{m.DATA_GATEWAY_RECEIPT_LIMIT(r.limit.applied, r.limit.max, r.limit.authorized)}</dd>
					</div>
				)}
				{r.aggregate && (
					<div className="flex gap-2">
						<dt className={MUTED}>{m.DATA_GATEWAY_RECEIPT_AGGREGATE}</dt>
						<dd className="text-stone-800 dark:text-stone-100">{m.DATA_GATEWAY_RECEIPT_SUPPRESSED(r.aggregate.suppressedGroups, r.aggregate.minGroupSize)}</dd>
					</div>
				)}
				{r.recordId && (
					<div className="flex gap-2">
						<dt className={MUTED}>{m.DATA_GATEWAY_RECEIPT_RECORD}</dt>
						<dd className="font-mono text-stone-800 dark:text-stone-100">{r.recordId}</dd>
					</div>
				)}
			</dl>
		</section>
	);
}

function Results({ rows }: { rows: Record<string, unknown>[] }) {
	const m = getMessage();
	if (!rows.length) return <p className={MUTED}>{m.DATA_GATEWAY_TRY_NO_ROWS}</p>;
	const keys = Object.keys(rows[0]);
	const fractional = fractionalColumns(rows);
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<table className="w-full text-left text-xs">
				<thead className="bg-stone-50 text-stone-600 dark:bg-stone-900 dark:text-stone-300">
					<tr>
						{keys.map((k) => (
							<th key={k} className="px-2 py-1 font-mono font-medium">
								{k}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map((row, i) => (
						<tr key={i} className="border-t border-stone-100 dark:border-stone-800">
							{keys.map((k) => (
								<td key={k} className="px-2 py-1 font-mono text-stone-800 dark:text-stone-100">
									{formatCell(row[k], fractional.has(k))}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function TryIt({ authorizations, agents, dictionary, onRan }: { authorizations: Authorization[]; agents: AgentOption[]; dictionary: DictionaryTable[]; onRan: () => void }) {
	const m = getMessage();
	const enabled = authorizations.filter((a) => a.enabled);
	const [form, setForm] = useState<Form | null>(enabled[0] ? presetOf(enabled[0], dictionary) : null);
	const [answer, setAnswer] = useState<QueryAnswer | null>(null);
	const [running, setRunning] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const agentAuths = useMemo(() => enabled.filter((a) => a.agentId === form?.agentId), [enabled, form?.agentId]);
	const purposes = Array.from(new Set(agentAuths.flatMap((a) => a.purposes)));
	const tables = dictionary.filter((t) => agentAuths.some((a) => a.tables.includes(t.tableName)));
	const columns = dictionary.find((t) => t.tableName === form?.table)?.columns ?? [];

	if (!form) return <p className={MUTED}>{m.DATA_GATEWAY_TRY_NO_AUTH}</p>;
	const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm({ ...form, [key]: value });
	const query = queryOf(form);

	const run = async () => {
		setRunning(true);
		setError(null);
		try {
			setAnswer(await callGateway<QueryAnswer>("/api/data-gateway/try", { method: "POST", body: JSON.stringify({ agentId: form.agentId, query }) }));
			onRan();
		} catch (e) {
			setError((e as Error).message || m.DATA_GATEWAY_TRY_FAILED);
		} finally {
			setRunning(false);
		}
	};

	return (
		<div className="flex flex-col gap-4">
			<p className={MUTED}>{m.DATA_GATEWAY_TRY_HINT}</p>
			<div className="flex flex-wrap items-center gap-2">
				<span className={MUTED}>{m.DATA_GATEWAY_TRY_PRESETS}</span>
				{enabled.map((a) => (
					<Button
						key={a.id}
						size="sm"
						variant="outline"
						onClick={() => {
							setForm(presetOf(a, dictionary));
							setAnswer(null);
						}}
					>
						{`${a.agentName ?? a.name}: ${a.purposes[0] ?? ""}`}
					</Button>
				))}
			</div>
			<section className={SECTION_CLASSES}>
				<div className="grid grid-cols-1 gap-3 md:grid-cols-4">
					<label className="flex flex-col gap-1">
						<span className={MUTED}>{m.DATA_GATEWAY_TRY_AGENT}</span>
						<select className={SELECT_CLASSES} value={form.agentId} onChange={(e) => set("agentId", e.target.value)}>
							{agents.map((a) => (
								<option key={a.id} value={a.id}>
									{a.name}
								</option>
							))}
						</select>
					</label>
					<label className="flex flex-col gap-1">
						<span className={MUTED}>{m.DATA_GATEWAY_TRY_PURPOSE}</span>
						<Input list="data-gateway-purposes" value={form.purpose} maxLength={LIMITS.purposeChars} onChange={(e) => set("purpose", e.target.value)} />
						<datalist id="data-gateway-purposes">
							{purposes.map((p) => (
								<option key={p} value={p} />
							))}
						</datalist>
					</label>
					<label className="flex flex-col gap-1">
						<span className={MUTED}>{m.DATA_GATEWAY_TRY_TABLE}</span>
						<select className={SELECT_CLASSES} value={form.table} onChange={(e) => setForm({ ...form, table: e.target.value, fields: [], filterField: "", groupBy: "", metricField: "" })}>
							{(tables.length ? tables : dictionary).map((t) => (
								<option key={t.id} value={t.tableName}>
									{t.tableName}
								</option>
							))}
						</select>
					</label>
					<label className="flex flex-col gap-1">
						<span className={MUTED}>{m.DATA_GATEWAY_TRY_LIMIT}</span>
						<Input type="number" min={1} max={LIMITS.tryItMaxRows} value={form.limit} onChange={(e) => set("limit", Math.max(1, Number(e.target.value) || 1))} />
					</label>
				</div>
				<div className="flex gap-2">
					{(["rows", "aggregate"] as const).map((mode) => (
						<Button key={mode} size="sm" variant={form.mode === mode ? "default" : "outline"} onClick={() => set("mode", mode)}>
							{mode === "rows" ? m.DATA_GATEWAY_TRY_MODE_ROWS : m.DATA_GATEWAY_TRY_MODE_AGGREGATE}
						</Button>
					))}
				</div>
				{form.mode === "rows" ? (
					<div className="flex flex-col gap-1">
						<span className={MUTED}>{m.DATA_GATEWAY_TRY_FIELDS}</span>
						<div className="flex flex-wrap gap-3">
							{columns.map((c) => (
								<label key={c.name} className="flex items-center gap-1 font-mono text-xs text-stone-800 dark:text-stone-100">
									<Checkbox
										checked={form.fields.includes(c.name)}
										onCheckedChange={(v) => set("fields", v ? [...form.fields, c.name] : form.fields.filter((f) => f !== c.name))}
									/>
									{c.name}
								</label>
							))}
						</div>
					</div>
				) : (
					<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
						<label className="flex flex-col gap-1">
							<span className={MUTED}>{m.DATA_GATEWAY_TRY_GROUP_BY}</span>
							<select className={SELECT_CLASSES} value={form.groupBy} onChange={(e) => set("groupBy", e.target.value)}>
								<option value="">—</option>
								{columns.map((c) => (
									<option key={c.name} value={c.name}>
										{c.name}
									</option>
								))}
							</select>
						</label>
						<label className="flex flex-col gap-1">
							<span className={MUTED}>{m.DATA_GATEWAY_TRY_METRIC}</span>
							<select className={SELECT_CLASSES} value={form.metricFn} onChange={(e) => set("metricFn", e.target.value as AggregateFn)}>
								{AGGREGATE_FNS.map((fn) => (
									<option key={fn} value={fn}>
										{fn}
									</option>
								))}
							</select>
						</label>
						<label className="flex flex-col gap-1">
							<span className={MUTED}>{m.DATA_GATEWAY_COLUMN}</span>
							<select className={SELECT_CLASSES} value={form.metricField} disabled={form.metricFn === "count"} onChange={(e) => set("metricField", e.target.value)}>
								<option value="">—</option>
								{columns.filter((c) => columnKind(c.type) === "number").map((c) => (
									<option key={c.name} value={c.name}>
										{c.name}
									</option>
								))}
							</select>
						</label>
					</div>
				)}
				<div className="flex flex-col gap-1">
					<span className={MUTED}>{m.DATA_GATEWAY_TRY_FILTER}</span>
					<div className="grid grid-cols-1 gap-2 md:grid-cols-3">
						<select aria-label={m.DATA_GATEWAY_COLUMN} className={SELECT_CLASSES} value={form.filterField} onChange={(e) => set("filterField", e.target.value)}>
							<option value="">—</option>
							{columns.map((c) => (
								<option key={c.name} value={c.name}>
									{c.name}
								</option>
							))}
						</select>
						<select aria-label={m.DATA_GATEWAY_TRY_FILTER} className={SELECT_CLASSES} value={form.filterOp} disabled={!form.filterField} onChange={(e) => set("filterOp", e.target.value as FilterOp)}>
							{FILTER_OPS.map((op) => (
								<option key={op} value={op}>
									{op}
								</option>
							))}
						</select>
						<Input aria-label={m.DATA_GATEWAY_AUTH_ROW_FILTER_VALUE} value={form.filterValue} disabled={!form.filterField} onChange={(e) => set("filterValue", e.target.value)} />
					</div>
				</div>
				<details>
					<summary className={`cursor-pointer ${MUTED}`}>{m.DATA_GATEWAY_TRY_REQUEST}</summary>
					<pre className="mt-2 overflow-x-auto rounded-sm bg-stone-50 p-2 text-xs text-stone-800 dark:bg-stone-900 dark:text-stone-100">{JSON.stringify({ name: "data.query", arguments: query }, null, 2)}</pre>
				</details>
				<div>
					<Button size="sm" disabled={running || !form.table || !form.purpose.trim()} onClick={run}>
						{running ? m.DATA_GATEWAY_TRY_RUNNING : m.DATA_GATEWAY_TRY_RUN}
					</Button>
				</div>
			</section>
			{error && <p className="text-sm text-red-700 dark:text-red-300">{error}</p>}
			{answer && (
				<>
					<Receipt answer={answer} />
					<Results rows={answer.rows} />
				</>
			)}
		</div>
	);
}
