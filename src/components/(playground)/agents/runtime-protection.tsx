"use client";

/**
 * SHIELD: runtime protection (RASP) — the Runtime protection section of an
 * app's Security tab: what its SDK saw (attempts by attack type and decision,
 * the routes attacked most, the latest events and packages a bundled advisory
 * covers) and the way to its settings. The settings (on/off, kill switch,
 * modes per attack type, allow-lists, snippets, decoy paths) are managed on
 * WAF & RASP → RASP, which shows RaspSettingsPanel from here.
 *
 * Whether the caller may change the settings comes from the server; the PUT
 * route checks it again. Nothing here shows an input or a snippet.
 */

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ShieldCheck } from "lucide-react";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { RaspReport } from "@/lib/security/rasp/report";
import { BUILT_IN_RASP_DEFAULTS, defaultModeOf, followsDefaults, type RaspDefaults } from "@/lib/security/rasp/defaults-shared";
import { DEFAULT_SINKS } from "@/lib/security/rasp/sinks";
import {
	NEVER_BLOCKS,
	RASP_ATTACK_AGENT_DEFAULTS,
	RASP_ATTACK_AGENT_LIMITS,
	RASP_MODE_ATTACK_TYPES,
	RASP_DECEPTION_LIMITS,
	RASP_DECEPTION_PRESETS,
	type RaspAttackAgents,
	type RaspAttackType,
	type RaspDeception,
	type RaspMode,
	type RaspSettings,
} from "@/lib/security/rasp/types";
import { wafRaspAppLink } from "@/lib/security/waf-rasp-links";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
// SHIELD: Protection settings sub-tabs — the section's save bar and leave prompt.
import { useUnsavedForm } from "@/components/(playground)/security/rules/unsaved-changes";

type SettingsResponse = {
	settings: RaspSettings;
	saved: boolean;
	updatedAt: string | null;
	storesContent: boolean;
	canManage: boolean;
	publicKey?: Record<string, string> | null;
	inheritedDecoys?: string[];
	/** SHIELD: RASP environment defaults. */
	defaults?: RaspDefaults;
};

const SELECT =
	"h-8 rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 disabled:cursor-not-allowed disabled:opacity-60 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100";
const HINT = "text-xs text-stone-500 dark:text-stone-400";

const lines = (text: string) =>
	text
		.split("\n")
		.map((l) => l.trim())
		.filter(Boolean);

function SwitchRow({ id, label, hint, checked, disabled, onChange, danger }: { id: string; label: string; hint: string; checked: boolean; disabled: boolean; onChange: (v: boolean) => void; danger?: boolean }) {
	return (
		<div className="flex items-start justify-between gap-4">
			<div>
				<label htmlFor={id} className={`text-sm font-medium ${danger ? "text-red-700 dark:text-red-400" : "text-stone-900 dark:text-stone-100"}`}>
					{label}
				</label>
				<p className={HINT}>{hint}</p>
			</div>
			<Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={label} />
		</div>
	);
}

/** The environment's public key, to pin in the SDK (configPublicKey / SHIELD360_CONFIG_PUBLIC_KEY), with copy buttons. */
export function ConfigPublicKey({ jwk }: { jwk: Record<string, string> | null | undefined }) {
	const m = getMessage();
	const [copied, setCopied] = useState<string | null>(null);
	if (!jwk) return <p className={HINT}>{m.RASP_PUBLIC_KEY_UNAVAILABLE}</p>;
	const forms = [
		{ id: "jwk", label: m.RASP_PUBLIC_KEY_JWK, text: JSON.stringify(jwk) },
		{ id: "jwks", label: m.RASP_PUBLIC_KEY_JWKS, text: JSON.stringify({ keys: [jwk] }) },
	];
	const copy = async (id: string, text: string) => {
		try {
			await navigator.clipboard.writeText(text);
			setCopied(id);
		} catch {
			setCopied(null);
		}
	};
	return (
		<div className="space-y-2">
			<h3 className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.RASP_PUBLIC_KEY_TITLE}</h3>
			<p className={HINT}>{m.RASP_PUBLIC_KEY_HINT}</p>
			{forms.map((form) => (
				<div key={form.id} className="flex items-start gap-2">
					<pre aria-label={form.label} className="min-w-0 flex-1 overflow-x-auto rounded-md border border-stone-200 bg-stone-50 p-2 font-mono text-xs text-stone-800 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-200">
						{form.text}
					</pre>
					<Button size="sm" variant="outline" onClick={() => void copy(form.id, form.text)} aria-label={m.RASP_PUBLIC_KEY_COPY(form.label)}>
						{copied === form.id ? m.RASP_PUBLIC_KEY_COPIED : m.RASP_PUBLIC_KEY_COPY(form.label)}
					</Button>
				</div>
			))}
		</div>
	);
}

function ListField({ id, label, hint, value, disabled, onChange }: { id: string; label: string; hint: string; value: string; disabled: boolean; onChange: (v: string) => void }) {
	return (
		<div>
			<label htmlFor={id} className="text-sm font-medium text-stone-900 dark:text-stone-100">
				{label}
			</label>
			<p className={`mb-1 ${HINT}`}>{hint}</p>
			<Textarea id={id} rows={3} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className="font-mono text-xs" />
		</div>
	);
}

type DeceptionDraft = { paths: string; action: RaspDeception["action"]; ttl: string };

const deceptionDraftOf = (d: RaspDeception | undefined): DeceptionDraft => ({
	paths: d?.paths.join("\n") || "",
	action: d?.action || "monitor",
	ttl: String(d?.ttlSeconds ?? RASP_DECEPTION_LIMITS.ttlDefault),
});

/**
 * SHIELD: deception — the app's decoy paths, the action for suspicious
 * clients and how long a mark lasts. Presets only fill the list; nothing is
 * on until someone saves it. The server checks every value again.
 */
export function DeceptionFields({ value, inherited = [], disabled, onChange }: { value: DeceptionDraft; inherited?: string[]; disabled: boolean; onChange: (v: DeceptionDraft) => void }) {
	const m = getMessage();
	const current = lines(value.paths);
	const presets = RASP_DECEPTION_PRESETS.filter((p) => !current.includes(p) && !inherited.includes(p));
	return (
		<div className="space-y-3">
			<div>
				<label htmlFor="rasp-decoys" className="text-sm font-medium text-stone-900 dark:text-stone-100">
					{m.RASP_DECEPTION_TITLE}
				</label>
				<p className={`mb-1 ${HINT}`}>{m.RASP_DECEPTION_HINT}</p>
				<Textarea id="rasp-decoys" rows={4} value={value.paths} disabled={disabled} onChange={(e) => onChange({ ...value, paths: e.target.value })} className="font-mono text-xs" spellCheck={false} />
			</div>
			{inherited.length ? (
				<div data-testid="rasp-inherited-decoys">
					<p className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.RASP_DECEPTION_INHERITED(inherited.length)}</p>
					<p className={`mb-1 ${HINT}`}>{m.RASP_DECEPTION_INHERITED_HINT}</p>
					<ul className="flex flex-wrap gap-2">
						{inherited.map((p) => (
							<li key={p} className="rounded-md border border-stone-200 px-2 py-1 font-mono text-xs text-stone-700 dark:border-stone-700 dark:text-stone-300">
								{p}
							</li>
						))}
					</ul>
				</div>
			) : null}
			{presets.length && !disabled ? (
				<div>
					<p className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.RASP_DECEPTION_PRESETS}</p>
					<p className={`mb-1 ${HINT}`}>{m.RASP_DECEPTION_PRESETS_HINT}</p>
					<div className="flex flex-wrap gap-2">
						{presets.map((p) => (
							<Button key={p} size="sm" variant="outline" aria-label={m.RASP_DECEPTION_ADD_PRESET(p)} onClick={() => onChange({ ...value, paths: [...current, p].join("\n") })}>
								<span className="font-mono text-xs">{p}</span>
							</Button>
						))}
					</div>
				</div>
			) : null}
			<div className="grid gap-4 md:grid-cols-2">
				<div>
					<label htmlFor="rasp-decoy-action" className="text-sm font-medium text-stone-900 dark:text-stone-100">
						{m.RASP_DECEPTION_ACTION}
					</label>
					<p className={`mb-1 ${HINT}`}>{m.RASP_DECEPTION_ACTION_HINT}</p>
					<select id="rasp-decoy-action" className={SELECT} value={value.action} disabled={disabled} onChange={(e) => onChange({ ...value, action: e.target.value as RaspDeception["action"] })}>
						<option value="monitor">{m.RASP_DECEPTION_ACTION_LABELS.monitor}</option>
						<option value="block">{m.RASP_DECEPTION_ACTION_LABELS.block}</option>
					</select>
					{!current.length && !inherited.length ? <p className={`mt-1 ${HINT}`}>{m.RASP_DECEPTION_NEEDS_PATHS}</p> : null}
				</div>
				<div>
					<label htmlFor="rasp-decoy-ttl" className="text-sm font-medium text-stone-900 dark:text-stone-100">
						{m.RASP_DECEPTION_TTL}
					</label>
					<p className={`mb-1 ${HINT}`}>{m.RASP_DECEPTION_TTL_HINT(RASP_DECEPTION_LIMITS.ttlMin, RASP_DECEPTION_LIMITS.ttlMax)}</p>
					<Input
						id="rasp-decoy-ttl"
						type="number"
						inputMode="numeric"
						min={RASP_DECEPTION_LIMITS.ttlMin}
						max={RASP_DECEPTION_LIMITS.ttlMax}
						step={1}
						value={value.ttl}
						disabled={disabled}
						onChange={(e) => onChange({ ...value, ttl: e.target.value })}
						className="h-8 w-40 text-sm"
					/>
				</div>
			</div>
		</div>
	);
}

type AgentsDraft = { threshold: string; markTtlSeconds: string; retryAfterSeconds: string; tripwire: boolean };
type AgentsNumber = Exclude<keyof AgentsDraft, "tripwire">;

const agentsDraftOf = (a: RaspAttackAgents | undefined): AgentsDraft => {
	const v = a ?? RASP_ATTACK_AGENT_DEFAULTS;
	return { threshold: String(v.threshold), markTtlSeconds: String(v.markTtlSeconds), retryAfterSeconds: String(v.retryAfterSeconds), tripwire: v.tripwire };
};

/** SHIELD: Protection settings sub-tabs — the text boxes a loaded RaspSettings fills (what adopt sets). */
const editsOf = (settings: RaspSettings) => ({
	lists: {
		commands: settings.allow.commands.join("\n"),
		outboundHosts: settings.allow.outboundHosts.join("\n"),
		fileRoots: settings.allow.fileRoots.join("\n"),
		sinks: settings.sinks.length ? JSON.stringify(settings.sinks, null, 2) : "",
	},
	deception: deceptionDraftOf(settings.deception),
	agents: agentsDraftOf(settings.attackAgents),
});

/** SHIELD: Protection settings sub-tabs — this form's id with the section's save bar (switching apps asks before dropping its edits). */
export const RASP_APP_FORM = "rasp-app";

/** A number field as sent: a number when it is one, else the text, so the server's message explains it. */
const numberOrText = (v: string): number | string => (v.trim() && Number.isFinite(Number(v.trim())) ? Number(v.trim()) : v);

/**
 * SHIELD: AI attack agents — the behavior threshold, how long a mark lasts,
 * the Retry-After of the deter answer and the opt-in LLM tripwire. Blocking
 * is the attack type's mode above; the server checks every value again.
 */
export function AttackAgentFields({ value, disabled, onChange }: { value: AgentsDraft; disabled: boolean; onChange: (v: AgentsDraft) => void }) {
	const m = getMessage();
	const L = RASP_ATTACK_AGENT_LIMITS;
	const fields: { key: AgentsNumber; label: string; hint: string }[] = [
		{ key: "threshold", label: m.RASP_ATTACK_AGENTS_THRESHOLD, hint: m.RASP_ATTACK_AGENTS_THRESHOLD_HINT(L.threshold.min, L.threshold.max) },
		{ key: "markTtlSeconds", label: m.RASP_ATTACK_AGENTS_MARK_TTL, hint: m.RASP_ATTACK_AGENTS_MARK_TTL_HINT(L.markTtlSeconds.min, L.markTtlSeconds.max) },
		{ key: "retryAfterSeconds", label: m.RASP_ATTACK_AGENTS_RETRY_AFTER, hint: m.RASP_ATTACK_AGENTS_RETRY_AFTER_HINT(L.retryAfterSeconds.min, L.retryAfterSeconds.max) },
	];
	return (
		<div className="space-y-3" data-testid="rasp-attack-agents">
			<div>
				<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.RASP_ATTACK_AGENTS_TITLE}</p>
				<p className={HINT}>{m.RASP_ATTACK_AGENTS_HINT}</p>
			</div>
			<div className="grid gap-4 md:grid-cols-3">
				{fields.map((f) => (
					<div key={f.key}>
						<label htmlFor={`rasp-agents-${f.key}`} className="text-sm font-medium text-stone-900 dark:text-stone-100">
							{f.label}
						</label>
						<p className={`mb-1 ${HINT}`}>{f.hint}</p>
						<Input
							id={`rasp-agents-${f.key}`}
							type="number"
							inputMode="numeric"
							min={L[f.key].min}
							max={L[f.key].max}
							step={1}
							value={value[f.key]}
							disabled={disabled}
							onChange={(e) => onChange({ ...value, [f.key]: e.target.value })}
							className="h-8 w-40 text-sm"
						/>
					</div>
				))}
			</div>
			<SwitchRow id="rasp-agents-tripwire" label={m.RASP_ATTACK_AGENTS_TRIPWIRE} hint={m.RASP_ATTACK_AGENTS_TRIPWIRE_HINT} checked={value.tripwire} disabled={disabled} onChange={(v) => onChange({ ...value, tripwire: v })} />
		</div>
	);
}

export function RaspSettingsPanel({ serviceName, onSaved }: { serviceName: string; onSaved?: () => void }) {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const load = useFetchWrapper<SettingsResponse>();
	const save = useFetchWrapper<{ settings: RaspSettings }>();
	const [draft, setDraft] = useState<RaspSettings | null>(null);
	const [lists, setLists] = useState({ commands: "", outboundHosts: "", fileRoots: "", sinks: "" });
	const [deception, setDeception] = useState<DeceptionDraft>(deceptionDraftOf(undefined));
	const [agents, setAgents] = useState<AgentsDraft>(agentsDraftOf(undefined));
	const [saveError, setSaveError] = useState<string | null>(null);
	const [saved, setSaved] = useState(false);
	// SHIELD: Protection settings sub-tabs — what was loaded or last saved: "unsaved changes" compares with it, Discard returns to it.
	const [baseline, setBaseline] = useState<RaspSettings | null>(null);

	const adopt = (settings: RaspSettings) => {
		setBaseline(settings);
		setDraft(settings);
		const edits = editsOf(settings);
		setLists(edits.lists);
		setDeception(edits.deception);
		setAgents(edits.agents);
	};

	const read = () =>
		load.fireRequest({
			url: `/api/app-security/rasp?app=${encodeURIComponent(serviceName)}`,
			requestType: "GET",
			responseDataKey: "data",
			successCb: (data?: SettingsResponse) => data?.settings && adopt(data.settings),
		});
	useEffect(() => {
		if (!serviceName || pingStatus !== "success") return;
		setSaved(false);
		void read();
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [serviceName, pingStatus]);

	// SHIELD: Protection settings sub-tabs — inside Protection settings the section's save bar saves this form (the same
	// PUT) and leaving with unsaved edits asks first; anywhere else the Save button below stays.
	const dirty = !!draft && !!baseline && JSON.stringify({ draft, edits: { lists, deception, agents } }) !== JSON.stringify({ draft: baseline, edits: editsOf(baseline) });
	const saveRef = useRef<() => void>(() => undefined);
	const inBar = useUnsavedForm(RASP_APP_FORM, {
		label: m.SR_UNSAVED_FORM_LABELS.raspApp(serviceName),
		dirty: dirty && !!load.data?.canManage,
		saving: save.isLoading,
		save: () => saveRef.current(),
		discard: () => {
			if (baseline) adopt(baseline);
			setSaveError(null);
		},
	});

	if (pingStatus !== "success" || (!load.isFetched && load.isLoading)) return <IntermediateState type="loading" />;
	if (load.error || !load.data) {
		return (
			<p role="alert" className="flex items-center gap-3 text-sm text-red-600 dark:text-red-400">
				{m.RASP_SETTINGS_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={() => void read()}>
					{m.RASP_QUEUE_RETRY}
				</Button>
			</p>
		);
	}
	if (!draft) return <IntermediateState type="loading" />;

	const info = load.data;
	const readOnly = !info.canManage || save.isLoading;
	const set = (patch: Partial<RaspSettings>) => {
		setSaved(false);
		setDraft({ ...draft, ...patch });
	};
	const setAttack = (attack: RaspAttackType, value: string) => {
		const attacks = { ...draft.attacks };
		if (value === "default") delete attacks[attack];
		else attacks[attack] = value as RaspMode;
		set({ attacks });
	};
	// SHIELD: RASP environment defaults — leaving them copies them in, so nothing changes until the person does.
	const defaults = info.defaults ?? BUILT_IN_RASP_DEFAULTS;
	const following = followsDefaults(draft);
	const setFollowing = (on: boolean) =>
		on ? set({ followDefaults: true }) : set({ followDefaults: false, mode: defaults.mode, iast: defaults.iast, attacks: { ...defaults.attacks, ...draft.attacks } });
	const onSave = () => {
		setSaveError(null);
		let sinks: unknown = [];
		if (lists.sinks.trim()) {
			try {
				sinks = JSON.parse(lists.sinks);
			} catch {
				setSaveError(m.RASP_SETTINGS_SINKS_NOT_LIST);
				return;
			}
		}
		const ttl = Number(deception.ttl.trim());
		const body = {
			...draft,
			followDefaults: following,
			allow: { commands: lines(lists.commands), outboundHosts: lines(lists.outboundHosts), fileRoots: lines(lists.fileRoots) },
			sinks,
			// SHIELD: deception — a TTL that is not a number is sent as typed, so the server's message explains it.
			deception: { paths: lines(deception.paths), action: deception.action, ttlSeconds: deception.ttl.trim() && Number.isFinite(ttl) ? ttl : deception.ttl },
			// SHIELD: AI attack agents — numbers as typed when they are not numbers, so the server's message explains them.
			attackAgents: {
				threshold: numberOrText(agents.threshold),
				markTtlSeconds: numberOrText(agents.markTtlSeconds),
				retryAfterSeconds: numberOrText(agents.retryAfterSeconds),
				tripwire: agents.tripwire,
			},
		};
		save.fireRequest({
			url: "/api/app-security/rasp",
			requestType: "PUT",
			body: JSON.stringify(body),
			responseDataKey: "data",
			successCb: (data?: { settings: RaspSettings }) => {
				if (data?.settings) adopt(data.settings);
				setSaved(true);
				onSaved?.();
			},
			failureCb: (message?: string) => setSaveError(message || m.RASP_SETTINGS_SAVE_FAILED),
		});
	};
	saveRef.current = onSave;

	return (
		<Panel title={m.RASP_SETTINGS_TITLE}>
			<div className="flex flex-col gap-4">
				{draft.killSwitch ? (
					<p role="alert" className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
						<AlertTriangle className="h-4 w-4" />
						{m.RASP_KILL_SWITCH_ON}
					</p>
				) : !draft.enabled ? (
					<p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300">{m.RASP_DISABLED_NOTICE}</p>
				) : null}
				<p className={HINT}>{info.saved && info.updatedAt ? m.RASP_SETTINGS_UPDATED(new Date(info.updatedAt).toLocaleString()) : m.RASP_SETTINGS_DEFAULTS}</p>
				{!info.canManage ? <p className={HINT}>{m.RASP_SETTINGS_READ_ONLY}</p> : null}

				{/* SHIELD: RASP environment defaults. */}
				<SwitchRow
					id="rasp-follow-defaults"
					label={m.RASP_FOLLOW_DEFAULTS}
					hint={following ? m.RASP_FOLLOW_DEFAULTS_ON_HINT : m.RASP_FOLLOW_DEFAULTS_OFF_HINT}
					checked={following}
					disabled={readOnly}
					onChange={setFollowing}
				/>
				<div className="grid gap-4 md:grid-cols-2">
					<SwitchRow id="rasp-enabled" label={m.RASP_ENABLED} hint={m.RASP_ENABLED_HINT} checked={draft.enabled} disabled={readOnly} onChange={(v) => set({ enabled: v })} />
					<SwitchRow id="rasp-kill" label={m.RASP_KILL_SWITCH} hint={m.RASP_KILL_SWITCH_HINT} checked={draft.killSwitch} disabled={readOnly} onChange={(v) => set({ killSwitch: v })} danger />
					<SwitchRow
						id="rasp-snippets"
						label={m.RASP_SNIPPETS}
						hint={info.storesContent ? m.RASP_SNIPPETS_HINT : m.RASP_SNIPPETS_NEEDS_CONTENT}
						checked={draft.snippets}
						disabled={readOnly || (!info.storesContent && !draft.snippets)}
						onChange={(v) => set({ snippets: v })}
					/>
					{/* SHIELD: passive IAST — vulnerabilities in normal traffic, never blocks. */}
					<SwitchRow
						id="rasp-iast"
						label={m.RASP_IAST}
						hint={m.RASP_IAST_HINT}
						checked={following ? defaults.iast : draft.iast === true}
						disabled={readOnly || following}
						onChange={(v) => set({ iast: v })}
					/>
					{/* SHIELD: RASP allow-list targets — destinations on allow-list reports, off by default. */}
					<SwitchRow
						id="rasp-report-targets"
						label={m.RASP_REPORT_TARGETS}
						hint={m.RASP_REPORT_TARGETS_HINT}
						checked={draft.reportTargets === true}
						disabled={readOnly}
						onChange={(v) => set({ reportTargets: v })}
					/>
					<div>
						<label htmlFor="rasp-mode" className="text-sm font-medium text-stone-900 dark:text-stone-100">
							{m.RASP_DEFAULT_MODE}
						</label>
						<p className={`mb-1 ${HINT}`}>{m.RASP_DEFAULT_MODE_HINT}</p>
						<select
							id="rasp-mode"
							className={SELECT}
							value={following ? defaults.mode : draft.mode}
							disabled={readOnly || following}
							onChange={(e) => set({ mode: e.target.value as RaspSettings["mode"] })}
						>
							<option value="monitor">{m.RASP_MODE_LABELS.monitor}</option>
							<option value="block">{m.RASP_MODE_LABELS.block}</option>
						</select>
					</div>
				</div>

				<div>
					<h3 className="mb-2 text-xs font-medium text-stone-500 dark:text-stone-400">{m.RASP_ATTACK_MODES}</h3>
					<div className="grid gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
						{/* SHIELD: behavior profiles — novel behavior's mode is set on the Behavior tab. */}
						{RASP_MODE_ATTACK_TYPES.map((attack) => (
							<div key={attack} className="flex items-center justify-between gap-2">
								<label htmlFor={`rasp-attack-${attack}`} className="text-sm text-stone-800 dark:text-stone-200">
									{m.RASP_ATTACK_LABELS[attack]}
									{attack === "virtual_patch" ? <span className={`block ${HINT}`}>{m.RASP_VIRTUAL_PATCH_HINT}</span> : null}
								</label>
								<select id={`rasp-attack-${attack}`} className={SELECT} value={draft.attacks[attack] || "default"} disabled={readOnly} onChange={(e) => setAttack(attack, e.target.value)}>
									<option value="default">
										{following
											? m.RASP_FROM_DEFAULTS(m.RASP_MODE_LABELS[defaultModeOf(defaults, attack)].toLowerCase())
											: m.RASP_FOLLOW_DEFAULT(m.RASP_MODE_LABELS[draft.mode].toLowerCase())}
									</option>
									<option value="off">{m.RASP_MODE_LABELS.off}</option>
									<option value="monitor">{m.RASP_MODE_LABELS.monitor}</option>
									{NEVER_BLOCKS.has(attack) ? null : <option value="block">{m.RASP_MODE_LABELS.block}</option>}
								</select>
							</div>
						))}
					</div>
				</div>

				<div className="grid gap-4 md:grid-cols-3">
					<ListField id="rasp-commands" label={m.RASP_ALLOW_COMMANDS} hint={m.RASP_ALLOW_COMMANDS_HINT} value={lists.commands} disabled={readOnly} onChange={(v) => (setSaved(false), setLists({ ...lists, commands: v }))} />
					<ListField id="rasp-hosts" label={m.RASP_ALLOW_HOSTS} hint={m.RASP_ALLOW_HOSTS_HINT} value={lists.outboundHosts} disabled={readOnly} onChange={(v) => (setSaved(false), setLists({ ...lists, outboundHosts: v }))} />
					<ListField id="rasp-roots" label={m.RASP_ALLOW_ROOTS} hint={m.RASP_ALLOW_ROOTS_HINT} value={lists.fileRoots} disabled={readOnly} onChange={(v) => (setSaved(false), setLists({ ...lists, fileRoots: v }))} />
				</div>

				<div>
					<label htmlFor="rasp-sinks" className="text-sm font-medium text-stone-900 dark:text-stone-100">
						{m.RASP_SINK_RULES}
					</label>
					<p className={`mb-1 ${HINT}`}>{m.RASP_SINK_RULES_HINT}</p>
					{DEFAULT_SINKS.sinks.length ? <p className={`mb-1 ${HINT}`}>{m.RASP_SINK_RULES_BUILTIN(DEFAULT_SINKS.sinks.length)}</p> : null}
					<Textarea
						id="rasp-sinks"
						rows={6}
						value={lists.sinks}
						disabled={readOnly}
						placeholder={m.RASP_SINK_RULES_PLACEHOLDER}
						onChange={(e) => (setSaved(false), setLists({ ...lists, sinks: e.target.value }))}
						className="font-mono text-xs"
						spellCheck={false}
					/>
				</div>

				{/* SHIELD: deception — decoy paths. */}
				<DeceptionFields value={deception} inherited={info.inheritedDecoys} disabled={readOnly} onChange={(v) => (setSaved(false), setDeception(v))} />

				{/* SHIELD: AI attack agents — threshold, deter and tripwire. */}
				<AttackAgentFields value={agents} disabled={readOnly} onChange={(v) => (setSaved(false), setAgents(v))} />

				<ConfigPublicKey jwk={info.publicKey} />

				{info.canManage ? (
					<div className="flex items-center gap-3">
						{inBar ? null : (
							<Button size="sm" onClick={onSave} disabled={save.isLoading}>
								{save.isLoading ? m.RASP_SAVING : m.RASP_SAVE}
							</Button>
						)}
						{saveError ? <span className="text-sm text-red-600 dark:text-red-400">{saveError}</span> : saved ? <span className="text-sm text-emerald-700 dark:text-emerald-400">{m.RASP_SAVED}</span> : null}
					</div>
				) : null}
			</div>
		</Panel>
	);
}

function Rows({ rows, empty }: { rows: { key: string; label: string; value: number; extra?: string }[]; empty: string }) {
	if (!rows.length) return <p className="text-sm text-stone-500 dark:text-stone-400">{empty}</p>;
	return (
		<ul className="space-y-1.5 text-sm">
			{rows.map((row) => (
				<li key={row.key} className="flex items-center justify-between gap-2">
					<span className="truncate text-stone-800 dark:text-stone-200">{row.label}</span>
					<span className="tabular-nums text-stone-500 dark:text-stone-400">
						{row.value.toLocaleString()}
						{row.extra ? <span className="ml-1 text-red-600 dark:text-red-400">{row.extra}</span> : null}
					</span>
				</li>
			))}
		</ul>
	);
}

export function RaspActivity({ serviceName }: { serviceName: string }) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<RaspReport>();

	useEffect(() => {
		if (!serviceName || !filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		const params = getFilterParamsForDashboard(filter);
		fireRequest({
			body: JSON.stringify({ timeLimit: params.timeLimit, app: serviceName }),
			requestType: "POST",
			url: "/api/app-security/rasp/report",
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [serviceName, filter.timeLimit.start, filter.timeLimit.end, pingStatus]);

	const report = data as RaspReport | undefined;
	const blockedLabel = useMemo(() => (n: number) => (n ? m.APP_SECURITY_BLOCKED_COUNT(n) : undefined), [m]);

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error) return <p className="text-sm text-red-600 dark:text-red-400">{m.RASP_ACTIVITY_FAILED}</p>;
	if (!report || !report.summary) return <IntermediateState type="nodata" />;

	const { summary } = report;
	return (
		<div className="flex flex-col gap-4">
			{report.unavailable.length ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.RASP_UNAVAILABLE(report.unavailable.map((p) => m.RASP_PART_LABELS[p] || p))}</p> : null}
			<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
				<Tile label={m.RASP_TILE_EVENTS} value={summary.events} />
				<Tile label={m.RASP_TILE_BLOCKED} value={summary.blocked} tone="text-red-600 dark:text-red-400" />
				<Tile label={m.RASP_TILE_MONITORED} value={summary.monitored} hint={m.RASP_TILE_MONITORED_HINT} tone="text-amber-600 dark:text-amber-400" />
				<Tile label={m.RASP_TILE_RULES} value={summary.rules} />
			</div>

			{summary.events === 0 ? (
				<div className="rounded-lg border border-dashed border-stone-300 p-6 text-center dark:border-stone-700">
					<ShieldCheck className="mx-auto h-7 w-7 text-emerald-600 dark:text-emerald-400" />
					<p className="mt-2 text-sm font-medium text-stone-900 dark:text-stone-100">{m.RASP_EMPTY_TITLE}</p>
					<p className="mx-auto mt-1 max-w-xl text-sm text-stone-500 dark:text-stone-400">{m.RASP_EMPTY_BODY}</p>
				</div>
			) : (
				<>
					<div className="grid gap-4 lg:grid-cols-2">
						<Panel title={m.RASP_BY_ATTACK}>
							<Rows rows={report.byAttack.map((a) => ({ key: a.attack, label: m.RASP_ATTACK_LABELS[a.attack] || a.attack, value: a.events, extra: blockedLabel(a.blocked) }))} empty={m.APP_SECURITY_NONE} />
						</Panel>
						<Panel title={m.RASP_TOP_ROUTES}>
							<Rows rows={report.topRoutes.map((r) => ({ key: r.route, label: `${r.method ? `${r.method} ` : ""}${r.route}`, value: r.events, extra: blockedLabel(r.blocked) }))} empty={m.APP_SECURITY_NONE} />
						</Panel>
					</div>
					<Panel title={m.RASP_RECENT}>
						<div className="overflow-x-auto">
							<table className="w-full text-left text-sm">
								<thead className="text-xs text-stone-500 dark:text-stone-400">
									<tr>
										{[m.RASP_COL_TIME, m.RASP_COL_ATTACK, m.RASP_COL_RULE, m.RASP_COL_DECISION, m.RASP_COL_SINK, m.RASP_COL_ROUTE, m.RASP_COL_SOURCE, m.RASP_COL_COUNT].map((h) => (
											<th key={h} className="whitespace-nowrap px-2 py-1.5 font-medium">
												{h}
											</th>
										))}
									</tr>
								</thead>
								<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
									{report.recent.map((e) => (
										<tr key={e.eventId} className="text-stone-800 dark:text-stone-200">
											<td className="whitespace-nowrap px-2 py-1.5 tabular-nums">{e.occurredAt}</td>
											<td className="px-2 py-1.5">{m.RASP_ATTACK_LABELS[e.attack] || e.attack}</td>
											<td className="px-2 py-1.5 font-mono text-xs">
												{e.rule}
												{e.cve ? <span className="ml-1 text-stone-500 dark:text-stone-400">{e.cve}</span> : null}
											</td>
											<td className={`px-2 py-1.5 ${e.decision === "blocked" ? "text-red-600 dark:text-red-400" : "text-amber-700 dark:text-amber-400"}`}>{m.RASP_DECISION_LABELS[e.decision] || e.decision}</td>
											<td className="px-2 py-1.5 font-mono text-xs">{e.sink}</td>
											<td className="px-2 py-1.5 font-mono text-xs">{e.method ? `${e.method} ` : ""}{e.route}</td>
											<td className="px-2 py-1.5">{m.RASP_SOURCE_LABELS[e.source] || e.source}</td>
											<td className="px-2 py-1.5 tabular-nums">{e.count.toLocaleString()}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</Panel>
				</>
			)}

			<Panel title={m.RASP_COMPONENTS_TITLE}>
				{!report.components || report.components.reported === 0 ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.RASP_COMPONENTS_NOT_REPORTED}</p>
				) : (
					<>
						<p className={`mb-2 ${HINT}`}>{m.RASP_COMPONENTS_REPORTED(report.components.reported)}</p>
						{report.components.vulnerable.length ? (
							<ul className="space-y-1.5 text-sm">
								{report.components.vulnerable.map((v) => (
									<li key={`${v.ecosystem}:${v.name}:${v.version}:${v.advisory}`} className="flex flex-wrap items-baseline justify-between gap-2">
										<span className="text-stone-800 dark:text-stone-200">
											<span className="font-mono text-xs">
												{v.name}@{v.version}
											</span>{" "}
											<a href={v.references[0]} target="_blank" rel="noreferrer noopener" className="text-sky-700 hover:underline dark:text-sky-400">
												{v.advisory}
											</a>{" "}
											<span className="text-stone-500 dark:text-stone-400">{v.title}</span>
										</span>
										<span className="text-xs text-stone-500 dark:text-stone-400">
											{v.severity} · {m.RASP_COMPONENT_FIXED(v.fixed)}
											{v.virtualPatch ? ` · ${m.RASP_COMPONENT_PATCHED}` : ""}
										</span>
									</li>
								))}
							</ul>
						) : (
							<p className="text-sm text-stone-500 dark:text-stone-400">{m.RASP_COMPONENTS_NONE}</p>
						)}
						<p className={`mt-2 ${HINT}`}>{m.RASP_COMPONENTS_NOTE}</p>
					</>
				)}
			</Panel>
		</div>
	);
}

export default function RuntimeProtection({ serviceName }: { serviceName: string }) {
	const m = getMessage();
	return (
		<section className="flex flex-col gap-4" aria-labelledby="rasp-heading">
			<div>
				<h2 id="rasp-heading" className="text-base font-semibold text-stone-900 dark:text-stone-100">
					{m.RASP_SECTION_TITLE}
				</h2>
				<p className="mt-1 max-w-3xl text-sm text-stone-500 dark:text-stone-400">{m.RASP_SECTION_INTRO}</p>
			</div>
			<RaspActivity serviceName={serviceName} />
			{/* SHIELD: WAF & RASP — settings and custom rules have one home. */}
			<p className="text-sm text-stone-600 dark:text-stone-300">
				{m.RASP_MANAGE_HINT}{" "}
				<Link href={wafRaspAppLink(serviceName)} className="text-sky-700 hover:underline dark:text-sky-400">
					{m.RASP_MANAGE_LINK}
				</Link>
			</p>
		</section>
	);
}
