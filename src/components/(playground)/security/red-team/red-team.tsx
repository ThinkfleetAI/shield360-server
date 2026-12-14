"use client";

/**
 * SHIELD: red team — Security → Application security → Red team. The
 * organization's switch and kill switch, the hosts it proved it owns, new
 * runs with their written scope, and each run's verdicts: what to fix first,
 * in plain sentences ranked by severity, one next action each. Presentation
 * only: every route checks permission, ownership and scope again.
 */

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import type { RedTeamCategory, RedTeamLayer, RedTeamSeverity, ScenarioNeed } from "@/lib/red-team/catalog";
import type { RED_TEAM_LIMITS } from "@/lib/red-team/scope";
import type { RunView, SettingsView, TargetView } from "@/lib/red-team/store";
import { sendJson, useJson } from "../automation/api";
import { FIELD, Loading, Note, Panel, Pill, when, type Tone } from "../automation/parts";
import RunForm from "./run-form";
import RunResults from "./run-results";

export type ScenarioMeta = { id: string; category: RedTeamCategory; severity: RedTeamSeverity; mitre: string[]; expected: RedTeamLayer[]; needs: ScenarioNeed; defaultOn: boolean };
export type RedTeamPayload = {
	settings: SettingsView;
	targets: TargetView[];
	runs: RunView[];
	trend: { id: string; at: string; score: number }[];
	scenarios: ScenarioMeta[];
	limits: typeof RED_TEAM_LIMITS;
};

export const RED_TEAM_API = "/api/red-team";

export const STATUS_TONE: Record<RunView["status"], Tone> = { pending: "info", running: "warning", analyzing: "info", completed: "good", stopped: "neutral", expired: "neutral" };

function SettingsBar({ settings, onChange }: { settings: SettingsView; onChange: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const toggle = async (enabled: boolean) => {
		setBusy(true);
		const res = await sendJson("PUT", `${RED_TEAM_API}/settings`, { enabled });
		setBusy(false);
		if (!res.ok) toast.error(res.err);
		onChange();
	};
	const kill = async () => {
		if (!window.confirm(m.RT_KILL_CONFIRM)) return;
		setBusy(true);
		const res = await sendJson("POST", `${RED_TEAM_API}/kill`);
		setBusy(false);
		if (!res.ok) toast.error(res.err);
		onChange();
	};
	const state = settings.platformDisabled ? m.RT_PLATFORM_OFF : settings.killedAt ? m.RT_KILLED(when(settings.killedAt)) : settings.enabled ? m.RT_ENABLE_ON : m.RT_ENABLE_OFF;
	return (
		<Panel
			title={m.RT_ENABLE_TITLE}
			actions={
				<>
					<Button size="sm" color={settings.enabled ? "secondary" : "primary"} isDisabled={busy || settings.platformDisabled} onPress={() => toggle(!settings.enabled)}>
						{settings.enabled ? m.RT_TURN_OFF : m.RT_TURN_ON}
					</Button>
					<Button size="sm" color="primary-destructive" isDisabled={busy} onPress={kill}>
						{m.RT_KILL}
					</Button>
				</>
			}
		>
			<p className="text-sm text-text-secondary">{state}</p>
			<p className="mt-1 text-xs text-tertiary">{m.RT_SAFETY_NOTE}</p>
		</Panel>
	);
}

function Targets({ targets, onChange }: { targets: TargetView[]; onChange: () => void }) {
	const m = getMessage();
	const [host, setHost] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const add = async () => {
		setBusy("add");
		const res = await sendJson("POST", `${RED_TEAM_API}/targets`, { host });
		setBusy(null);
		if (!res.ok) return toast.error(res.err);
		setHost("");
		onChange();
	};
	const verify = async (id: string, method: string) => {
		setBusy(id);
		const res = await sendJson<{ target: TargetView }>("POST", `${RED_TEAM_API}/targets/${id}/verify`, { method });
		setBusy(null);
		if (!res.ok) toast.error(res.err);
		else if (res.body.target.lastCheckResult !== "verified") toast.error(m.RT_VERIFY_FAILED[res.body.target.lastCheckResult ?? ""] ?? m.RT_UNVERIFIED);
		onChange();
	};
	const remove = async (id: string) => {
		setBusy(id);
		const res = await sendJson("DELETE", `${RED_TEAM_API}/targets/${id}`);
		setBusy(null);
		if (!res.ok) toast.error(res.err);
		onChange();
	};
	return (
		<Panel title={m.RT_TARGETS_TITLE}>
			<p className="mb-3 text-xs text-tertiary">{m.RT_TARGETS_HELP}</p>
			<form
				className="mb-3 flex flex-wrap gap-2"
				onSubmit={(e) => {
					e.preventDefault();
					void add();
				}}
			>
				<input className={`${FIELD} max-w-sm`} value={host} placeholder={m.RT_TARGET_PLACEHOLDER} aria-label={m.RT_RUN_TARGET} onChange={(e) => setHost(e.target.value)} />
				<Button size="sm" type="submit" isDisabled={!host.trim() || busy === "add"}>
					{m.RT_TARGET_ADD}
				</Button>
			</form>
			{!targets.length ? <Note>{m.RT_TARGETS_EMPTY}</Note> : null}
			<ul className="flex flex-col divide-y divide-border-secondary">
				{targets.map((t) => (
					<li key={t.id} className="flex flex-col gap-2 py-3">
						<div className="flex flex-wrap items-center gap-2">
							<span className="font-mono text-sm text-text-primary">{t.host}</span>
							{t.verifiedMethod ? <Pill tone="good">{m.RT_VERIFIED(m.RT_VERIFY_METHODS[t.verifiedMethod])}</Pill> : <Pill tone="warning">{m.RT_UNVERIFIED}</Pill>}
							<Button className="ml-auto" size="sm" color="tertiary" isDisabled={busy === t.id} onPress={() => remove(t.id)}>
								{m.RT_TARGET_REMOVE}
							</Button>
						</div>
						{!t.verifiedMethod ? (
							<div className="flex flex-col gap-1 text-xs text-tertiary">
								<code className="break-all">{m.RT_VERIFY_DNS(t.host, t.token)}</code>
								<code className="break-all">{m.RT_VERIFY_FILE(t.host, t.token)}</code>
								<span>{m.RT_VERIFY_ENROLLED}</span>
								{t.lastCheckResult && t.lastCheckResult !== "verified" ? <span className="text-error-primary">{m.RT_VERIFY_FAILED[t.lastCheckResult] ?? t.lastCheckResult}</span> : null}
								<div className="mt-1 flex flex-wrap gap-2">
									{(["dns", "file", "enrolled"] as const).map((method) => (
										<Button key={method} size="sm" color="secondary" isDisabled={busy === t.id} onPress={() => verify(t.id, method)}>
											{m.RT_VERIFY_CHECK(m.RT_VERIFY_METHODS[method])}
										</Button>
									))}
								</div>
							</div>
						) : null}
					</li>
				))}
			</ul>
		</Panel>
	);
}

function Runs({ runs, selected, onSelect, onChange }: { runs: RunView[]; selected: string | null; onSelect: (id: string) => void; onChange: () => void }) {
	const m = getMessage();
	const stop = async (id: string) => {
		const res = await sendJson("POST", `${RED_TEAM_API}/runs/${id}/stop`);
		if (!res.ok) toast.error(res.err);
		onChange();
	};
	return (
		<Panel title={m.RT_RUNS_TITLE}>
			{!runs.length ? <Note>{m.RT_RUNS_EMPTY}</Note> : null}
			<ul className="flex flex-col divide-y divide-border-secondary">
				{runs.map((r) => (
					<li key={r.id} className={`flex flex-wrap items-center gap-2 py-2 ${selected === r.id ? "bg-bg-secondary" : ""}`}>
						<button type="button" className="flex flex-1 flex-wrap items-center gap-2 text-left" onClick={() => onSelect(r.id)} aria-pressed={selected === r.id}>
							<span className="font-mono text-sm text-text-primary">{r.host}</span>
							<Pill tone={STATUS_TONE[r.status]}>{m.RT_STATUSES[r.status]}</Pill>
							{r.score !== null ? <Pill tone={r.score >= 80 ? "good" : r.score >= 50 ? "warning" : "danger"}>{`${m.RT_SCORE}: ${r.score}`}</Pill> : null}
							<span className="text-xs text-tertiary">{when(r.createdAt)}</span>
							<span className="text-xs text-tertiary">{m.RT_STEPS(r.reportedSteps, r.plannedSteps)}</span>
						</button>
						{r.status === "pending" || r.status === "running" ? (
							<Button size="sm" color="secondary-destructive" onPress={() => stop(r.id)}>
								{m.RT_STOP}
							</Button>
						) : null}
					</li>
				))}
			</ul>
		</Panel>
	);
}

export default function RedTeam() {
	const m = getMessage();
	const load = useJson<RedTeamPayload>(RED_TEAM_API);
	const [selected, setSelected] = useState<string | null>(null);
	const runs = load.data?.runs ?? [];
	useEffect(() => {
		if (!selected && runs.length) setSelected(runs[0].id);
		if (selected && runs.length && !runs.some((r) => r.id === selected)) setSelected(runs[0].id);
	}, [runs, selected]);
	if (load.loading && !load.data) return <Loading label={m.RT_LOADING} />;
	if (load.error && !load.data) return <Note tone="error">{load.error || m.RT_LOAD_FAILED}</Note>;
	if (!load.data) return null;
	const { settings, targets, trend, scenarios, limits } = load.data;
	const run = runs.find((r) => r.id === selected) ?? null;
	return (
		<div className="flex flex-col gap-4">
			<SettingsBar settings={settings} onChange={load.reload} />
			<div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
				<Targets targets={targets} onChange={load.reload} />
				<RunForm
					targets={targets.filter((t) => t.verifiedMethod)}
					scenarios={scenarios}
					limits={limits}
					disabled={!settings.enabled || !!settings.killedAt || settings.platformDisabled}
					onCreated={(id) => {
						setSelected(id);
						load.reload();
					}}
				/>
			</div>
			<Runs runs={runs} selected={selected} onSelect={setSelected} onChange={load.reload} />
			{run ? <RunResults run={run} trend={trend} scenarios={scenarios} onChange={load.reload} /> : runs.length ? <Note>{m.RT_SELECT_RUN}</Note> : null}
		</div>
	);
}
