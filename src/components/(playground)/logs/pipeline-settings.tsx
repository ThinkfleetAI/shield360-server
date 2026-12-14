"use client";

// SHIELD: log pipelines — Settings → Collection & deployment → Log pipelines.
// Edit the environment's ordered steps, try them on pasted lines, save a new
// version (which ingest picks up within 30 seconds), see what ingest did with
// the version running now, and load an earlier version back into the editor.
// The server checks permissions; this page only shows what it was answered.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Loader2, Plus, Trash2, Workflow } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import {
	LOG_CONDITION_FIELDS,
	LOG_CONDITION_OPS,
	LOG_PROCESSOR_TYPES,
	LOG_REDACTION_BUILTINS,
	LOG_SEVERITIES,
	type LogProcessorType,
} from "@/lib/platform/logs/pipeline/model";
import type { LogPipelineView } from "@/lib/platform/logs/pipeline/store";
import type { LogPreviewResult } from "@/lib/platform/logs/pipeline/engine";

const URL = "/api/telemetry/logs/pipeline";
const TOAST_ID = "log-pipeline";
const SELECT = "h-9 rounded-md border border-stone-200 bg-white px-2 text-sm dark:border-stone-800 dark:bg-stone-950";

type Condition = { field: string; key?: string; op: string; value?: string };
/** A step as the editor holds it: every field any type uses, sent as the server expects. */
type Step = Record<string, any> & { id: string; type: LogProcessorType; enabled: boolean; when?: Condition[] };

async function call(url: string, init?: RequestInit): Promise<any> {
	const res = await fetch(url, { ...init, headers: init?.body ? { "Content-Type": "application/json" } : undefined });
	const json = await res.json().catch(() => ({}));
	if (!res.ok || json?.err) {
		const error = new Error(typeof json?.err === "string" ? json.err : getMessage().LOG_PIPELINE_FAILED) as Error & { status?: number };
		error.status = res.status;
		throw error;
	}
	return json.data;
}

const newId = () => Math.random().toString(36).slice(2, 10);

function newStep(type: LogProcessorType): Step {
	const base: Step = { id: newId(), type, enabled: true };
	switch (type) {
		case "parse_json":
			return { ...base, source: "body" };
		case "parse_regex":
		case "parse_grok":
			return { ...base, source: "body", pattern: "" };
		case "remap":
			return { ...base, mappings: [{ from: "", to: "" }] };
		case "drop":
			return { ...base, when: [{ field: "body", op: "contains", value: "" }] };
		case "redact":
			return { ...base, builtin: "email", target: "all" };
		case "set_severity":
			return { ...base, fromKey: "level" };
	}
}

const fmt = (n: number) => n.toLocaleString();
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "");

function Field({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<label className="flex min-w-0 flex-col gap-1 text-xs text-stone-600 dark:text-stone-400">
			<span>{label}</span>
			{children}
		</label>
	);
}

function SourceFields({ step, set }: { step: Step; set: (next: Partial<Step>) => void }) {
	const m = getMessage();
	return (
		<div className="flex flex-wrap gap-3">
			<Field label={m.LOG_PIPELINE_SOURCE}>
				<select className={SELECT} value={step.source || "body"} onChange={(e) => set({ source: e.target.value })}>
					<option value="body">{m.LOG_PIPELINE_SOURCE_BODY}</option>
					<option value="attribute">{m.LOG_PIPELINE_SOURCE_ATTRIBUTE}</option>
				</select>
			</Field>
			{step.source === "attribute" ? (
				<Field label={m.LOG_PIPELINE_SOURCE_KEY}>
					<Input value={step.sourceKey || ""} onChange={(e) => set({ sourceKey: e.target.value })} />
				</Field>
			) : null}
			<Field label={m.LOG_PIPELINE_PREFIX}>
				<Input value={step.prefix || ""} onChange={(e) => set({ prefix: e.target.value })} />
			</Field>
		</div>
	);
}

function Conditions({ step, set, required }: { step: Step; set: (next: Partial<Step>) => void; required: boolean }) {
	const m = getMessage();
	const list = step.when || [];
	const update = (index: number, next: Partial<Condition>) => set({ when: list.map((c, i) => (i === index ? { ...c, ...next } : c)) });
	const remove = (index: number) => {
		const rest = list.filter((_, i) => i !== index);
		set({ when: rest.length ? rest : undefined });
	};
	return (
		<div className="flex flex-col gap-2">
			<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.LOG_PIPELINE_WHEN}</span>
			{!list.length ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.LOG_PIPELINE_WHEN_ALWAYS}</p> : null}
			{list.map((c, i) => (
				<div key={i} className="flex flex-wrap items-end gap-2">
					<select aria-label={m.LOG_PIPELINE_WHEN} className={SELECT} value={c.field} onChange={(e) => update(i, { field: e.target.value })}>
						{LOG_CONDITION_FIELDS.map((f) => (
							<option key={f} value={f}>
								{m.LOG_PIPELINE_CONDITION_FIELDS[f]}
							</option>
						))}
					</select>
					{c.field === "attribute" ? <Input aria-label={m.LOG_PIPELINE_CONDITION_KEY} placeholder={m.LOG_PIPELINE_CONDITION_KEY} className="w-40" value={c.key || ""} onChange={(e) => update(i, { key: e.target.value })} /> : null}
					<select aria-label={m.LOG_PIPELINE_CONDITION_VALUE} className={SELECT} value={c.op} onChange={(e) => update(i, { op: e.target.value })}>
						{LOG_CONDITION_OPS.map((op) => (
							<option key={op} value={op}>
								{m.LOG_PIPELINE_CONDITION_OPS[op]}
							</option>
						))}
					</select>
					{c.op !== "exists" ? <Input aria-label={m.LOG_PIPELINE_CONDITION_VALUE} placeholder={m.LOG_PIPELINE_CONDITION_VALUE} className="w-56" value={c.value || ""} onChange={(e) => update(i, { value: e.target.value })} /> : null}
					{!required || list.length > 1 ? (
						<Button type="button" size="icon" variant="ghost" aria-label={m.LOG_PIPELINE_REMOVE_CONDITION} onClick={() => remove(i)}>
							<Trash2 className="h-4 w-4" />
						</Button>
					) : null}
				</div>
			))}
			<div>
				<Button type="button" size="sm" variant="outline" onClick={() => set({ when: [...list, { field: "body", op: "contains", value: "" }] })}>
					<Plus className="mr-1 h-3.5 w-3.5" />
					{m.LOG_PIPELINE_ADD_CONDITION}
				</Button>
			</div>
		</div>
	);
}

function StepBody({ step, set }: { step: Step; set: (next: Partial<Step>) => void }) {
	const m = getMessage();
	switch (step.type) {
		case "parse_json":
			return (
				<>
					<SourceFields step={step} set={set} />
					<Field label={m.LOG_PIPELINE_MESSAGE_KEY}>
						<Input className="max-w-xs" value={step.messageKey || ""} onChange={(e) => set({ messageKey: e.target.value })} />
					</Field>
				</>
			);
		case "parse_regex":
		case "parse_grok":
			return (
				<>
					<SourceFields step={step} set={set} />
					<Field label={m.LOG_PIPELINE_PATTERN}>
						<Input className="font-mono" value={step.pattern || ""} onChange={(e) => set({ pattern: e.target.value })} />
					</Field>
				</>
			);
		case "remap": {
			const mappings: { from: string; to: string; keep?: boolean }[] = step.mappings || [];
			const update = (index: number, next: Partial<{ from: string; to: string; keep: boolean }>) => set({ mappings: mappings.map((x, i) => (i === index ? { ...x, ...next } : x)) });
			return (
				<div className="flex flex-col gap-2">
					{mappings.map((x, i) => (
						<div key={i} className="flex flex-wrap items-end gap-2">
							<Field label={m.LOG_PIPELINE_MAPPING_FROM}>
								<Input value={x.from} onChange={(e) => update(i, { from: e.target.value })} />
							</Field>
							<Field label={m.LOG_PIPELINE_MAPPING_TO}>
								<Input value={x.to} onChange={(e) => update(i, { to: e.target.value })} />
							</Field>
							<label className="flex items-center gap-2 pb-2 text-xs text-stone-600 dark:text-stone-400">
								<Switch checked={!!x.keep} onCheckedChange={(keep) => update(i, { keep })} />
								{m.LOG_PIPELINE_MAPPING_KEEP}
							</label>
							{mappings.length > 1 ? (
								<Button type="button" size="icon" variant="ghost" aria-label={m.LOG_PIPELINE_REMOVE_CONDITION} onClick={() => set({ mappings: mappings.filter((_, j) => j !== i) })}>
									<Trash2 className="h-4 w-4" />
								</Button>
							) : null}
						</div>
					))}
					<div>
						<Button type="button" size="sm" variant="outline" onClick={() => set({ mappings: [...mappings, { from: "", to: "" }] })}>
							<Plus className="mr-1 h-3.5 w-3.5" />
							{m.LOG_PIPELINE_ADD_MAPPING}
						</Button>
					</div>
				</div>
			);
		}
		case "drop":
			return null;
		case "redact":
			return (
				<div className="flex flex-wrap items-end gap-3">
					<Field label={m.LOG_PIPELINE_REDACT_WHAT}>
						<select
							className={SELECT}
							value={step.builtin || "custom"}
							onChange={(e) => (e.target.value === "custom" ? set({ builtin: undefined, pattern: step.pattern || "" }) : set({ builtin: e.target.value, pattern: undefined }))}
						>
							{Object.keys(LOG_REDACTION_BUILTINS).map((b) => (
								<option key={b} value={b}>
									{m.LOG_PIPELINE_REDACT_BUILTINS[b]}
								</option>
							))}
							<option value="custom">{m.LOG_PIPELINE_REDACT_CUSTOM}</option>
						</select>
					</Field>
					{!step.builtin ? (
						<Field label={m.LOG_PIPELINE_PATTERN}>
							<Input className="w-72 font-mono" value={step.pattern || ""} onChange={(e) => set({ pattern: e.target.value })} />
						</Field>
					) : null}
					<Field label={m.LOG_PIPELINE_TARGET}>
						<select className={SELECT} value={step.target || "all"} onChange={(e) => set({ target: e.target.value })}>
							{Object.entries(m.LOG_PIPELINE_TARGETS).map(([value, label]) => (
								<option key={value} value={value}>
									{label}
								</option>
							))}
						</select>
					</Field>
					<Field label={m.LOG_PIPELINE_REPLACEMENT}>
						<Input className="w-48" value={step.replacement || ""} onChange={(e) => set({ replacement: e.target.value })} />
					</Field>
				</div>
			);
		case "set_severity":
			return (
				<div className="flex flex-wrap items-end gap-3">
					<Field label={m.LOG_PIPELINE_LEVEL}>
						<select className={SELECT} value={step.level || "from"} onChange={(e) => (e.target.value === "from" ? set({ level: undefined, fromKey: step.fromKey || "level" }) : set({ level: e.target.value, fromKey: undefined }))}>
							<option value="from">{m.LOG_PIPELINE_LEVEL_FROM_ATTRIBUTE}</option>
							{LOG_SEVERITIES.map((s) => (
								<option key={s} value={s}>
									{s}
								</option>
							))}
						</select>
					</Field>
					{!step.level ? (
						<Field label={m.LOG_PIPELINE_FROM_KEY}>
							<Input value={step.fromKey || ""} onChange={(e) => set({ fromKey: e.target.value })} />
						</Field>
					) : null}
				</div>
			);
	}
}

/** The step as the server takes it: empty optional fields left out. */
function toPayload(step: Step): Step {
	const out: Step = { ...step };
	for (const key of ["name", "prefix", "messageKey", "replacement", "sourceKey"]) if (out[key] === "") delete out[key];
	if (out.source !== "attribute") delete out.sourceKey;
	return out;
}

export default function LogPipelineSettings() {
	const m = getMessage();
	const [view, setView] = useState<LogPipelineView | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [steps, setSteps] = useState<Step[]>([]);
	const [enabled, setEnabled] = useState(true);
	const [dirty, setDirty] = useState(false);
	const [saving, setSaving] = useState(false);
	const [conflict, setConflict] = useState(false);
	const [addType, setAddType] = useState<LogProcessorType>("parse_json");
	const [samples, setSamples] = useState("");
	const [preview, setPreview] = useState<LogPreviewResult[] | null>(null);
	const [previewError, setPreviewError] = useState<string | null>(null);
	const [previewing, setPreviewing] = useState(false);

	const load = useCallback(() => {
		setError(null);
		setConflict(false);
		call(URL)
			.then((data: LogPipelineView) => {
				setView(data);
				setSteps((data.processors || []) as Step[]);
				setEnabled(data.enabled !== false);
				setDirty(false);
			})
			.catch((err: Error) => setError(err.message));
	}, []);

	useEffect(() => load(), [load]);

	const change = (next: Step[]) => {
		setSteps(next);
		setDirty(true);
	};
	const setStep = (index: number, patch: Partial<Step>) => change(steps.map((s, i) => (i === index ? ({ ...s, ...patch } as Step) : s)));
	const move = (index: number, by: number) => {
		const next = [...steps];
		const [s] = next.splice(index, 1);
		next.splice(index + by, 0, s);
		change(next);
	};

	const payload = useMemo(() => ({ enabled, processors: steps.map(toPayload) }), [enabled, steps]);

	const save = () => {
		setSaving(true);
		toast.loading(m.SAVING, { id: TOAST_ID });
		call(URL, { method: "PUT", body: JSON.stringify({ ...payload, version: view?.version ?? 0 }) })
			.then((data: LogPipelineView) => {
				setView(data);
				setSteps((data.processors || []) as Step[]);
				setEnabled(data.enabled !== false);
				setDirty(false);
				toast.success(m.LOG_PIPELINE_SAVED(data.version), { id: TOAST_ID });
			})
			.catch((err: Error & { status?: number }) => {
				if (err.status === 409) setConflict(true);
				toast.error(err.status === 403 ? m.LOG_PIPELINE_READ_ONLY : err.message, { id: TOAST_ID });
			})
			.finally(() => setSaving(false));
	};

	const runPreview = () => {
		const lines = samples.split("\n").map((l) => l.trimEnd()).filter(Boolean).slice(0, 50);
		if (!lines.length) {
			setPreviewError(m.LOG_PIPELINE_PREVIEW_EMPTY);
			return;
		}
		setPreviewing(true);
		setPreviewError(null);
		call(`${URL}/preview`, { method: "POST", body: JSON.stringify({ ...payload, samples: lines }) })
			.then((data: LogPreviewResult[]) => setPreview(data))
			.catch((err: Error) => {
				setPreview(null);
				setPreviewError(err.message);
			})
			.finally(() => setPreviewing(false));
	};

	if (error && !view) {
		return (
			<Card className="w-full max-w-4xl">
				<CardContent className="flex items-center justify-between gap-3 py-6 text-sm text-red-700 dark:text-red-300">
					<span role="alert">{error}</span>
					<Button size="sm" variant="outline" onClick={load}>
						{m.LOG_PIPELINE_RELOAD}
					</Button>
				</CardContent>
			</Card>
		);
	}
	if (!view) {
		return (
			<div className="w-full max-w-4xl animate-pulse" aria-busy="true">
				<div className="h-48 bg-stone-100 dark:bg-stone-900" />
			</div>
		);
	}

	const stats = view.stats;
	return (
		<div className="flex w-full max-w-4xl flex-col gap-4">
			<Card>
				<CardHeader className="gap-2">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<CardTitle className="flex items-center gap-2 text-base">
							<Workflow className="h-4 w-4" />
							{m.LOG_PIPELINE_TITLE}
							{dirty ? <Badge variant="outline">{m.LOG_PIPELINE_UNSAVED}</Badge> : null}
						</CardTitle>
						<label className="flex items-center gap-2 text-sm">
							<Switch
								checked={enabled}
								onCheckedChange={(v) => {
									setEnabled(v);
									setDirty(true);
								}}
							/>
							{m.LOG_PIPELINE_ENABLED}
						</label>
					</div>
					<p className="text-sm text-stone-600 dark:text-stone-400">{m.LOG_PIPELINE_DESCRIPTION}</p>
					{view.version ? (
						<p className="text-xs text-stone-500 dark:text-stone-400">
							{stats.seen ? m.LOG_PIPELINE_STATS(when(stats.since), fmt(stats.seen), fmt(stats.dropped), fmt(stats.failed), fmt(stats.skipped)) : m.LOG_PIPELINE_STATS_NONE}
						</p>
					) : null}
					{stats.lastFailure ? <p className="text-xs text-amber-700 dark:text-amber-300">{m.LOG_PIPELINE_LAST_FAILURE(stats.lastFailure, when(stats.lastFailureAt))}</p> : null}
				</CardHeader>
				<CardContent className="flex flex-col gap-3">
					{!steps.length ? <p className="text-sm text-stone-500 dark:text-stone-400">{m.LOG_PIPELINE_EMPTY}</p> : null}
					{steps.map((step, i) => (
						<section key={step.id} className="flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-800" aria-label={m.LOG_PIPELINE_STEP_TYPES[step.type]}>
							<header className="flex flex-wrap items-center justify-between gap-2">
								<div className="flex items-center gap-2">
									<Badge variant="outline">{i + 1}</Badge>
									<span className="text-sm font-medium">{m.LOG_PIPELINE_STEP_TYPES[step.type]}</span>
									<span className="font-mono text-xs text-stone-400">{step.id}</span>
								</div>
								<div className="flex items-center gap-1">
									<label className="mr-2 flex items-center gap-1 text-xs">
										<Switch checked={step.enabled !== false} onCheckedChange={(v) => setStep(i, { enabled: v })} />
										{m.LOG_PIPELINE_STEP_ENABLED}
									</label>
									<Button type="button" size="icon" variant="ghost" aria-label={m.LOG_PIPELINE_MOVE_UP} disabled={i === 0} onClick={() => move(i, -1)}>
										<ArrowUp className="h-4 w-4" />
									</Button>
									<Button type="button" size="icon" variant="ghost" aria-label={m.LOG_PIPELINE_MOVE_DOWN} disabled={i === steps.length - 1} onClick={() => move(i, 1)}>
										<ArrowDown className="h-4 w-4" />
									</Button>
									<Button type="button" size="icon" variant="ghost" aria-label={m.LOG_PIPELINE_REMOVE} onClick={() => change(steps.filter((_, j) => j !== i))}>
										<Trash2 className="h-4 w-4" />
									</Button>
								</div>
							</header>
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.LOG_PIPELINE_STEP_HELP[step.type]}</p>
							<Field label={m.LOG_PIPELINE_STEP_NAME}>
								<Input className="max-w-xs" value={step.name || ""} onChange={(e) => setStep(i, { name: e.target.value })} />
							</Field>
							<StepBody step={step} set={(patch) => setStep(i, patch)} />
							<Conditions step={step} set={(patch) => setStep(i, patch)} required={step.type === "drop"} />
						</section>
					))}
					<div className="flex flex-wrap items-center gap-2">
						<select aria-label={m.LOG_PIPELINE_ADD_STEP} className={SELECT} value={addType} onChange={(e) => setAddType(e.target.value as LogProcessorType)}>
							{LOG_PROCESSOR_TYPES.map((t) => (
								<option key={t} value={t}>
									{m.LOG_PIPELINE_STEP_TYPES[t]}
								</option>
							))}
						</select>
						<Button type="button" variant="outline" size="sm" disabled={steps.length >= 20} onClick={() => change([...steps, newStep(addType)])}>
							<Plus className="mr-1 h-3.5 w-3.5" />
							{m.LOG_PIPELINE_ADD_STEP}
						</Button>
					</div>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.LOG_PIPELINE_BUDGET_NOTE}</p>
					{conflict ? (
						<div role="alert" className="flex items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
							{m.LOG_PIPELINE_CONFLICT}
							<Button size="sm" variant="outline" onClick={load}>
								{m.LOG_PIPELINE_RELOAD}
							</Button>
						</div>
					) : null}
					<div>
						<Button onClick={save} disabled={saving || !dirty}>
							{saving ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}
							{m.LOG_PIPELINE_SAVE}
						</Button>
					</div>
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardTitle className="text-base">{m.LOG_PIPELINE_PREVIEW_TITLE}</CardTitle>
					<p className="text-sm text-stone-600 dark:text-stone-400">{m.LOG_PIPELINE_PREVIEW_HELP}</p>
				</CardHeader>
				<CardContent className="flex flex-col gap-3">
					<Label htmlFor="log-pipeline-samples" className="sr-only">
						{m.LOG_PIPELINE_PREVIEW_TITLE}
					</Label>
					<Textarea id="log-pipeline-samples" className="min-h-[96px] font-mono text-xs" placeholder={m.LOG_PIPELINE_PREVIEW_PLACEHOLDER} value={samples} onChange={(e) => setSamples(e.target.value)} />
					<div>
						<Button variant="outline" size="sm" onClick={runPreview} disabled={previewing}>
							{previewing ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}
							{m.LOG_PIPELINE_PREVIEW_RUN}
						</Button>
					</div>
					{previewError ? (
						<p role="alert" className="text-sm text-red-700 dark:text-red-300">
							{previewError}
						</p>
					) : null}
					{preview ? (
						<div className="overflow-x-auto">
							<table className="w-full text-xs">
								<thead>
									<tr className="text-left text-stone-500">
										<th className="py-1 pr-3 font-medium">{m.LOG_PIPELINE_PREVIEW_INPUT}</th>
										<th className="py-1 font-medium">{m.LOG_PIPELINE_PREVIEW_OUTPUT}</th>
									</tr>
								</thead>
								<tbody>
									{preview.map((r, i) => (
										<tr key={i} className="border-t border-stone-100 align-top dark:border-stone-800">
											<td className="max-w-[18rem] break-all py-2 pr-3 font-mono">{r.input.body}</td>
											<td className="py-2 font-mono">
												{r.dropped ? <Badge variant="destructive">{m.LOG_PIPELINE_PREVIEW_DROPPED}</Badge> : null}
												{r.failed.length ? <Badge variant="outline">{m.LOG_PIPELINE_PREVIEW_FAILED(r.failed.join(", "))}</Badge> : null}
												{r.skipped ? <Badge variant="outline">{m.LOG_PIPELINE_PREVIEW_SKIPPED}</Badge> : null}
												{r.output ? (
													<div className="flex flex-col gap-1">
														<span className="break-all">
															{r.output.severityText ? <strong className="mr-2">{r.output.severityText}</strong> : null}
															{r.output.body}
														</span>
														{Object.entries(r.output.attributes).map(([k, v]) => (
															<span key={k} className="break-all text-stone-500 dark:text-stone-400">
																{k}={v}
															</span>
														))}
													</div>
												) : null}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					) : null}
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardTitle className="text-base">{m.LOG_PIPELINE_VERSIONS_TITLE}</CardTitle>
				</CardHeader>
				<CardContent className="flex flex-col gap-2">
					{!view.versions.length ? <p className="text-sm text-stone-500 dark:text-stone-400">{m.LOG_PIPELINE_VERSIONS_NONE}</p> : null}
					{view.versions.map((v) => (
						<div key={v.version} className="flex items-center justify-between gap-2 text-sm">
							<span>{m.LOG_PIPELINE_VERSION_LABEL(v.version, when(v.createdAt))}</span>
							<Button
								size="sm"
								variant="ghost"
								onClick={() => {
									change((Array.isArray(v.processors) ? v.processors : []) as Step[]);
									setEnabled(v.enabled);
								}}
							>
								{m.LOG_PIPELINE_VERSION_LOAD}
							</Button>
						</div>
					))}
				</CardContent>
			</Card>
		</div>
	);
}
