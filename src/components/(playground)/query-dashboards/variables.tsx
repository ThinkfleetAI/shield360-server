"use client";

// SHIELD: query dashboards — the variables bar above the panels, where a viewer
// picks values, and the editor where an editor defines them. A query
// variable's values come from the engine (the label's values over the last
// hour, for the person asking), so a viewer is offered only what they may read.

import { useEffect, useState } from "react";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { SlideoutMenu } from "@/components/application/slideout-menus/slideout-menu";
import { Button } from "@/components/base/buttons/button";
import { Dropdown } from "@/components/base/dropdown/dropdown";
import { Input } from "@/components/base/input/input";
import { Select } from "@/components/base/select/select";
import { Toggle } from "@/components/base/toggle/toggle";
import getMessage from "@/constants/messages";
import { isQueryDashboardError } from "@/lib/query-dashboards/errors";
import type { RequestQueue } from "@/lib/query-dashboards/loading";
import { optionsFromSeries, parseVariables, variableOptionsExpr, type QdVariable, type VariableSelection } from "@/lib/query-dashboards/variables";
import type { CatalogSource } from "../query/query-editor";

const ALL = "__all__";

/** Each query variable's options, read through the page's queue. */
export function useVariableOptions(variables: readonly QdVariable[], queue: RequestQueue, refreshKey: number): Record<string, string[]> {
	const [options, setOptions] = useState<Record<string, string[]>>({});
	const key = JSON.stringify(variables);
	useEffect(() => {
		const controller = new AbortController();
		const custom = Object.fromEntries(variables.filter((v) => v.kind === "custom").map((v) => [v.name, v.values ?? []]));
		setOptions((prev) => ({ ...prev, ...custom }));
		for (const v of variables.filter((x) => x.kind === "query")) {
			let expr: string;
			try {
				expr = variableOptionsExpr(v);
			} catch {
				continue;
			}
			queue
				.run(
					() =>
						fetch("/api/query", {
							method: "POST",
							headers: { "content-type": "application/json" },
							signal: controller.signal,
							body: JSON.stringify({ time: Math.floor(Date.now() / 60_000) * 60, queries: [{ name: "V", type: "promql", expr }] }),
						}),
					controller.signal
				)
				.then((res) => res.json().then((body) => ({ ok: res.ok, body })))
				.then(({ ok, body }) => {
					const series = ok ? (body?.data?.results?.[0]?.series ?? []) : [];
					setOptions((prev) => ({ ...prev, [v.name]: optionsFromSeries(series, v.labelKey as string) }));
				})
				.catch(() => undefined);
		}
		return () => controller.abort();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [key, queue, refreshKey]);
	return options;
}

function VariableControl({ variable, options, chosen, onChange }: { variable: QdVariable; options: string[]; chosen: string[]; onChange: (values: string[]) => void }) {
	const m = getMessage();
	if (!variable.multi) {
		const items = [...(variable.includeAll ? [{ id: ALL, label: m.QD_ALL }] : []), ...options.map((o) => ({ id: o, label: o }))];
		const selected = chosen[0] ?? (variable.includeAll ? ALL : (options[0] ?? null));
		return (
			<div className="w-48">
				<Select size="sm" aria-label={variable.label} selectedKey={selected} placeholder={m.QD_NO_OPTIONS} onSelectionChange={(k) => onChange(!k || k === ALL ? [] : [String(k)])} items={items}>
					{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
				</Select>
			</div>
		);
	}
	const summary = chosen.length ? (chosen.length > 2 ? m.QD_CHOSEN_COUNT(chosen.length) : chosen.join(", ")) : m.QD_ALL;
	return (
		<Dropdown.Root>
			<Button size="sm" color="secondary" iconTrailing={ChevronDown} aria-label={m.QD_VARIABLE_PICK(variable.label, summary)}>
				{summary}
			</Button>
			<Dropdown.Popover className="max-h-80 w-64">
				<Dropdown.Menu
					aria-label={variable.label}
					selectionMode="multiple"
					selectedKeys={new Set(chosen)}
					onSelectionChange={(keys) => onChange(keys === "all" ? [] : Array.from(keys, String))}
					items={options.map((o) => ({ id: o }))}
				>
					{(item) => <Dropdown.Item id={item.id} label={item.id} selectionIndicator="checkbox" />}
				</Dropdown.Menu>
			</Dropdown.Popover>
		</Dropdown.Root>
	);
}

export function VariablesBar({
	variables,
	options,
	selection,
	onChange,
}: {
	variables: readonly QdVariable[];
	options: Record<string, string[]>;
	selection: VariableSelection;
	onChange: (selection: VariableSelection) => void;
}) {
	const m = getMessage();
	if (!variables.length) return null;
	return (
		<div role="group" aria-label={m.QD_VARIABLES} className="flex flex-wrap items-center gap-3">
			{variables.map((v) => (
				<div key={v.name} className="flex items-center gap-2">
					<span className="text-xs font-medium text-text-secondary">{v.label}</span>
					<VariableControl variable={v} options={options[v.name] ?? []} chosen={selection[v.name] ?? []} onChange={(values) => onChange({ ...selection, [v.name]: values })} />
				</div>
			))}
		</div>
	);
}

type Draft = { name: string; label: string; kind: "custom" | "query"; values: string; source: string; labelKey: string; multi: boolean; includeAll: boolean };

const toDraft = (v: QdVariable): Draft => ({
	name: v.name,
	label: v.label,
	kind: v.kind,
	values: (v.values ?? []).join(", "),
	source: v.source ?? "",
	labelKey: v.labelKey ?? "",
	multi: v.multi,
	includeAll: v.includeAll,
});

const fromDraft = (d: Draft) => ({
	name: d.name.trim(),
	label: d.label.trim() || d.name.trim(),
	kind: d.kind,
	...(d.kind === "custom"
		? {
				values: d.values
					.split(",")
					.map((s) => s.trim())
					.filter(Boolean),
			}
		: { source: d.source, labelKey: d.labelKey.trim() }),
	multi: d.multi,
	includeAll: d.includeAll,
});

export function VariablesEditor({ variables, sources, onApply, onClose }: { variables: readonly QdVariable[]; sources: CatalogSource[]; onApply: (variables: QdVariable[]) => void; onClose: () => void }) {
	const m = getMessage();
	const [drafts, setDrafts] = useState<Draft[]>(() => variables.map(toDraft));
	const [error, setError] = useState<string | null>(null);
	const update = (i: number, patch: Partial<Draft>) => setDrafts((ds) => ds.map((d, j) => (j === i ? { ...d, ...patch } : d)));
	const apply = () => {
		try {
			onApply(parseVariables(drafts.map(fromDraft)));
		} catch (err) {
			setError(isQueryDashboardError(err) ? err.message : m.QD_VARIABLES_INVALID);
		}
	};
	return (
		<SlideoutMenu isOpen isDismissable={false} onOpenChange={(open) => (open ? undefined : onClose())} className="max-w-2xl" dialogClassName="gap-4" aria-label={m.QD_VARIABLES}>
			<SlideoutMenu.Header onClose={onClose} closeLabel={m.QD_CLOSE} className="pr-12">
				<h2 className="text-md font-semibold text-text-primary">{m.QD_VARIABLES}</h2>
				<p className="mt-1 text-sm text-tertiary">{m.QD_VARIABLES_EDITOR_HINT}</p>
			</SlideoutMenu.Header>
			<SlideoutMenu.Content className="gap-4 pb-6">
				{drafts.length === 0 ? <p className="text-sm text-tertiary">{m.QD_VARIABLES_EMPTY}</p> : null}
				{drafts.map((d, i) => {
					const source = sources.find((s) => s.name === d.source);
					return (
						<fieldset key={i} className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-border-secondary">
							<legend className="sr-only">{d.name || m.QD_VARIABLE_NEW}</legend>
							<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
								<Input size="sm" label={m.QD_VARIABLE_NAME} hint={m.QD_VARIABLE_NAME_HINT} value={d.name} onChange={(v) => update(i, { name: v })} maxLength={32} />
								<Input size="sm" label={m.QD_VARIABLE_LABEL} value={d.label} onChange={(v) => update(i, { label: v })} maxLength={60} />
								<Select size="sm" label={m.QD_VARIABLE_KIND} selectedKey={d.kind} onSelectionChange={(k) => k && update(i, { kind: String(k) as Draft["kind"] })} items={[{ id: "custom", label: m.QD_VARIABLE_KIND_CUSTOM }, { id: "query", label: m.QD_VARIABLE_KIND_QUERY }]}>
									{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
								</Select>
							</div>
							{d.kind === "custom" ? (
								<Input size="sm" label={m.QD_VARIABLE_VALUES} hint={m.QD_VARIABLE_VALUES_HINT} value={d.values} onChange={(v) => update(i, { values: v })} />
							) : (
								<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
									<Select size="sm" label={m.QE_SOURCE} selectedKey={d.source || null} onSelectionChange={(k) => k && update(i, { source: String(k), labelKey: sources.find((s) => s.name === String(k))?.labels[0] ?? "" })} items={sources.map((s) => ({ id: s.name, label: s.name }))}>
										{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
									</Select>
									<Input size="sm" label={m.QD_VARIABLE_LABEL_KEY} hint={source?.labels.length ? m.QE_LABELS_HINT(source.labels.join(", ")) : undefined} value={d.labelKey} onChange={(v) => update(i, { labelKey: v })} />
								</div>
							)}
							<div className="flex flex-wrap items-center gap-4">
								<Toggle size="sm" label={m.QD_VARIABLE_MULTI} isSelected={d.multi} onChange={(v) => update(i, { multi: v })} />
								<Toggle size="sm" label={m.QD_VARIABLE_INCLUDE_ALL} isSelected={d.includeAll} onChange={(v) => update(i, { includeAll: v })} />
								<Button size="xs" color="tertiary" iconLeading={Trash2} className="ml-auto" onPress={() => setDrafts((ds) => ds.filter((_, j) => j !== i))}>
									{m.QE_REMOVE}
								</Button>
							</div>
						</fieldset>
					);
				})}
				<div>
					<Button size="sm" color="secondary" iconLeading={Plus} isDisabled={drafts.length >= 10} onPress={() => setDrafts((ds) => [...ds, { name: "", label: "", kind: "query", values: "", source: sources[0]?.name ?? "", labelKey: sources[0]?.labels[0] ?? "", multi: false, includeAll: true }])}>
						{m.QD_VARIABLE_ADD}
					</Button>
				</div>
				{error ? (
					<p role="alert" className="text-sm text-error-primary">
						{error}
					</p>
				) : null}
			</SlideoutMenu.Content>
			<SlideoutMenu.Footer className="flex justify-end gap-2">
				<Button size="sm" color="secondary" onPress={onClose}>
					{m.QD_CANCEL}
				</Button>
				<Button size="sm" color="primary" onPress={apply}>
					{m.QD_APPLY}
				</Button>
			</SlideoutMenu.Footer>
		</SlideoutMenu>
	);
}
