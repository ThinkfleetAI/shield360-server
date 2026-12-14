"use client";

// SHIELD: query engine — the shared query editor: named queries (PromQL with
// highlighting and completion, or the builder's form) and formulas over them.
// The Query page of every workspace and the dashboard panel editor both use
// it, so a panel is written exactly as a query is.
//
// The source picker starts with the workspace's own sources and offers every
// other source the person holds (GET /api/query/catalog lists only those); the
// server decides what may be read (POST /api/query).

import { useEffect, useMemo, useState } from "react";
import Editor from "@monaco-editor/react";
import { Plus, SquareFunction, Trash2, Eye, EyeOff } from "lucide-react";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Select } from "@/components/base/select/select";
import getMessage from "@/constants/messages";
import { BUILDER_AGGREGATIONS, BUILDER_FUNCTIONS, builderToPromQl } from "@/lib/query/builder";
import type { BuilderState, FormulaRow, QueryRow } from "@/lib/query-dashboards/definition";
import { WINDOW_FOR, type RangeId } from "@/lib/query-dashboards/time";
import type { WorkspaceId } from "@/lib/workspaces/catalog";
import { PROMQL_LANGUAGE_ID, completionsAt, registerPromQl, type CompletionSource } from "./promql-language";

export type CatalogSource = { name: string; workspace: WorkspaceId; kind: string; help: string; unit: string | null; labels: string[] };
export type Catalog = { sources: CatalogSource[]; otel: { name: string; promName: string; type: string }[]; otelWorkspace: WorkspaceId | null };

export const QUERY_NAMES = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
export const MAX_QUERY_ROWS = 8;

// One completion provider for every editor on the page, reading the latest catalog.
let completionSources: CompletionSource[] = [];
let completionRegistered = false;

export function defaultBuilder(source: CatalogSource | undefined, range: RangeId): BuilderState {
	const counts = source?.kind === "events";
	return { source: source?.name ?? "", fn: counts ? "rate" : "", range: WINDOW_FOR[range], aggregate: "sum", by: "", filters: [] };
}

export function compileRow(row: QueryRow): { expr: string; error: string | null } {
	if (row.mode === "promql") return { expr: row.expr, error: null };
	try {
		const b = row.builder;
		const by = b.by
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);
		return {
			expr: builderToPromQl({ source: b.source, filters: b.filters, fn: b.fn || null, range: b.range, aggregate: b.aggregate || null, by }),
			error: null,
		};
	} catch (err) {
		return { expr: "", error: err instanceof Error ? err.message : getMessage().QUERY_BUILDER_INVALID };
	}
}

/** The catalog of sources the person holds, the workspace's own first. */
export function useQueryCatalog(workspace: WorkspaceId) {
	const m = getMessage();
	const [catalog, setCatalog] = useState<Catalog | null>(null);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		let live = true;
		fetch("/api/query/catalog")
			.then(async (res) => {
				const body = await res.json().catch(() => ({}));
				if (!live) return;
				if (!res.ok) return setError(body?.err || m.QE_CATALOG_FAILED);
				setCatalog(body.data as Catalog);
			})
			.catch(() => live && setError(m.QE_CATALOG_FAILED));
		return () => {
			live = false;
		};
	}, [m.QE_CATALOG_FAILED]);

	const sources = useMemo<CatalogSource[]>(() => {
		if (!catalog) return [];
		const otel: CatalogSource[] = catalog.otelWorkspace
			? catalog.otel.flatMap((o) => {
					const base = { workspace: catalog.otelWorkspace as WorkspaceId, kind: o.type === "gauge" ? "gauge" : "counter", help: "QUERY_SOURCE_OTEL", unit: null, labels: [] as string[] };
					if (o.type !== "histogram") return [{ ...base, name: o.promName }];
					return ["bucket", "count", "sum"].map((part) => ({ ...base, name: `${o.promName}_${part}`, labels: part === "bucket" ? ["le"] : [] }));
				})
			: [];
		const all = [...catalog.sources, ...otel];
		return [...all.filter((s) => s.workspace === workspace), ...all.filter((s) => s.workspace !== workspace)];
	}, [catalog, workspace]);

	useEffect(() => {
		completionSources = sources.map((s) => ({ name: s.name, labels: s.labels, detail: (m as unknown as Record<string, string>)[s.help] ?? "" }));
	}, [sources, m]);

	return { catalog, sources, error };
}

/** Whether the page is in dark mode (for Monaco's theme). */
export function useDarkMode(): boolean {
	const [dark, setDark] = useState(false);
	useEffect(() => setDark(document.documentElement.classList.contains("dark")), []);
	return dark;
}

function PromQlEditor({ value, onChange, label, dark }: { value: string; onChange: (v: string) => void; label: string; dark: boolean }) {
	return (
		<div className="overflow-hidden rounded-lg ring-1 ring-border-primary ring-inset" aria-label={label}>
			<Editor
				height="72px"
				language={PROMQL_LANGUAGE_ID}
				theme={dark ? "vs-dark" : "light"}
				value={value}
				onChange={(v) => onChange(v ?? "")}
				options={{ minimap: { enabled: false }, scrollBeyondLastLine: false, fontSize: 13, wordWrap: "on", lineNumbers: "off", automaticLayout: true, ariaLabel: label }}
				beforeMount={(monaco) => {
					registerPromQl(monaco as never);
					if (completionRegistered) return;
					completionRegistered = true;
					monaco.languages.registerCompletionItemProvider(PROMQL_LANGUAGE_ID, {
						triggerCharacters: ["{", "(", ",", " "],
						provideCompletionItems: (model: any, position: any) => {
							const before = model.getValueInRange({ startLineNumber: 1, startColumn: 1, endLineNumber: position.lineNumber, endColumn: position.column });
							const word = model.getWordUntilPosition(position);
							const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
							const kinds = monaco.languages.CompletionItemKind;
							const kindOf = { source: kinds.Variable, label: kinds.Field, function: kinds.Function, keyword: kinds.Keyword } as const;
							return {
								suggestions: completionsAt(before, completionSources).map((c) => ({ label: c.label, kind: kindOf[c.kind], insertText: c.label, detail: c.detail, range })),
							};
						},
					});
				}}
			/>
		</div>
	);
}

export type QueryEditorProps = {
	workspace: WorkspaceId;
	sources: CatalogSource[];
	rows: QueryRow[];
	formulas: FormulaRow[];
	onRowsChange: (update: (rows: QueryRow[]) => QueryRow[]) => void;
	onFormulasChange: (update: (formulas: FormulaRow[]) => FormulaRow[]) => void;
	range: RangeId;
	/** The query or formula the last error named. */
	errorRef?: string;
	/** Above the rows, e.g. a hint that variables may be used. */
	hint?: string;
};

/** The rows of named queries and formulas, edited in place. */
export function QueryEditor({ workspace, sources, rows, formulas, onRowsChange, onFormulasChange, range, errorRef, hint }: QueryEditorProps) {
	const m = getMessage();
	const dark = useDarkMode();
	const usedNames = useMemo(() => new Set([...rows.map((r) => r.name), ...formulas.map((f) => f.name)]), [rows, formulas]);
	const nextName = () => QUERY_NAMES.find((n) => !usedNames.has(n)) ?? `Q${usedNames.size + 1}`;

	const updateRow = (i: number, patch: Partial<QueryRow>) => onRowsChange((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
	const updateBuilder = (i: number, patch: Partial<BuilderState>) => onRowsChange((rs) => rs.map((r, j) => (j === i ? { ...r, builder: { ...r.builder, ...patch } } : r)));
	const updateFormula = (i: number, patch: Partial<FormulaRow>) => onFormulasChange((fs) => fs.map((f, j) => (j === i ? { ...f, ...patch } : f)));
	const nextFormulaName = () => {
		for (let k = 1; k < 100; k++) if (!usedNames.has(`F${k}`)) return `F${k}`;
		return `F${usedNames.size + 1}`;
	};

	const sourceItems = sources.map((s) => ({ id: s.name, label: s.name, supportingText: s.workspace === workspace ? undefined : m.QE_WORKSPACE_NAME[s.workspace] }));

	return (
		<section aria-label={m.QE_QUERIES} className="flex flex-col gap-3 rounded-xl bg-bg-primary p-4 ring-1 ring-border-secondary">
			{hint ? <p className="text-xs text-tertiary">{hint}</p> : null}
			{rows.map((row, i) => {
				const compiled = compileRow(row);
				const source = sources.find((s) => s.name === row.builder.source);
				const isError = errorRef === row.name;
				return (
					<div key={row.name} className={`flex flex-col gap-2 border-b border-border-secondary pb-3 last:border-b-0 ${row.hidden ? "opacity-60" : ""}`}>
						<div className="flex flex-wrap items-center gap-2">
							<Badge size="sm" color={isError ? "error" : "gray"}>
								{row.name}
							</Badge>
							<Button size="xs" color={row.mode === "builder" ? "secondary" : "tertiary"} aria-pressed={row.mode === "builder"} onPress={() => updateRow(i, { mode: "builder" })}>
								{m.QE_MODE_BUILDER}
							</Button>
							<Button size="xs" color={row.mode === "promql" ? "secondary" : "tertiary"} aria-pressed={row.mode === "promql"} onPress={() => updateRow(i, { mode: "promql", expr: row.expr || compiled.expr })}>
								{m.QE_MODE_PROMQL}
							</Button>
							<div className="ml-auto flex items-center gap-1">
								<Button size="xs" color="tertiary" iconLeading={row.hidden ? EyeOff : Eye} aria-label={row.hidden ? m.QE_SHOW : m.QE_HIDE} onPress={() => updateRow(i, { hidden: !row.hidden })} />
								<Button size="xs" color="tertiary" iconLeading={Trash2} aria-label={m.QE_REMOVE} isDisabled={rows.length === 1} onPress={() => onRowsChange((rs) => rs.filter((_, j) => j !== i))} />
							</div>
						</div>
						{row.mode === "promql" ? (
							<PromQlEditor value={row.expr} dark={dark} label={m.QE_PROMQL_LABEL(row.name)} onChange={(expr) => updateRow(i, { expr })} />
						) : (
							<div className="flex flex-col gap-2">
								<div className="grid grid-cols-1 gap-2 md:grid-cols-5">
									<div className="md:col-span-2">
										<Select
											size="sm"
											label={m.QE_SOURCE}
											selectedKey={row.builder.source || null}
											onSelectionChange={(k) => {
												const next = sources.find((s) => s.name === String(k));
												updateBuilder(i, { ...defaultBuilder(next, range), range: row.builder.range });
											}}
											items={sourceItems}
										>
											{(item) => (
												<Select.Item id={item.id} supportingText={item.supportingText}>
													{item.label}
												</Select.Item>
											)}
										</Select>
									</div>
									<Select
										size="sm"
										label={m.QE_FUNCTION}
										selectedKey={row.builder.fn || "none"}
										onSelectionChange={(k) => updateBuilder(i, { fn: k === "none" ? "" : String(k) })}
										items={[{ id: "none", label: m.QE_NONE }, ...BUILDER_FUNCTIONS.map((f) => ({ id: f, label: f }))]}
									>
										{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
									</Select>
									<Input size="sm" label={m.QE_WINDOW} value={row.builder.range} onChange={(v) => updateBuilder(i, { range: v })} isDisabled={!row.builder.fn} />
									<Select
										size="sm"
										label={m.QE_AGGREGATE}
										selectedKey={row.builder.aggregate || "none"}
										onSelectionChange={(k) => updateBuilder(i, { aggregate: k === "none" ? "" : String(k) })}
										items={[{ id: "none", label: m.QE_NONE }, ...BUILDER_AGGREGATIONS.map((a) => ({ id: a, label: a }))]}
									>
										{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
									</Select>
								</div>
								<Input size="sm" label={m.QE_GROUP_BY} hint={source?.labels.length ? m.QE_LABELS_HINT(source.labels.join(", ")) : undefined} value={row.builder.by} onChange={(v) => updateBuilder(i, { by: v })} isDisabled={!row.builder.aggregate} />
								{row.builder.filters.map((f, fi) => (
									<div key={fi} className="grid grid-cols-[1fr_6rem_1fr_auto] items-end gap-2">
										<Input size="sm" label={fi === 0 ? m.QE_FILTER_LABEL : undefined} aria-label={m.QE_FILTER_LABEL} value={f.label} onChange={(v) => updateBuilder(i, { filters: row.builder.filters.map((x, xi) => (xi === fi ? { ...x, label: v } : x)) })} />
										<Select size="sm" aria-label={m.QE_FILTER_OP} selectedKey={f.op} onSelectionChange={(k) => updateBuilder(i, { filters: row.builder.filters.map((x, xi) => (xi === fi ? { ...x, op: String(k) as typeof f.op } : x)) })} items={["=", "!=", "=~", "!~"].map((o) => ({ id: o, label: o }))}>
											{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
										</Select>
										<Input size="sm" label={fi === 0 ? m.QE_FILTER_VALUE : undefined} aria-label={m.QE_FILTER_VALUE} value={f.value} onChange={(v) => updateBuilder(i, { filters: row.builder.filters.map((x, xi) => (xi === fi ? { ...x, value: v } : x)) })} />
										<Button size="sm" color="tertiary" iconLeading={Trash2} aria-label={m.QE_REMOVE} onPress={() => updateBuilder(i, { filters: row.builder.filters.filter((_, xi) => xi !== fi) })} />
									</div>
								))}
								<div className="flex flex-wrap items-center gap-2">
									<Button size="xs" color="link-gray" iconLeading={Plus} onPress={() => updateBuilder(i, { filters: [...row.builder.filters, { label: source?.labels[0] ?? "", op: "=", value: "" }] })}>
										{m.QE_ADD_FILTER}
									</Button>
									{source ? <span className="text-xs text-tertiary">{(m as unknown as Record<string, string>)[source.help] ?? ""}</span> : null}
								</div>
								<code className="rounded-md bg-bg-secondary px-2 py-1 font-mono text-xs break-all text-text-secondary">{compiled.expr || compiled.error}</code>
							</div>
						)}
					</div>
				);
			})}
			{formulas.map((f, i) => (
				<div key={f.name} className={`grid grid-cols-[auto_1fr_9rem_auto] items-end gap-2 ${f.hidden ? "opacity-60" : ""}`}>
					<Badge size="sm" color={errorRef === f.name ? "error" : "brand"}>
						{f.name}
					</Badge>
					<Input size="sm" label={m.QE_FORMULA} placeholder={m.QE_FORMULA_PLACEHOLDER} value={f.expr} onChange={(v) => updateFormula(i, { expr: v })} />
					<Select size="sm" label={m.QE_FILL} selectedKey={f.fill} onSelectionChange={(k) => updateFormula(i, { fill: String(k) as FormulaRow["fill"] })} items={(["none", "zero", "previous"] as const).map((x) => ({ id: x, label: m.QE_FILL_LABEL[x] }))}>
						{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
					</Select>
					<div className="flex gap-1">
						<Button size="sm" color="tertiary" iconLeading={f.hidden ? EyeOff : Eye} aria-label={f.hidden ? m.QE_SHOW : m.QE_HIDE} onPress={() => updateFormula(i, { hidden: !f.hidden })} />
						<Button size="sm" color="tertiary" iconLeading={Trash2} aria-label={m.QE_REMOVE} onPress={() => onFormulasChange((fs) => fs.filter((_, j) => j !== i))} />
					</div>
				</div>
			))}
			<div className="flex flex-wrap gap-2">
				<Button size="sm" color="secondary" iconLeading={Plus} isDisabled={rows.length >= MAX_QUERY_ROWS} onPress={() => onRowsChange((rs) => [...rs, { name: nextName(), mode: "builder", expr: "", builder: defaultBuilder(sources[0], range), hidden: false }])}>
					{m.QE_ADD_QUERY}
				</Button>
				<Button size="sm" color="secondary" iconLeading={SquareFunction} isDisabled={formulas.length >= MAX_QUERY_ROWS} onPress={() => onFormulasChange((fs) => [...fs, { name: nextFormulaName(), expr: "", fill: "none", hidden: false }])}>
					{m.QE_ADD_FORMULA}
				</Button>
			</div>
		</section>
	);
}
