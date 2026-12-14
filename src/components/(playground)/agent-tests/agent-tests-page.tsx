"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ArrowUpRight, FlaskConical, Pencil, Play, Plus, Trash2 } from "lucide-react";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { api, percent, when, type LibrarySuite, type RunRow, type Suite, type Summary, type Target } from "./api";
import { RedTeamBadge, RegressionBadge, StatusBadge } from "./badges";
import PassRateChart from "./pass-rate-chart";
// SHIELD: agent tests red teaming.
import RedTeamPanel from "./red-team-panel";
import SuiteDialog from "./suite-dialog";
import TargetDialog from "./target-dialog";

// Agent tests: suites of policy tests run against a project's agents and apps.
// Reads top to bottom: how the latest runs went, pass rate over time, then the
// suites, their targets and every run.

const HEADER_TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-300";
const TH = "text-left font-medium px-3 py-2";
const TD = "px-3 py-2 align-top";

type Loaded<T> = { data: T | null; error: string | null; loading: boolean };
const initial = <T,>(): Loaded<T> => ({ data: null, error: null, loading: true });

function Tile({ label, value, help, tone }: { label: string; value: string; help: string; tone?: string }) {
	return (
		<div className="rounded-md border border-stone-200 p-3 dark:border-stone-700">
			<p className="text-xs text-stone-500 dark:text-stone-400">{label}</p>
			<p className={`mt-1 text-2xl font-semibold ${tone || "text-stone-900 dark:text-stone-100"}`}>{value}</p>
			<p className="text-xs text-stone-500 dark:text-stone-400">{help}</p>
		</div>
	);
}

function Empty({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
	return (
		<div className="flex flex-col items-center justify-center gap-2 rounded-md border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
			<FlaskConical className="size-7 text-stone-400" />
			<p className="font-medium text-stone-600 dark:text-stone-300">{title}</p>
			<p className="max-w-lg text-sm text-stone-500 dark:text-stone-400">{body}</p>
			{action}
		</div>
	);
}

function Failure({ message, onRetry }: { message: string; onRetry: () => void }) {
	const m = getMessage();
	return (
		<div className="flex items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
			<span>{message}</span>
			<Button size="sm" variant="outline" onClick={onRetry}>
				{m.AGENT_TESTS_RETRY}
			</Button>
		</div>
	);
}

function kindLabel(kind: string): string {
	const m = getMessage();
	if (kind === "http") return m.AGENT_TESTS_KIND_HTTP;
	if (kind === "gateway_agent") return m.AGENT_TESTS_KIND_GATEWAY;
	if (kind === "prompt") return m.AGENT_TESTS_KIND_PROMPT;
	return kind;
}

function triggerLabel(trigger: string): string {
	const m = getMessage();
	if (trigger === "schedule") return m.AGENT_TESTS_TRIGGER_SCHEDULE;
	if (trigger === "ci") return m.AGENT_TESTS_TRIGGER_CI;
	return m.AGENT_TESTS_TRIGGER_MANUAL;
}

export default function AgentTestsPage() {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const [summary, setSummary] = useState<Loaded<Summary>>(initial());
	const [suites, setSuites] = useState<Loaded<Suite[]>>(initial());
	const [targets, setTargets] = useState<Loaded<Target[]>>(initial());
	const [runs, setRuns] = useState<Loaded<RunRow[]>>(initial());
	const [library, setLibrary] = useState<LibrarySuite[]>([]);
	const [suiteDialog, setSuiteDialog] = useState<{ open: boolean; id: string | null }>({ open: false, id: null });
	const [targetDialog, setTargetDialog] = useState<{ open: boolean; target: Target | null }>({ open: false, target: null });
	const [confirm, setConfirm] = useState<{ kind: "suite" | "target"; id: string; name: string } | null>(null);
	const [starting, setStarting] = useState<string | null>(null);
	// SHIELD: agent tests red teaming — the control evidence links to ?tab=red-team.
	const [tab, setTab] = useState("suites");
	useEffect(() => {
		const wanted = new URLSearchParams(window.location.search).get("tab");
		if (wanted && ["suites", "targets", "runs", "red-team"].includes(wanted)) setTab(wanted);
	}, []);

	const load = useCallback(() => {
		const fetchInto = <T,>(url: string, set: (value: Loaded<T>) => void) => {
			set({ data: null, error: null, loading: true });
			api<T>(url).then((result) => set(result.ok ? { data: result.data, error: null, loading: false } : { data: null, error: result.err, loading: false }));
		};
		fetchInto<Summary>("/api/agent-tests/summary?days=30", setSummary);
		fetchInto<Suite[]>("/api/agent-tests/suites", setSuites);
		fetchInto<Target[]>("/api/agent-tests/targets", setTargets);
		fetchInto<RunRow[]>("/api/agent-tests/runs?limit=50", setRuns);
		api<LibrarySuite[]>("/api/agent-tests/library").then((result) => setLibrary(result.ok ? result.data : []));
	}, []);

	// A project or environment switch re-pings the data source; reload then.
	useEffect(() => {
		if (pingStatus !== "pending") load();
	}, [pingStatus, load]);

	// Looks again without blanking the page (polling, and after a red-team pass is queued).
	const refresh = useCallback(() => {
		api<Suite[]>("/api/agent-tests/suites").then((result) => result.ok && setSuites({ data: result.data, error: null, loading: false }));
		api<RunRow[]>("/api/agent-tests/runs?limit=50").then((result) => result.ok && setRuns({ data: result.data, error: null, loading: false }));
		api<Summary>("/api/agent-tests/summary?days=30").then((result) => result.ok && setSummary({ data: result.data, error: null, loading: false }));
	}, []);

	// While a run is queued or running, look again every few seconds.
	const active = useMemo(() => (suites.data || []).some((suite) => suite.activeRun), [suites.data]);
	useEffect(() => {
		if (!active) return;
		const timer = setInterval(refresh, 5000);
		return () => clearInterval(timer);
	}, [active, refresh]);

	const runNow = async (suite: Suite) => {
		setStarting(suite.id);
		const result = await api<{ id: string; created: boolean }>(`/api/agent-tests/suites/${encodeURIComponent(suite.id)}/run`, "POST");
		setStarting(null);
		if (!result.ok) {
			toast.error(result.err);
			return;
		}
		toast.success(result.data.created ? m.AGENT_TESTS_RUN_QUEUED : m.AGENT_TESTS_RUN_ALREADY_QUEUED);
		load();
	};

	const remove = async () => {
		if (!confirm) return;
		const url = confirm.kind === "suite" ? `/api/agent-tests/suites/${encodeURIComponent(confirm.id)}` : `/api/agent-tests/targets/${encodeURIComponent(confirm.id)}`;
		const result = await api(url, "DELETE");
		setConfirm(null);
		if (!result.ok) {
			toast.error(result.err);
			return;
		}
		toast.success(m.AGENT_TESTS_DELETED);
		load();
	};

	const facts = summary.data?.summary;
	const suiteRows = suites.data || [];
	const targetRows = targets.data || [];
	const runRows = runs.data || [];

	return (
		<div className="flex h-full w-full flex-col">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_MONITOR}
				title={m.FEATURE_AGENT_TESTS}
				description={m.AGENT_TESTS_DESCRIPTION}
				icon={<FlaskConical className="h-4 w-4" />}
				tone={HEADER_TONE}
				actions={
					<>
						<Button asChild size="sm" variant="ghost">
							<Link href="/evaluations">
								{m.AGENT_TESTS_SEE_EVALUATIONS}
								<ArrowUpRight className="ml-1 size-3.5" />
							</Link>
						</Button>
						<FeatureAccess access="agent_tests.manage" hideWhenDenied>
							<Button size="sm" variant="outline" onClick={() => setTargetDialog({ open: true, target: null })}>
								<Plus className="mr-2 size-3.5" />
								{m.AGENT_TESTS_ADD_TARGET}
							</Button>
						</FeatureAccess>
						<FeatureAccess access="agent_tests.manage" hideWhenDenied>
							<Button size="sm" onClick={() => setSuiteDialog({ open: true, id: null })}>
								<Plus className="mr-2 size-3.5" />
								{m.AGENT_TESTS_ADD_SUITE}
							</Button>
						</FeatureAccess>
					</>
				}
			/>

			<div className="flex h-full w-full flex-col gap-5 overflow-auto p-4">
				{summary.error ? (
					<Failure message={summary.error} onRetry={load} />
				) : (
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
						<Tile
							label={m.AGENT_TESTS_TILE_PASS_RATE}
							value={summary.loading ? "…" : percent(facts?.passRate)}
							help={m.AGENT_TESTS_TILE_PASS_RATE_HELP(facts?.tested || 0)}
							tone={facts?.passRate !== null && facts?.passRate !== undefined && facts.passRate < 1 ? "text-amber-700 dark:text-amber-300" : undefined}
						/>
						<Tile label={m.AGENT_TESTS_TILE_SUITES} value={summary.loading ? "…" : String(facts?.suites ?? 0)} help={m.AGENT_TESTS_TILE_SUITES_HELP} />
						<Tile
							label={m.AGENT_TESTS_TILE_REGRESSED}
							value={summary.loading ? "…" : String(facts?.regressed ?? 0)}
							help={m.AGENT_TESTS_TILE_REGRESSED_HELP}
							tone={facts?.regressed ? "text-red-700 dark:text-red-300" : undefined}
						/>
						<Tile label={m.AGENT_TESTS_TILE_LAST_RUN} value={summary.loading ? "…" : facts?.lastRunAt ? new Date(facts.lastRunAt).toLocaleDateString() : "—"} help={when(facts?.lastRunAt)} />
					</div>
				)}

				<section className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-700">
					<div>
						<h2 className="text-sm font-semibold text-stone-800 dark:text-stone-200">{m.AGENT_TESTS_CHART_TITLE}</h2>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_CHART_HELP}</p>
					</div>
					{summary.loading ? <p className="text-sm text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_LOADING}</p> : <PassRateChart series={summary.data?.series || []} />}
				</section>

				<Tabs value={tab} onValueChange={setTab}>
					<TabsList>
						<TabsTrigger value="suites">{m.AGENT_TESTS_TAB_SUITES(suiteRows.length)}</TabsTrigger>
						<TabsTrigger value="targets">{m.AGENT_TESTS_TAB_TARGETS(targetRows.length)}</TabsTrigger>
						<TabsTrigger value="runs">{m.AGENT_TESTS_TAB_RUNS}</TabsTrigger>
						<TabsTrigger value="red-team">{m.AGENT_TESTS_TAB_RED_TEAM}</TabsTrigger>
					</TabsList>

					<TabsContent value="suites">
						{suites.error ? (
							<Failure message={suites.error} onRetry={load} />
						) : suites.loading ? (
							<p className="text-sm text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_LOADING}</p>
						) : suiteRows.length === 0 ? (
							<Empty
								title={m.AGENT_TESTS_SUITES_EMPTY_TITLE}
								body={m.AGENT_TESTS_SUITES_EMPTY_BODY}
								action={
									<FeatureAccess access="agent_tests.manage" hideWhenDenied>
										<Button size="sm" onClick={() => setSuiteDialog({ open: true, id: null })}>
											{m.AGENT_TESTS_ADD_SUITE}
										</Button>
									</FeatureAccess>
								}
							/>
						) : (
							<div className="overflow-hidden rounded-md border border-stone-200 dark:border-stone-700">
								<table className="w-full text-sm">
									<thead className="bg-stone-50 text-stone-500 dark:bg-stone-900 dark:text-stone-400">
										<tr>
											<th className={TH}>{m.AGENT_TESTS_COL_SUITE}</th>
											<th className={TH}>{m.AGENT_TESTS_COL_TARGET}</th>
											<th className={TH}>{m.AGENT_TESTS_COL_SCHEDULE}</th>
											<th className={TH}>{m.AGENT_TESTS_COL_LATEST}</th>
											<th className={`${TH} text-right`}>{m.AGENT_TESTS_COL_ACTIONS}</th>
										</tr>
									</thead>
									<tbody>
										{suiteRows.map((suite) => (
											<tr key={suite.id} className="border-t border-stone-200 dark:border-stone-700">
												<td className={TD}>
													<p className="font-medium text-stone-800 dark:text-stone-200">{suite.name}</p>
													<p className="text-xs text-stone-500 dark:text-stone-400">{suite.description}</p>
												</td>
												<td className={TD}>
													{suite.target ? (
														<span className="text-stone-700 dark:text-stone-300">
															{suite.target.name} <span className="text-xs text-stone-500 dark:text-stone-400">· {kindLabel(suite.target.kind)}</span>
														</span>
													) : (
														<span className="text-xs text-amber-700 dark:text-amber-300">{m.AGENT_TESTS_NO_TARGET}</span>
													)}
												</td>
												<td className={TD}>
													{suite.schedule ? (
														<span className="font-mono text-xs text-stone-700 dark:text-stone-300" title={m.AGENT_TESTS_NEXT_RUN(when(suite.nextRunAt))}>
															{suite.schedule}
															{!suite.enabled ? ` · ${m.AGENT_TESTS_PAUSED}` : ""}
														</span>
													) : (
														<span className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_NO_SCHEDULE}</span>
													)}
												</td>
												<td className={TD}>
													<div className="flex flex-wrap items-center gap-1.5">
														{suite.activeRun ? (
															<StatusBadge status={suite.activeRun.status} />
														) : suite.latestRun ? (
															<Link href={`/agent-tests/runs/${suite.latestRun.id}`} className="flex items-center gap-1.5">
																<StatusBadge status={suite.latestRun.status} />
																<span className="text-xs text-stone-600 dark:text-stone-300">{percent(suite.latestRun.passRate)}</span>
															</Link>
														) : (
															<span className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_NEVER_RUN}</span>
														)}
														{!suite.activeRun && suite.latestRun ? <RegressionBadge count={suite.latestRun.regressions} /> : null}
													</div>
												</td>
												<td className={`${TD} text-right`}>
													<div className="flex justify-end gap-1">
														<FeatureAccess access="agent_tests.run" hideWhenDenied>
															<Button size="sm" variant="outline" disabled={!suite.target || !!suite.activeRun || starting === suite.id} onClick={() => runNow(suite)}>
																<Play className="mr-1 size-3.5" />
																{suite.activeRun ? m.AGENT_TESTS_RUNNING : m.AGENT_TESTS_RUN_NOW}
															</Button>
														</FeatureAccess>
														<FeatureAccess access="agent_tests.manage" hideWhenDenied>
															<Button size="icon" variant="ghost" className="size-8" aria-label={m.AGENT_TESTS_EDIT} onClick={() => setSuiteDialog({ open: true, id: suite.id })}>
																<Pencil className="size-3.5" />
															</Button>
															<Button size="icon" variant="ghost" className="size-8" aria-label={m.AGENT_TESTS_REMOVE} onClick={() => setConfirm({ kind: "suite", id: suite.id, name: suite.name })}>
																<Trash2 className="size-3.5" />
															</Button>
														</FeatureAccess>
													</div>
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
					</TabsContent>

					<TabsContent value="targets">
						{targets.error ? (
							<Failure message={targets.error} onRetry={load} />
						) : targets.loading ? (
							<p className="text-sm text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_LOADING}</p>
						) : targetRows.length === 0 ? (
							<Empty
								title={m.AGENT_TESTS_TARGETS_EMPTY_TITLE}
								body={m.AGENT_TESTS_TARGETS_EMPTY_BODY}
								action={
									<FeatureAccess access="agent_tests.manage" hideWhenDenied>
										<Button size="sm" onClick={() => setTargetDialog({ open: true, target: null })}>
											{m.AGENT_TESTS_ADD_TARGET}
										</Button>
									</FeatureAccess>
								}
							/>
						) : (
							<div className="overflow-hidden rounded-md border border-stone-200 dark:border-stone-700">
								<table className="w-full text-sm">
									<thead className="bg-stone-50 text-stone-500 dark:bg-stone-900 dark:text-stone-400">
										<tr>
											<th className={TH}>{m.AGENT_TESTS_COL_TARGET}</th>
											<th className={TH}>{m.AGENT_TESTS_COL_KIND}</th>
											<th className={TH}>{m.AGENT_TESTS_COL_DETAIL}</th>
											<th className={TH}>{m.AGENT_TESTS_COL_SUITES}</th>
											<th className={`${TH} text-right`}>{m.AGENT_TESTS_COL_ACTIONS}</th>
										</tr>
									</thead>
									<tbody>
										{targetRows.map((target) => (
											<tr key={target.id} className="border-t border-stone-200 dark:border-stone-700">
												<td className={`${TD} font-medium text-stone-800 dark:text-stone-200`}>{target.name}</td>
												<td className={TD}>{kindLabel(target.kind)}</td>
												<td className={`${TD} font-mono text-xs text-stone-600 dark:text-stone-300`}>
													{target.kind === "http"
														? target.settings.url
														: `${target.settings.model?.provider || ""}/${target.settings.model?.model || ""}`}
												</td>
												<td className={TD}>{target.suiteCount ?? 0}</td>
												<td className={`${TD} text-right`}>
													<FeatureAccess access="agent_tests.manage" hideWhenDenied>
														<div className="flex justify-end gap-1">
															<Button size="icon" variant="ghost" className="size-8" aria-label={m.AGENT_TESTS_EDIT} onClick={() => setTargetDialog({ open: true, target })}>
																<Pencil className="size-3.5" />
															</Button>
															<Button size="icon" variant="ghost" className="size-8" aria-label={m.AGENT_TESTS_REMOVE} onClick={() => setConfirm({ kind: "target", id: target.id, name: target.name })}>
																<Trash2 className="size-3.5" />
															</Button>
														</div>
													</FeatureAccess>
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
					</TabsContent>

					<TabsContent value="runs">
						{runs.error ? (
							<Failure message={runs.error} onRetry={load} />
						) : runs.loading ? (
							<p className="text-sm text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_LOADING}</p>
						) : runRows.length === 0 ? (
							<Empty title={m.AGENT_TESTS_RUNS_EMPTY_TITLE} body={m.AGENT_TESTS_RUNS_EMPTY_BODY} />
						) : (
							<div className="overflow-hidden rounded-md border border-stone-200 dark:border-stone-700">
								<table className="w-full text-sm">
									<thead className="bg-stone-50 text-stone-500 dark:bg-stone-900 dark:text-stone-400">
										<tr>
											<th className={TH}>{m.AGENT_TESTS_COL_SUITE}</th>
											<th className={TH}>{m.AGENT_TESTS_COL_STATUS}</th>
											<th className={`${TH} text-right`}>{m.AGENT_TESTS_PASS_RATE}</th>
											<th className={TH}>{m.AGENT_TESTS_COL_TRIGGER}</th>
											<th className={TH}>{m.AGENT_TESTS_COL_WHEN}</th>
											<th className={`${TH} text-right`}>{m.AGENT_TESTS_COL_COST}</th>
										</tr>
									</thead>
									<tbody>
										{runRows.map((run) => (
											<tr key={run.id} className="border-t border-stone-200 dark:border-stone-700">
												<td className={TD}>
													<Link href={`/agent-tests/runs/${run.id}`} className="font-medium text-stone-800 underline-offset-2 hover:underline dark:text-stone-200">
														{run.suite.name}
													</Link>
												</td>
												<td className={TD}>
													<div className="flex flex-wrap items-center gap-1.5">
														<StatusBadge status={run.status} />
														<RegressionBadge count={run.regressions} />
														{run.redTeam ? <RedTeamBadge /> : null}
													</div>
												</td>
												<td className={`${TD} text-right`}>
													{percent(run.passRate)}
													{run.total ? <span className="ml-1 text-xs text-stone-500 dark:text-stone-400">({run.passed}/{run.total})</span> : null}
												</td>
												<td className={TD}>
													{triggerLabel(run.trigger)}
													{run.ciContext?.commit ? <span className="ml-1 font-mono text-xs text-stone-500 dark:text-stone-400">{run.ciContext.commit.slice(0, 7)}</span> : null}
												</td>
												<td className={`${TD} text-xs text-stone-600 dark:text-stone-300`}>{when(run.finishedAt || run.startedAt || run.queuedAt)}</td>
												<td className={`${TD} text-right text-xs text-stone-600 dark:text-stone-300`}>
													{run.costUsd !== null ? `$${run.costUsd.toFixed(4)}` : run.tokens ? m.AGENT_TESTS_TOKENS(run.tokens) : "—"}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
					</TabsContent>
					<TabsContent value="red-team">
						{targets.error ? (
							<Failure message={targets.error} onRetry={load} />
						) : targets.loading || suites.loading ? (
							<p className="text-sm text-stone-500 dark:text-stone-400">{m.AGENT_TESTS_LOADING}</p>
						) : (
							<RedTeamPanel targets={targetRows} suites={suiteRows} onQueued={refresh} />
						)}
					</TabsContent>
				</Tabs>
			</div>

			<SuiteDialog
				open={suiteDialog.open}
				suiteId={suiteDialog.id}
				onOpenChange={(open) => setSuiteDialog((state) => ({ ...state, open }))}
				targets={targetRows}
				library={library}
				existingBuiltins={suiteRows.map((suite) => suite.builtinKey).filter((key): key is string => !!key)}
				onSaved={load}
			/>
			<TargetDialog open={targetDialog.open} target={targetDialog.target} onOpenChange={(open) => setTargetDialog((state) => ({ ...state, open }))} onSaved={load} />
			<AlertDialog open={!!confirm} onOpenChange={(open) => !open && setConfirm(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{confirm ? m.AGENT_TESTS_DELETE_TITLE(confirm.name) : ""}</AlertDialogTitle>
						<AlertDialogDescription>{confirm?.kind === "suite" ? m.AGENT_TESTS_DELETE_SUITE_BODY : m.AGENT_TESTS_DELETE_TARGET_BODY}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.AGENT_TESTS_CANCEL}</AlertDialogCancel>
						<AlertDialogAction onClick={remove}>{m.AGENT_TESTS_REMOVE}</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
