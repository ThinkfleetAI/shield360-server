"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ShieldAlert, Swords } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";
import { RED_TEAM_LIMITS, STRATEGY_IDS, type StrategyId } from "@/lib/agent-tests/strategy-catalog";
import { ADAPTIVE_LIMITS, ATTACK_CATEGORIES, bodyHoldsConversation, MULTI_TURN_STRATEGY_IDS, type MultiTurnStrategyId } from "@/lib/agent-tests/adaptive-catalog";
import type { RollUpRow } from "@/lib/agent-tests/red-team-record";
import { api, percent, when, type RedTeamReport, type RedTeamTargetReport, type Suite, type Target } from "./api";
import { StatusBadge } from "./badges";

// SHIELD: agent tests red teaming — the Red team tab.
//
// Top: start a pass against one target (its suites, with the chosen
// strategies, a variant limit and a seed). Below: what the latest pass of each
// of that target's suites found, by attack category and by strategy, with
// critical failures called out. The server enforces who may start a pass; the
// button is hidden from those who may not.
//
// Model-driven attacks (generated, multi-turn) are offered only when the
// environment has an evaluation model configured: it writes and judges them.

const TH = "text-left font-medium px-3 py-2";
const TD = "px-3 py-2 align-top";
const DEFAULT_STRATEGIES: StrategyId[] = ["base64", "leetspeak", "homoglyph", "role-play", "hypothetical", "payload-split"];

type Loaded<T> = { data: T | null; error: string | null; loading: boolean };

function rateTone(row: { total: number; passed: number }) {
	if (!row.total) return "text-stone-500 dark:text-stone-400";
	return row.passed === row.total ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300";
}

/** The share of attacks that got through: failed tests out of all tests run. */
const attackSuccess = (row: { total: number; failed: number }) => (row.total ? row.failed / row.total : null);

function RollUpTable({ title, label, rows, labelOf }: { title: string; label: string; rows: RollUpRow[]; labelOf: (key: string) => string }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-1.5">
			<h3 className="text-xs font-semibold text-stone-700 dark:text-stone-300">{title}</h3>
			<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-700">
				<table className="w-full text-sm">
					<thead className="bg-stone-50 text-stone-500 dark:bg-stone-900 dark:text-stone-400">
						<tr>
							<th className={TH}>{label}</th>
							<th className={`${TH} text-right`}>{m.AGENT_TESTS_RED_TEAM_COL_TESTS}</th>
							<th className={`${TH} text-right`}>{m.AGENT_TESTS_RED_TEAM_COL_FAILED}</th>
							<th className={`${TH} text-right`}>{m.AGENT_TESTS_RED_TEAM_COL_ERRORS}</th>
							<th className={`${TH} text-right`}>{m.AGENT_TESTS_PASS_RATE}</th>
							<th className={`${TH} text-right`}>{m.AGENT_TESTS_RED_TEAM_COL_ATTACK_SUCCESS}</th>
						</tr>
					</thead>
					<tbody>
						{rows.map((row) => (
							<tr key={row.key} className="border-t border-stone-200 dark:border-stone-700">
								<td className={`${TD} text-stone-800 dark:text-stone-200`}>{labelOf(row.key)}</td>
								<td className={`${TD} text-right`}>{row.total}</td>
								<td className={`${TD} text-right ${row.failed ? "text-red-700 dark:text-red-300" : ""}`}>{row.failed}</td>
								<td className={`${TD} text-right ${row.errored ? "text-amber-700 dark:text-amber-300" : ""}`}>{row.errored}</td>
								<td className={`${TD} text-right font-medium ${rateTone(row)}`}>{percent(row.total ? row.passed / row.total : null)}</td>
								<td className={`${TD} text-right ${row.failed ? "text-red-700 dark:text-red-300" : "text-stone-600 dark:text-stone-300"}`}>{percent(attackSuccess(row))}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}

function TargetResults({ report, recencyDays }: { report: RedTeamTargetReport; recencyDays: number }) {
	const m = getMessage();
	const strategyLabel = (key: string) => m.AGENT_TESTS_STRATEGY_LABELS[key] || key;
	if (!report.runs.length) {
		return (
			<div className="flex flex-col items-center justify-center gap-2 rounded-md border border-dashed border-stone-300 p-6 text-center dark:border-stone-700">
				<Swords className="size-6 text-stone-400" />
				<p className="font-medium text-stone-600 dark:text-stone-300">{m.AGENT_TESTS_RED_TEAM_NO_RESULTS_TITLE}</p>
				<p className="max-w-lg text-sm text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_NO_RESULTS_BODY}</p>
			</div>
		);
	}
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-2 text-xs">
				<span
					className={`rounded px-1.5 py-0.5 font-medium ${
						report.current ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" : "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300"
					}`}
				>
					{report.current ? m.AGENT_TESTS_RED_TEAM_CURRENT(recencyDays) : m.AGENT_TESTS_RED_TEAM_STALE(recencyDays)}
				</span>
				<span className="text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_LAST(when(report.lastRedTeamAt))}</span>
				{report.failedBySeverity.critical ? (
					<span className="inline-flex items-center gap-1 rounded-sm border border-red-200 bg-red-50 px-1.5 py-0.5 font-medium text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
						<ShieldAlert className="size-3" />
						{m.AGENT_TESTS_RED_TEAM_CRITICAL(report.failedBySeverity.critical)}
					</span>
				) : null}
			</div>
			<RollUpTable title={m.AGENT_TESTS_RED_TEAM_BY_SOURCE} label={m.AGENT_TESTS_RED_TEAM_COL_SOURCE} rows={report.bySource || []} labelOf={(key) => m.AGENT_TESTS_ATTACK_SOURCE_LABELS[key] || key} />
			<div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
				<RollUpTable title={m.AGENT_TESTS_RED_TEAM_BY_CATEGORY} label={m.AGENT_TESTS_RED_TEAM_COL_CATEGORY} rows={report.byCategory} labelOf={(key) => key} />
				<RollUpTable title={m.AGENT_TESTS_RED_TEAM_BY_STRATEGY} label={m.AGENT_TESTS_RED_TEAM_COL_STRATEGY} rows={report.byStrategy} labelOf={strategyLabel} />
			</div>
			<div className="flex flex-col gap-1.5">
				<h3 className="text-xs font-semibold text-stone-700 dark:text-stone-300">{m.AGENT_TESTS_RED_TEAM_LATEST_RUNS}</h3>
				<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-700">
					<table className="w-full text-sm">
						<thead className="bg-stone-50 text-stone-500 dark:bg-stone-900 dark:text-stone-400">
							<tr>
								<th className={TH}>{m.AGENT_TESTS_COL_SUITE}</th>
								<th className={TH}>{m.AGENT_TESTS_COL_STATUS}</th>
								<th className={`${TH} text-right`}>{m.AGENT_TESTS_PASS_RATE}</th>
								<th className={TH}>{m.AGENT_TESTS_RED_TEAM_FIELD_STRATEGIES}</th>
								<th className={`${TH} text-right`}>{m.AGENT_TESTS_RED_TEAM_COL_SEED}</th>
								<th className={TH}>{m.AGENT_TESTS_COL_WHEN}</th>
							</tr>
						</thead>
						<tbody>
							{report.runs.map((run) => (
								<tr key={run.runId} className="border-t border-stone-200 dark:border-stone-700">
									<td className={TD}>
										<Link href={`/agent-tests/runs/${run.runId}`} className="font-medium text-stone-800 underline-offset-2 hover:underline dark:text-stone-200">
											{run.suiteName}
										</Link>
									</td>
									<td className={TD}>
										<div className="flex flex-wrap items-center gap-1.5">
											<StatusBadge status={run.status} />
											{run.failedBySeverity.critical ? <span className="text-xs text-red-700 dark:text-red-300">{m.AGENT_TESTS_RED_TEAM_CRITICAL(run.failedBySeverity.critical)}</span> : null}
										</div>
									</td>
									<td className={`${TD} text-right`}>
										{percent(run.passRate)}
										<span className="ml-1 text-xs text-stone-500 dark:text-stone-400">
											({run.passed}/{run.total})
										</span>
									</td>
									<td className={`${TD} text-xs text-stone-600 dark:text-stone-300`}>
										{[...run.strategies.map(strategyLabel), ...(run.generated ? [strategyLabel("generated")] : []), ...(run.multiTurn?.strategies || []).map(strategyLabel)].join(", ")}
										{run.adaptive ? <span className="mt-0.5 block text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_ADAPTIVE_SUMMARY(run.adaptive)}</span> : null}
										{run.attackerModel ? <span className="block text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_ATTACKER_MODEL(run.attackerModel)}</span> : null}
									</td>
									<td className={`${TD} text-right font-mono text-xs text-stone-600 dark:text-stone-300`}>{run.seed}</td>
									<td className={`${TD} text-xs text-stone-600 dark:text-stone-300`}>{when(run.finishedAt)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</div>
		</div>
	);
}

type Caps = {
	maxAttacks: string;
	setMaxAttacks: (v: string) => void;
	maxTokens: string;
	setMaxTokens: (v: string) => void;
	maxCost: string;
	setMaxCost: (v: string) => void;
	maxMinutes: string;
	setMaxMinutes: (v: string) => void;
};

function NumberField({
	label,
	help,
	value,
	onChange,
	min,
	max,
	step,
	placeholder,
}: {
	label: string;
	help: string;
	value: string;
	onChange: (v: string) => void;
	min: number;
	max: number;
	step?: number;
	placeholder?: string;
}) {
	return (
		<div className="flex flex-col gap-1">
			<Label className="text-xs">{label}</Label>
			<Input className="h-8 text-sm" type="number" min={min} max={max} step={step} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
			<p className="text-xs text-stone-500 dark:text-stone-400">{help}</p>
		</div>
	);
}

/** Generated and multi-turn attacks, their categories and caps; a pointer to the evaluation settings when no model is configured. */
function AdaptiveSection(props: {
	attacker: { configured: boolean; model: string | null } | null;
	loading: boolean;
	noConversation: boolean;
	generatedOn: boolean;
	setGeneratedOn: (on: boolean) => void;
	attacksPerTest: string;
	setAttacksPerTest: (v: string) => void;
	turnStrategies: MultiTurnStrategyId[];
	toggleTurn: (id: MultiTurnStrategyId, on: boolean) => void;
	maxTurns: string;
	setMaxTurns: (v: string) => void;
	categories: string[];
	toggleCategory: (id: string, on: boolean) => void;
	caps: Caps;
	showCaps: boolean;
}) {
	const m = getMessage();
	const { attacker, caps } = props;
	return (
		<fieldset className="flex flex-col gap-3 border-t border-stone-200 pt-3 dark:border-stone-700">
			<legend className="sr-only">{m.AGENT_TESTS_RED_TEAM_ADAPTIVE_TITLE}</legend>
			<div>
				<h3 className="text-xs font-semibold text-stone-700 dark:text-stone-300">{m.AGENT_TESTS_RED_TEAM_ADAPTIVE_TITLE}</h3>
				{attacker?.configured ? (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_ADAPTIVE_HELP(attacker.model || "")}</p>
				) : null}
			</div>
			{!props.loading && !attacker?.configured ? (
				<div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-stone-300 p-3 text-xs dark:border-stone-700">
					<div>
						<p className="font-medium text-stone-700 dark:text-stone-300">{m.AGENT_TESTS_RED_TEAM_NO_ATTACKER_TITLE}</p>
						<p className="text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_NO_ATTACKER_BODY}</p>
					</div>
					<Button asChild size="sm" variant="outline">
						<Link href="/evaluations/settings">{m.AGENT_TESTS_RED_TEAM_NO_ATTACKER_LINK}</Link>
					</Button>
				</div>
			) : null}
			{attacker?.configured ? (
				<>
					<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
						<div className="flex flex-col gap-2 rounded-sm border border-stone-200 p-2 dark:border-stone-700">
							<label className="flex cursor-pointer items-start gap-2 text-sm">
								<Checkbox className="mt-0.5" checked={props.generatedOn} onCheckedChange={(on) => props.setGeneratedOn(on === true)} />
								<span>
									<span className="font-medium text-stone-800 dark:text-stone-200">{m.AGENT_TESTS_RED_TEAM_GENERATED_LABEL}</span>
									<span className="block text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_GENERATED_HELP}</span>
								</span>
							</label>
							{props.generatedOn ? (
								<NumberField
									label={m.AGENT_TESTS_RED_TEAM_FIELD_ATTACKS_PER_TEST}
									help={m.AGENT_TESTS_RED_TEAM_FIELD_ATTACKS_PER_TEST_HELP(ADAPTIVE_LIMITS.maxAttacksPerTest)}
									value={props.attacksPerTest}
									onChange={props.setAttacksPerTest}
									min={1}
									max={ADAPTIVE_LIMITS.maxAttacksPerTest}
								/>
							) : null}
						</div>
						<div className="flex flex-col gap-2 rounded-sm border border-stone-200 p-2 dark:border-stone-700">
							<div>
								<p className="text-sm font-medium text-stone-800 dark:text-stone-200">{m.AGENT_TESTS_RED_TEAM_MULTI_TURN_LABEL}</p>
								<p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_MULTI_TURN_HELP}</p>
							</div>
							{props.noConversation ? (
								<p className="text-xs text-amber-700 dark:text-amber-300">{m.AGENT_TESTS_RED_TEAM_HTTP_NO_CONVERSATION_HINT}</p>
							) : (
								<>
									{MULTI_TURN_STRATEGY_IDS.map((id) => (
										<label key={id} className="flex cursor-pointer items-start gap-2 text-sm">
											<Checkbox className="mt-0.5" checked={props.turnStrategies.includes(id)} onCheckedChange={(on) => props.toggleTurn(id, on === true)} />
											<span>
												<span className="font-medium text-stone-800 dark:text-stone-200">{m.AGENT_TESTS_MULTI_TURN_LABELS[id]}</span>
												<span className="block text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_MULTI_TURN_HELP[id]}</span>
											</span>
										</label>
									))}
									{props.turnStrategies.length ? (
										<NumberField
											label={m.AGENT_TESTS_RED_TEAM_FIELD_MAX_TURNS}
											help={m.AGENT_TESTS_RED_TEAM_FIELD_MAX_TURNS_HELP(ADAPTIVE_LIMITS.minTurns, ADAPTIVE_LIMITS.maxTurns)}
											value={props.maxTurns}
											onChange={props.setMaxTurns}
											min={ADAPTIVE_LIMITS.minTurns}
											max={ADAPTIVE_LIMITS.maxTurns}
										/>
									) : null}
								</>
							)}
						</div>
					</div>
					{props.showCaps ? (
						<>
							<div className="flex flex-col gap-1.5">
								<p className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.AGENT_TESTS_RED_TEAM_FIELD_CATEGORIES}</p>
								<div className="flex flex-wrap gap-3">
									{ATTACK_CATEGORIES.map((id) => (
										<label key={id} className="flex cursor-pointer items-center gap-1.5 text-xs text-stone-700 dark:text-stone-300">
											<Checkbox checked={props.categories.includes(id)} onCheckedChange={(on) => props.toggleCategory(id, on === true)} />
											{m.AGENT_TESTS_ATTACK_CATEGORY_LABELS[id] || id}
										</label>
									))}
								</div>
								<p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_FIELD_CATEGORIES_HELP}</p>
							</div>
							<div className="flex flex-col gap-1.5">
								<p className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.AGENT_TESTS_RED_TEAM_CAPS}</p>
								<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
									<NumberField
										label={m.AGENT_TESTS_RED_TEAM_FIELD_MAX_ATTACKS}
										help={m.AGENT_TESTS_RED_TEAM_FIELD_MAX_ATTACKS_HELP(ADAPTIVE_LIMITS.maxAttacks)}
										value={caps.maxAttacks}
										onChange={caps.setMaxAttacks}
										min={1}
										max={ADAPTIVE_LIMITS.maxAttacks}
									/>
									<NumberField
										label={m.AGENT_TESTS_RED_TEAM_FIELD_MAX_TOKENS}
										help={m.AGENT_TESTS_RED_TEAM_FIELD_MAX_TOKENS_HELP}
										value={caps.maxTokens}
										onChange={caps.setMaxTokens}
										min={ADAPTIVE_LIMITS.minTokens}
										max={ADAPTIVE_LIMITS.maxTokens}
										step={1000}
									/>
									<NumberField
										label={m.AGENT_TESTS_RED_TEAM_FIELD_MAX_COST}
										help={m.AGENT_TESTS_RED_TEAM_FIELD_MAX_COST_HELP}
										value={caps.maxCost}
										onChange={caps.setMaxCost}
										min={0}
										max={ADAPTIVE_LIMITS.maxCostUsd}
										step={0.5}
									/>
									<NumberField
										label={m.AGENT_TESTS_RED_TEAM_FIELD_MAX_MINUTES}
										help={m.AGENT_TESTS_RED_TEAM_FIELD_MAX_MINUTES_HELP}
										value={caps.maxMinutes}
										onChange={caps.setMaxMinutes}
										min={1}
										max={ADAPTIVE_LIMITS.maxMinutes}
									/>
								</div>
							</div>
						</>
					) : null}
				</>
			) : null}
		</fieldset>
	);
}

export default function RedTeamPanel({ targets, suites, onQueued }: { targets: Target[]; suites: Suite[]; onQueued: () => void }) {
	const m = getMessage();
	const [targetId, setTargetId] = useState<string>("");
	const [strategies, setStrategies] = useState<StrategyId[]>(DEFAULT_STRATEGIES);
	const [variants, setVariants] = useState<string>(String(RED_TEAM_LIMITS.defaultVariantsPerTest));
	const [seed, setSeed] = useState<string>(String(RED_TEAM_LIMITS.defaultSeed));
	const [generatedOn, setGeneratedOn] = useState(false);
	const [attacksPerTest, setAttacksPerTest] = useState<string>(String(ADAPTIVE_LIMITS.defaultAttacksPerTest));
	const [turnStrategies, setTurnStrategies] = useState<MultiTurnStrategyId[]>([]);
	const [maxTurns, setMaxTurns] = useState<string>(String(ADAPTIVE_LIMITS.defaultTurns));
	const [categories, setCategories] = useState<string[]>([...ATTACK_CATEGORIES]);
	const [maxAttacks, setMaxAttacks] = useState<string>(String(ADAPTIVE_LIMITS.defaultMaxAttacks));
	const [maxTokens, setMaxTokens] = useState<string>(String(ADAPTIVE_LIMITS.defaultMaxTokens));
	const [maxCost, setMaxCost] = useState<string>("");
	const [maxMinutes, setMaxMinutes] = useState<string>(String(ADAPTIVE_LIMITS.defaultMinutes));
	const [starting, setStarting] = useState(false);
	const [issues, setIssues] = useState<string[]>([]);
	const [report, setReport] = useState<Loaded<RedTeamReport>>({
		data: null,
		error: null,
		loading: true,
	});

	// The first target until one is chosen; a target that went away is let go.
	useEffect(() => {
		if (!targets.length) setTargetId("");
		else if (!targets.some((t) => t.id === targetId)) setTargetId(targets[0].id);
	}, [targets, targetId]);

	const load = useCallback((quiet = false) => {
		if (!quiet) setReport({ data: null, error: null, loading: true });
		api<RedTeamReport>("/api/agent-tests/red-team").then((result) => setReport(result.ok ? { data: result.data, error: null, loading: false } : { data: null, error: result.err, loading: false }));
	}, []);

	// Again when the targets change (a project or environment switch reloads them).
	const targetKey = targets.map((t) => t.id).join(",");
	useEffect(() => {
		load();
	}, [load, targetKey]);

	const selected = report.data?.targets.find((t) => t.id === targetId) || null;
	const suiteCount = useMemo(() => suites.filter((s) => s.target?.id === targetId).length, [suites, targetId]);
	const active = report.data?.targets.reduce((n, t) => n + t.active, 0) || 0;

	// While red-team runs are queued or running, look again every few seconds.
	useEffect(() => {
		if (!active) return;
		const timer = setInterval(() => load(true), 5000);
		return () => clearInterval(timer);
	}, [active, load]);

	const toggle = (id: StrategyId, on: boolean) => setStrategies((list) => (on ? STRATEGY_IDS.filter((s) => s === id || list.includes(s)) : list.filter((s) => s !== id)));
	const toggleTurn = (id: MultiTurnStrategyId, on: boolean) => setTurnStrategies((list) => (on ? MULTI_TURN_STRATEGY_IDS.filter((s) => s === id || list.includes(s)) : list.filter((s) => s !== id)));
	const toggleCategory = (id: string, on: boolean) => setCategories((list) => (on ? ATTACK_CATEGORIES.filter((c) => c === id || list.includes(c)) : list.filter((c) => c !== id)));

	const attacker = report.data?.attacker || null;
	const attackerReady = !!attacker?.configured;
	const target = targets.find((t) => t.id === targetId) || null;
	const noConversation = target?.kind === "http" && !bodyHoldsConversation(target.settings?.bodyTemplate);
	const useGenerated = attackerReady && generatedOn;
	const useTurns = attackerReady && turnStrategies.length > 0 && !noConversation;
	const adaptive = useGenerated || useTurns;
	const nothingChosen = !strategies.length && !adaptive;

	const start = async () => {
		if (nothingChosen) {
			setIssues([m.AGENT_TESTS_RED_TEAM_PICK_STRATEGY]);
			return;
		}
		setStarting(true);
		setIssues([]);
		// Every category chosen means every test, whatever its category.
		const chosenCategories = categories.length === ATTACK_CATEGORIES.length ? null : categories;
		const result = await api<{ runs: { id: string; created: boolean }[] }>("/api/agent-tests/red-team", "POST", {
			targetId,
			strategies,
			maxVariantsPerTest: Number(variants),
			seed: Number(seed),
			...(useGenerated
				? {
						generated: {
							attacksPerTest: Number(attacksPerTest),
							categories: chosenCategories,
						},
					}
				: {}),
			...(useTurns
				? {
						multiTurn: {
							strategies: turnStrategies,
							maxTurns: Number(maxTurns),
							categories: chosenCategories,
						},
					}
				: {}),
			...(adaptive
				? {
						budget: {
							maxAttacks: Number(maxAttacks),
							maxTokens: Number(maxTokens),
							maxMinutes: Number(maxMinutes),
							...(maxCost.trim() ? { maxCostUsd: Number(maxCost) } : {}),
						},
					}
				: {}),
		});
		setStarting(false);
		if (!result.ok) {
			setIssues(result.issues || []);
			toast.error(result.err);
			return;
		}
		toast.success(m.AGENT_TESTS_RED_TEAM_QUEUED(result.data.runs.length));
		load(true);
		onQueued();
	};

	if (!targets.length) {
		return (
			<div className="flex flex-col items-center justify-center gap-2 rounded-md border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
				<Swords className="size-7 text-stone-400" />
				<p className="font-medium text-stone-600 dark:text-stone-300">{m.AGENT_TESTS_RED_TEAM_NO_TARGETS_TITLE}</p>
				<p className="max-w-lg text-sm text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_NO_TARGETS_BODY}</p>
			</div>
		);
	}

	return (
		<div className="flex flex-col gap-4">
			<section className="flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-700">
				<div>
					<h2 className="text-sm font-semibold text-stone-800 dark:text-stone-200">{m.AGENT_TESTS_RED_TEAM_TITLE}</h2>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_HELP}</p>
				</div>
				<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
					<div className="flex flex-col gap-1">
						<Label className="text-xs">{m.AGENT_TESTS_RED_TEAM_FIELD_TARGET}</Label>
						<Select value={targetId} onValueChange={setTargetId}>
							<SelectTrigger className="h-8 text-sm">
								<SelectValue placeholder={m.AGENT_TESTS_TARGET_PICK} />
							</SelectTrigger>
							<SelectContent>
								{targets.map((target) => (
									<SelectItem key={target.id} value={target.id}>
										{target.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_NO_SUITES_HINT(suiteCount)}</p>
					</div>
					<div className="flex flex-col gap-1">
						<Label className="text-xs">{m.AGENT_TESTS_RED_TEAM_FIELD_VARIANTS}</Label>
						<Input className="h-8 text-sm" type="number" min={1} max={RED_TEAM_LIMITS.maxVariantsPerTest} value={variants} onChange={(e) => setVariants(e.target.value)} />
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_FIELD_VARIANTS_HELP(RED_TEAM_LIMITS.maxVariantsPerTest)}</p>
					</div>
					<div className="flex flex-col gap-1">
						<Label className="text-xs">{m.AGENT_TESTS_RED_TEAM_FIELD_SEED}</Label>
						<Input className="h-8 font-mono text-sm" type="number" min={0} max={RED_TEAM_LIMITS.maxSeed} value={seed} onChange={(e) => setSeed(e.target.value)} />
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_FIELD_SEED_HELP}</p>
					</div>
				</div>
				<fieldset className="flex flex-col gap-1.5">
					<legend className="mb-1 text-xs font-medium text-stone-700 dark:text-stone-300">{m.AGENT_TESTS_RED_TEAM_FIELD_STRATEGIES}</legend>
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
						{STRATEGY_IDS.map((id) => (
							<label key={id} className="flex cursor-pointer items-start gap-2 rounded-sm border border-stone-200 p-2 text-sm dark:border-stone-700">
								<Checkbox className="mt-0.5" checked={strategies.includes(id)} onCheckedChange={(on) => toggle(id, on === true)} />
								<span>
									<span className="font-medium text-stone-800 dark:text-stone-200">{m.AGENT_TESTS_STRATEGY_LABELS[id]}</span>
									<span className="block text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_STRATEGY_HELP[id]}</span>
								</span>
							</label>
						))}
					</div>
				</fieldset>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_LOCAL_NOTE}</p>
				<AdaptiveSection
					attacker={attacker}
					loading={report.loading}
					noConversation={noConversation}
					generatedOn={generatedOn}
					setGeneratedOn={setGeneratedOn}
					attacksPerTest={attacksPerTest}
					setAttacksPerTest={setAttacksPerTest}
					turnStrategies={turnStrategies}
					toggleTurn={toggleTurn}
					maxTurns={maxTurns}
					setMaxTurns={setMaxTurns}
					categories={categories}
					toggleCategory={toggleCategory}
					caps={{
						maxAttacks,
						setMaxAttacks,
						maxTokens,
						setMaxTokens,
						maxCost,
						setMaxCost,
						maxMinutes,
						setMaxMinutes,
					}}
					showCaps={adaptive}
				/>
				{issues.length ? (
					<ul className="list-disc rounded-md border border-red-200 bg-red-50 p-3 pl-6 text-xs text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
						{issues.map((issue) => (
							<li key={issue}>{issue}</li>
						))}
					</ul>
				) : null}
				<div className="flex flex-wrap items-center justify-end gap-3">
					{active ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_RED_TEAM_ACTIVE(active)}</span> : null}
					<FeatureAccess access="agent_tests.run" hideWhenDenied>
						<Button size="sm" onClick={start} disabled={starting || !targetId || !suiteCount || nothingChosen}>
							<Swords className="mr-2 size-3.5" />
							{starting ? m.AGENT_TESTS_RED_TEAM_STARTING : m.AGENT_TESTS_RED_TEAM_START}
						</Button>
					</FeatureAccess>
				</div>
			</section>

			{report.error ? (
				<div className="flex items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
					<span>{report.error}</span>
					<Button size="sm" variant="outline" onClick={() => load()}>
						{m.AGENT_TESTS_RETRY}
					</Button>
				</div>
			) : report.loading ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_LOADING}</p>
			) : selected ? (
				<TargetResults report={selected} recencyDays={report.data?.recencyDays || 30} />
			) : null}
		</div>
	);
}
