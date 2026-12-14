"use client";

// SHIELD: query dashboards — add or edit a panel in a side panel: the shared
// query editor (the same one as the Query page), how the panel looks, and a
// live preview that runs the draft a moment after each change.

import { useMemo, useState } from "react";
import { SlideoutMenu } from "@/components/application/slideout-menus/slideout-menu";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Select } from "@/components/base/select/select";
import { Toggle } from "@/components/base/toggle/toggle";
import { TextArea } from "@/components/base/textarea/textarea";
import getMessage from "@/constants/messages";
import {
	DEFAULT_LIST,
	DASHBOARD_LIMITS,
	LEGEND_PLACEMENTS,
	LIST_SEVERITIES,
	REDUCERS,
	UNITS,
	VIZ_TYPES,
	kindOfViz,
	type ListSpec,
	formulaToRow,
	queryToRow,
	rowToFormula,
	rowToQuery,
	type FormulaRow,
	type Panel,
	type PanelOptions,
	type QueryRow,
	type VizType,
} from "@/lib/query-dashboards/definition";
import type { RequestQueue } from "@/lib/query-dashboards/loading";
import { RANGE_IDS, WINDOW_FOR, type RangeId } from "@/lib/query-dashboards/time";
import type { QdVariable, VariableSelection } from "@/lib/query-dashboards/variables";
import type { WorkspaceId } from "@/lib/workspaces/catalog";
import { QueryEditor, compileRow, type CatalogSource } from "../query/query-editor";
import { PanelBody } from "./panel-card";
import { ListPanel, TextPanel } from "./panel-content";
import { mappingsFromText, mappingsToText } from "@/lib/query-dashboards/mappings-text";
import { usePanelData } from "./use-panel-data";

const PREVIEW_DEBOUNCE_MS = 800;

const numberField = (value: string): number | null => {
	if (!value.trim()) return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
};

export default function PanelEditor({
	workspace,
	sources,
	panel,
	isNew,
	range,
	variables,
	selection,
	options: variableOptions,
	queue,
	onApply,
	onClose,
}: {
	workspace: WorkspaceId;
	sources: CatalogSource[];
	panel: Panel;
	isNew: boolean;
	range: RangeId;
	variables: readonly QdVariable[];
	selection: VariableSelection;
	options: Record<string, readonly string[]>;
	queue: RequestQueue;
	onApply: (panel: Panel) => void;
	onClose: () => void;
}) {
	const m = getMessage();
	const [title, setTitle] = useState(panel.title);
	const [viz, setViz] = useState<VizType>(panel.viz);
	const [opts, setOpts] = useState<PanelOptions>(panel.options);
	const [timeOverride, setTimeOverride] = useState<RangeId | null>(panel.timeOverride);
	const [rows, setRows] = useState<QueryRow[]>(() => panel.query.queries.map((q) => queryToRow(q, WINDOW_FOR[range])));
	const [formulas, setFormulas] = useState<FormulaRow[]>(() => panel.query.formulas.map(formulaToRow));
	const [warnAt, setWarnAt] = useState(() => String(panel.options.thresholds.find((t) => t.color === "warning")?.value ?? ""));
	const [errorAt, setErrorAt] = useState(() => String(panel.options.thresholds.find((t) => t.color === "error")?.value ?? ""));
	// SHIELD: more panel types — markdown, the list's filters and value mappings.
	const [markdown, setMarkdown] = useState(panel.markdown ?? "");
	const [list, setList] = useState<ListSpec>(panel.list ?? { ...DEFAULT_LIST });
	const [mappingText, setMappingText] = useState(() => mappingsToText(panel.options.mappings ?? []));
	const parsedMappings = useMemo(() => mappingsFromText(mappingText), [mappingText]);
	const kind = kindOfViz(viz);

	const thresholds = useMemo(() => {
		const out: PanelOptions["thresholds"] = [];
		const warn = numberField(warnAt);
		const err = numberField(errorAt);
		if (warn !== null) out.push({ value: warn, color: "warning" });
		if (err !== null) out.push({ value: err, color: "error" });
		return out.sort((a, b) => a.value - b.value);
	}, [warnAt, errorAt]);

	const draft: Panel = useMemo(
		() => ({
			...panel,
			title: title.trim(),
			viz,
			type: kind,
			timeOverride,
			options: { ...opts, thresholds, mappings: parsedMappings.mappings },
			query: kind === "query" ? { ...panel.query, queries: rows.map(rowToQuery), formulas: formulas.map(rowToFormula) } : { queries: [], formulas: [] },
			...(kind === "text" ? { markdown } : {}),
			...(kind === "list" ? { list } : {}),
		}),
		[panel, title, viz, kind, timeOverride, opts, thresholds, parsedMappings, rows, formulas, markdown, list]
	);

	const compileError = rows.map((r) => ({ name: r.name, ...compileRow(r) })).find((c) => c.error || !c.expr.trim());
	const queryValid = rows.length > 0 && !compileError && formulas.every((f) => f.expr.trim());
	const valid = parsedMappings.bad === null && (kind === "query" ? queryValid : kind === "text" ? markdown.length <= DASHBOARD_LIMITS.markdown : true);
	const { state, retry } = usePanelData({
		query: draft.query,
		range: timeOverride ?? range,
		variables,
		selection,
		options: variableOptions,
		refreshKey: 0,
		queue,
		enabled: valid && kind === "query",
		debounceMs: PREVIEW_DEBOUNCE_MS,
	});

	const setOpt = (patch: Partial<PanelOptions>) => setOpts((o) => ({ ...o, ...patch }));
	const heading = isNew ? m.QD_ADD_PANEL : m.QD_EDIT_PANEL;
	const showsReduce = kind === "query" && !["timeseries", "heatmap", "table", "state", "scatter"].includes(viz);
	const preview =
		kind === "text" ? <TextPanel panel={draft} /> : kind === "list" ? <ListPanel panel={draft} range={timeOverride ?? range} refreshKey={0} queue={queue} /> : <PanelBody panel={draft} state={state} retry={retry} />;

	return (
		<SlideoutMenu isOpen isDismissable={false} onOpenChange={(open) => (open ? undefined : onClose())} className="max-w-4xl" dialogClassName="gap-4" aria-label={heading}>
			<SlideoutMenu.Header onClose={onClose} closeLabel={m.QD_CLOSE} className="pr-12">
				<h2 className="text-md font-semibold text-text-primary">{heading}</h2>
				<p className="mt-1 text-sm text-tertiary">{m.QD_PANEL_EDITOR_HINT}</p>
			</SlideoutMenu.Header>
			<SlideoutMenu.Content className="gap-4 pb-6">
				<section aria-label={m.QD_PREVIEW} className="flex h-64 shrink-0 flex-col rounded-xl bg-bg-primary p-3 ring-1 ring-border-secondary">
					<p className="mb-1 truncate text-sm font-semibold text-text-primary">{title.trim() || m.QD_PANEL_UNTITLED}</p>
					<div className="min-h-0 flex-1">
						{valid ? (
							preview
						) : (
							<p className="flex h-full items-center justify-center text-sm text-tertiary">{parsedMappings.bad !== null ? m.QD_MAPPING_LINE_INVALID(parsedMappings.bad) : (compileError?.error ?? m.QD_PREVIEW_EMPTY)}</p>
						)}
					</div>
				</section>

				<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
					<Input size="sm" label={m.QD_PANEL_TITLE} value={title} onChange={setTitle} maxLength={120} />
					<Select size="sm" label={m.QD_VISUALIZATION} selectedKey={viz} onSelectionChange={(k) => k && setViz(String(k) as VizType)} items={VIZ_TYPES.map((v) => ({ id: v, label: m.QD_VIZ_LABEL[v] }))}>
						{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
					</Select>
					<Select
						size="sm"
						label={m.QD_TIME_OVERRIDE}
						selectedKey={timeOverride ?? "dashboard"}
						onSelectionChange={(k) => setTimeOverride(k === "dashboard" || !k ? null : (String(k) as RangeId))}
						items={[{ id: "dashboard", label: m.QD_TIME_DASHBOARD }, ...RANGE_IDS.map((r) => ({ id: r, label: m.QE_RANGE_LABEL[r] }))]}
					>
						{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
					</Select>
					{kind === "query" ? (
					<>
					<Select size="sm" label={m.QD_UNIT} selectedKey={opts.unit} onSelectionChange={(k) => k && setOpt({ unit: String(k) as PanelOptions["unit"] })} items={UNITS.map((u) => ({ id: u, label: m.QD_UNIT_LABEL[u] }))}>
						{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
					</Select>
					{showsReduce ? (
						<Select size="sm" label={m.QD_REDUCE} selectedKey={opts.reduce} onSelectionChange={(k) => k && setOpt({ reduce: String(k) as PanelOptions["reduce"] })} items={REDUCERS.map((r) => ({ id: r, label: m.QD_REDUCE_LABEL[r] }))}>
							{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
						</Select>
					) : null}
					<Input size="sm" label={m.QD_LEGEND} hint={m.QD_LEGEND_HINT} placeholder="{{service}}" value={opts.legend} onChange={(v) => setOpt({ legend: v })} maxLength={120} />
					<Input size="sm" label={m.QD_DECIMALS} type="number" value={opts.decimals === null ? "" : String(opts.decimals)} onChange={(v) => setOpt({ decimals: numberField(v) })} />
					{viz === "gauge" || viz === "bargauge" ? (
						<>
							<Input size="sm" label={m.QD_MIN} type="number" value={opts.min === null ? "" : String(opts.min)} onChange={(v) => setOpt({ min: numberField(v) })} />
							<Input size="sm" label={m.QD_MAX} type="number" value={opts.max === null ? "" : String(opts.max)} onChange={(v) => setOpt({ max: numberField(v) })} />
						</>
					) : null}
					<Input size="sm" label={m.QD_WARN_AT} type="number" value={warnAt} onChange={setWarnAt} />
					<Input size="sm" label={m.QD_ERROR_AT} type="number" value={errorAt} onChange={setErrorAt} />
					{viz === "timeseries" || viz === "scatter" || viz === "pie" ? (
						<Select
							size="sm"
							label={m.QD_LEGEND_PLACEMENT}
							selectedKey={opts.legendPlacement ?? "bottom"}
							onSelectionChange={(k) => k && setOpt({ legendPlacement: String(k) as PanelOptions["legendPlacement"] })}
							items={LEGEND_PLACEMENTS.map((p) => ({ id: p, label: m.QD_LEGEND_PLACEMENT_LABEL[p] }))}
						>
							{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
						</Select>
					) : null}
					{viz === "histogram" ? <Input size="sm" label={m.QD_BUCKETS} type="number" value={opts.buckets === null ? "" : String(opts.buckets)} onChange={(v) => setOpt({ buckets: numberField(v) })} /> : null}
					{viz === "toplist" || viz === "bargauge" ? <Input size="sm" label={m.QD_TOP_LIMIT} type="number" value={opts.limit === null ? "" : String(opts.limit)} onChange={(v) => setOpt({ limit: numberField(v) })} /> : null}
					{viz === "timeseries" ? <Toggle size="sm" label={m.QD_STACKED} isSelected={opts.stacked} onChange={(v) => setOpt({ stacked: v })} className="self-end pb-2" /> : null}
					</>
					) : null}
					{kind === "list" ? (
						<>
							<Input size="sm" label={m.QD_LIST_SERVICE} placeholder={m.QD_LIST_ANY} value={list.service} onChange={(v) => setList((l) => ({ ...l, service: v }))} maxLength={200} />
							<Input
								size="sm"
								label={m.QD_LIST_LIMIT}
								type="number"
								value={String(list.limit)}
								onChange={(v) => setList((l) => ({ ...l, limit: Math.max(1, Math.min(DASHBOARD_LIMITS.listLimit, Math.round(numberField(v) ?? DEFAULT_LIST.limit))) }))}
							/>
							{viz === "logs" ? (
								<>
									<Input size="sm" label={m.QD_LIST_SEARCH} value={list.search} onChange={(v) => setList((l) => ({ ...l, search: v }))} maxLength={DASHBOARD_LIMITS.listSearch} />
									<Select
										size="sm"
										label={m.QD_LIST_SEVERITY}
										selectedKey={list.severities[0] ?? "all"}
										onSelectionChange={(k) => setList((l) => ({ ...l, severities: !k || k === "all" ? [] : LIST_SEVERITIES.slice(LIST_SEVERITIES.indexOf(String(k) as (typeof LIST_SEVERITIES)[number])) }))}
										items={[{ id: "all", label: m.QD_LIST_ALL_SEVERITIES }, ...LIST_SEVERITIES.map((sv) => ({ id: sv, label: m.QD_LIST_SEVERITY_AT_LEAST(sv) }))]}
									>
										{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
									</Select>
								</>
							) : (
								<Select
									size="sm"
									label={m.QD_LIST_STATUS}
									selectedKey={list.status}
									onSelectionChange={(k) => k && setList((l) => ({ ...l, status: String(k) as ListSpec["status"] }))}
									items={(["any", "ok", "error"] as const).map((st) => ({ id: st, label: m.QD_LIST_STATUS_LABEL[st] }))}
								>
									{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
								</Select>
							)}
						</>
					) : null}
				</div>

				{kind === "query" ? <TextArea label={m.QD_MAPPINGS} hint={m.QD_MAPPINGS_HINT} value={mappingText} onChange={setMappingText} rows={3} textAreaClassName="font-mono text-xs" /> : null}
				{kind === "text" ? (
					<TextArea label={m.QD_MARKDOWN} hint={m.QD_MARKDOWN_HINT(DASHBOARD_LIMITS.markdown)} value={markdown} onChange={setMarkdown} rows={10} maxLength={DASHBOARD_LIMITS.markdown} textAreaClassName="font-mono text-xs" />
				) : null}

				{kind === "query" ? (
				<QueryEditor
					workspace={workspace}
					sources={sources}
					rows={rows}
					formulas={formulas}
					onRowsChange={setRows}
					onFormulasChange={setFormulas}
					range={timeOverride ?? range}
					errorRef={state.status === "error" ? state.ref : compileError?.name}
					hint={variables.length ? m.QD_VARIABLES_HINT(variables.map((v) => `$${v.name}`).join(", ")) : undefined}
				/>
				) : null}
			</SlideoutMenu.Content>
			<SlideoutMenu.Footer className="flex justify-end gap-2">
				<Button size="sm" color="secondary" onPress={onClose}>
					{m.QD_CANCEL}
				</Button>
				<Button size="sm" color="primary" isDisabled={!valid} onPress={() => onApply(draft)}>
					{isNew ? m.QD_ADD_PANEL_APPLY : m.QD_APPLY}
				</Button>
			</SlideoutMenu.Footer>
		</SlideoutMenu>
	);
}
