"use client";

// SHIELD: honeypot controls — Security → Rules → Protection settings →
// Honeypots: every honeypot setting in one place, per environment with
// per-route overrides. Placement (robots.txt, HTML comments and hidden
// links, headers, fake config files, fake API docs, the LLM tripwire, decoy
// ports, fake MCP tools), rotation, routes where crumbs are never placed,
// today's decoys with their collisions, decoy words, how long each depth
// blocks (the floor, block everywhere, is fixed), a test run, and the same
// controls for the host agent and Defend. Every save goes through its own
// route, which authorizes (collector.read / collector.manage) and validates;
// this only edits.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import type { HoneypotSettingsTab } from "@/lib/security/rules/settings-tabs";
import { useUnsavedForm } from "./unsaved-changes";
import { HP_PLACEMENTS, HP_PORT_SERVICES, HP_SUGGESTED_EXCLUDES, type HoneypotControls, type HpCollision, type HpPortService } from "@/lib/platform/edge/honeypot-controls";
import { api } from "./rule-text";
import { collisionText, namedIssue } from "./honeypot-text";

type Preview = {
	epoch: number;
	rotatesAt: string;
	crumbPath: string;
	tripwirePath: string;
	credential: string;
	header: string;
	staticDecoys: { path: string; on: boolean }[];
	words: { custom: string[]; learned: string[]; used: string[] };
} | null;
type Loaded = { controls: HoneypotControls; saved: boolean; preview: Preview; collisions: HpCollision[]; realPathsFailed: boolean; instances: { id: string; name: string; v2: boolean; issues: string[] }[] };
type HostView = { honeypots: boolean; decoyPorts: number[]; decoyUploads: boolean };
type DefendView = { settings: { trapTtlMinutes: number } };

const INPUT = "rounded-md border border-primary bg-bg-primary px-2 py-1 text-xs text-text-primary disabled:opacity-60";
const H3 = "text-sm font-medium text-text-primary";
const HINT = "text-xs text-tertiary";
const lines = (s: string) =>
	s
		.split(/\s+/)
		.map((x) => x.trim())
		.filter(Boolean);

/**
 * SHIELD: Protection settings sub-tabs — `tab` shows that tab's parts (Traps:
 * placement, today's decoys, decoy words; Settings: rotation, where crumbs
 * are never placed, block durations, host agent, Defend; Activity: the test
 * run). The other parts stay mounted, hidden, so switching tabs keeps edits.
 */
export default function HoneypotControlsCard({ canEdit, tab }: { canEdit: boolean; tab?: HoneypotSettingsTab }) {
	const m = getMessage();
	const [data, setData] = useState<Loaded | null>(null);
	const [draft, setDraft] = useState<HoneypotControls | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [text, setText] = useState({ exclude: "", words: "" });
	const [route, setRoute] = useState("");
	const [port, setPort] = useState<{ listen: string; service: HpPortService }>({ listen: "", service: "ssh" });
	const [host, setHost] = useState<HostView | null>(null);
	const [defend, setDefend] = useState<number | null>(null);
	const [sim, setSim] = useState<{ level: number; id: string | null; err: string | null }>({ level: 4, id: null, err: null });

	const load = useCallback(async () => {
		setError(null);
		const r = await api<Loaded>("GET", "/api/edge/honeypots/controls");
		if (!r.ok) {
			setError(r.err);
			return;
		}
		setData(r.data);
		setDraft(r.data.controls);
		setText({ exclude: r.data.controls.excludePaths.join("\n"), words: r.data.controls.words.join(" ") });
		const [h, d] = await Promise.all([api<HostView>("GET", "/api/host-agent/settings"), api<DefendView>("GET", "/api/defend/settings")]);
		if (h.ok) setHost({ honeypots: h.data.honeypots, decoyPorts: h.data.decoyPorts, decoyUploads: h.data.decoyUploads });
		if (d.ok) setDefend(d.data.settings.trapTtlMinutes);
	}, []);
	useEffect(() => {
		void load();
	}, [load]);

	// SHIELD: Protection settings sub-tabs — the honeypot form (Traps and Settings tabs) with the section's save bar: the
	// same PUT as its Save button. A change is what would be saved. The host agent and Defend fields still save as before.
	const bodyOf = (d: HoneypotControls): HoneypotControls => ({ ...d, excludePaths: lines(text.exclude), words: lines(text.words) });
	const saveRef = useRef<() => void>(() => undefined);
	const inBar = useUnsavedForm("honeypots", {
		label: m.SR_UNSAVED_FORM_LABELS.honeypots,
		dirty: canEdit && !!data && !!draft && JSON.stringify(bodyOf(draft)) !== JSON.stringify(data.controls),
		saving,
		save: () => saveRef.current(),
		discard: () => {
			if (!data) return;
			setDraft(data.controls);
			setText({ exclude: data.controls.excludePaths.join("\n"), words: data.controls.words.join(" ") });
			setRoute("");
			setPort({ listen: "", service: "ssh" });
			setStatus(null);
		},
	});
	/** Which tab a part is on; with no tab (outside Protection settings) every part shows, as before. */
	const on = (t: HoneypotSettingsTab) => !tab || tab === t;

	if (error) {
		return (
			<div role="alert" className="flex flex-col items-start gap-2 rounded-xl p-4 ring-1 ring-border-secondary">
				<p className="text-sm text-error-primary">{error}</p>
				<Button size="sm" color="secondary" onPress={() => void load()}>
					{m.HPC_RETRY}
				</Button>
			</div>
		);
	}
	if (!data || !draft) return <p className="text-sm text-tertiary">{m.HPC_LOADING}</p>;

	const disabled = !canEdit || saving;
	const save = async () => {
		setSaving(true);
		setStatus(null);
		const body: HoneypotControls = { ...draft, excludePaths: lines(text.exclude), words: lines(text.words) };
		const r = await api<{ controls: HoneypotControls }>("PUT", "/api/edge/honeypots/controls", body);
		setSaving(false);
		if (!r.ok) {
			setStatus(r.err);
			return;
		}
		setStatus(m.HPC_SAVED);
		void load();
	};
	saveRef.current = () => void save();
	const saveHost = async (change: Partial<HostView>) => {
		const r = await api<HostView>("PUT", "/api/host-agent/settings", change);
		if (r.ok) setHost({ honeypots: r.data.honeypots, decoyPorts: r.data.decoyPorts, decoyUploads: r.data.decoyUploads });
		setStatus(r.ok ? m.HPC_SAVED : r.err);
	};
	const saveDefend = async (ttl: number) => {
		const r = await api<DefendView>("PUT", "/api/defend/settings", { trapTtlMinutes: ttl });
		if (r.ok) setDefend(r.data.settings.trapTtlMinutes);
		setStatus(r.ok ? m.HPC_SAVED : r.err);
	};
	const simulate = async () => {
		setSim((s) => ({ ...s, id: null, err: null }));
		const r = await api<{ id: string }>("POST", "/api/edge/honeypots/simulate", { maxLevel: sim.level });
		setSim((s) => ({ ...s, id: r.ok ? r.data.id : null, err: r.ok ? null : r.err }));
	};
	const v2Missing = data.instances.filter((i) => !i.v2).map((i) => i.name);

	return (
		<div className="flex flex-col gap-5">
			{!canEdit ? <p className={HINT}>{m.HPC_READ_ONLY}</p> : null}
			<p hidden={tab === "activity"} className="rounded-lg bg-bg-secondary px-3 py-2 text-xs text-secondary ring-1 ring-border-secondary">{m.HPC_FLOOR_NOTE}</p>
			{v2Missing.length ? <p className="text-xs text-warning-primary">{m.HPC_V2_MISSING(v2Missing.join(", "))}</p> : null}

			<section className="flex flex-col gap-2" aria-label={m.HPC_PLACEMENT_TITLE} hidden={!on("traps")}>
				<h3 className={H3}>{m.HPC_PLACEMENT_TITLE}</h3>
				<div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
					{HP_PLACEMENTS.map((p) => (
						<label key={p} className="flex items-start gap-2 text-sm">
							<input type="checkbox" checked={draft.placements[p]} disabled={disabled} onChange={(e) => setDraft({ ...draft, placements: { ...draft.placements, [p]: e.target.checked } })} />
							<span>
								{m.HPC_PLACEMENTS[p]}
								<span className="block text-[11px] text-tertiary">{m.HPC_PLACEMENT_HINTS[p]}</span>
							</span>
						</label>
					))}
				</div>
				{draft.placements.ports ? (
					<div className="flex flex-col gap-1 pl-6">
						<ul className="flex flex-col gap-1">
							{draft.ports.map((p, i) => (
								<li key={`${p.listen}-${i}`} className="flex items-center gap-2 text-xs">
									<span className="font-mono">{p.listen}</span> <span>{m.HPC_SERVICES[p.service]}</span>
									<Button size="xs" color="secondary" isDisabled={disabled} onPress={() => setDraft({ ...draft, ports: draft.ports.filter((_, j) => j !== i) })}>
										{m.HPC_REMOVE}
									</Button>
								</li>
							))}
						</ul>
						<div className="flex flex-wrap items-center gap-2">
							<input className={`${INPUT} w-36 font-mono`} placeholder=":2222" value={port.listen} disabled={disabled} aria-label={m.HPC_PORT_LISTEN} onChange={(e) => setPort({ ...port, listen: e.target.value.trim() })} />
							<select className={INPUT} value={port.service} disabled={disabled} aria-label={m.HPC_PORT_SERVICE} onChange={(e) => setPort({ ...port, service: e.target.value as HpPortService })}>
								{HP_PORT_SERVICES.map((s) => (
									<option key={s} value={s}>
										{m.HPC_SERVICES[s]}
									</option>
								))}
							</select>
							<Button size="xs" color="secondary" isDisabled={disabled || !/^(\[[0-9a-fA-F:.]+\]|[0-9.]*):\d{1,5}$/.test(port.listen)} onPress={() => {
								setDraft({ ...draft, ports: [...draft.ports, port] });
								setPort({ listen: "", service: "ssh" });
							}}>
								{m.HPC_PORT_ADD}
							</Button>
						</div>
					</div>
				) : null}
			</section>

			<section className="flex flex-col gap-2" aria-label={m.HPC_ROTATION_TITLE} hidden={!on("settings")}>
				<h3 className={H3}>{m.HPC_ROTATION_TITLE}</h3>
				<div className="flex flex-wrap items-center gap-3 text-xs">
					<label className="flex items-center gap-1">
						{m.HPC_EPOCH}
						<input type="number" min={1} max={168} className={`${INPUT} w-20`} value={draft.epochHours} disabled={disabled} onChange={(e) => setDraft({ ...draft, epochHours: Math.max(1, Math.min(168, Math.floor(Number(e.target.value) || 24))) })} />
					</label>
					<label className="flex items-center gap-1">
						{m.HPC_GRACE}
						<input type="number" min={0} max={3} className={`${INPUT} w-16`} value={draft.grace} disabled={disabled} onChange={(e) => setDraft({ ...draft, grace: Math.max(0, Math.min(3, Math.floor(Number(e.target.value) || 0))) })} />
					</label>
				</div>
				<p className={HINT}>{m.HPC_ROTATION_HINT}</p>
			</section>

			<section className="flex flex-col gap-2" aria-label={m.HPC_EXCLUDE_TITLE} hidden={!on("settings")}>
				<h3 className={H3}>{m.HPC_EXCLUDE_TITLE}</h3>
				<p className={HINT}>{m.HPC_EXCLUDE_HINT}</p>
				<textarea className={`${INPUT} h-20 font-mono`} value={text.exclude} disabled={disabled} aria-label={m.HPC_EXCLUDE_TITLE} onChange={(e) => setText({ ...text, exclude: e.target.value })} />
				<div className="flex flex-wrap gap-1">
					{HP_SUGGESTED_EXCLUDES.filter((p) => !lines(text.exclude).includes(p)).map((p) => (
						<Button key={p} size="xs" color="secondary" isDisabled={disabled} onPress={() => setText({ ...text, exclude: [...lines(text.exclude), p].join("\n") })}>
							{m.HPC_ADD_PATH(p)}
						</Button>
					))}
				</div>
				<h4 className="text-xs font-medium text-secondary">{m.HPC_ROUTES_TITLE}</h4>
				<p className={HINT}>{m.HPC_ROUTES_HINT}</p>
				<ul className="flex flex-col gap-1">
					{Object.entries(draft.routes).map(([name, r]) => (
						<li key={name} className="flex flex-wrap items-center gap-2 text-xs">
							<span className="font-mono">{name}</span>
							<label className="flex items-center gap-1">
								<input type="checkbox" checked={r.off} disabled={disabled} onChange={(e) => setDraft({ ...draft, routes: { ...draft.routes, [name]: { ...r, off: e.target.checked } } })} />
								{m.HPC_ROUTE_OFF}
							</label>
							<input className={`${INPUT} w-56 font-mono`} value={r.excludePaths.join(" ")} disabled={disabled} aria-label={m.HPC_ROUTE_EXCLUDES(name)} placeholder={m.HPC_ROUTE_EXCLUDES(name)} onChange={(e) => setDraft({ ...draft, routes: { ...draft.routes, [name]: { ...r, excludePaths: lines(e.target.value) } } })} />
							<Button size="xs" color="secondary" isDisabled={disabled} onPress={() => {
								const next = { ...draft.routes };
								delete next[name];
								setDraft({ ...draft, routes: next });
							}}>
								{m.HPC_REMOVE}
							</Button>
						</li>
					))}
				</ul>
				<div className="flex items-center gap-2">
					<input className={`${INPUT} w-40 font-mono`} value={route} placeholder={m.HPC_ROUTE_PLACEHOLDER} aria-label={m.HPC_ROUTE_PLACEHOLDER} disabled={disabled} onChange={(e) => setRoute(e.target.value.trim())} />
					<Button size="xs" color="secondary" isDisabled={disabled || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(route) || route in draft.routes} onPress={() => {
						setDraft({ ...draft, routes: { ...draft.routes, [route]: { off: false, excludePaths: [] } } });
						setRoute("");
					}}>
						{m.HPC_ROUTE_ADD}
					</Button>
				</div>
			</section>

			<section className="flex flex-col gap-2" aria-label={m.HPC_PREVIEW_TITLE} hidden={!on("traps")}>
				<h3 className={H3}>{m.HPC_PREVIEW_TITLE}</h3>
				{data.preview ? (
					<>
						<p className={HINT}>{m.HPC_PREVIEW_HINT(data.preview.rotatesAt.slice(0, 16).replace("T", " "))}</p>
						<dl className="grid grid-cols-1 gap-x-4 gap-y-0.5 text-xs sm:grid-cols-[auto_1fr]">
							<dt className="text-tertiary">{m.HPC_PREVIEW_PATH}</dt>
							<dd className="font-mono">{data.preview.crumbPath}</dd>
							<dt className="text-tertiary">{m.HPC_PREVIEW_TRIPWIRE}</dt>
							<dd className="font-mono">{data.preview.tripwirePath}</dd>
							<dt className="text-tertiary">{m.HPC_PREVIEW_CREDENTIAL}</dt>
							<dd className="font-mono">{data.preview.credential}</dd>
							<dt className="text-tertiary">{m.HPC_PREVIEW_HEADER}</dt>
							<dd className="font-mono">{data.preview.header}</dd>
						</dl>
						<ul className="flex flex-wrap gap-2 text-xs">
							{data.preview.staticDecoys.map((d) => (
								<li key={d.path}>
									<label className="flex items-center gap-1 font-mono">
										<input type="checkbox" checked={!draft.disabledDecoys.includes(d.path)} disabled={disabled} onChange={(e) => setDraft({ ...draft, disabledDecoys: e.target.checked ? draft.disabledDecoys.filter((x) => x !== d.path) : [...draft.disabledDecoys, d.path] })} />
										{d.path}
									</label>
								</li>
							))}
						</ul>
					</>
				) : (
					<p className={HINT}>{m.HPC_PREVIEW_NONE}</p>
				)}
				{data.realPathsFailed ? <p className="text-xs text-warning-primary">{m.HPC_REAL_PATHS_FAILED}</p> : null}
				{data.collisions.length ? (
					<ul className="flex flex-col gap-0.5" aria-label={m.HPC_COLLISIONS}>
						{data.collisions.map((c, i) => (
							<li key={`${c.kind}-${c.subject}-${i}`} role="alert" className="text-xs text-warning-primary">
								{collisionText(c)}
							</li>
						))}
					</ul>
				) : (
					<p className="text-xs text-success-primary">{m.HPC_NO_COLLISIONS}</p>
				)}
				{data.instances.flatMap((i) => i.issues.map((x) => ({ key: `${i.id}-${x}`, text: namedIssue(i.name, x) }))).map((x) => (
					<p key={x.key} role="alert" className="text-xs text-warning-primary">
						{x.text}
					</p>
				))}
			</section>

			<section className="flex flex-col gap-2" aria-label={m.HPC_WORDS_TITLE} hidden={!on("traps")}>
				<h3 className={H3}>{m.HPC_WORDS_TITLE}</h3>
				<p className={HINT}>{m.HPC_WORDS_HINT}</p>
				<input className={`${INPUT} font-mono`} value={text.words} disabled={disabled} aria-label={m.HPC_WORDS_TITLE} placeholder={m.HPC_WORDS_PLACEHOLDER} onChange={(e) => setText({ ...text, words: e.target.value })} />
				<label className="flex items-center gap-2 text-sm">
					<input type="checkbox" checked={draft.learnWords} disabled={disabled} onChange={(e) => setDraft({ ...draft, learnWords: e.target.checked })} />
					{m.HPC_LEARN_WORDS}
				</label>
				{data.preview ? <p className={HINT}>{m.HPC_WORDS_USED(data.preview.words.used.join(", "))}</p> : null}
			</section>

			<section className="flex flex-col gap-2" aria-label={m.HPC_ESCALATION_TITLE} hidden={!on("settings")}>
				<h3 className={H3}>{m.HPC_ESCALATION_TITLE}</h3>
				<p className={HINT}>{m.HPC_ESCALATION_HINT}</p>
				<label className="flex items-center gap-2 text-xs">
					{m.HPC_BASE_TTL}
					<input type="number" min={1} max={1440} className={`${INPUT} w-24`} value={draft.blockTtlMinutes} disabled={disabled} onChange={(e) => setDraft({ ...draft, blockTtlMinutes: Math.max(1, Math.min(1440, Math.floor(Number(e.target.value) || 60))) })} />
				</label>
				<table className="w-full text-xs" aria-label={m.HPC_ESCALATION_TITLE}>
					<thead>
						<tr className="text-left text-tertiary">
							<th className="py-1 font-medium">{m.HPC_COL_DEPTH}</th>
							<th className="py-1 font-medium">{m.HPC_COL_ACTION}</th>
							<th className="py-1 font-medium">{m.HPC_COL_DURATION}</th>
						</tr>
					</thead>
					<tbody>
						{(["1", "2", "3", "4"] as const).map((l) => (
							<tr key={l} className="border-t border-secondary">
								<td className="py-1">{m.HPC_LEVELS[l]}</td>
								<td className="py-1 text-secondary">{m.HPC_ACTION_FIXED}</td>
								<td className="py-1">
									<input
										type="number"
										min={1}
										max={1440}
										className={`${INPUT} w-24`}
										value={draft.levelTtlMinutes[l] ?? ""}
										placeholder={String(draft.blockTtlMinutes)}
										disabled={disabled}
										aria-label={m.HPC_LEVEL_TTL(m.HPC_LEVELS[l])}
										onChange={(e) => setDraft({ ...draft, levelTtlMinutes: { ...draft.levelTtlMinutes, [l]: e.target.value === "" ? null : Math.max(1, Math.min(1440, Math.floor(Number(e.target.value) || 1))) } })}
									/>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</section>

			<div className="flex items-center gap-2">
				{inBar ? null : (
					<Button size="sm" isDisabled={disabled} isLoading={saving} onPress={() => void save()}>
						{m.HPC_SAVE}
					</Button>
				)}
				{status ? (
					<span role="status" className="text-xs text-secondary">
						{status}
					</span>
				) : null}
			</div>

			<section className="flex flex-col gap-2 rounded-lg p-3 ring-1 ring-border-secondary" aria-label={m.HPC_SIMULATE_TITLE} hidden={!on("activity")}>
				<h3 className={H3}>
					{m.HPC_SIMULATE_TITLE} <span className="ml-1 rounded bg-bg-tertiary px-1.5 py-0.5 text-[10px] font-semibold uppercase text-secondary">{m.HPC_TEST_BADGE}</span>
				</h3>
				<p className={HINT}>{m.HPC_SIMULATE_HINT}</p>
				<div className="flex flex-wrap items-center gap-2 text-xs">
					<label className="flex items-center gap-1">
						{m.HPC_SIMULATE_DEPTH}
						<select className={INPUT} value={sim.level} disabled={disabled} onChange={(e) => setSim({ ...sim, level: Number(e.target.value) })}>
							{(["1", "2", "3", "4"] as const).map((l) => (
								<option key={l} value={Number(l)}>
									{m.HPC_LEVELS[l]}
								</option>
							))}
						</select>
					</label>
					<Button size="xs" color="secondary" isDisabled={disabled} onPress={() => void simulate()}>
						{m.HPC_SIMULATE_RUN}
					</Button>
				</div>
				{sim.id ? (
					<p role="status" className="text-xs text-secondary">
						{m.HPC_SIMULATE_STARTED}{" "}
						<Link href="/security/ai-defense" className="text-brand-secondary hover:underline">
							{m.HPC_SIMULATE_OPEN}
						</Link>
					</p>
				) : null}
				{sim.err ? <p className="text-xs text-error-primary">{sim.err}</p> : null}
			</section>

			<section className="flex flex-col gap-2" aria-label={m.HPC_HOST_TITLE} hidden={!on("settings")}>
				<h3 className={H3}>{m.HPC_HOST_TITLE}</h3>
				<p className={HINT}>{m.HPC_HOST_HINT}</p>
				{host ? (
					<div className="flex flex-col gap-1 text-sm">
						<label className="flex items-center gap-2">
							<input type="checkbox" checked={host.honeypots} disabled={!canEdit} onChange={(e) => void saveHost({ honeypots: e.target.checked })} />
							{m.HPC_HOST_DECOYS}
						</label>
						<label className="flex items-center gap-2">
							<input type="checkbox" checked={host.decoyUploads} disabled={!canEdit || !host.honeypots} onChange={(e) => void saveHost({ decoyUploads: e.target.checked })} />
							{m.HPC_HOST_UPLOADS}
						</label>
						<label className="flex items-center gap-2 text-xs">
							{m.HPC_HOST_PORTS}
							<input
								className={`${INPUT} w-48 font-mono`}
								defaultValue={host.decoyPorts.join(" ")}
								disabled={!canEdit || !host.honeypots}
								onBlur={(e) => void saveHost({ decoyPorts: lines(e.target.value).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 65536) })}
							/>
						</label>
					</div>
				) : (
					<p className={HINT}>{m.HPC_HOST_UNREAD}</p>
				)}
			</section>

			<section className="flex flex-col gap-2" aria-label={m.HPC_DEFEND_TITLE} hidden={!on("settings")}>
				<h3 className={H3}>{m.HPC_DEFEND_TITLE}</h3>
				<p className={HINT}>{m.HPC_DEFEND_HINT}</p>
				{defend !== null ? (
					<label className="flex items-center gap-2 text-xs">
						{m.HPC_DEFEND_TTL}
						<input type="number" min={1} max={1440} className={`${INPUT} w-24`} defaultValue={defend} disabled={!canEdit} onBlur={(e) => void saveDefend(Math.max(1, Math.min(1440, Math.floor(Number(e.target.value) || 60))))} />
					</label>
				) : (
					<p className={HINT}>{m.HPC_DEFEND_UNREAD}</p>
				)}
			</section>
		</div>
	);
}
