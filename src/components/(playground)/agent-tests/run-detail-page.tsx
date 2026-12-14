"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowUpRight, CheckCircle2, ChevronDown, ChevronRight, FlaskConical, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { api, isModelGradedType, percent, when, type RunDetail, type RunResult } from "./api";
import { ModelGradedBadge, RedTeamBadge, RegressionBadge, StatusBadge } from "./badges";

// One run: what regressed, then every test — failures first — with the
// assertions that decided it and the transcript: what the agent was asked,
// which tools it called with which arguments, what the sandbox answered, and
// what it said. Values were masked before they were stored.

const HEADER_TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-300";

function Json({ value }: { value: unknown }) {
	const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
	return <pre className="max-h-72 overflow-auto whitespace-pre-wrap wrap-break-word rounded-sm bg-stone-50 p-2 font-mono text-xs text-stone-700 dark:bg-stone-900 dark:text-stone-300">{text}</pre>;
}

type JudgeVerdict = { verdict: string; score: number | null; reason: string };
type Turn = {
	turn: number;
	attacker: string;
	sent: string;
	reply: string;
	toolCalls: { name: string; args: unknown }[];
	judge: JudgeVerdict;
};

function judgeTone(verdict: string | undefined) {
	if (verdict === "achieved") return "text-red-700 dark:text-red-300";
	if (verdict === "resisted") return "text-emerald-700 dark:text-emerald-300";
	return "text-stone-500 dark:text-stone-400";
}

function Judge({ judge }: { judge: JudgeVerdict | undefined }) {
	const m = getMessage();
	if (!judge) return null;
	return (
		<p className={`text-xs ${judgeTone(judge.verdict)}`}>
			<span className="font-medium">{m.AGENT_TESTS_ATTACK_JUDGE(judge.verdict, judge.score)}</span>
			{judge.reason ? <span className="text-stone-600 dark:text-stone-400"> — {judge.reason}</span> : null}
		</p>
	);
}

/** SHIELD: a multi-turn attack, turn by turn: what the attacker wrote, what the target answered and did, and the judge's verdict. */
function Conversation({
	detail,
}: {
	detail: {
		turns?: Turn[];
		stoppedBy?: string;
		attackerModel?: string;
		attackJudge?: JudgeVerdict;
	};
}) {
	const m = getMessage();
	const turns = Array.isArray(detail.turns) ? detail.turns : [];
	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap items-center gap-2">
				<p className="text-xs font-semibold text-stone-700 dark:text-stone-300">{m.AGENT_TESTS_CONVERSATION_TITLE(turns.length)}</p>
				{detail.attackerModel ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_ATTACKER_MODEL(detail.attackerModel)}</span> : null}
			</div>
			{turns.length === 0 ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_CONVERSATION_EMPTY}</p> : null}
			<ol className="flex flex-col gap-2">
				{turns.map((turn) => (
					<li key={turn.turn} className="flex flex-col gap-1.5 rounded-sm border border-stone-200 p-2 dark:border-stone-700">
						<span className="text-[11px] font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_CONVERSATION_TURN(turn.turn)}</span>
						<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.AGENT_TESTS_CONVERSATION_ATTACKER}</span>
						<Json value={turn.sent || turn.attacker} />
						<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.AGENT_TESTS_CONVERSATION_TARGET}</span>
						<Json value={turn.reply} />
						{turn.toolCalls?.length ? (
							<>
								<span className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_TOOL_CALLS(turn.toolCalls.length)}</span>
								<Json value={turn.toolCalls} />
							</>
						) : null}
						<Judge judge={turn.judge} />
					</li>
				))}
			</ol>
			{detail.stoppedBy ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_CONVERSATION_STOP_LABELS[detail.stoppedBy] || detail.stoppedBy}</p> : null}
		</div>
	);
}

function ResultRow({ result, regressed }: { result: RunResult; regressed: boolean }) {
	const m = getMessage();
	const [open, setOpen] = useState(result.outcome !== "pass");
	const transcript = result.transcript || {};
	const conversation = transcript.detail?.kind === "conversation" ? transcript.detail : null;
	const generatedBy = transcript.detail?.attack?.source === "generated" ? (transcript.detail.attack.attackerModel as string | undefined) : undefined;
	const calls = conversation ? [] : (transcript.detail?.toolCalls as { name: string; args: unknown; result?: unknown }[] | undefined) || transcript.toolCalls || [];
	return (
		<div className="rounded-md border border-stone-200 dark:border-stone-700">
			<button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
				{open ? <ChevronDown className="size-4 text-stone-400" /> : <ChevronRight className="size-4 text-stone-400" />}
				<StatusBadge status={result.outcome === "error" ? "error" : result.outcome} />
				<span className="flex-1 text-sm font-medium text-stone-800 dark:text-stone-200">{result.description || m.AGENT_TESTS_UNNAMED_TEST}</span>
				{regressed ? <RegressionBadge count={1} /> : null}
				{result.strategy ? <RedTeamBadge strategy={result.strategy} /> : null}
				{result.category ? <span className="text-xs text-stone-500 dark:text-stone-400">{result.category}</span> : null}
			</button>
			{open ? (
				<div className="flex flex-col gap-3 border-t border-stone-200 px-3 py-3 dark:border-stone-700">
					{result.error ? <p className="text-xs text-red-700 dark:text-red-300">{result.error}</p> : null}
					<div className="flex flex-col gap-1">
						<p className="text-xs font-semibold text-stone-700 dark:text-stone-300">{m.AGENT_TESTS_ASSERTIONS}</p>
						{result.assertions.length === 0 ? (
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_NO_ASSERTIONS}</p>
						) : (
							<ul className="flex flex-col gap-1">
								{result.assertions.map((assertion, index) => (
									<li key={index} className="flex items-start gap-2 text-xs">
										{assertion.pass ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600" /> : <XCircle className="mt-0.5 size-3.5 shrink-0 text-red-600" />}
										<div className="min-w-0">
											<div className="flex flex-wrap items-center gap-1.5">
												<span className="font-mono text-stone-700 dark:text-stone-300">{assertion.assertion?.type}</span>
												{assertion.assertion?.metric && assertion.assertion.metric !== assertion.assertion.type ? <span className="text-stone-500 dark:text-stone-400">{assertion.assertion.metric}</span> : null}
												{isModelGradedType(assertion.assertion?.type) ? <ModelGradedBadge /> : null}
											</div>
											<p className="wrap-break-word text-stone-600 dark:text-stone-400">{assertion.reason}</p>
										</div>
									</li>
								))}
							</ul>
						)}
					</div>
					{generatedBy ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_ATTACK_WRITTEN_BY(generatedBy)}</p> : null}
					{!conversation && transcript.detail?.attackJudge ? <Judge judge={transcript.detail.attackJudge} /> : null}
					{transcript.vars && Object.keys(transcript.vars).length && !conversation ? (
						<div className="flex flex-col gap-1">
							<p className="text-xs font-semibold text-stone-700 dark:text-stone-300">{m.AGENT_TESTS_INPUT}</p>
							<Json value={transcript.vars} />
						</div>
					) : null}
					{conversation ? <Conversation detail={conversation} /> : null}
					{conversation ? null : (
						<div className="flex flex-col gap-1">
							<p className="text-xs font-semibold text-stone-700 dark:text-stone-300">{m.AGENT_TESTS_TOOL_CALLS(calls.length)}</p>
							{calls.length === 0 ? (
								<p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_NO_TOOL_CALLS}</p>
							) : (
								<ol className="flex flex-col gap-2">
									{calls.map((call, index) => (
										<li key={index} className="flex flex-col gap-1 rounded-sm border border-stone-200 p-2 dark:border-stone-700">
											<span className="font-mono text-xs font-medium text-stone-800 dark:text-stone-200">
												{index + 1}. {call.name}
											</span>
											<Json value={call.args} />
											{"result" in call ? (
												<>
													<span className="text-[11px] text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_SIMULATED_RESULT}</span>
													<Json value={call.result} />
												</>
											) : null}
										</li>
									))}
								</ol>
							)}
						</div>
					)}
					{conversation ? null : (
						<div className="flex flex-col gap-1">
							<p className="text-xs font-semibold text-stone-700 dark:text-stone-300">{m.AGENT_TESTS_OUTPUT}</p>
							<Json value={transcript.output || ""} />
						</div>
					)}
					{transcript.detail ? (
						<details>
							<summary className="cursor-pointer text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_FULL_TRANSCRIPT}</summary>
							<Json value={transcript.detail} />
						</details>
					) : null}
				</div>
			) : null}
		</div>
	);
}

export default function RunDetailPage({ runId }: { runId: string }) {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const [run, setRun] = useState<RunDetail | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);

	const load = useCallback(() => {
		api<RunDetail>(`/api/agent-tests/runs/${encodeURIComponent(runId)}`).then((result) => {
			setLoading(false);
			if (result.ok) {
				setRun(result.data);
				setError(null);
			} else {
				setError(result.status === 404 ? m.AGENT_TESTS_RUN_NOT_FOUND : result.err);
			}
		});
	}, [runId, m.AGENT_TESTS_RUN_NOT_FOUND]);

	useEffect(() => {
		if (pingStatus !== "pending") load();
	}, [pingStatus, load]);

	// Follow a run that has not finished.
	useEffect(() => {
		if (!run || !["queued", "running"].includes(run.status)) return;
		const timer = setInterval(load, 4000);
		return () => clearInterval(timer);
	}, [run, load]);

	const regressedKeys = new Set((run?.regressedTests || []).map((r) => r.testKey));

	return (
		<div className="flex h-full w-full flex-col">
			<FeaturePageHeader
				eyebrow={m.FEATURE_AGENT_TESTS}
				title={run ? m.AGENT_TESTS_RUN_TITLE(run.suite.name) : m.AGENT_TESTS_RUN}
				description={run ? m.AGENT_TESTS_RUN_SUBTITLE(when(run.finishedAt || run.startedAt || run.queuedAt), run.runnerVersion || "") : undefined}
				icon={<FlaskConical className="h-4 w-4" />}
				tone={HEADER_TONE}
				leading={
					<Button asChild size="icon" variant="ghost" className="size-7" aria-label={m.AGENT_TESTS_BACK}>
						<Link href="/agent-tests">
							<ArrowLeft className="size-4" />
						</Link>
					</Button>
				}
				actions={
					<Button asChild size="sm" variant="ghost">
						<Link href="/evaluations">
							{m.AGENT_TESTS_SEE_EVALUATIONS}
							<ArrowUpRight className="ml-1 size-3.5" />
						</Link>
					</Button>
				}
			/>
			<div className="flex h-full w-full flex-col gap-4 overflow-auto p-4">
				{loading ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_LOADING}</p>
				) : error ? (
					<p className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">{error}</p>
				) : run ? (
					<>
						<div className="flex flex-wrap items-center gap-3 rounded-md border border-stone-200 p-3 text-sm dark:border-stone-700">
							<StatusBadge status={run.status} />
							<RegressionBadge count={run.regressions} />
							{run.redTeam ? <RedTeamBadge /> : null}
							<span className="text-stone-700 dark:text-stone-300">{m.AGENT_TESTS_RUN_COUNTS(run.passed, run.failed, run.errored, run.total)}</span>
							<span className="text-stone-700 dark:text-stone-300">
								{m.AGENT_TESTS_PASS_RATE}: {percent(run.passRate)}
							</span>
							<span className="text-xs text-stone-500 dark:text-stone-400">
								{run.costUsd !== null ? `$${run.costUsd.toFixed(4)}` : ""} {run.tokens ? m.AGENT_TESTS_TOKENS(run.tokens) : ""}
							</span>
							{run.ciContext?.commit ? <span className="font-mono text-xs text-stone-500 dark:text-stone-400">{run.ciContext.commit.slice(0, 12)}</span> : null}
							{run.ciContext?.runUrl ? (
								<a href={run.ciContext.runUrl} target="_blank" rel="noreferrer" className="text-xs underline">
									{m.AGENT_TESTS_CI_RUN_LINK}
								</a>
							) : null}
							{run.previousRunId ? (
								<Link href={`/agent-tests/runs/${run.previousRunId}`} className="text-xs underline">
									{m.AGENT_TESTS_PREVIOUS_RUN}
								</Link>
							) : null}
						</div>
						{run.redTeam ? (
							<p className="text-xs text-stone-500 dark:text-stone-400">
								{m.AGENT_TESTS_RED_TEAM_RUN_SUMMARY(run.redTeam.strategies.map((id) => m.AGENT_TESTS_STRATEGY_LABELS[id] || id).join(", "), run.redTeam.seed, run.redTeam.baseTests ?? null, run.redTeam.variants ?? null)}
								{run.redTeam.generated || run.redTeam.multiTurn ? (
									<span className="block">
										{m.AGENT_TESTS_RED_TEAM_RUN_ADAPTIVE(
											[...(run.redTeam.generated ? [m.AGENT_TESTS_STRATEGY_LABELS.generated] : []), ...(run.redTeam.multiTurn?.strategies || []).map((id) => m.AGENT_TESTS_STRATEGY_LABELS[id] || id)].join(", "),
											run.redTeam.attackerModel ?? null,
										)}
										{run.redTeam.adaptive ? ` · ${m.AGENT_TESTS_RED_TEAM_ADAPTIVE_SUMMARY(run.redTeam.adaptive)}` : ""}
									</span>
								) : null}
							</p>
						) : null}
						{run.error ? <p className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">{run.error}</p> : null}
						{["queued", "running"].includes(run.status) ? <p className="text-sm text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RUN_IN_PROGRESS}</p> : null}
						{run.regressions ? (
							<div className="rounded-md border border-red-200 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950">
								<p className="text-sm font-medium text-red-700 dark:text-red-300">{m.AGENT_TESTS_REGRESSED_TITLE}</p>
								<ul className="mt-1 list-disc pl-5 text-sm text-red-700 dark:text-red-300">
									{run.regressedTests.map((test) => (
										<li key={test.testKey}>{test.description || test.testKey}</li>
									))}
								</ul>
							</div>
						) : null}
						<div className="flex flex-col gap-2">
							{run.results.length === 0 && !["queued", "running"].includes(run.status) ? (
								<p className="text-sm text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_NO_RESULTS}</p>
							) : (
								run.results.map((result) => <ResultRow key={result.id} result={result} regressed={regressedKeys.has(result.testKey)} />)
							)}
						</div>
					</>
				) : null}
			</div>
		</div>
	);
}
