"use client";

/**
 * SHIELD: RASP environment defaults — Security → RASP → Rules & setup opens
 * here: the default mode, the mode per attack type and passive IAST for every
 * app that follows the defaults, which apps use their own settings instead,
 * and one action to switch them all over. The routes check every permission
 * again.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Panel } from "@/components/(playground)/compliance/parts";
// SHIELD: Protection settings sub-tabs — the section's save bar and leave prompt.
import { useUnsavedForm } from "@/components/(playground)/security/rules/unsaved-changes";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import type { RaspDefaults } from "@/lib/security/rasp/defaults-shared";
import { NEVER_BLOCKS, RASP_MODE_ATTACK_TYPES, type RaspAttackType, type RaspMode } from "@/lib/security/rasp/types";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";

type DefaultsResponse = {
	defaults: RaspDefaults;
	saved: boolean;
	updatedAt: string | null;
	own: string[];
	overrides: { app: string; attacks: RaspAttackType[] }[];
	canManage: boolean;
};
type Load = { state: "loading" } | { state: "error" } | { state: "ready"; data: DefaultsResponse };

const SELECT =
	"h-8 rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 disabled:cursor-not-allowed disabled:opacity-60 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100";
const HINT = "text-xs text-stone-500 dark:text-stone-400";
const API = "/api/app-security/rasp/defaults";

async function call<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; data?: T; err?: string }> {
	try {
		const response = await fetch(url, { cache: "no-store", ...init, headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined) });
		const json = (await response.json().catch(() => ({}))) as { data?: T; err?: string };
		return { ok: response.ok, data: json.data, err: json.err };
	} catch {
		return { ok: false };
	}
}

export default function RaspDefaultsPanel({ onChanged }: { onChanged?: () => void }) {
	const m = getMessage();
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const [draft, setDraft] = useState<RaspDefaults | null>(null);
	const [saving, setSaving] = useState(false);
	const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
	const [confirming, setConfirming] = useState(false);
	const pingStatus = useRootStore(getPingStatus);

	const read = useCallback(async () => {
		const result = await call<DefaultsResponse>(API);
		if (!result.ok || !result.data) return setLoad({ state: "error" });
		setLoad({ state: "ready", data: result.data });
		setDraft(result.data.defaults);
	}, []);

	useEffect(() => {
		if (pingStatus === "success") void read();
	}, [read, pingStatus]);

	// SHIELD: Protection settings sub-tabs — inside Protection settings the section's save bar saves this form (the same
	// PUT) and leaving with unsaved edits asks first; anywhere else the Save button below stays.
	const loaded = load.state === "ready" ? load.data : null;
	const saveRef = useRef<() => void>(() => undefined);
	const inBar = useUnsavedForm("rasp-defaults", {
		label: m.SR_UNSAVED_FORM_LABELS.raspDefaults,
		dirty: !!loaded?.canManage && !!draft && JSON.stringify(draft) !== JSON.stringify(loaded.defaults),
		saving,
		save: () => saveRef.current(),
		discard: () => {
			if (loaded) setDraft(loaded.defaults);
			setMessage(null);
		},
	});

	if (pingStatus !== "success" || load.state === "loading" || (load.state === "ready" && !draft)) return <IntermediateState type="loading" />;
	if (load.state === "error" || !draft) {
		return (
			<p role="alert" className="flex items-center gap-3 text-sm text-red-600 dark:text-red-400">
				{m.RASP_DEFAULTS_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={() => void read()}>
					{m.RASP_QUEUE_RETRY}
				</Button>
			</p>
		);
	}

	const info = load.data;
	const readOnly = !info.canManage || saving;
	const set = (patch: Partial<RaspDefaults>) => {
		setMessage(null);
		setDraft({ ...draft, ...patch });
	};
	const setAttack = (attack: RaspAttackType, value: string) => {
		const attacks = { ...draft.attacks };
		if (value === "default") delete attacks[attack];
		else attacks[attack] = value as RaspMode;
		set({ attacks });
	};
	const save = async () => {
		setSaving(true);
		const result = await call<{ defaults: RaspDefaults }>(API, { method: "PUT", body: JSON.stringify(draft) });
		setSaving(false);
		if (!result.ok) return setMessage({ tone: "error", text: result.err || m.RASP_DEFAULTS_SAVE_FAILED });
		setMessage({ tone: "ok", text: m.RASP_SAVED });
		await read();
		onChanged?.();
	};
	saveRef.current = () => void save();
	const followAll = async () => {
		setSaving(true);
		const result = await call<{ switched: string[] }>(`${API}/follow-all`, { method: "POST" });
		setSaving(false);
		setConfirming(false);
		if (!result.ok) return setMessage({ tone: "error", text: result.err || m.RASP_DEFAULTS_SAVE_FAILED });
		setMessage({ tone: "ok", text: m.RASP_DEFAULTS_FOLLOW_ALL_DONE(result.data?.switched.length ?? 0) });
		await read();
		onChanged?.();
	};

	return (
		<Panel title={m.RASP_DEFAULTS_TITLE}>
			<div className="flex flex-col gap-4">
				<p className="text-sm text-stone-700 dark:text-stone-300">{m.RASP_DEFAULTS_INTRO}</p>
				<p className={HINT}>{info.saved && info.updatedAt ? m.RASP_DEFAULTS_UPDATED(new Date(info.updatedAt).toLocaleString()) : m.RASP_DEFAULTS_BUILT_IN}</p>
				{!info.canManage ? <p className={HINT}>{m.RASP_DEFAULTS_READ_ONLY}</p> : null}

				<div className="grid gap-4 md:grid-cols-2">
					<div>
						<label htmlFor="rasp-defaults-mode" className="text-sm font-medium text-stone-900 dark:text-stone-100">
							{m.RASP_DEFAULT_MODE}
						</label>
						<p className={`mb-1 ${HINT}`}>{m.RASP_DEFAULT_MODE_HINT}</p>
						<select id="rasp-defaults-mode" className={SELECT} value={draft.mode} disabled={readOnly} onChange={(e) => set({ mode: e.target.value as RaspDefaults["mode"] })}>
							<option value="monitor">{m.RASP_MODE_LABELS.monitor}</option>
							<option value="block">{m.RASP_MODE_LABELS.block}</option>
						</select>
					</div>
					<div className="flex items-start justify-between gap-4">
						<div>
							<label htmlFor="rasp-defaults-iast" className="text-sm font-medium text-stone-900 dark:text-stone-100">
								{m.RASP_IAST}
							</label>
							<p className={HINT}>{m.RASP_IAST_HINT}</p>
						</div>
						<Switch id="rasp-defaults-iast" checked={draft.iast} disabled={readOnly} onCheckedChange={(v) => set({ iast: v })} aria-label={m.RASP_IAST} />
					</div>
				</div>

				<div>
					<h3 className="mb-2 text-xs font-medium text-stone-500 dark:text-stone-400">{m.RASP_ATTACK_MODES}</h3>
					<div className="grid gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
						{/* SHIELD: behavior profiles — novel behavior's mode is set on the Behavior tab. */}
						{RASP_MODE_ATTACK_TYPES.map((attack) => (
							<div key={attack} className="flex items-center justify-between gap-2">
								<label htmlFor={`rasp-defaults-attack-${attack}`} className="text-sm text-stone-800 dark:text-stone-200">
									{m.RASP_ATTACK_LABELS[attack]}
								</label>
								<select id={`rasp-defaults-attack-${attack}`} className={SELECT} value={draft.attacks[attack] || "default"} disabled={readOnly} onChange={(e) => setAttack(attack, e.target.value)}>
									<option value="default">{m.RASP_FOLLOW_DEFAULT(m.RASP_MODE_LABELS[draft.mode].toLowerCase())}</option>
									<option value="off">{m.RASP_MODE_LABELS.off}</option>
									<option value="monitor">{m.RASP_MODE_LABELS.monitor}</option>
									{NEVER_BLOCKS.has(attack) ? null : <option value="block">{m.RASP_MODE_LABELS.block}</option>}
								</select>
							</div>
						))}
					</div>
				</div>

				{info.canManage ? (
					<div className="flex items-center gap-3">
						{inBar ? null : (
							<Button size="sm" onClick={() => void save()} disabled={saving}>
								{saving ? m.RASP_SAVING : m.RASP_SAVE}
							</Button>
						)}
						{message ? (
							<span role={message.tone === "error" ? "alert" : "status"} className={`text-sm ${message.tone === "error" ? "text-red-600 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400"}`}>
								{message.text}
							</span>
						) : null}
					</div>
				) : null}

				<div className="space-y-2 border-t border-stone-200 pt-3 dark:border-stone-800">
					{info.own.length ? (
						<div className="space-y-2">
							<p className="text-sm text-amber-800 dark:text-amber-300">{m.RASP_DEFAULTS_OWN(info.own.length, info.own.length > 8 ? `${info.own.slice(0, 8).join(", ")} …` : info.own.join(", "))}</p>
							{info.canManage ? (
								confirming ? (
									<div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-200 bg-amber-50 p-2 dark:border-amber-900 dark:bg-amber-950/40">
										<p className="text-xs text-amber-900 dark:text-amber-200">{m.RASP_DEFAULTS_FOLLOW_ALL_CONFIRM(info.own.length)}</p>
										<Button size="sm" onClick={() => void followAll()} disabled={saving}>
											{m.RASP_DEFAULTS_FOLLOW_ALL_YES}
										</Button>
										<Button size="sm" variant="outline" onClick={() => setConfirming(false)} disabled={saving}>
											{m.RASP_DEFAULTS_CANCEL}
										</Button>
									</div>
								) : (
									<Button size="sm" variant="outline" onClick={() => setConfirming(true)}>
										{m.RASP_DEFAULTS_FOLLOW_ALL}
									</Button>
								)
							) : null}
						</div>
					) : (
						<p className={HINT}>{m.RASP_DEFAULTS_ALL_FOLLOW}</p>
					)}
					{info.overrides.length ? (
						<div>
							<p className={HINT}>{m.RASP_DEFAULTS_OVERRIDES(info.overrides.length)}</p>
							<ul className="mt-1 space-y-0.5 text-xs text-stone-700 dark:text-stone-300">
								{info.overrides.slice(0, 20).map((o) => (
									<li key={o.app}>
										<span className="font-medium">{o.app}</span>: {o.attacks.map((a) => m.RASP_ATTACK_LABELS[a] || a).join(", ")}
									</li>
								))}
							</ul>
						</div>
					) : null}
				</div>
			</div>
		</Panel>
	);
}
