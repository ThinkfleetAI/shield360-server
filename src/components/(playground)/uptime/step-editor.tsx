"use client";

/**
 * SHIELD: multi-step synthetics — the steps and secrets of a multi-step API
 * check, inside the monitor dialog. Headers, extractions and assertions are
 * one per line (lib/uptime/step-lines.ts); the server checks everything
 * again. A saved secret's value is never shown: only its name, with a way to
 * remove it or set a new value.
 */

import { ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Field, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { STEP_METHODS, type StepMethod, type SyntheticStep } from "@/lib/uptime/steps";
import { assertionsFromText, assertionsToText, extractionsFromText, extractionsToText, headersFromText, headersToText } from "@/lib/uptime/step-lines";

export type StepDraft = {
	name: string;
	method: StepMethod;
	url: string;
	headers: string;
	body: string;
	timeoutSeconds: number;
	followRedirects: boolean;
	extract: string;
	assert: string;
};

export type SecretsDraft = { saved: string[]; removed: string[]; added: { name: string; value: string }[] };

export const blankStep = (n: number): StepDraft => ({
	name: getMessage().UPTIME_STEP_N(n),
	method: "GET",
	url: "https://",
	headers: "",
	body: "",
	timeoutSeconds: 10,
	followRedirects: true,
	extract: "",
	assert: "status 200-299",
});

export const draftOf = (s: SyntheticStep): StepDraft => ({
	name: s.name,
	method: s.method,
	url: s.url,
	headers: headersToText(s.headers),
	body: s.body ?? "",
	timeoutSeconds: s.timeoutSeconds,
	followRedirects: s.followRedirects,
	extract: extractionsToText(s.extract),
	assert: assertionsToText(s.assert),
});

/** The steps as the API takes them, or the first line that could not be read. */
export function stepsBody(drafts: readonly StepDraft[]): { steps: unknown[]; bad: string | null } {
	const steps: unknown[] = [];
	for (const d of drafts) {
		const headers = headersFromText(d.headers);
		const extract = extractionsFromText(d.extract);
		const asserts = assertionsFromText(d.assert);
		const bad = headers.bad ?? extract.bad ?? asserts.bad;
		if (bad !== null) return { steps, bad };
		steps.push({
			name: d.name.trim(),
			method: d.method,
			url: d.url.trim(),
			headers: headers.items,
			body: d.body.trim() ? d.body : null,
			timeoutSeconds: d.timeoutSeconds,
			followRedirects: d.followRedirects,
			extract: extract.items,
			assert: asserts.items,
		});
	}
	return { steps, bad: null };
}

/** The `secrets` patch: new values, and null for removed names. */
export function secretsBody(s: SecretsDraft): Record<string, string | null> {
	const out: Record<string, string | null> = {};
	for (const name of s.removed) out[name] = null;
	for (const a of s.added) if (a.name.trim() && a.value) out[a.name.trim()] = a.value;
	return out;
}

const TEXTAREA = "min-h-16 w-full rounded-md border border-stone-200 bg-white px-3 py-2 font-mono text-xs text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100";

export function StepsEditor({ steps, onChange }: { steps: StepDraft[]; onChange: (steps: StepDraft[]) => void }) {
	const m = getMessage();
	const set = (i: number, patch: Partial<StepDraft>) => onChange(steps.map((s, k) => (k === i ? { ...s, ...patch } : s)));
	const move = (i: number) => {
		const next = [...steps];
		[next[i - 1], next[i]] = [next[i], next[i - 1]];
		onChange(next);
	};
	return (
		<fieldset className="space-y-3">
			<legend className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.UPTIME_STEPS}</legend>
			<ol className="space-y-3">
				{steps.map((s, i) => (
					<li key={i} className="space-y-2 rounded-lg border border-stone-200 p-3 dark:border-stone-800">
						<div className="flex items-center gap-2">
							<span className="text-xs font-semibold text-stone-500 dark:text-stone-400">{i + 1}</span>
							<Input aria-label={m.UPTIME_STEP_NAME} value={s.name} maxLength={80} onChange={(e) => set(i, { name: e.target.value })} className="h-8" />
							{i > 0 ? (
								<Button size="sm" variant="ghost" aria-label={m.UPTIME_MOVE_STEP_UP(i + 1)} onClick={() => move(i)}>
									<ArrowUp className="h-4 w-4" aria-hidden />
								</Button>
							) : null}
							{steps.length > 1 ? (
								<Button size="sm" variant="ghost" aria-label={m.UPTIME_REMOVE_STEP(i + 1)} onClick={() => onChange(steps.filter((_, k) => k !== i))}>
									<Trash2 className="h-4 w-4" aria-hidden />
								</Button>
							) : null}
						</div>
						<div className="grid gap-2 sm:grid-cols-[7rem_1fr]">
							<select aria-label={m.UPTIME_FIELD_METHOD} className={SELECT_CLASSES} value={s.method} onChange={(e) => set(i, { method: e.target.value as StepMethod })}>
								{STEP_METHODS.map((method) => (
									<option key={method} value={method}>
										{method}
									</option>
								))}
							</select>
							<Input aria-label={m.UPTIME_FIELD_URL} value={s.url} maxLength={2048} onChange={(e) => set(i, { url: e.target.value })} />
						</div>
						<Field label={m.UPTIME_STEP_HEADERS} help={m.UPTIME_STEP_HEADERS_HELP}>
							<textarea className={TEXTAREA} value={s.headers} onChange={(e) => set(i, { headers: e.target.value })} spellCheck={false} />
						</Field>
						{s.method !== "GET" && s.method !== "HEAD" ? (
							<Field label={m.UPTIME_STEP_BODY}>
								<textarea className={TEXTAREA} value={s.body} maxLength={16000} onChange={(e) => set(i, { body: e.target.value })} spellCheck={false} />
							</Field>
						) : null}
						<Field label={m.UPTIME_STEP_EXTRACT} help={m.UPTIME_STEP_EXTRACT_HELP}>
							<textarea className={TEXTAREA} value={s.extract} onChange={(e) => set(i, { extract: e.target.value })} spellCheck={false} />
						</Field>
						<Field label={m.UPTIME_STEP_ASSERT} help={m.UPTIME_STEP_ASSERT_HELP}>
							<textarea className={TEXTAREA} value={s.assert} onChange={(e) => set(i, { assert: e.target.value })} spellCheck={false} />
						</Field>
						<div className="flex flex-wrap items-end gap-4">
							<Field label={m.UPTIME_STEP_TIMEOUT}>
								<Input type="number" min={1} max={30} value={s.timeoutSeconds} onChange={(e) => set(i, { timeoutSeconds: Number(e.target.value) })} className="w-24" />
							</Field>
							<label className="flex items-center gap-2 pb-2 text-sm text-stone-800 dark:text-stone-200">
								<Switch checked={s.followRedirects} onCheckedChange={(v) => set(i, { followRedirects: v })} />
								{m.UPTIME_STEP_FOLLOW}
							</label>
						</div>
					</li>
				))}
			</ol>
			<Button size="sm" variant="outline" disabled={steps.length >= 10} onClick={() => onChange([...steps, blankStep(steps.length + 1)])}>
				<Plus className="mr-1 h-4 w-4" aria-hidden />
				{m.UPTIME_ADD_STEP}
			</Button>
		</fieldset>
	);
}

export function SecretsEditor({ secrets, onChange }: { secrets: SecretsDraft; onChange: (s: SecretsDraft) => void }) {
	const m = getMessage();
	const kept = secrets.saved.filter((n) => !secrets.removed.includes(n));
	return (
		<fieldset className="space-y-2">
			<legend className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.UPTIME_SECRETS}</legend>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.UPTIME_SECRETS_HELP}</p>
			<ul className="space-y-1">
				{kept.map((name) => (
					<li key={name} className="flex items-center justify-between gap-2 rounded-md border border-stone-200 px-3 py-1.5 text-sm dark:border-stone-800">
						<span className="font-mono text-xs text-stone-900 dark:text-stone-100">{name}</span>
						<span className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
							{m.UPTIME_SECRET_SET}
							<Button size="sm" variant="ghost" aria-label={m.UPTIME_SECRET_REMOVE(name)} onClick={() => onChange({ ...secrets, removed: [...secrets.removed, name] })}>
								<Trash2 className="h-4 w-4" aria-hidden />
							</Button>
						</span>
					</li>
				))}
				{secrets.added.map((a, i) => (
					<li key={`new-${i}`} className="grid grid-cols-[1fr_1fr_auto] gap-2">
						<Input
							aria-label={m.UPTIME_SECRET_NAME}
							placeholder="API_TOKEN"
							value={a.name}
							maxLength={40}
							onChange={(e) => onChange({ ...secrets, added: secrets.added.map((x, k) => (k === i ? { ...x, name: e.target.value.toUpperCase() } : x)) })}
						/>
						<Input
							aria-label={m.UPTIME_SECRET_VALUE}
							type="password"
							autoComplete="off"
							value={a.value}
							maxLength={4000}
							onChange={(e) => onChange({ ...secrets, added: secrets.added.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)) })}
						/>
						<Button size="sm" variant="ghost" aria-label={m.UPTIME_SECRET_REMOVE(a.name || String(i + 1))} onClick={() => onChange({ ...secrets, added: secrets.added.filter((_, k) => k !== i) })}>
							<Trash2 className="h-4 w-4" aria-hidden />
						</Button>
					</li>
				))}
			</ul>
			<Button size="sm" variant="outline" disabled={kept.length + secrets.added.length >= 10} onClick={() => onChange({ ...secrets, added: [...secrets.added, { name: "", value: "" }] })}>
				<Plus className="mr-1 h-4 w-4" aria-hidden />
				{m.UPTIME_ADD_SECRET}
			</Button>
		</fieldset>
	);
}
