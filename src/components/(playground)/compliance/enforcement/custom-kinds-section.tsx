"use client";

/**
 * SHIELD: custom data kinds — Compliance → Policies → Sensitive data → Your own
 * kinds of data. Kinds of sensitive data the organisation defines itself, by
 * keywords or by fixed formats (custom-data-kinds.ts). Each becomes a row of
 * the table above it, with an action per channel like any built-in kind.
 *
 * The list is one setting (`customDataKinds`): an environment that overrides
 * it replaces the whole list. Definitions are checked here with the rules the
 * server applies on save, so a mistake shows before saving; "Try it" runs the
 * same matcher the server and the clients are held to. Removing a kind also
 * removes its cells at this scope, so nothing is left pointing at it.
 */

import { useMemo, useState } from "react";
import { Pencil, Tags, Trash2 } from "lucide-react";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import {
	type CustomDataKind,
	type CustomKindMatch,
	MAX_CUSTOM_DATA_KINDS,
	customKindCell,
	customKindIdFrom,
	findCustomKinds,
	parseCustomDataKinds,
	storedCustomDataKinds,
} from "@/lib/platform/collector/custom-data-kinds";
import { type EnforcementValue, SENSITIVE_LAYERS, sensitiveKey } from "@/lib/platform/collector/enforcement-settings";
import { APPLIES, CELL_SELECT, HINT, OverrideMark, PolicyHelpText, SECTION } from "@/components/(playground)/compliance/enforcement/controls";
import { useEnforcementPolicy } from "@/components/(playground)/compliance/enforcement/state";

const KEY = "customDataKinds";
type MatchType = CustomKindMatch["type"];

const valuesOf = (match: CustomKindMatch) => (match.type === "keywords" ? match.keywords : match.masks);
const BUTTON =
	"rounded-md border border-stone-300 px-2.5 py-1 text-xs font-medium text-stone-800 hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-stone-700 dark:text-stone-100 dark:hover:bg-stone-800";
const ICON_BUTTON =
	"rounded-sm p-1 text-stone-500 hover:bg-stone-100 hover:text-stone-800 disabled:cursor-not-allowed disabled:opacity-50 dark:text-stone-400 dark:hover:bg-stone-800 dark:hover:text-stone-100";

/** The draft as a definition, checked as the server checks it; the message when it is refused. */
function draftKind(
	kinds: CustomDataKind[],
	editing: string | null,
	name: string,
	type: MatchType,
	text: string
): { ok: true; kind: CustomDataKind; list: CustomDataKind[] } | { ok: false; message: string } {
	const m = getMessage();
	const values = text.split(/\r?\n/);
	const others = kinds.filter((kind) => kind.id !== editing);
	const id = editing ?? customKindIdFrom(name, others.map((kind) => kind.id));
	const candidate = { id, name, match: type === "keywords" ? { type, keywords: values } : { type, masks: values } };
	const list = editing ? kinds.map((kind) => (kind.id === editing ? candidate : kind)) : [...kinds, candidate];
	const parsed = parseCustomDataKinds(list);
	if (!parsed.ok) {
		const reason = m.CUSTOM_KIND_REASONS[parsed.reason] ?? m.CUSTOM_KIND_REASONS.invalid_entry;
		return { ok: false, message: m.CENTRAL_POLICY_INVALID_CUSTOM_KIND(parsed.name ?? name.trim(), parsed.value ? m.CUSTOM_KIND_VALUE_REASON(parsed.value, reason) : reason) };
	}
	return { ok: true, kind: parsed.kinds.find((kind) => kind.id === id)!, list: parsed.kinds };
}

/** The sample text with every match marked, for "Try it". */
function TryIt({ kind }: { kind: CustomDataKind | null }) {
	const m = getMessage();
	const [sample, setSample] = useState("");
	const found = useMemo(() => (kind && sample ? findCustomKinds(sample, [kind]) : []), [kind, sample]);
	return (
		<div className="mt-2 space-y-1">
			<label htmlFor="custom-kind-test" className="text-xs font-medium text-stone-700 dark:text-stone-300">
				{m.CUSTOM_KINDS_TEST_LABEL}
			</label>
			<textarea
				id="custom-kind-test"
				rows={2}
				spellCheck={false}
				placeholder={m.CUSTOM_KINDS_TEST_PLACEHOLDER}
				value={sample}
				onChange={(e) => setSample(e.target.value)}
				className={`${CELL_SELECT} font-mono`}
			/>
			{kind && sample ? (
				<p className="text-xs text-stone-600 dark:text-stone-300" data-testid="custom-kind-test-result" aria-live="polite">
					{m.CUSTOM_KINDS_TEST_RESULT(found.length)}{" "}
					{found.slice(0, 10).map((f) => (
						<mark key={`${f.start}-${f.end}`} className="mr-1 rounded-sm bg-amber-100 px-1 font-mono text-stone-900 dark:bg-amber-900/60 dark:text-amber-50">
							{sample.slice(f.start, f.end)}
						</mark>
					))}
				</p>
			) : null}
		</div>
	);
}

export default function CustomKindsSection() {
	const m = getMessage();
	const { scope, value, set, setMany, own, isOverridden, canEdit, saving } = useEnforcementPolicy();
	const kinds = storedCustomDataKinds(value(KEY));
	const [editing, setEditing] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [type, setType] = useState<MatchType>("keywords");
	const [text, setText] = useState("");
	const [error, setError] = useState<string | null>(null);
	const disabled = !canEdit || saving;
	const full = !editing && kinds.length >= MAX_CUSTOM_DATA_KINDS;

	// The draft as it stands, for "Try it" while typing. Null until it is a valid kind.
	const preview = useMemo(() => {
		if (!name.trim() || !text.trim()) return null;
		const draft = draftKind(kinds, editing, name, type, text);
		return draft.ok ? draft.kind : null;
	}, [kinds, editing, name, type, text]);

	const clear = () => {
		setEditing(null);
		setName("");
		setType("keywords");
		setText("");
		setError(null);
	};

	const submit = () => {
		if (full) {
			setError(m.CUSTOM_KINDS_FULL(MAX_CUSTOM_DATA_KINDS));
			return;
		}
		const draft = draftKind(kinds, editing, name, type, text);
		if (!draft.ok) {
			setError(draft.message);
			return;
		}
		set(KEY, draft.list);
		clear();
	};

	const edit = (kind: CustomDataKind) => {
		setEditing(kind.id);
		setName(kind.name);
		setType(kind.match.type);
		setText(valuesOf(kind.match).join("\n"));
		setError(null);
	};

	const remove = (kind: CustomDataKind) => {
		// Its cells at this scope go with it: a cell for a kind nobody defines is noise in every later diff.
		const changes: Record<string, EnforcementValue | undefined> = { [KEY]: kinds.filter((k) => k.id !== kind.id) };
		for (const layer of SENSITIVE_LAYERS) {
			const key = sensitiveKey(layer, customKindCell(kind.id));
			if (own(key) !== undefined) changes[key] = undefined;
		}
		setMany(changes);
		if (editing === kind.id) clear();
	};

	return (
		<section className={SECTION} aria-labelledby="custom-kinds-title">
			<div className="space-y-0.5">
				<div className="flex flex-wrap items-center gap-2">
					<Label id="custom-kinds-title" className="flex items-center gap-2">
						<Tags className="size-3.5" aria-hidden />
						{m.CUSTOM_KINDS_TITLE}
					</Label>
					<OverrideMark settingKey={KEY} label={m.CUSTOM_KINDS_TITLE} />
				</div>
				<p className={HINT}>{m.CUSTOM_KINDS_HINT}</p>
				<p className={APPLIES}>{m.CUSTOM_KINDS_APPLIES}</p>
				<PolicyHelpText id="customDataKinds" />
				{scope === "environment" && isOverridden(KEY) ? <p className={HINT}>{m.CUSTOM_KINDS_OVERRIDE_NOTE}</p> : null}
			</div>

			{kinds.length === 0 ? (
				<p className={`mt-3 ${HINT}`}>{m.CUSTOM_KINDS_EMPTY}</p>
			) : (
				<div className="mt-3 overflow-x-auto border-t border-stone-200 pt-3 dark:border-stone-700">
					<table className="w-full min-w-[420px] text-left text-xs">
						<thead className="text-stone-500 dark:text-stone-400">
							<tr>
								<th className="py-1 pr-3 font-medium">{m.CUSTOM_KINDS_COL_NAME}</th>
								<th className="py-1 pr-3 font-medium">{m.CUSTOM_KINDS_COL_MATCH}</th>
								<th className="py-1 font-medium">
									<span className="sr-only">{m.CUSTOM_KINDS_REMOVE_COLUMN}</span>
								</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{kinds.map((kind) => (
								<tr key={kind.id} className="border-t border-stone-100 dark:border-stone-800">
									<td className="py-1.5 pr-3 font-medium">{kind.name}</td>
									<td className="py-1.5 pr-3 font-mono text-stone-600 dark:text-stone-300">{m.CUSTOM_KINDS_MATCH_SUMMARY(kind.match.type, valuesOf(kind.match).slice(0, 4).join(", "), valuesOf(kind.match).length - 4)}</td>
									<td className="whitespace-nowrap py-1.5 text-right">
										<button type="button" disabled={disabled} onClick={() => edit(kind)} aria-label={m.CUSTOM_KINDS_EDIT(kind.name)} className={ICON_BUTTON}>
											<Pencil className="size-3.5" aria-hidden />
										</button>
										<button type="button" disabled={disabled} onClick={() => remove(kind)} aria-label={m.CUSTOM_KINDS_REMOVE(kind.name)} className={ICON_BUTTON}>
											<Trash2 className="size-3.5" aria-hidden />
										</button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}

			<form
				className="mt-3 space-y-2 border-t border-stone-200 pt-3 dark:border-stone-700"
				onSubmit={(e) => {
					e.preventDefault();
					submit();
				}}
			>
				<div className="flex flex-wrap items-end gap-2">
					<div className="min-w-48 flex-1">
						<label htmlFor="custom-kind-name" className="text-xs font-medium text-stone-700 dark:text-stone-300">
							{m.CUSTOM_KINDS_NAME_LABEL}
						</label>
						<input
							id="custom-kind-name"
							type="text"
							autoComplete="off"
							placeholder={m.CUSTOM_KINDS_NAME_PLACEHOLDER}
							value={name}
							disabled={disabled || full}
							onChange={(e) => {
								setName(e.target.value);
								setError(null);
							}}
							className={CELL_SELECT}
						/>
					</div>
					<div>
						<label htmlFor="custom-kind-type" className="text-xs font-medium text-stone-700 dark:text-stone-300">
							{m.CUSTOM_KINDS_TYPE_LABEL}
						</label>
						<select
							id="custom-kind-type"
							className={`${CELL_SELECT} w-auto`}
							disabled={disabled || full}
							value={type}
							onChange={(e) => {
								setType(e.target.value as MatchType);
								setError(null);
							}}
						>
							<option value="keywords">{m.CUSTOM_KINDS_KEYWORDS}</option>
							<option value="masks">{m.CUSTOM_KINDS_MASKS}</option>
						</select>
					</div>
				</div>
				<div>
					<label htmlFor="custom-kind-values" className="text-xs font-medium text-stone-700 dark:text-stone-300">
						{m.CUSTOM_KINDS_VALUES_LABEL(type)}
					</label>
					<textarea
						id="custom-kind-values"
						rows={3}
						spellCheck={false}
						placeholder={m.CUSTOM_KINDS_VALUES_PLACEHOLDER(type)}
						value={text}
						disabled={disabled || full}
						aria-invalid={error ? true : undefined}
						aria-describedby={error ? "custom-kind-error" : "custom-kind-help"}
						onChange={(e) => {
							setText(e.target.value);
							setError(null);
						}}
						className={`${CELL_SELECT} font-mono`}
					/>
					<p id="custom-kind-help" className={HINT}>
						{type === "masks" ? m.CUSTOM_KINDS_MASK_HELP : m.CUSTOM_KINDS_KEYWORD_HELP}
					</p>
				</div>
				<TryIt kind={preview} />
				<div className="flex flex-wrap gap-2">
					<button type="submit" disabled={disabled || full || !name.trim() || !text.trim()} className={BUTTON}>
						{editing ? m.CUSTOM_KINDS_SAVE_EDIT : m.CUSTOM_KINDS_ADD}
					</button>
					{editing ? (
						<button type="button" onClick={clear} className={BUTTON}>
							{m.CUSTOM_KINDS_CANCEL_EDIT}
						</button>
					) : null}
				</div>
			</form>
			{error ? (
				<p id="custom-kind-error" role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">
					{error}
				</p>
			) : null}
			{full ? <p className={`mt-2 ${HINT}`}>{m.CUSTOM_KINDS_FULL(MAX_CUSTOM_DATA_KINDS)}</p> : null}
		</section>
	);
}
