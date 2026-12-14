"use client";

/**
 * SHIELD: dashboard variables — add, change and remove a board's variables.
 * The server checks every definition again when they are saved.
 */

import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { MAX_VARIABLES, VARIABLE_KINDS, type DashboardVariable, type VariableKind } from "@/lib/platform/manage-dashboard/variables";

type Draft = DashboardVariable & { valuesText: string };

const toDraft = (v: DashboardVariable): Draft => ({ ...v, valuesText: (v.values || []).join("\n") });
const fromDraft = ({ valuesText, ...v }: Draft): DashboardVariable => ({
	name: v.name.trim(),
	label: v.label.trim() || v.name.trim(),
	kind: v.kind,
	multi: v.multi,
	includeAll: v.includeAll,
	...(v.kind === "query" ? { query: v.query || "" } : {}),
	...(v.kind === "custom" ? { values: valuesText.split("\n").map((x) => x.trim()).filter(Boolean) } : {}),
});

const SELECT = "h-9 w-full rounded-md border border-stone-200 bg-white px-2 text-sm dark:border-stone-700 dark:bg-stone-900";

export default function VariablesEditor({
	open,
	variables,
	onClose,
	onSave,
}: {
	open: boolean;
	variables: DashboardVariable[];
	onClose: () => void;
	/** Saves and resolves to an error message, or null when saved. */
	onSave: (variables: DashboardVariable[]) => Promise<string | null>;
}) {
	const m = getMessage();
	const [drafts, setDrafts] = useState<Draft[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	useEffect(() => {
		if (open) {
			setDrafts(variables.map(toDraft));
			setError(null);
		}
	}, [open, variables]);

	const update = (i: number, patch: Partial<Draft>) => setDrafts((d) => d.map((x, j) => (j === i ? { ...x, ...patch } : x)));
	const add = () =>
		setDrafts((d) => {
			const used = new Set(d.map((x) => x.name));
			const kind = (["service", "model", "environment", "host"] as VariableKind[]).find((k) => !used.has(k)) || "custom";
			const name = kind === "custom" ? `var${d.length + 1}` : kind;
			return [...d, { name, label: name, kind, multi: false, includeAll: true, valuesText: "" }];
		});
	const save = async () => {
		setSaving(true);
		setError(null);
		const err = await onSave(drafts.map(fromDraft));
		setSaving(false);
		if (err) setError(err);
		else onClose();
	};

	return (
		<Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
			<DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{m.DASHBOARD_VARIABLES_TITLE}</DialogTitle>
					<DialogDescription>{m.DASHBOARD_VARIABLES_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="space-y-4">
					{!drafts.length ? <p className="text-sm text-stone-500 dark:text-stone-400">{m.DASHBOARD_VARIABLES_EMPTY}</p> : null}
					{drafts.map((d, i) => (
						<fieldset key={i} className="space-y-2 rounded-lg border border-stone-200 p-3 dark:border-stone-800">
							<div className="grid gap-2 sm:grid-cols-3">
								<label className="space-y-1 text-xs text-stone-600 dark:text-stone-300">
									<span>{m.DASHBOARD_VARIABLE_FIELD_NAME}</span>
									<Input value={d.name} onChange={(e) => update(i, { name: e.target.value })} />
								</label>
								<label className="space-y-1 text-xs text-stone-600 dark:text-stone-300">
									<span>{m.DASHBOARD_VARIABLE_FIELD_LABEL}</span>
									<Input value={d.label} onChange={(e) => update(i, { label: e.target.value })} />
								</label>
								<label className="space-y-1 text-xs text-stone-600 dark:text-stone-300">
									<span>{m.DASHBOARD_VARIABLE_FIELD_KIND}</span>
									<select className={SELECT} value={d.kind} onChange={(e) => update(i, { kind: e.target.value as VariableKind })}>
										{VARIABLE_KINDS.map((k) => (
											<option key={k} value={k}>
												{m.DASHBOARD_VARIABLE_KIND_LABELS[k]}
											</option>
										))}
									</select>
								</label>
							</div>
							{d.kind === "query" ? (
								<label className="block space-y-1 text-xs text-stone-600 dark:text-stone-300">
									<span>{m.DASHBOARD_VARIABLE_FIELD_QUERY}</span>
									<Textarea className="font-mono text-xs" rows={3} value={d.query || ""} onChange={(e) => update(i, { query: e.target.value })} />
								</label>
							) : null}
							{d.kind === "custom" ? (
								<label className="block space-y-1 text-xs text-stone-600 dark:text-stone-300">
									<span>{m.DASHBOARD_VARIABLE_FIELD_VALUES}</span>
									<Textarea className="text-xs" rows={3} value={d.valuesText} onChange={(e) => update(i, { valuesText: e.target.value })} />
								</label>
							) : null}
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div className="flex gap-4 text-xs text-stone-700 dark:text-stone-300">
									<label className="flex items-center gap-1.5">
										<Checkbox checked={d.multi} onCheckedChange={(on) => update(i, { multi: on === true })} />
										{m.DASHBOARD_VARIABLE_FIELD_MULTI}
									</label>
									<label className="flex items-center gap-1.5">
										<Checkbox checked={d.includeAll} onCheckedChange={(on) => update(i, { includeAll: on === true })} />
										{m.DASHBOARD_VARIABLE_FIELD_ALL}
									</label>
								</div>
								<Button type="button" variant="ghost" size="sm" aria-label={m.DASHBOARD_VARIABLES_REMOVE(d.name)} onClick={() => setDrafts((x) => x.filter((_, j) => j !== i))}>
									<Trash2 className="h-4 w-4" aria-hidden />
								</Button>
							</div>
						</fieldset>
					))}
					{drafts.length < MAX_VARIABLES ? (
						<Button type="button" variant="outline" size="sm" className="gap-1" onClick={add}>
							<Plus className="h-4 w-4" aria-hidden />
							{m.DASHBOARD_VARIABLES_ADD}
						</Button>
					) : null}
					{error ? (
						<p role="alert" className="text-sm text-rose-600 dark:text-rose-400">
							{error}
						</p>
					) : null}
				</div>
				<DialogFooter>
					<Button type="button" variant="ghost" onClick={onClose}>
						{m.DASHBOARD_VARIABLES_CANCEL}
					</Button>
					<Button type="button" onClick={save} disabled={saving}>
						{m.DASHBOARD_VARIABLES_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
