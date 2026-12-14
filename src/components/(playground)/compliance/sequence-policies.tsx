"use client";

/**
 * SHIELD: Compliance → Policies, the policy list.
 *
 * Sequence policies are rules over the order of what agents do. Each built-in
 * can be switched off or set to warn or block; an organisation can write its
 * own in the policy language, with fixtures that are run on the server before
 * it is saved. Allowed destinations say where data may go without counting as
 * leaving. Every change is authorised on the server; what the screen offers is
 * only presentation.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Plus, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Panel } from "@/components/(playground)/compliance/parts";
import { Empty, Failed, Field, Forbidden, Loading, SELECT_CLASSES, SeverityBadge, useScopeKey } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import type { Fixture, FixtureResult, PolicyView } from "@/lib/platform/sequence-policies/store";
import type { DslError } from "@/lib/security/sequence/dsl";
import { getRequestHeaders } from "@/utils/api";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
// SHIELD: one Policies page — drafts saved with the page, one mode vocabulary, and what each policy does.
import { EffectiveBadge, PolicyHelpText } from "@/components/(playground)/compliance/enforcement/controls";
import type { SaveResult } from "@/components/(playground)/compliance/enforcement/state";
import { modeLabel, sequenceAnchor, sequenceChanges, sequenceMode, type SequenceState } from "@/lib/platform/collector/policy-overview";
import { cn } from "@/lib/utils";

export class PoliciesApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly dsl?: DslError
	) {
		super(message);
	}
}

export async function policiesApi<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, {
		...init,
		cache: "no-store",
		headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined),
	});
	const body = (await response.json().catch(() => ({}))) as { data?: T; err?: string; dsl?: DslError };
	if (!response.ok) throw new PoliciesApiError(body.err || getMessage().SEQUENCE_LOAD_FAILED, response.status, body.dsl);
	return body.data as T;
}

export type Load<T> = { state: "loading" } | { state: "forbidden" } | { state: "error"; message: string } | { state: "ready"; data: T };

/** Loads `url` for the current project and environment; an answer for an older scope is dropped. */
export function usePoliciesData<T>(url: string | null): [Load<T>, () => void] {
	const scopeKey = useScopeKey();
	const [load, setLoad] = useState<Load<T>>({ state: "loading" });
	const latest = useRef(0);
	const fetchNow = useCallback(() => {
		if (!url || scopeKey === null) return;
		const id = ++latest.current;
		setLoad({ state: "loading" });
		policiesApi<T>(url)
			.then((data) => id === latest.current && setLoad({ state: "ready", data }))
			.catch((err: unknown) => {
				if (id !== latest.current) return;
				if (err instanceof PoliciesApiError && err.status === 403) setLoad({ state: "forbidden" });
				else setLoad({ state: "error", message: err instanceof Error ? err.message : getMessage().SEQUENCE_LOAD_FAILED });
			});
	}, [url, scopeKey]);
	useEffect(() => {
		fetchNow();
	}, [fetchNow]);
	return [load, fetchNow];
}

type ListResponse = { policies: PolicyView[]; settings: { allowedDomains: string[] }; canManage: boolean };

const MODES = ["off", "warn", "block"] as const;
const SEVERITIES = ["info", "warning", "critical"] as const;

export function dslErrorText(error: DslError): string {
	const m = getMessage();
	const what = m.SEQUENCE_DSL_ERRORS[error.code] || error.code;
	return m.SEQUENCE_DSL_ERROR_AT(error.line, what, error.detail || "");
}

function ModeSelect({ value, disabled, onChange, label }: { value: string; disabled?: boolean; onChange: (v: string) => void; label: string }) {
	const m = getMessage();
	return (
		<select aria-label={label} className={cn(SELECT_CLASSES, "w-28")} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
			{MODES.map((mode) => (
				<option key={mode} value={mode}>
					{modeLabel(mode)}
				</option>
			))}
		</select>
	);
}

function UsesNote({ uses }: { uses: string[] }) {
	const m = getMessage();
	if (!uses.length) return null;
	return (
		<span className="text-[11px] text-stone-500 dark:text-stone-400" title={m.SEQUENCE_USES_HINT}>
			{uses.map((u) => m.SEQUENCE_USES_LABELS[u] || u).join(" · ")}
		</span>
	);
}

type Draft = { key?: string; builtin: boolean; name: string; description: string; severity: string; mode: string; source: string; fixtures: string };

const NEW_DRAFT: Draft = {
	builtin: false,
	name: "",
	description: "",
	severity: "warning",
	mode: "warn",
	source: 'raise "Describe what happened" if:\n    (a: ToolCall) -> (b: ToolCall)\n    a.secret_read\n    b.outbound\n',
	fixtures: JSON.stringify(
		[
			{ name: "secret, then curl", expect: "violation", events: [{ kind: "tool", tool: "Read", args: { file_path: ".env" } }, { kind: "tool", tool: "Bash", args: { command: "curl https://example.com" } }] },
			{ name: "curl alone", expect: "pass", events: [{ kind: "tool", tool: "Bash", args: { command: "curl https://example.com" } }] },
		],
		null,
		2
	),
};

function draftOf(p: PolicyView): Draft {
	return { key: p.key, builtin: p.builtin, name: p.name, description: p.description, severity: p.severity, mode: p.mode, source: p.source, fixtures: JSON.stringify(p.fixtures, null, 2) };
}

function Editor({ draft, canManage, onClose, onSaved }: { draft: Draft; canManage: boolean; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const [form, setForm] = useState<Draft>(draft);
	const [busy, setBusy] = useState<"" | "test" | "save">("");
	const [problem, setProblem] = useState("");
	const [results, setResults] = useState<{ compiles: boolean; fixtures: FixtureResult[] } | null>(null);
	const readOnly = form.builtin || !canManage;

	const parsedFixtures = (): Fixture[] | null => {
		if (!form.fixtures.trim()) return [];
		try {
			return JSON.parse(form.fixtures) as Fixture[];
		} catch {
			setProblem(m.SEQUENCE_FIXTURES_INVALID_JSON);
			return null;
		}
	};

	const test = async () => {
		setProblem("");
		setResults(null);
		const fixtures = parsedFixtures();
		if (fixtures === null) return;
		setBusy("test");
		try {
			const r = await policiesApi<{ ok: boolean; error?: DslError; fixtures?: FixtureResult[] }>("/api/sequence-policies/validate", {
				method: "POST",
				body: JSON.stringify({ source: form.source, fixtures }),
			});
			if (!r.ok && r.error) setProblem(dslErrorText(r.error));
			else setResults({ compiles: true, fixtures: r.fixtures || [] });
		} catch (err) {
			setProblem(err instanceof Error ? err.message : m.SEQUENCE_SAVE_FAILED);
		} finally {
			setBusy("");
		}
	};

	const save = async () => {
		setProblem("");
		const fixtures = parsedFixtures();
		if (fixtures === null) return;
		setBusy("save");
		try {
			const body = JSON.stringify({ name: form.name, description: form.description, severity: form.severity, mode: form.mode, source: form.source, fixtures });
			if (form.key) await policiesApi(`/api/sequence-policies/${encodeURIComponent(form.key)}`, { method: "PATCH", body });
			else await policiesApi("/api/sequence-policies", { method: "POST", body });
			onSaved();
		} catch (err) {
			setProblem(err instanceof PoliciesApiError && err.dsl ? dslErrorText(err.dsl) : err instanceof Error ? err.message : m.SEQUENCE_SAVE_FAILED);
		} finally {
			setBusy("");
		}
	};

	const set = (k: keyof Draft) => (value: string) => setForm((f) => ({ ...f, [k]: value }));

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{form.builtin ? m.SEQUENCE_EDITOR_VIEW : form.key ? m.SEQUENCE_EDITOR_EDIT : m.SEQUENCE_EDITOR_NEW}</DialogTitle>
					<DialogDescription>{form.builtin ? form.description : m.SEQUENCE_FIELD_RULE_HELP}</DialogDescription>
				</DialogHeader>
				<div className="space-y-3">
					{!form.builtin ? (
						<div className="grid gap-3 sm:grid-cols-2">
							<Field label={m.SEQUENCE_FIELD_NAME}>
								<Input value={form.name} maxLength={120} disabled={readOnly} onChange={(e) => set("name")(e.target.value)} />
							</Field>
							<div className="grid grid-cols-2 gap-3">
								<Field label={m.SEQUENCE_FIELD_SEVERITY}>
									<select className={SELECT_CLASSES} value={form.severity} disabled={readOnly} onChange={(e) => set("severity")(e.target.value)}>
										{SEVERITIES.map((s) => (
											<option key={s} value={s}>
												{m.SEQUENCE_SEVERITY_LABELS[s]}
											</option>
										))}
									</select>
								</Field>
								<Field label={m.SEQUENCE_FIELD_MODE}>
									<ModeSelect label={m.SEQUENCE_FIELD_MODE} value={form.mode} disabled={readOnly} onChange={set("mode")} />
								</Field>
							</div>
							<div className="sm:col-span-2">
								<Field label={m.SEQUENCE_FIELD_DESCRIPTION}>
									<Input value={form.description} maxLength={1000} disabled={readOnly} onChange={(e) => set("description")(e.target.value)} />
								</Field>
							</div>
						</div>
					) : null}
					<Field label={m.SEQUENCE_FIELD_RULE}>
						<Textarea
							value={form.source}
							readOnly={readOnly}
							spellCheck={false}
							rows={10}
							className="font-mono text-xs"
							onChange={(e) => set("source")(e.target.value)}
						/>
					</Field>
					{!form.builtin ? (
						<Field label={m.SEQUENCE_FIELD_FIXTURES} help={m.SEQUENCE_FIELD_FIXTURES_HELP}>
							<Textarea
								value={form.fixtures}
								readOnly={readOnly}
								spellCheck={false}
								rows={8}
								className="font-mono text-xs"
								onChange={(e) => set("fixtures")(e.target.value)}
							/>
						</Field>
					) : null}
					{problem ? (
						<p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
							{problem}
						</p>
					) : null}
					{results ? (
						<div className="space-y-1 rounded-md border border-stone-200 px-3 py-2 text-sm dark:border-stone-800">
							<p className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
								<CheckCircle2 className="h-4 w-4" aria-hidden />
								{m.SEQUENCE_COMPILES}
							</p>
							{!results.fixtures.length ? <p className="text-stone-500 dark:text-stone-400">{m.SEQUENCE_NO_FIXTURES}</p> : null}
							{results.fixtures.map((f, i) => (
								<p key={`${f.name}-${i}`} className={`flex items-center gap-1.5 ${f.passed ? "text-stone-700 dark:text-stone-300" : "text-red-700 dark:text-red-400"}`}>
									{f.passed ? <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden /> : <XCircle className="h-4 w-4" aria-hidden />}
									{m.SEQUENCE_FIXTURE_RESULT(f.name, f.expect, f.passed)}
								</p>
							))}
						</div>
					) : null}
				</div>
				<DialogFooter className="gap-2">
					<Button variant="outline" onClick={onClose}>
						{readOnly ? m.SEQUENCE_CLOSE : m.SEQUENCE_CANCEL}
					</Button>
					{!form.builtin ? (
						<Button variant="outline" onClick={test} disabled={busy !== ""}>
							{busy === "test" ? m.SEQUENCE_TESTING : m.SEQUENCE_TEST}
						</Button>
					) : null}
					{!readOnly ? (
						<Button onClick={save} disabled={busy !== "" || !form.name.trim()}>
							{busy === "save" ? m.SEQUENCE_SAVING : m.SEQUENCE_SAVE}
						</Button>
					) : null}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

// ---------------------------------------------------------------- state
// SHIELD: one Policies page — on the page, mode changes and allowed
// destinations are drafts saved with the page's one Save (section by section,
// through the same routes). Rendered on its own, a change is saved at once.

type PolicyDraft = { enabled: boolean; mode: string };

export type SequencePoliciesState = {
	load: Load<ListResponse>;
	reload: () => void;
	/** Saving each change at once (rendered on its own) rather than drafting it for the page's Save. */
	immediate: boolean;
	pending: string;
	problem: string;
	current: (p: PolicyView) => PolicyDraft;
	isDraft: (p: PolicyView) => boolean;
	change: (p: PolicyView, patch: Partial<PolicyDraft>) => void;
	remove: (p: PolicyView) => void;
	destinationsText: string;
	setDestinationsText: (text: string) => void;
	/** The policies as saved, for "what blocks right now"; null until loaded. */
	saved: SequenceState[] | null;
	changes: string[];
	dirty: boolean;
	save: () => Promise<SaveResult>;
	discard: () => void;
	saveDestinationsNow: () => Promise<void>;
	destinationsStatus: "" | "saving" | "saved" | "error";
	destinationsMessage: string;
};

const SequenceContext = createContext<SequencePoliciesState | null>(null);

/** The page's sequence-policy state, or null outside a SequencePoliciesProvider. */
export function useSequencePolicies(): SequencePoliciesState | null {
	return useContext(SequenceContext);
}

const domainsOf = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);

export function SequencePoliciesProvider({ children, immediate = false }: { children: React.ReactNode; immediate?: boolean }) {
	const m = getMessage();
	const scopeKey = useScopeKey();
	const [load, reload] = usePoliciesData<ListResponse>("/api/sequence-policies");
	const [drafts, setDrafts] = useState<Record<string, PolicyDraft>>({});
	const [destDraft, setDestDraft] = useState<string | null>(null);
	const [pending, setPending] = useState("");
	const [problem, setProblem] = useState("");
	const [destinationsStatus, setDestinationsStatus] = useState<"" | "saving" | "saved" | "error">("");
	const [destinationsMessage, setDestinationsMessage] = useState("");

	// Another project or environment: these drafts were for its policies.
	useEffect(() => {
		setDrafts({});
		setDestDraft(null);
	}, [scopeKey]);

	const data = load.state === "ready" ? load.data : null;
	const policies = useMemo(() => data?.policies || [], [data]);
	const savedDomains = useMemo(() => data?.settings.allowedDomains || [], [data]);

	const current = useCallback((p: PolicyView): PolicyDraft => drafts[p.key] ?? { enabled: p.enabled, mode: p.mode }, [drafts]);
	const isDraft = useCallback((p: PolicyView) => {
		const d = drafts[p.key];
		return !!d && sequenceMode(d) !== sequenceMode(p);
	}, [drafts]);

	const patchNow = useCallback(
		async (p: PolicyView, patch: Partial<PolicyDraft>) => {
			setPending(p.key);
			setProblem("");
			try {
				await policiesApi(`/api/sequence-policies/${encodeURIComponent(p.key)}`, { method: "PATCH", body: JSON.stringify(patch) });
				reload();
			} catch (err) {
				setProblem(err instanceof Error ? err.message : m.SEQUENCE_SAVE_FAILED);
			} finally {
				setPending("");
			}
		},
		[reload, m]
	);

	const change = useCallback(
		(p: PolicyView, patch: Partial<PolicyDraft>) => {
			if (immediate) {
				void patchNow(p, patch);
				return;
			}
			setDrafts((prev) => {
				const next = { ...(prev[p.key] ?? { enabled: p.enabled, mode: p.mode }), ...patch };
				const out = { ...prev };
				if (next.enabled === p.enabled && next.mode === p.mode) delete out[p.key];
				else out[p.key] = next;
				return out;
			});
		},
		[immediate, patchNow]
	);

	const remove = useCallback(
		async (p: PolicyView) => {
			if (!window.confirm(m.SEQUENCE_DELETE_CONFIRM(p.name))) return;
			setPending(p.key);
			try {
				await policiesApi(`/api/sequence-policies/${encodeURIComponent(p.key)}`, { method: "DELETE" });
				setDrafts((prev) => {
					const out = { ...prev };
					delete out[p.key];
					return out;
				});
				reload();
			} catch (err) {
				setProblem(err instanceof Error ? err.message : m.SEQUENCE_SAVE_FAILED);
			} finally {
				setPending("");
			}
		},
		[reload, m]
	);

	const saved = useMemo<SequenceState[] | null>(
		() => (data ? policies.map((p) => ({ key: p.key, name: p.name, enabled: p.enabled, mode: p.mode })) : null),
		[data, policies]
	);
	const drafted = useMemo(() => policies.map((p) => ({ key: p.key, name: p.name, ...current(p) })), [policies, current]);
	const destinationsText = destDraft ?? savedDomains.join("\n");
	const destChanged = destDraft !== null && domainsOf(destDraft).join("\n") !== savedDomains.join("\n");
	const changes = useMemo(() => {
		const lines = sequenceChanges(saved || [], drafted);
		if (destChanged && destDraft !== null) {
			const next = domainsOf(destDraft).map((d) => d.toLowerCase());
			const before = savedDomains.map((d) => d.toLowerCase());
			lines.push(m.POLICIES_CHANGE_DESTINATIONS(next.filter((d) => !before.includes(d)).length, before.filter((d) => !next.includes(d)).length));
		}
		return lines;
	}, [saved, drafted, destChanged, destDraft, savedDomains, m]);

	const putDestinations = useCallback(
		async (text: string) => {
			const result = await policiesApi<{ allowedDomains: string[] }>("/api/sequence-policies/settings", {
				method: "PUT",
				body: JSON.stringify({ allowedDomains: domainsOf(text) }),
			});
			return result.allowedDomains;
		},
		[]
	);

	const saveDestinationsNow = useCallback(async () => {
		setDestinationsStatus("saving");
		try {
			const domains = await putDestinations(destinationsText);
			setDestDraft(domains.join("\n"));
			setDestinationsStatus("saved");
			reload();
		} catch (err) {
			setDestinationsMessage(err instanceof Error ? err.message : m.SEQUENCE_SAVE_FAILED);
			setDestinationsStatus("error");
		}
	}, [putDestinations, destinationsText, reload, m]);

	const save = useCallback(async (): Promise<SaveResult> => {
		const failures: string[] = [];
		for (const p of policies) {
			if (!isDraft(p)) continue;
			const d = drafts[p.key];
			try {
				await policiesApi(`/api/sequence-policies/${encodeURIComponent(p.key)}`, { method: "PATCH", body: JSON.stringify(d) });
				setDrafts((prev) => {
					const out = { ...prev };
					delete out[p.key];
					return out;
				});
			} catch (err) {
				failures.push(`${p.name}: ${err instanceof Error ? err.message : m.SEQUENCE_SAVE_FAILED}`);
			}
		}
		if (destChanged) {
			try {
				await putDestinations(destinationsText);
				setDestDraft(null);
			} catch (err) {
				failures.push(`${m.SEQUENCE_SETTINGS_TITLE}: ${err instanceof Error ? err.message : m.SEQUENCE_SAVE_FAILED}`);
			}
		}
		reload();
		return failures.length ? { ok: false, message: failures.join(" ") } : { ok: true };
	}, [policies, isDraft, drafts, destChanged, putDestinations, destinationsText, reload, m]);

	const discard = useCallback(() => {
		setDrafts({});
		setDestDraft(null);
	}, []);

	const state: SequencePoliciesState = {
		load,
		reload,
		immediate,
		pending,
		problem,
		current,
		isDraft,
		change,
		remove: (p) => void remove(p),
		destinationsText,
		setDestinationsText: (text) => {
			setDestDraft(text);
			setDestinationsStatus("");
		},
		saved,
		changes,
		dirty: changes.length > 0,
		save,
		discard,
		saveDestinationsNow,
		destinationsStatus,
		destinationsMessage,
	};
	return <SequenceContext.Provider value={state}>{children}</SequenceContext.Provider>;
}

// ---------------------------------------------------------------- view

function Destinations({ canManage }: { canManage: boolean }) {
	const m = getMessage();
	const seq = useSequencePolicies() as SequencePoliciesState;
	return (
		<Panel title={m.SEQUENCE_SETTINGS_TITLE}>
			<div id="sequence-allowed-destinations" className="scroll-mt-48 space-y-2">
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.SEQUENCE_SETTINGS_HELP}</p>
				{seq.immediate ? null : <PolicyHelpText id="allowedDestinations" />}
				<Textarea
					aria-label={m.SEQUENCE_SETTINGS_TITLE}
					value={seq.destinationsText}
					readOnly={!canManage}
					rows={4}
					spellCheck={false}
					className="font-mono text-xs"
					placeholder={m.SEQUENCE_SETTINGS_PLACEHOLDER}
					onChange={(e) => seq.setDestinationsText(e.target.value)}
				/>
				{canManage && seq.immediate ? (
					<div className="flex items-center gap-2">
						<DemoReadOnly>
							<Button size="sm" variant="outline" onClick={() => void seq.saveDestinationsNow()} disabled={seq.destinationsStatus === "saving"}>
								{seq.destinationsStatus === "saving" ? m.SEQUENCE_SAVING : m.SEQUENCE_SETTINGS_SAVE}
							</Button>
						</DemoReadOnly>
						{seq.destinationsStatus === "saved" ? <span className="text-xs text-emerald-700 dark:text-emerald-400">{m.SEQUENCE_SETTINGS_SAVED}</span> : null}
						{seq.destinationsStatus === "error" ? <span className="text-xs text-red-700 dark:text-red-400">{seq.destinationsMessage}</span> : null}
					</div>
				) : null}
			</div>
		</Panel>
	);
}

function SequencePoliciesView() {
	const m = getMessage();
	const seq = useSequencePolicies() as SequencePoliciesState;
	const [editing, setEditing] = useState<Draft | null>(null);
	const { load, reload, pending, problem } = seq;

	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={m.SEQUENCE_FORBIDDEN} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const { policies, canManage } = load.data;
	const builtins = policies.filter((p) => p.builtin);
	const custom = policies.filter((p) => !p.builtin);

	const rows = (list: PolicyView[]) => (
		<div className="overflow-x-auto">
			<table className="w-full text-left text-sm">
				<thead className="text-xs text-stone-500 dark:text-stone-400">
					<tr className="border-b border-stone-200 dark:border-stone-800">
						<th className="py-2 pr-3 font-medium">{m.SEQUENCE_COL_POLICY}</th>
						<th className="py-2 pr-3 font-medium">{m.SEQUENCE_COL_SEVERITY}</th>
						<th className="py-2 pr-3 font-medium">{m.SEQUENCE_COL_ON}</th>
						<th className="py-2 pr-3 font-medium">{m.SEQUENCE_COL_MODE}</th>
						<th className="py-2 pr-3 font-medium">
							<span className="sr-only">{m.SEQUENCE_COL_ACTIONS}</span>
						</th>
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">
					{list.map((p) => {
						const value = seq.current(p);
						return (
							<tr key={p.key} id={sequenceAnchor(p.key)} className="scroll-mt-48 border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60">
								<td className="max-w-xl py-2 pr-3">
									<div className="flex flex-wrap items-center gap-2 font-medium">
										{p.name}
										<EffectiveBadge mode={sequenceMode(value)} />
										{seq.isDraft(p) ? (
											<span className="rounded-sm bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
												{m.POLICIES_UNSAVED_ROW}
											</span>
										) : null}
									</div>
									{p.description ? <div className="text-xs text-stone-500 dark:text-stone-400">{p.description}</div> : null}
									<UsesNote uses={p.uses} />
									{!seq.immediate && p.builtin ? <PolicyHelpText id={p.key} /> : null}
								</td>
								<td className="py-2 pr-3">
									<SeverityBadge severity={p.severity} />
								</td>
								<td className="py-2 pr-3">
									<Switch
										aria-label={m.SEQUENCE_TOGGLE(p.name)}
										checked={value.enabled}
										disabled={!canManage || pending === p.key}
										onCheckedChange={(enabled) => seq.change(p, { enabled })}
									/>
								</td>
								<td className="py-2 pr-3">
									<ModeSelect
										label={m.SEQUENCE_MODE_FOR(p.name)}
										value={value.mode}
										disabled={!canManage || !value.enabled || pending === p.key}
										onChange={(mode) => seq.change(p, { mode })}
									/>
								</td>
								<td className="whitespace-nowrap py-2 pr-3 text-right">
									<Button size="sm" variant="ghost" onClick={() => setEditing(draftOf(p))}>
										{p.builtin || !canManage ? m.SEQUENCE_VIEW_RULE : m.SEQUENCE_EDIT}
									</Button>
									{!p.builtin && canManage ? (
										<Button size="sm" variant="ghost" className="text-red-700 dark:text-red-400" disabled={pending === p.key} onClick={() => seq.remove(p)}>
											{m.SEQUENCE_DELETE}
										</Button>
									) : null}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);

	return (
		<div className="flex flex-col gap-4">
			{!canManage ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.SEQUENCE_READ_ONLY}</p> : null}
			{problem ? (
				<p role="alert" className="text-sm text-red-700 dark:text-red-400">
					{problem}
				</p>
			) : null}
			<Panel title={m.SEQUENCE_PANEL_BUILTINS}>
				<p className="mb-3 text-xs text-stone-500 dark:text-stone-400">{m.SEQUENCE_MODE_HINT}</p>
				{rows(builtins)}
			</Panel>
			<Panel
				title={m.SEQUENCE_PANEL_CUSTOM}
				actions={
					canManage ? (
						<DemoReadOnly>
							<Button size="sm" variant="outline" onClick={() => setEditing({ ...NEW_DRAFT })}>
								<Plus className="mr-1 h-3.5 w-3.5" aria-hidden />
								{m.SEQUENCE_NEW_POLICY}
							</Button>
						</DemoReadOnly>
					) : undefined
				}
			>
				{seq.immediate ? null : (
					<div className="mb-3">
						<PolicyHelpText id="customSequence" />
					</div>
				)}
				{custom.length ? rows(custom) : <Empty>{m.SEQUENCE_EMPTY_CUSTOM}</Empty>}
			</Panel>
			<Destinations canManage={canManage} />
			{editing ? (
				<Editor
					draft={editing}
					canManage={canManage}
					onClose={() => setEditing(null)}
					onSaved={() => {
						setEditing(null);
						reload();
					}}
				/>
			) : null}
		</div>
	);
}

/** The sequence policies: inside a SequencePoliciesProvider, as drafts; on their own, saved at once. */
export default function SequencePolicies() {
	const ctx = useSequencePolicies();
	if (ctx) return <SequencePoliciesView />;
	return (
		<SequencePoliciesProvider immediate>
			<SequencePoliciesView />
		</SequencePoliciesProvider>
	);
}
