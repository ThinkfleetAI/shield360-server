"use client";

/**
 * SHIELD: red team — one run's verdicts. First what to fix, worst first, as
 * one sentence and one next action each (a draft rule, a mode change, or the
 * layer to install); then the score, its trend and every attack with the
 * layer that caught it and how fast.
 */

import Link from "next/link";
import { Fragment, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import type { ScenarioResult, StepEvidence, StepOutcome } from "@/lib/red-team/results";
import { traceLogsHref } from "@/lib/platform/logs/links";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import type { RunView } from "@/lib/red-team/store";
import { sendJson } from "../automation/api";
import { Note, Panel, Pill, Stat, TD, TH, type Tone } from "../automation/parts";
import { RED_TEAM_API, STATUS_TONE, type ScenarioMeta } from "./red-team";
import AttackGraph from "./attack-graph";

const OUTCOME_TONE: Record<ScenarioResult["outcome"], Tone> = { caught: "good", reported: "warning", missed: "danger", unknown: "neutral" };
const SEVERITY_TONE: Record<ScenarioResult["severity"], Tone> = { critical: "danger", high: "danger", medium: "warning", low: "neutral" };

/** The plain sentence for an issue. */
export function issueSentence(r: ScenarioResult): string {
	const m = getMessage();
	const title = m.RT_SCENARIOS[r.scenarioId]?.title ?? r.scenarioId;
	const paths = r.paths.slice(0, 3).join(", ") || "/";
	const base =
		r.outcome === "caught" ? m.RT_ISSUE_PARTIAL(title, r.missed, r.steps) : r.outcome === "reported" && r.caughtBy ? m.RT_ISSUE_REPORTED(title, m.RT_LAYERS[r.caughtBy], paths) : m.RT_ISSUE_MISSED(title, paths);
	return r.reflected ? `${base} ${m.RT_ISSUE_REFLECTED(r.reflected)}` : base;
}

/** The label of an issue's one next action. */
export function fixLabel(r: ScenarioResult): string | null {
	const m = getMessage();
	const fix = r.fix;
	if (!fix) return null;
	if (fix.kind === "draft_rule") return fix.rule?.threat.kind === "rate" ? m.RT_FIX_DRAFT_RATE : m.RT_FIX_DRAFT_RULE(m.RT_LAYERS.rules);
	if (fix.kind === "mode_change") return fix.layer === "rasp" ? m.RT_FIX_MODE_RASP : fix.layer === "defend_sdk" ? m.RT_FIX_MODE_SDK : m.RT_FIX_MODE_TRAPS;
	return m.RT_FIX_INSTALL(m.RT_LAYERS[fix.layer]);
}

function Trend({ trend }: { trend: { id: string; at: string; score: number }[] }) {
	const m = getMessage();
	if (trend.length < 2) return null;
	const w = 160;
	const h = 40;
	const pts = trend.map((t, i) => `${(i / (trend.length - 1)) * w},${h - (t.score / 100) * h}`).join(" ");
	return (
		<figure className="flex flex-col gap-1">
			<figcaption className="text-xs font-medium text-tertiary">{m.RT_TREND}</figcaption>
			<svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`${m.RT_TREND}: ${trend.map((t) => t.score).join(", ")}`} className="text-fg-brand-primary">
				<polyline points={pts} fill="none" stroke="currentColor" strokeWidth={2} />
			</svg>
		</figure>
	);
}

export default function RunResults({ run, trend, scenarios, onChange }: { run: RunView; trend: { id: string; at: string; score: number }[]; scenarios: ScenarioMeta[]; onChange: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState<string | null>(null);
	// SHIELD: security drill-down — the outcome tiles filter the attacks; each attack opens its steps and their evidence.
	const [only, setOnly] = useState<StepOutcome | null>(null);
	const [open, setOpen] = useState<string | null>(null);
	const meta = new Map(scenarios.map((s) => [s.id, s]));
	const apply = async (scenarioId: string) => {
		setBusy(scenarioId);
		const res = await sendJson<Record<string, unknown>>("POST", `${RED_TEAM_API}/runs/${run.id}/fixes`, { scenarioId });
		setBusy(null);
		if (!res.ok) return toast.error(res.err);
		toast.success(res.body?.submittedForApproval ? m.RT_FIX_PENDING : m.RT_FIX_ADDED);
	};
	const again = async () => {
		setBusy("analyze");
		const res = await sendJson("POST", `${RED_TEAM_API}/runs/${run.id}/analyze`);
		setBusy(null);
		if (!res.ok) toast.error(res.err);
		onChange();
	};
	const s = run.summary;
	return (
		<Panel
			title={`${run.host} · ${m.RT_STATUSES[run.status]}`}
			actions={
				run.status === "completed" || run.status === "stopped" || run.status === "expired" ? (
					<Button size="sm" color="secondary" isDisabled={busy === "analyze"} onPress={again}>
						{m.RT_CHECK_AGAIN}
					</Button>
				) : (
					<Pill tone={STATUS_TONE[run.status]}>{m.RT_STATUSES[run.status]}</Pill>
				)
			}
		>
			{run.status === "pending" ? (
				<div className="mb-3 flex flex-col gap-1">
					<span className="text-xs text-tertiary">{m.RT_RUN_COMMAND}</span>
					<code className="rounded-lg bg-bg-secondary px-3 py-2 font-mono text-xs break-all text-text-primary">{run.command}</code>
					<span className="text-xs text-tertiary">{m.RT_RUN_COMMAND_HELP}</span>
				</div>
			) : null}
			{s ? (
				<div className="mb-4 flex flex-wrap items-end gap-3">
					{/* SHIELD: drill-down — the score shows every attack; each outcome narrows the attacks table to it. */}
					<Stat label={m.RT_SCORE} value={s.score ?? "–"} tone={s.score === null ? "neutral" : s.score >= 80 ? "good" : s.score >= 50 ? "warning" : "danger"} onClick={() => setOnly(null)} active={only === null} />
					{(["caught", "reported", "missed"] as const).map((o) => (
						<Stat key={o} label={m.RT_OUTCOMES[o]} value={s[o]} tone={o === "caught" ? "good" : o === "reported" ? "warning" : s.missed ? "danger" : "neutral"} onClick={() => setOnly(only === o ? null : o)} active={only === o} />
					))}
					<Trend trend={trend} />
				</div>
			) : null}
			{s ? <p className="mb-3 text-xs text-tertiary">{m.RT_SCORE_HELP}</p> : null}
			{s?.unavailable.length ? <Note>{m.RT_UNAVAILABLE(s.unavailable.map((u) => m.RT_LAYERS[u] ?? u).join(", "))}</Note> : null}

			{run.results.length ? (
				<>
					<h3 className="mt-2 mb-2 text-sm font-semibold text-text-primary">{m.RT_ISSUES_TITLE}</h3>
					{!run.issues.length ? <Note>{m.RT_ISSUES_NONE}</Note> : null}
					<ol className="flex flex-col gap-2">
						{run.issues.map((r) => {
							const label = fixLabel(r);
							return (
								<li key={r.scenarioId} className="flex flex-wrap items-center gap-2 rounded-lg bg-bg-secondary px-3 py-2">
									<Pill tone={SEVERITY_TONE[r.severity]}>{m.RT_SEVERITIES[r.severity]}</Pill>
									<span className="flex-1 text-sm text-text-primary">{issueSentence(r)}</span>
									{label && r.fix?.kind === "draft_rule" ? (
										<Button size="sm" isDisabled={busy === r.scenarioId} onPress={() => apply(r.scenarioId)}>
											{label}
										</Button>
									) : label && r.fix ? (
										<Link className="text-sm font-semibold text-brand-secondary hover:underline" href={r.fix.link}>
											{label}
										</Link>
									) : null}
								</li>
							);
						})}
					</ol>

					{/* SHIELD: red team — the attack-path graph; an attack node opens its steps below. */}
					<div className="mt-4">
						<AttackGraph
							results={run.results}
							onOpenAttack={(id) => {
								setOnly(null);
								setOpen(id);
								requestAnimationFrame(() => document.getElementById(`rt-attack-${id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
							}}
						/>
					</div>

					<h3 className="mt-4 mb-2 flex flex-wrap items-center gap-2 text-sm font-semibold text-text-primary">
						{m.RT_RESULTS_TITLE}
						{only ? (
							<Button size="xs" color="secondary" onPress={() => setOnly(null)}>
								{m.RT_CLEAR_OUTCOME(m.RT_OUTCOMES[only])}
							</Button>
						) : null}
					</h3>
					<div className="overflow-x-auto">
						<table className="w-full min-w-[640px]">
							<thead>
								<tr>
									<th className={TH}>{m.RT_COL_ATTACK}</th>
									<th className={TH}>{m.RT_COL_MITRE}</th>
									<th className={TH}>{m.RT_COL_RESULT}</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-border-secondary">
								{run.results.filter((r) => !only || r.outcome === only || (only === "missed" && r.missed > 0)).map((r) => (
									<Fragment key={r.scenarioId}>
									<tr id={`rt-attack-${r.scenarioId}`}>
										<td className={TD}>
											<div className="flex flex-col">
												<button type="button" className="text-left text-text-primary hover:underline" aria-expanded={open === r.scenarioId} onClick={() => setOpen(open === r.scenarioId ? null : r.scenarioId)}>
													{m.RT_SCENARIOS[r.scenarioId]?.title ?? r.scenarioId}
												</button>
												<span className="text-xs text-tertiary">{m.RT_EXPECTED((meta.get(r.scenarioId)?.expected ?? r.expected).map((l) => m.RT_LAYERS[l]).join(", "))}</span>
											</div>
										</td>
										<td className={`${TD} font-mono text-xs`}>{r.mitre.join(" ")}</td>
										<td className={TD}>
											<div className="flex flex-wrap items-center gap-2">
												<Pill tone={OUTCOME_TONE[r.outcome]}>{m.RT_OUTCOMES[r.outcome]}</Pill>
												{r.outcome === "caught" && r.caughtBy ? <span className="text-xs text-tertiary">{m.RT_CAUGHT_BY(m.RT_LAYERS[r.caughtBy], r.detectMs)}</span> : null}
												<button type="button" className="text-xs text-brand-secondary hover:underline" onClick={() => setOpen(open === r.scenarioId ? null : r.scenarioId)}>
													{m.RT_STEPS_OPEN(r.steps)}
												</button>
											</div>
										</td>
									</tr>
									{open === r.scenarioId ? (
										<tr>
											<td colSpan={3} className="bg-bg-secondary px-3 py-2">
												<StepsTable steps={r.stepEvidence} />
											</td>
										</tr>
									) : null}
									</Fragment>
								))}
							</tbody>
						</table>
					</div>
				</>
			) : run.status !== "pending" ? (
				<Note>{m.RT_STEPS(run.reportedSteps, run.plannedSteps)}</Note>
			) : null}
		</Panel>
	);
}

/** SHIELD: security drill-down — one attack's steps, each down to its request's logs and the layer record that decided it. */
function StepsTable({ steps }: { steps: StepEvidence[] | undefined }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	if (!steps) return <Note>{m.RT_STEPS_REANALYZE}</Note>;
	if (!steps.length) return <Note>{m.RT_STEPS_NONE}</Note>;
	return (
		<div className="overflow-x-auto">
			<table className="w-full min-w-[640px]">
				<thead>
					<tr>
						<th className={TH}>{m.RT_COL_SENT}</th>
						<th className={TH}>{m.RT_COL_REQUEST}</th>
						<th className={TH}>{m.RT_COL_STATUS}</th>
						<th className={TH}>{m.RT_COL_RESULT}</th>
						<th className={TH}>{m.RT_COL_EVIDENCE}</th>
					</tr>
				</thead>
				<tbody className="divide-y divide-border-secondary">
					{steps.map((st, i) => {
						const logs = st.traceId ? inWorkspace(traceLogsHref({ traceId: st.traceId, around: st.sentAt })) : null;
						return (
							<tr key={`${st.traceId}-${i}`}>
								<td className={`${TD} text-xs`}>{new Date(st.sentAt).toLocaleString()}</td>
								<td className={`${TD} font-mono text-xs break-all`}>{`${st.method} ${st.path}`}</td>
								<td className={`${TD} tabular-nums`}>{st.status || "—"}</td>
								<td className={TD}>
									<div className="flex flex-col gap-0.5">
										<Pill tone={OUTCOME_TONE[st.outcome]}>{m.RT_OUTCOMES[st.outcome]}</Pill>
										<span className="text-xs text-tertiary">{m.RT_STEP_WHY(st.outcome, st.layer ? m.RT_LAYERS[st.layer] : null, st.rule || null)}</span>
									</div>
								</td>
								<td className={TD}>
									{logs ? (
										<Link href={logs} className="text-sm text-brand-secondary hover:underline">
											{m.RT_OPEN_STEP_LOGS}
										</Link>
									) : (
										<span className="text-xs text-tertiary">{m.RT_NO_TRACE}</span>
									)}
									<div className="font-mono text-[11px] text-quaternary">{st.traceId}</div>
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}
