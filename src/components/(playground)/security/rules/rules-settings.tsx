"use client";

// SHIELD: security rules engine — the layers' own settings, the defaults the
// rules override: Edge WAF mode, paranoia level and anomaly threshold for
// every route (saved through /api/edge/settings, as WAF → Rules & setup does)
// and RASP's mode per check (/api/app-security/rasp/defaults). Where an Edge
// route runs on its own edge.yaml, this says so and how to manage it here.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import type { EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import { EDGE_INSTANCES_PATH } from "@/lib/security/waf-rasp-links";
import type { RaspDefaults } from "@/lib/security/rasp/defaults-shared";
import { NEVER_BLOCKS, type RaspAttackType, type RaspMode } from "@/lib/security/rasp/types";
import { RULE_RASP_TYPES } from "@/lib/security/rules/compile";
import type { RulesView } from "@/lib/security/rules/view";
import NetworkPanel from "./network-panel";
import { api } from "./rule-text";
import { useUnsavedForm } from "./unsaved-changes";

const SELECT = "h-9 rounded-lg bg-bg-primary px-3 text-sm text-text-primary ring-1 ring-border-primary outline-hidden focus:ring-2 focus:ring-brand disabled:opacity-60";
const TH = "px-3 py-2 text-left text-xs font-medium text-tertiary";
const TD = "px-3 py-2 align-top text-sm text-text-secondary";
const CARD = "flex flex-col gap-4 rounded-xl p-4 ring-1 ring-border-secondary";

type Defaults = EdgeWafSettings["defaults"];

/** SHIELD: Protection settings sub-tabs — the part a "Defend, defaults and network" tab shows; absent: every part. */
export type RulesSettingsPart = "waf" | "rasp" | "network";

export default function RulesSettings({ view, app, canEdit, onSaved, part }: { view: RulesView; app: string | null; canEdit: boolean; onSaved: () => void; part?: RulesSettingsPart }) {
	const m = getMessage();
	const [waf, setWaf] = useState<EdgeWafSettings | null>(null);
	const [defaults, setDefaults] = useState<Defaults | null>(null);
	const [rasp, setRasp] = useState<RaspDefaults | null>(null);
	// SHIELD: Protection settings sub-tabs — the RASP defaults as loaded or last saved ("unsaved changes" compares with them).
	const [raspBase, setRaspBase] = useState<RaspDefaults | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [raspError, setRaspError] = useState<string | null>(null);
	const [busy, setBusy] = useState<"waf" | "rasp" | null>(null);

	const load = useCallback(async () => {
		setError(null);
		setRaspError(null);
		const [w, r] = await Promise.all([
			api<{ waf: EdgeWafSettings }>("GET", "/api/edge/settings"),
			view.canReadRasp ? api<{ data: { defaults: RaspDefaults } }>("GET", "/api/app-security/rasp/defaults") : Promise.resolve(null),
		]);
		if (w.ok) {
			setWaf(w.data.waf);
			setDefaults(w.data.waf.defaults);
		} else setError(w.err);
		if (r && r.ok) {
			setRasp(r.data.data.defaults);
			setRaspBase(r.data.data.defaults);
		} else if (r) setRaspError(r.err);
	}, [view.canReadRasp]);
	useEffect(() => {
		void load();
	}, [load]);

	const saveWaf = async () => {
		if (!waf || !defaults) return;
		setBusy("waf");
		const res = await api("PUT", "/api/edge/settings", { waf: { ...waf, defaults } });
		setBusy(null);
		if (!res.ok) return toast.error(res.err);
		// SHIELD: Protection settings sub-tabs — what was saved is the new "no unsaved changes" (the next PUT body is the same: defaults replaces waf's).
		setWaf({ ...waf, defaults });
		toast.success(m.SR_SETTINGS_SAVED);
		onSaved();
	};
	const saveRasp = async () => {
		if (!rasp) return;
		setBusy("rasp");
		const res = await api("PUT", "/api/app-security/rasp/defaults", rasp);
		setBusy(null);
		if (!res.ok) return toast.error(res.err);
		setRaspBase(rasp);
		toast.success(m.SR_SETTINGS_SAVED);
		onSaved();
	};
	// SHIELD: Protection settings sub-tabs — each form with the section's save bar (its own PUT, as its Save button).
	const wafInBar = useUnsavedForm("layers-waf", {
		label: m.SR_UNSAVED_FORM_LABELS.layersWaf,
		dirty: canEdit && !!waf && !!defaults && JSON.stringify(defaults) !== JSON.stringify(waf.defaults),
		saving: busy === "waf",
		save: saveWaf,
		discard: () => waf && setDefaults(waf.defaults),
	});
	const raspInBar = useUnsavedForm("layers-rasp", {
		label: m.SR_UNSAVED_FORM_LABELS.layersRasp,
		dirty: canEdit && !!rasp && !!raspBase && JSON.stringify(rasp) !== JSON.stringify(raspBase),
		saving: busy === "rasp",
		save: saveRasp,
		discard: () => raspBase && setRasp(raspBase),
	});
	const shows = (p: RulesSettingsPart) => !part || part === p;
	const retry = (
		<Button size="sm" color="secondary" onPress={() => void load()}>
			{m.SR_RETRY}
		</Button>
	);
	const apps = app ? view.apps.filter((a) => a.name === app) : view.apps;
	const local = apps.some((a) => Object.values(a.edgeModes).some((mode) => mode === null));

	return (
		<div className="flex flex-col gap-4">
			{part !== "network" ? <p className="text-sm text-tertiary">{m.SR_SETTINGS_HINT}</p> : null}
			{error && shows("waf") ? (
				<div role="alert" className="flex flex-wrap items-center gap-3">
					<p className="text-sm text-error-primary">{error}</p>
					{retry}
				</div>
			) : null}

			<section className={CARD} aria-label={m.SR_SETTINGS_WAF} hidden={!shows("waf")}>
				<h3 className="text-sm font-semibold text-text-primary">{m.SR_SETTINGS_WAF}</h3>
				{!defaults ? (
					<p className="text-sm text-tertiary">{error ? m.SR_SETTINGS_UNAVAILABLE : m.SR_LOADING}</p>
				) : (
					<div className="flex flex-wrap items-end gap-3">
						<label className="flex flex-col gap-1 text-sm text-text-secondary">
							{m.SR_SETTINGS_WAF_ENABLED}
							<select className={SELECT} disabled={!canEdit} value={defaults.enabled === null ? "" : String(defaults.enabled)} onChange={(e) => setDefaults({ ...defaults, enabled: e.target.value === "" ? null : e.target.value === "true" })}>
								<option value="">{m.SR_EDGE_LOCAL}</option>
								<option value="true">{m.SR_FILTER_ON}</option>
								<option value="false">{m.SR_FILTER_OFF}</option>
							</select>
						</label>
						<label className="flex flex-col gap-1 text-sm text-text-secondary">
							{m.SR_SETTINGS_WAF_MODE}
							<select className={SELECT} disabled={!canEdit} value={defaults.mode ?? ""} onChange={(e) => setDefaults({ ...defaults, mode: (e.target.value || null) as Defaults["mode"] })}>
								<option value="">{m.SR_EDGE_LOCAL}</option>
								<option value="monitor">{m.SR_WAF_MODE_LABELS.monitor}</option>
								<option value="block">{m.SR_WAF_MODE_LABELS.block}</option>
							</select>
						</label>
						<label className="flex flex-col gap-1 text-sm text-text-secondary">
							{m.SR_SETTINGS_PARANOIA}
							<select className={SELECT} disabled={!canEdit} value={defaults.paranoiaLevel ?? ""} onChange={(e) => setDefaults({ ...defaults, paranoiaLevel: e.target.value ? Number(e.target.value) : null })}>
								<option value="">{m.SR_EDGE_LOCAL}</option>
								{[1, 2, 3, 4].map((n) => (
									<option key={n} value={n}>
										{m.SR_PARANOIA_LABEL(n)}
									</option>
								))}
							</select>
						</label>
						<label className="flex flex-col gap-1 text-sm text-text-secondary">
							{m.SR_SETTINGS_THRESHOLD}
							<input
								type="number"
								min={1}
								max={1000}
								className={`${SELECT} w-28`}
								disabled={!canEdit}
								value={defaults.inboundThreshold ?? ""}
								placeholder={m.SR_EDGE_LOCAL}
								onChange={(e) => setDefaults({ ...defaults, inboundThreshold: e.target.value ? Math.max(1, Math.min(1000, Math.round(Number(e.target.value)))) : null })}
							/>
						</label>
						{wafInBar ? null : (
							<Button size="sm" color="primary" isDisabled={!canEdit} isLoading={busy === "waf"} onPress={saveWaf}>
								{m.SR_SETTINGS_SAVE}
							</Button>
						)}
					</div>
				)}
				<p className="text-xs text-tertiary">{m.SR_SETTINGS_BODY_LIMIT}</p>
				<div className="overflow-x-auto rounded-lg ring-1 ring-border-secondary">
					<table className="w-full">
						<thead className="bg-bg-secondary">
							<tr>
								<th className={TH}>{m.SR_COL_APP}</th>
								<th className={TH}>{m.SR_COL_ROUTE}</th>
								<th className={TH}>{m.SR_SETTINGS_WAF_MODE}</th>
							</tr>
						</thead>
						<tbody>
							{apps.flatMap((a) =>
								a.routes.length
									? a.routes.map((r) => (
											<tr key={`${a.name}-${r}`} className="border-t border-border-secondary">
												<td className={TD}>{a.name}</td>
												<td className={`${TD} font-mono`}>{r}</td>
												<td className={TD}>{a.edgeModes[r] ? m.SR_WAF_MODE_LABELS[a.edgeModes[r] as "monitor" | "block" | "off"] : m.SR_NOT_MANAGED_HERE}</td>
											</tr>
										))
									: [
											<tr key={a.name} className="border-t border-border-secondary">
												<td className={TD}>{a.name}</td>
												<td className={TD} colSpan={2}>
													{m.SR_NO_EDGE_ROUTE}
												</td>
											</tr>,
										]
							)}
							{!apps.length ? (
								<tr>
									<td className={TD} colSpan={3}>
										{m.SR_NO_APPS}
									</td>
								</tr>
							) : null}
						</tbody>
					</table>
				</div>
				{local || !view.edge.instances.active ? (
					<div className="rounded-lg bg-bg-secondary p-3 text-sm text-text-secondary">
						<p className="font-medium text-text-primary">{m.SR_MANAGE_FROM_CONSOLE}</p>
						<p>{view.edge.instances.active ? m.SR_MANAGE_FROM_CONSOLE_ENROLLED : m.SR_MANAGE_FROM_CONSOLE_ENROLL}</p>
						<Link href={EDGE_INSTANCES_PATH} className="text-brand-secondary underline-offset-2 hover:underline">
							{m.SR_EDGE_INSTANCES_LINK(view.edge.instances.active, view.edge.instances.total)}
						</Link>
					</div>
				) : null}
			</section>

			<section className={CARD} aria-label={m.SR_SETTINGS_RASP} hidden={!shows("rasp")}>
				<h3 className="text-sm font-semibold text-text-primary">{m.SR_SETTINGS_RASP}</h3>
				{!view.canReadRasp ? (
					<p className="text-sm text-tertiary">{m.SR_RASP_NO_ACCESS}</p>
				) : raspError && !rasp ? (
					<div role="alert" className="flex flex-wrap items-center gap-3">
						<p className="text-sm text-error-primary">{raspError}</p>
						{retry}
					</div>
				) : !rasp ? (
					<p className="text-sm text-tertiary">{m.SR_LOADING}</p>
				) : (
					<>
						<label className="flex items-center gap-2 text-sm text-text-secondary">
							{m.SR_SETTINGS_RASP_MODE}
							<select className={SELECT} disabled={!canEdit} value={rasp.mode} onChange={(e) => setRasp({ ...rasp, mode: e.target.value as RaspDefaults["mode"] })}>
								<option value="monitor">{m.SR_WAF_MODE_LABELS.monitor}</option>
								<option value="block">{m.SR_WAF_MODE_LABELS.block}</option>
							</select>
						</label>
						<div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
							{[...RULE_RASP_TYPES, "custom_rule" as RaspAttackType].map((t) => (
								<label key={t} className="flex items-center justify-between gap-2 rounded-lg bg-bg-secondary px-3 py-2 text-sm text-text-secondary">
									<span>{m.SR_RASP_CHECK_LABELS[t] ?? t}</span>
									<select
										className={SELECT}
										disabled={!canEdit}
										value={rasp.attacks[t] ?? ""}
										onChange={(e) => {
											const attacks = { ...rasp.attacks };
											if (e.target.value) attacks[t] = e.target.value as RaspMode;
											else delete attacks[t];
											setRasp({ ...rasp, attacks });
										}}
									>
										<option value="">{m.SR_RASP_FOLLOWS(rasp.mode)}</option>
										<option value="off">{m.SR_FILTER_OFF}</option>
										<option value="monitor">{m.SR_WAF_MODE_LABELS.monitor}</option>
										{NEVER_BLOCKS.has(t) ? null : <option value="block">{m.SR_WAF_MODE_LABELS.block}</option>}
									</select>
								</label>
							))}
						</div>
						<div className="flex flex-wrap items-center gap-3">
							{raspInBar ? null : (
								<Button size="sm" color="primary" isDisabled={!canEdit} isLoading={busy === "rasp"} onPress={saveRasp}>
									{m.SR_SETTINGS_SAVE}
								</Button>
							)}
							<p className="text-xs text-tertiary">{m.SR_RASP_DEFAULTS_HINT}</p>
						</div>
						<div className="flex flex-wrap gap-2">
							{apps.map((a) =>
								a.rasp ? (
									<Badge key={a.name} size="sm" color={!a.rasp.enabled ? "error" : !a.rasp.active ? "gray" : a.rasp.mode === "block" ? "success" : "warning"}>
										{a.name}: {!a.rasp.enabled ? m.SR_RASP_OFF : !a.rasp.active ? m.SR_RASP_NOT_REPORTING : m.SR_WAF_MODE_LABELS[a.rasp.mode]}
									</Badge>
								) : null
							)}
						</div>
					</>
				)}
			</section>

			{/* SHIELD: network layer — what port rules would write to the cloud firewall. */}
			<div hidden={!shows("network")} className="flex flex-col gap-4">
				<NetworkPanel view={view} className={CARD} />

				<section className={CARD} aria-label={m.SR_SETTINGS_SDK}>
					<h3 className="text-sm font-semibold text-text-primary">{m.SR_SETTINGS_SDK}</h3>
					<p className="text-sm text-tertiary">{m.SR_SETTINGS_SDK_HINT}</p>
				</section>
			</div>
		</div>
	);
}
