"use client";

/**
 * SHIELD: Costs → Repositories — what each git repository costs.
 *
 * Per repository: AI coding-tool spend in it, the model usage of the apps
 * built from it and their compute, a total of those three, and AI code rework
 * time beside it (never added in). An Unattributed row holds what no
 * repository carries, so each column adds up to the figure it splits; the
 * footer says which figure and whether it does. Below, each Shield360 project
 * and environment's cost ledger for the same period
 * (lib/platform/finance/repo-cost). Finance page: no links into Engineering.
 */

import { Fragment, useCallback, useEffect } from "react";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, ValueTile } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { RepoCostBasis, RepoCostReport, RepoCostRow } from "@/lib/platform/finance/repo-cost/shared";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const TH = "px-3 py-2 text-left font-medium";
const TH_NUM = "px-3 py-2 text-right font-medium";
const TD = "px-3 py-1.5";
const TD_NUM = "px-3 py-1.5 text-right tabular-nums";

function money(value: number, currency = "USD"): string {
	const abs = Math.abs(value);
	const digits = abs >= 100 ? 0 : abs >= 1 ? 2 : abs > 0 && abs < 0.01 ? 4 : 2;
	return value.toLocaleString("en-US", { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function day(iso: string): string {
	const d = new Date(iso);
	return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const BASIS_TONE: Record<RepoCostBasis, string> = {
	billed: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300",
	list_price: "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300",
	estimated: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300",
};

export function BasisTag({ basis }: { basis: RepoCostBasis }) {
	const m = getMessage();
	const label = basis === "billed" ? m.REPO_COSTS_BASIS_BILLED : basis === "list_price" ? m.REPO_COSTS_BASIS_LIST_PRICE : m.REPO_COSTS_BASIS_ESTIMATED;
	return <span className={`ml-1 inline-block rounded border px-1 py-px text-[10px] font-medium ${BASIS_TONE[basis]}`}>{label}</span>;
}

function Unavailable() {
	return <span className="text-xs text-stone-400 dark:text-stone-500">{getMessage().REPO_COSTS_UNAVAILABLE}</span>;
}

function ReworkCell({ row, report }: { row: RepoCostRow; report: RepoCostReport }) {
	const m = getMessage();
	if (report.sources.rework === "no_access") return <span className="text-xs text-stone-400 dark:text-stone-500">{m.REPO_COSTS_REWORK_NO_ACCESS}</span>;
	if (report.sources.rework === "unavailable") return <Unavailable />;
	if (!row.rework) return <span className="text-stone-400 dark:text-stone-500">—</span>;
	const hours = m.REPO_COSTS_REWORK_HOURS(row.rework.hours.toLocaleString("en-US"));
	return (
		<span title={m.REPO_COSTS_REWORK_NOT_IN_TOTAL}>
			{row.rework.cost === null ? hours : `${money(row.rework.cost, report.currency)} · ${hours}`}
		</span>
	);
}

export default function RepoCosts() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<RepoCostReport>();

	const load = useCallback(() => {
		fireRequest({
			body: JSON.stringify(getFilterParamsForDashboard(filter)),
			requestType: "POST",
			url: "/api/costs/repositories",
			responseDataKey: "data",
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter.timeLimit.start, filter.timeLimit.end]);

	useEffect(() => {
		if (pingStatus !== "pending") load();
	}, [pingStatus, load]);

	if (error && !data) {
		return (
			<div className="flex flex-col items-start gap-2 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300">
				<p>{typeof error === "string" && error ? error : m.REPO_COSTS_LOAD_FAILED}</p>
				<button
					type="button"
					onClick={load}
					className="rounded-md border border-red-300 px-2.5 py-1 text-xs font-medium hover:bg-red-100 dark:border-red-800 dark:hover:bg-red-900/40"
				>
					{m.REPO_COSTS_RETRY}
				</button>
			</div>
		);
	}
	if (!data) return <IntermediateState type={isLoading || !isFetched ? "loading" : "nodata"} />;

	const c = data.currency;
	const s = data.sources;
	const cell = (available: boolean, value: number) => (available ? money(value, c) : <Unavailable />);
	const nothing = data.rows.length === 0;

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-3">
				<p className="max-w-4xl text-sm text-stone-600 dark:text-stone-300">{m.REPO_COSTS_INTRO}</p>
				{isLoading ? <IntermediateState type="loading" classNames="w-auto p-0" /> : null}
			</div>

			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
				<ValueTile href="#repo-table" label={`${m.REPO_COSTS_COL_TOTAL} · ${m.REPO_COSTS_BASIS_ESTIMATED}`} value={money(data.totals.total, c)} hint={m.REPO_COSTS_TOTAL_ROW} />
				<ValueTile href="#repo-table" label={`${m.REPO_COSTS_COL_CODING_AGENTS} · ${m.REPO_COSTS_BASIS_ESTIMATED}`} value={s.codingAgents === "available" ? money(data.totals.codingAgents, c) : "—"} hint={m.REPO_COSTS_LIST_PRICE(money(data.totals.codingAgentsListPrice, c))} />
				<ValueTile href="#repo-table" label={`${m.REPO_COSTS_COL_RUNTIME} · ${m.REPO_COSTS_BASIS_ESTIMATED}`} value={s.runtime === "available" ? money(data.totals.runtime, c) : "—"} />
				<ValueTile href="#repo-table" label={`${m.REPO_COSTS_COL_COMPUTE} · ${m.REPO_COSTS_BASIS_ESTIMATED}`} value={s.compute === "available" ? money(data.totals.compute, c) : "—"} />
			</div>

			{s.appRepositories === "unavailable" || data.reworkNeedsRate ? (
				<div className="flex flex-col gap-1 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300">
					{s.appRepositories === "unavailable" ? <p>{m.REPO_COSTS_APP_REPOS_UNAVAILABLE}</p> : null}
					{data.reworkNeedsRate ? <p>{m.REPO_COSTS_REWORK_NEEDS_RATE}</p> : null}
				</div>
			) : null}

			<Panel id="repo-table" title={m.REPO_COSTS_TABLE_TITLE}>
				{nothing ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.REPO_COSTS_EMPTY}</p>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full text-sm">
							<thead className="text-xs text-stone-500 dark:text-stone-400">
								<tr className="border-b border-stone-200 dark:border-stone-800">
									<th className={TH}>{m.REPO_COSTS_COL_REPOSITORY}</th>
									<th className={TH_NUM}>
										{m.REPO_COSTS_COL_CODING_AGENTS}
										<BasisTag basis="estimated" />
									</th>
									<th className={TH_NUM}>
										{m.REPO_COSTS_COL_RUNTIME}
										<BasisTag basis="estimated" />
									</th>
									<th className={TH_NUM}>
										{m.REPO_COSTS_COL_COMPUTE}
										<BasisTag basis="estimated" />
									</th>
									<th className={TH_NUM}>
										{m.REPO_COSTS_COL_TOTAL}
										<BasisTag basis="estimated" />
									</th>
									<th className={TH_NUM} title={m.REPO_COSTS_REWORK_NOT_IN_TOTAL}>
										{m.REPO_COSTS_COL_REWORK}
										<BasisTag basis="estimated" />
									</th>
								</tr>
							</thead>
							<tbody>
								{data.rows.map((row) => (
									<tr key={row.key || "unattributed"} className="border-b border-stone-100 align-top dark:border-stone-800/60">
										<td className={TD}>
											{row.unattributed ? (
												<span className="italic text-stone-600 dark:text-stone-300" title={m.REPO_COSTS_UNATTRIBUTED_HINT}>
													{m.REPO_COSTS_UNATTRIBUTED}
												</span>
											) : (
												<span className="font-medium text-stone-900 dark:text-stone-100" title={row.key}>
													{row.label}
												</span>
											)}
											{row.apps.length ? <div className="text-xs text-stone-500 dark:text-stone-400">{m.REPO_COSTS_APPS(row.apps.join(", "))}</div> : null}
										</td>
										<td className={TD_NUM}>
											{cell(s.codingAgents === "available", row.codingAgents)}
											{s.codingAgents === "available" && row.codingAgentsListPrice ? (
												<div className="text-xs text-stone-500 dark:text-stone-400">{m.REPO_COSTS_LIST_PRICE(money(row.codingAgentsListPrice, c))}</div>
											) : null}
										</td>
										<td className={TD_NUM}>{cell(s.runtime === "available", row.runtime)}</td>
										<td className={TD_NUM}>{cell(s.compute === "available", row.compute)}</td>
										<td className={`${TD_NUM} font-medium`}>{money(row.total, c)}</td>
										<td className={TD_NUM}>
											<ReworkCell row={row} report={data} />
										</td>
									</tr>
								))}
							</tbody>
							<tfoot>
								<tr className="text-xs font-medium text-stone-700 dark:text-stone-200">
									<td className={TD}>{m.REPO_COSTS_TOTAL_ROW}</td>
									<td className={TD_NUM}>{money(data.totals.codingAgents, c)}</td>
									<td className={TD_NUM}>{money(data.totals.runtime, c)}</td>
									<td className={TD_NUM}>{money(data.totals.compute, c)}</td>
									<td className={TD_NUM}>{money(data.totals.total, c)}</td>
									<td className={TD_NUM}>
										{s.rework === "available"
											? data.totals.reworkCost === null
												? m.REPO_COSTS_REWORK_HOURS(data.totals.reworkHours.toLocaleString("en-US"))
												: money(data.totals.reworkCost, c)
											: "—"}
									</td>
								</tr>
							</tfoot>
						</table>
					</div>
				)}
			</Panel>

			<Panel title={m.REPO_COSTS_RECONCILE_TITLE}>
				<ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-stone-600 dark:text-stone-300">
					{data.reconcile.spendReportBilled !== null ? (
						<li>
							{m.REPO_COSTS_RECONCILE_CODING(money(data.reconcile.spendReportBilled, c))}
							{data.reconcile.checks.codingAgents ? null : <span className="ml-1 text-red-600 dark:text-red-400">{m.REPO_COSTS_RECONCILE_MISMATCH}</span>}
						</li>
					) : null}
					{data.reconcile.applicationUsage !== null ? (
						<li>
							{m.REPO_COSTS_RECONCILE_RUNTIME(money(data.reconcile.applicationUsage, c))}
							{data.reconcile.checks.runtime ? null : <span className="ml-1 text-red-600 dark:text-red-400">{m.REPO_COSTS_RECONCILE_MISMATCH}</span>}
						</li>
					) : null}
					{data.reconcile.computeTotal !== null ? (
						<li>
							{m.REPO_COSTS_RECONCILE_COMPUTE(money(data.reconcile.computeTotal, c))}
							{data.reconcile.checks.compute ? null : <span className="ml-1 text-red-600 dark:text-red-400">{m.REPO_COSTS_RECONCILE_MISMATCH}</span>}
						</li>
					) : null}
					{data.reconcile.ledgerTotal !== null && data.reconcile.ledgerEstimated !== null ? (
						<li>{m.REPO_COSTS_RECONCILE_LEDGER(money(data.reconcile.ledgerTotal, c), money(data.reconcile.ledgerEstimated, c))}</li>
					) : null}
					<li>{m.REPO_COSTS_SOURCE_CODING_AGENTS}</li>
					<li>{m.REPO_COSTS_SOURCE_RUNTIME}</li>
					<li>{m.REPO_COSTS_SOURCE_COMPUTE}</li>
					{data.computeWindow ? <li>{m.REPO_COSTS_COMPUTE_WINDOW(day(data.computeWindow.start), day(data.computeWindow.end))}</li> : null}
					<li>{m.REPO_COSTS_SOURCE_APPS(data.appRepositoryHours)}</li>
					<li>
						{m.REPO_COSTS_SOURCE_REWORK} {m.REPO_COSTS_REWORK_NOT_IN_TOTAL}
					</li>
				</ul>
			</Panel>

			<Panel title={m.REPO_COSTS_PROJECTS_TITLE}>
				{!data.projects.available ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">
						{data.projects.reason === "no_permission" ? m.REPO_COSTS_PROJECTS_NO_PERMISSION : m.REPO_COSTS_PROJECTS_UNAVAILABLE}
					</p>
				) : (
					<div className="flex flex-col gap-2">
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.REPO_COSTS_PROJECTS_HINT}</p>
						<div className="overflow-x-auto">
							<table className="w-full text-sm">
								<thead className="text-xs text-stone-500 dark:text-stone-400">
									<tr className="border-b border-stone-200 dark:border-stone-800">
										<th className={TH}>{m.REPO_COSTS_COL_PROJECT}</th>
										<th className={TH_NUM}>{m.REPO_COSTS_COL_SPEND}</th>
										<th className={TH_NUM}>
											{m.REPO_COSTS_COL_ESTIMATED}
											<BasisTag basis="estimated" />
										</th>
									</tr>
								</thead>
								<tbody>
									{data.projects.rows.map((p) => (
										<Fragment key={p.projectId ?? p.projectName}>
											<tr className="border-b border-stone-100 dark:border-stone-800/60">
												<td className={`${TD} font-medium text-stone-900 dark:text-stone-100`}>{p.projectName}</td>
												<td className={`${TD_NUM} font-medium`}>{money(p.total, c)}</td>
												<td className={TD_NUM}>{money(p.estimated, c)}</td>
											</tr>
											{p.environments.map((e) => (
												<tr key={e.tenantId} className="border-b border-stone-100 text-xs text-stone-600 dark:border-stone-800/60 dark:text-stone-300">
													<td className={`${TD} pl-8`}>
														{e.environment}
														{e.current ? <span className="ml-1 text-stone-400 dark:text-stone-500">({m.REPO_COSTS_CURRENT})</span> : null}
													</td>
													<td className={TD_NUM}>{money(e.total, c)}</td>
													<td className={TD_NUM}>{money(e.estimated, c)}</td>
												</tr>
											))}
										</Fragment>
									))}
								</tbody>
							</table>
						</div>
						{data.projects.skipped > 0 ? <p className="text-xs text-amber-700 dark:text-amber-300">{m.REPO_COSTS_PROJECTS_SKIPPED(data.projects.skipped)}</p> : null}
					</div>
				)}
			</Panel>
		</div>
	);
}
