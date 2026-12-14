"use client";

/**
 * SHIELD: feature flags — the create and edit form: key, name, type,
 * variations, the off variation, ordered targeting rules (conditions on
 * user and tenant attributes, each serving a variation or a rollout) and the
 * fallthrough. Checks here are presentation; the server validates the flag
 * with the same engine the SDKs evaluate it with.
 */

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { ChangeCommentField, commentMissing } from "@/components/(playground)/compliance/change-control/parts";
import { notifyChangeControl } from "@/components/(playground)/compliance/change-control/api";
import getMessage from "@/constants/messages";
import { CHANGE_COMMENT_FIELD, type CommentMode } from "@/lib/platform/change-control/types";
import { FLAG_TYPES, OPERATORS, SEGMENT_ATTRIBUTE, isFlagKey, isSegmentOperator, type Condition, type FlagType, type Operator, type Rule, type Serve } from "@/lib/platform/flags/engine";
import type { FlagView, SegmentList } from "@/lib/platform/flags/types";
import { FLAGS_URL, FlagApiError, SEGMENTS_URL, flagChange, flagUrl, newRuleId, useFlagData } from "./api";
import { FLAG_PRESETS, presetDraft, type FlagPreset } from "./presets";
import ServeEditor, { serveValid, type VariationOption } from "./serve-editor";
import { cn } from "@/lib/utils";

export type DraftVariation = { key: string; name: string; value: string };
type DraftCondition = { attribute: string; operator: Operator; values: string };
export type DraftRule = { id: string; description: string; conditions: DraftCondition[]; serve: Serve };
export type Draft = {
	key: string;
	name: string;
	description: string;
	type: FlagType;
	appName: string;
	variations: DraftVariation[];
	offVariation: string;
	rules: DraftRule[];
	fallthrough: Serve;
};

const ATTRIBUTE_SUGGESTIONS = ["key", "email", "tenant", "plan", "country", "appVersion", "groups"];

function defaultVariations(type: FlagType): DraftVariation[] {
	if (type === "boolean")
		return [
			{ key: "on", name: "", value: "true" },
			{ key: "off", name: "", value: "false" },
		];
	if (type === "number")
		return [
			{ key: "a", name: "", value: "0" },
			{ key: "b", name: "", value: "1" },
		];
	if (type === "json")
		return [
			{ key: "a", name: "", value: "{}" },
			{ key: "b", name: "", value: "{}" },
		];
	return [
		{ key: "a", name: "", value: "" },
		{ key: "b", name: "", value: "" },
	];
}

function emptyDraft(type: FlagType = "boolean"): Draft {
	const variations = defaultVariations(type);
	return {
		key: "",
		name: "",
		description: "",
		type,
		appName: "",
		variations,
		offVariation: type === "boolean" ? "off" : variations[0].key,
		rules: [],
		fallthrough: { variation: variations[0].key },
	};
}

const valueText = (value: unknown, type: FlagType) => (type === "json" ? JSON.stringify(value, null, 2) : String(value));

function draftOf(flag: FlagView): Draft {
	return {
		key: flag.key,
		name: flag.name,
		description: flag.description,
		type: flag.type,
		appName: flag.appName ?? "",
		variations: flag.variations.map((v) => ({ key: v.key, name: v.name ?? "", value: valueText(v.value, flag.type) })),
		offVariation: flag.offVariation,
		rules: flag.rules.map((r) => ({
			id: r.id,
			description: r.description ?? "",
			conditions: r.conditions.map((c) => ({ attribute: c.attribute, operator: c.operator, values: c.values.map(String).join(", ") })),
			serve: r.serve,
		})),
		fallthrough: flag.fallthrough,
	};
}

/** A variation's value from its text, or undefined when the text is not a value of the type. */
function parseValue(text: string, type: FlagType): unknown {
	if (type === "boolean") return text === "true";
	if (type === "string") return text;
	if (type === "number") {
		const n = Number(text);
		return text.trim() !== "" && Number.isFinite(n) ? n : undefined;
	}
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

const conditionValues = (text: string) =>
	text
		.split(",")
		.map((part) => part.trim())
		.filter(Boolean);

/** Swaps a variation key everywhere it is referenced. */
function renameIn(serve: Serve, from: string, to: string): Serve {
	if ("rollout" in serve && serve.rollout) {
		return { rollout: { ...serve.rollout, weights: serve.rollout.weights.map((w) => (w.variation === from ? { ...w, variation: to } : w)) } };
	}
	const v = (serve as { variation: string }).variation;
	return { variation: v === from ? to : v };
}

/** Drops a removed variation from a serve: its rollout share moves to the first remaining variation. */
function removeFrom(serve: Serve, key: string, fallback: string): Serve {
	if ("rollout" in serve && serve.rollout) {
		const removed = serve.rollout.weights.find((w) => w.variation === key)?.weight ?? 0;
		const weights = serve.rollout.weights.filter((w) => w.variation !== key).map((w, i) => (i === 0 ? { ...w, weight: w.weight + removed } : w));
		return { rollout: { ...serve.rollout, weights } };
	}
	const v = (serve as { variation: string }).variation;
	return { variation: v === key ? fallback : v };
}

/** The segment keys of this environment, for rules that name segments; none while loading or on error. */
function useSegmentKeys(open: boolean): string[] {
	const [load] = useFlagData<SegmentList>(open ? SEGMENTS_URL : null);
	if (load.state !== "ready" || !Array.isArray(load.data?.segments)) return [];
	return load.data.segments.map((s) => s.key);
}

/** Prompt Hub's prompt names, for a prompt-version flag; none when they cannot be read. */
function usePromptNames(enabled: boolean): string[] {
	const [names, setNames] = useState<string[]>([]);
	useEffect(() => {
		if (!enabled || typeof fetch !== "function") return;
		let live = true;
		fetch("/api/prompt/get", { method: "POST", cache: "no-store" })
			.then((r) => (r.ok ? r.json() : []))
			.then((rows: unknown) => {
				if (!live || !Array.isArray(rows)) return;
				setNames(Array.from(new Set(rows.map((r) => (r && typeof r === "object" ? String((r as { name?: unknown }).name ?? "") : "")).filter(Boolean))).sort());
			})
			.catch(() => undefined);
		return () => {
			live = false;
		};
	}, [enabled]);
	return names;
}

export default function FlagEditor({
	open,
	flag,
	commentMode,
	onClose,
	onSaved,
}: {
	open: boolean;
	/** The flag to edit; a new flag when absent. */
	flag: FlagView | null;
	commentMode: CommentMode;
	onClose: () => void;
	onSaved: () => void;
}) {
	const m = getMessage();
	const [draft, setDraft] = useState<Draft>(emptyDraft());
	const [comment, setComment] = useState("");
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const [preset, setPreset] = useState<FlagPreset>("blank");
	const segmentKeys = useSegmentKeys(open);
	const promptNames = usePromptNames(open && (preset === "prompt" || draft.type === "json"));

	useEffect(() => {
		if (!open) return;
		setDraft(flag ? draftOf(flag) : emptyDraft());
		setPreset("blank");
		setComment("");
		setProblem(null);
	}, [open, flag]);

	/** Names the Prompt Hub prompt in every variation of a prompt-version flag, keeping each version. */
	const setPromptName = (name: string) =>
		setDraft((d) => ({
			...d,
			variations: d.variations.map((v) => {
				try {
					const value = JSON.parse(v.value);
					return value && typeof value === "object" && !Array.isArray(value) ? { ...v, value: JSON.stringify({ ...value, name: name.trim() }, null, 2) } : v;
				} catch {
					return v;
				}
			}),
		}));

	const choosePreset = (next: FlagPreset) => {
		setPreset(next);
		setDraft((d) => (next === "blank" ? { ...emptyDraft(), key: d.key, name: d.name } : presetDraft(next, d.key, d.name)));
	};

	const variationOptions: VariationOption[] = useMemo(
		() => draft.variations.map((v) => ({ key: v.key, label: v.name ? `${v.name} (${v.key})` : `${v.key}: ${v.value}` })),
		[draft.variations]
	);

	const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

	const changeType = (type: FlagType) => {
		const fresh = emptyDraft(type);
		set({ type, variations: fresh.variations, offVariation: fresh.offVariation, fallthrough: fresh.fallthrough, rules: [] });
	};

	const renameVariation = (index: number, next: string) =>
		setDraft((d) => {
			const from = d.variations[index].key;
			return {
				...d,
				variations: d.variations.map((v, i) => (i === index ? { ...v, key: next } : v)),
				offVariation: d.offVariation === from ? next : d.offVariation,
				fallthrough: renameIn(d.fallthrough, from, next),
				rules: d.rules.map((r) => ({ ...r, serve: renameIn(r.serve, from, next) })),
			};
		});

	const removeVariation = (index: number) =>
		setDraft((d) => {
			const key = d.variations[index].key;
			const variations = d.variations.filter((_, i) => i !== index);
			const fallback = variations[0]?.key ?? "";
			return {
				...d,
				variations,
				offVariation: d.offVariation === key ? fallback : d.offVariation,
				fallthrough: removeFrom(d.fallthrough, key, fallback),
				rules: d.rules.map((r) => ({ ...r, serve: removeFrom(r.serve, key, fallback) })),
			};
		});

	const addVariation = () =>
		setDraft((d) => {
			let n = d.variations.length;
			let key = String.fromCharCode(97 + (n % 26));
			while (d.variations.some((v) => v.key === key)) key = `v${++n}`;
			return { ...d, variations: [...d.variations, { key, name: "", value: d.type === "number" ? "0" : d.type === "json" ? "{}" : "" }] };
		});

	const setRule = (index: number, patch: Partial<DraftRule>) => set({ rules: draft.rules.map((r, i) => (i === index ? { ...r, ...patch } : r)) });
	const moveRule = (index: number, by: -1 | 1) => {
		const rules = [...draft.rules];
		const [rule] = rules.splice(index, 1);
		rules.splice(index + by, 0, rule);
		set({ rules });
	};
	const setCondition = (ri: number, ci: number, patch: Partial<DraftCondition>) =>
		setRule(ri, { conditions: draft.rules[ri].conditions.map((c, i) => (i === ci ? { ...c, ...patch } : c)) });
	/** A segment operator names segments, so its attribute is always `segment`; leaving one clears it. */
	const setOperator = (ri: number, ci: number, operator: Operator) => {
		const current = draft.rules[ri].conditions[ci];
		if (isSegmentOperator(operator)) setCondition(ri, ci, { operator, attribute: SEGMENT_ATTRIBUTE, ...(isSegmentOperator(current.operator) ? {} : { values: "" }) });
		else setCondition(ri, ci, { operator, ...(isSegmentOperator(current.operator) ? { attribute: "", values: "" } : {}) });
	};

	/** The body to send, or the first problem with the draft. */
	const build = (): [string | null, Record<string, unknown> | null] => {
		if (!flag && !isFlagKey(draft.key)) return [m.FLAG_ERRORS.key_invalid, null];
		if (!draft.name.trim()) return [m.FLAG_ERRORS.name_required, null];
		const variations = [];
		for (const v of draft.variations) {
			const value = parseValue(v.value, draft.type);
			if (value === undefined) return [m.FLAGS_VARIATION_VALUE_INVALID(v.key), null];
			variations.push({ key: v.key, ...(v.name.trim() ? { name: v.name.trim() } : {}), value });
		}
		const rules: Rule[] = [];
		for (const [i, r] of draft.rules.entries()) {
			const conditions: Condition[] = r.conditions.map((c) => ({ attribute: c.attribute.trim(), operator: c.operator, values: conditionValues(c.values) }));
			if (!conditions.length || conditions.some((c) => !c.attribute || !c.values.length)) return [m.FLAGS_RULE_INCOMPLETE(i + 1), null];
			if (!serveValid(r.serve, variationOptions)) return [m.FLAGS_ROLLOUT_MUST_TOTAL, null];
			rules.push({ id: r.id, ...(r.description.trim() ? { description: r.description.trim() } : {}), conditions, serve: r.serve });
		}
		if (!serveValid(draft.fallthrough, variationOptions)) return [m.FLAGS_ROLLOUT_MUST_TOTAL, null];
		if (commentMissing(commentMode, comment)) return [m.CHANGE_COMMENT_REQUIRED, null];
		return [
			null,
			{
				...(flag ? {} : { key: draft.key }),
				name: draft.name.trim(),
				description: draft.description.trim(),
				type: draft.type,
				appName: draft.appName.trim() || null,
				variations,
				offVariation: draft.offVariation,
				rules,
				fallthrough: draft.fallthrough,
				...(comment.trim() ? { [CHANGE_COMMENT_FIELD]: comment.trim() } : {}),
			},
		];
	};

	const save = async () => {
		const [err, body] = build();
		if (err || !body) {
			setProblem(err);
			return;
		}
		setBusy(true);
		setProblem(null);
		try {
			const { submitted } = flag ? await flagChange(flagUrl(flag.id), "PATCH", body) : await flagChange(FLAGS_URL, "POST", body);
			toast.success(submitted ? m.CHANGE_SUBMITTED_TOAST : flag ? m.FLAGS_SAVED_TOAST : m.FLAGS_CREATED_TOAST, { id: "flags" });
			if (submitted) notifyChangeControl();
			onSaved();
			onClose();
		} catch (e) {
			const where = e instanceof FlagApiError && e.detail?.path ? ` (${e.detail.path})` : "";
			setProblem(e instanceof Error ? `${e.message}${where}` : m.FLAGS_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const label = (text: string) => <span className="text-xs font-medium text-stone-600 dark:text-stone-300">{text}</span>;

	return (
		<Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
			<DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{flag ? m.FLAGS_EDIT_TITLE(flag.key) : m.FLAGS_NEW_TITLE}</DialogTitle>
					<DialogDescription>{m.FLAGS_EDITOR_HELP}</DialogDescription>
				</DialogHeader>

				<div className="space-y-5">
					{!flag ? (
						<Field label={m.FLAGS_PRESET} help={m.FLAGS_PRESET_HELP[preset]}>
							<select className={SELECT_CLASSES} value={preset} disabled={busy} onChange={(e) => choosePreset(e.target.value as FlagPreset)}>
								{FLAG_PRESETS.map((p) => (
									<option key={p} value={p}>
										{m.FLAGS_PRESET_LABELS[p]}
									</option>
								))}
							</select>
						</Field>
					) : null}
					{!flag && preset === "prompt" ? (
						<Field label={m.FLAGS_PRESET_PROMPT_NAME} help={m.FLAGS_PRESET_PROMPT_NAME_HELP}>
							<Input aria-label={m.FLAGS_PRESET_PROMPT_NAME} list="flag-prompt-names" disabled={busy} onChange={(e) => setPromptName(e.target.value)} placeholder="my-prompt" />
						</Field>
					) : null}
					<datalist id="flag-prompt-names">
						{promptNames.map((name) => (
							<option key={name} value={name} />
						))}
					</datalist>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label={m.FLAGS_FIELD_KEY} help={flag ? m.FLAGS_FIELD_KEY_FIXED : m.FLAGS_FIELD_KEY_HELP}>
							<Input value={draft.key} disabled={!!flag || busy} onChange={(e) => set({ key: e.target.value.toLowerCase() })} placeholder={m.FLAGS_FIELD_KEY_PLACEHOLDER} />
						</Field>
						<Field label={m.FLAGS_FIELD_NAME}>
							<Input value={draft.name} disabled={busy} maxLength={120} onChange={(e) => set({ name: e.target.value })} />
						</Field>
						<Field label={m.FLAGS_FIELD_TYPE} help={flag ? m.FLAGS_FIELD_TYPE_HELP : undefined}>
							<select className={SELECT_CLASSES} value={draft.type} disabled={busy} onChange={(e) => changeType(e.target.value as FlagType)}>
								{FLAG_TYPES.map((t) => (
									<option key={t} value={t}>
										{m.FLAGS_TYPE_LABELS[t]}
									</option>
								))}
							</select>
						</Field>
						<Field label={m.FLAGS_FIELD_APP} help={m.FLAGS_FIELD_APP_HELP}>
							<Input value={draft.appName} disabled={busy} maxLength={128} onChange={(e) => set({ appName: e.target.value })} placeholder={m.FLAGS_FIELD_APP_PLACEHOLDER} />
						</Field>
					</div>
					<Field label={m.FLAGS_FIELD_DESCRIPTION}>
						<Textarea value={draft.description} rows={2} disabled={busy} maxLength={500} onChange={(e) => set({ description: e.target.value })} />
					</Field>

					<section className="space-y-2">
						<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.FLAGS_SECTION_VARIATIONS}</h3>
						{draft.variations.map((v, i) => (
							<div key={i} className="grid grid-cols-[8rem_1fr_1.5fr_auto] items-start gap-2">
								<Input
									aria-label={m.FLAGS_VARIATION_KEY}
									value={v.key}
									disabled={busy || draft.type === "boolean"}
									onChange={(e) => renameVariation(i, e.target.value)}
								/>
								<Input
									aria-label={m.FLAGS_VARIATION_NAME}
									placeholder={m.FLAGS_VARIATION_NAME}
									value={v.name}
									disabled={busy}
									onChange={(e) => set({ variations: draft.variations.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })}
								/>
								{draft.type === "json" ? (
									<Textarea
										aria-label={m.FLAGS_VARIATION_VALUE}
										rows={2}
										className="font-mono text-xs"
										value={v.value}
										disabled={busy}
										onChange={(e) => set({ variations: draft.variations.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })}
									/>
								) : (
									<Input
										aria-label={m.FLAGS_VARIATION_VALUE}
										type={draft.type === "number" ? "number" : "text"}
										value={v.value}
										disabled={busy || draft.type === "boolean"}
										onChange={(e) => set({ variations: draft.variations.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })}
									/>
								)}
								<Button
									type="button"
									size="icon"
									variant="ghost"
									aria-label={m.FLAGS_VARIATION_REMOVE(v.key)}
									disabled={busy || draft.type === "boolean" || draft.variations.length <= 2}
									onClick={() => removeVariation(i)}
								>
									<Trash2 className="size-4" aria-hidden />
								</Button>
							</div>
						))}
						{draft.type !== "boolean" ? (
							<Button type="button" size="sm" variant="outline" disabled={busy || draft.variations.length >= 20} onClick={addVariation}>
								<Plus className="mr-1 size-3.5" aria-hidden />
								{m.FLAGS_VARIATION_ADD}
							</Button>
						) : null}
						<label className="flex flex-wrap items-center gap-2 pt-1">
							{label(m.FLAGS_FIELD_OFF_VARIATION)}
							<select className={cn(SELECT_CLASSES, "w-auto")} value={draft.offVariation} disabled={busy} onChange={(e) => set({ offVariation: e.target.value })}>
								{variationOptions.map((v) => (
									<option key={v.key} value={v.key}>
										{v.label}
									</option>
								))}
							</select>
						</label>
					</section>

					<section className="space-y-3">
						<div>
							<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.FLAGS_SECTION_RULES}</h3>
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.FLAGS_RULES_HELP}</p>
						</div>
						<datalist id="flag-segments">
							{segmentKeys.map((k) => (
								<option key={k} value={k} />
							))}
						</datalist>
						<datalist id="flag-attributes">
							{ATTRIBUTE_SUGGESTIONS.map((a) => (
								<option key={a} value={a} />
							))}
						</datalist>
						{draft.rules.map((rule, ri) => (
							<div key={rule.id} className="space-y-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
								<div className="flex items-center gap-2">
									<span className="text-xs font-semibold text-stone-500 dark:text-stone-400">{m.FLAGS_RULE_NUMBER(ri + 1)}</span>
									<Input
										aria-label={m.FLAGS_RULE_DESCRIPTION}
										placeholder={m.FLAGS_RULE_DESCRIPTION}
										className="h-8 flex-1"
										value={rule.description}
										disabled={busy}
										onChange={(e) => setRule(ri, { description: e.target.value })}
									/>
									<Button type="button" size="icon" variant="ghost" aria-label={m.FLAGS_RULE_UP} disabled={busy || ri === 0} onClick={() => moveRule(ri, -1)}>
										<ArrowUp className="size-4" aria-hidden />
									</Button>
									<Button type="button" size="icon" variant="ghost" aria-label={m.FLAGS_RULE_DOWN} disabled={busy || ri === draft.rules.length - 1} onClick={() => moveRule(ri, 1)}>
										<ArrowDown className="size-4" aria-hidden />
									</Button>
									<Button type="button" size="icon" variant="ghost" aria-label={m.FLAGS_RULE_REMOVE} disabled={busy} onClick={() => set({ rules: draft.rules.filter((_, i) => i !== ri) })}>
										<Trash2 className="size-4" aria-hidden />
									</Button>
								</div>
								{rule.conditions.map((c, ci) => (
									<div key={ci} className="grid grid-cols-[2.5rem_9rem_10rem_1fr_auto] items-center gap-2">
										<span className="text-xs text-stone-500 dark:text-stone-400">{ci === 0 ? m.FLAGS_CONDITION_IF : m.FLAGS_CONDITION_AND}</span>
										<Input
											aria-label={m.FLAGS_CONDITION_ATTRIBUTE}
											list="flag-attributes"
											className="h-8"
											value={c.attribute}
											disabled={busy || isSegmentOperator(c.operator)}
											onChange={(e) => setCondition(ri, ci, { attribute: e.target.value })}
										/>
										<select
											aria-label={m.FLAGS_CONDITION_OPERATOR}
											className={cn(SELECT_CLASSES, "h-8")}
											value={c.operator}
											disabled={busy}
											onChange={(e) => setOperator(ri, ci, e.target.value as Operator)}
										>
											{OPERATORS.map((op) => (
												<option key={op} value={op}>
													{m.FLAGS_OPERATOR_LABELS[op]}
												</option>
											))}
										</select>
										<Input
											aria-label={m.FLAGS_CONDITION_VALUES}
											placeholder={
												isSegmentOperator(c.operator)
													? m.FLAGS_CONDITION_SEGMENTS_PLACEHOLDER
													: c.operator === "equals" || c.operator === "not_equals"
														? m.FLAGS_CONDITION_VALUE_PLACEHOLDER
														: m.FLAGS_CONDITION_VALUES_PLACEHOLDER
											}
											list={isSegmentOperator(c.operator) ? "flag-segments" : undefined}
											className="h-8"
											value={c.values}
											disabled={busy}
											onChange={(e) => setCondition(ri, ci, { values: e.target.value })}
										/>
										<Button
											type="button"
											size="icon"
											variant="ghost"
											aria-label={m.FLAGS_CONDITION_REMOVE}
											disabled={busy || rule.conditions.length <= 1}
											onClick={() => setRule(ri, { conditions: rule.conditions.filter((_, i) => i !== ci) })}
										>
											<Trash2 className="size-4" aria-hidden />
										</Button>
									</div>
								))}
								<Button
									type="button"
									size="sm"
									variant="ghost"
									disabled={busy || rule.conditions.length >= 20}
									onClick={() => setRule(ri, { conditions: [...rule.conditions, { attribute: "", operator: "equals", values: "" }] })}
								>
									<Plus className="mr-1 size-3.5" aria-hidden />
									{m.FLAGS_CONDITION_ADD}
								</Button>
								<div className="space-y-1">
									{label(m.FLAGS_RULE_SERVE)}
									<ServeEditor idPrefix={`rule-${rule.id}`} value={rule.serve} variations={variationOptions} disabled={busy} onChange={(serve) => setRule(ri, { serve })} />
								</div>
							</div>
						))}
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={busy || draft.rules.length >= 50}
							onClick={() =>
								set({
									rules: [...draft.rules, { id: newRuleId(), description: "", conditions: [{ attribute: "key", operator: "in", values: "" }], serve: { variation: draft.variations[0]?.key ?? "" } }],
								})
							}
						>
							<Plus className="mr-1 size-3.5" aria-hidden />
							{m.FLAGS_RULE_ADD}
						</Button>
					</section>

					<section className="space-y-1">
						<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.FLAGS_SECTION_FALLTHROUGH}</h3>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.FLAGS_FALLTHROUGH_HELP}</p>
						<ServeEditor idPrefix="fallthrough" value={draft.fallthrough} variations={variationOptions} disabled={busy} onChange={(fallthrough) => set({ fallthrough })} />
					</section>

					<ChangeCommentField mode={commentMode} value={comment} onChange={setComment} disabled={busy} />
					{problem ? (
						<p role="alert" className="text-sm text-red-700 dark:text-red-400">
							{problem}
						</p>
					) : null}
				</div>

				<DialogFooter>
					<Button type="button" variant="outline" disabled={busy} onClick={onClose}>
						{m.FLAGS_CANCEL}
					</Button>
					<Button type="button" disabled={busy} onClick={save}>
						{busy ? m.FLAGS_SAVING : flag ? m.FLAGS_SAVE : m.FLAGS_CREATE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
