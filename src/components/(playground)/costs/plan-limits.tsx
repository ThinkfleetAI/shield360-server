"use client";

import { useEffect } from "react";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { planLabel } from "@/components/(playground)/costs/tool-label";
import type { PlanAccountStatus, PlanStatus, PlanWindowStatus } from "@/lib/platform/ai-plan/status";

// SHIELD: Claude plan limits and extra usage per account, and the plan-usage
// health of each Claude Code machine. Figures are as of Claude Code's last
// fetch; past the stale threshold they are marked so, not shown as current.

function money(value: number, currency: string) {
	return `${currency === "USD" || !currency ? "$" : ""}${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency && currency !== "USD" ? ` ${currency}` : ""}`;
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function WindowCell({ window }: { window: PlanWindowStatus }) {
	const m = getMessage();
	if (!window) return <span className="text-stone-400 dark:text-stone-500">{m.PLAN_LIMITS_NOT_REPORTED}</span>;
	return (
		<div className="flex flex-col">
			{window.reached ? (
				<span className="w-fit rounded-sm bg-red-100 px-1.5 py-px text-xs font-medium text-red-800 dark:bg-red-950 dark:text-red-300">{m.PLAN_LIMITS_REACHED}</span>
			) : (
				<span>{m.PLAN_LIMITS_USED(`${Math.round(window.utilization)}%`)}</span>
			)}
			{window.resetsAt ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.PLAN_LIMITS_RESETS(when(window.resetsAt))}</span> : null}
		</div>
	);
}

function ExtraCell({ account }: { account: PlanAccountStatus }) {
	const m = getMessage();
	const e = account.extra;
	if (e.status !== "ok") return <span className="text-stone-400 dark:text-stone-500">{e.status ? m.PLAN_LIMITS_EXTRA_UNREADABLE : m.PLAN_LIMITS_NOT_REPORTED}</span>;
	return (
		<div className="flex flex-col">
			<span>
				<span className="font-medium text-stone-900 dark:text-stone-100">{e.usedThisMonth === null ? "—" : money(e.usedThisMonth, e.currency)}</span>{" "}
				{e.monthlyLimit ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.PLAN_LIMITS_CAP(money(e.monthlyLimit, e.currency))}</span> : null}
			</span>
			<span className="text-xs text-stone-500 dark:text-stone-400">
				{e.enabled === false ? m.PLAN_LIMITS_EXTRA_OFF : e.enabled ? m.PLAN_LIMITS_EXTRA_ON : m.PLAN_LIMITS_NOT_REPORTED}
				{e.capReached ? <span className="ml-1 font-medium text-amber-700 dark:text-amber-400">· {m.PLAN_LIMITS_CAP_REACHED}</span> : null}
			</span>
			{e.monthBasis === "calendar" ? <span className="text-[11px] text-stone-400 dark:text-stone-500">{m.PLAN_LIMITS_CALENDAR}</span> : null}
		</div>
	);
}

export default function PlanLimits() {
	const m = getMessage();
	const { data, error, fireRequest, isLoading, isFetched } = useFetchWrapper<PlanStatus>();

	useEffect(() => {
		fireRequest({ requestType: "GET", url: "/api/subscriptions/plan-usage" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	let body: React.ReactNode;
	if (error) body = <p className="text-sm text-red-700 dark:text-red-400">{m.PLAN_LIMITS_FAILED}</p>;
	else if (isLoading || !isFetched) body = <IntermediateState type="loading" classNames="h-16" />;
	else if (!data || (!data.accounts.length && !data.machines.length)) body = <p className="text-sm text-stone-500 dark:text-stone-400">{m.PLAN_LIMITS_EMPTY}</p>;
	else
		body = (
			<>
				{data.accounts.length ? (
					<div className="overflow-x-auto">
						<table className="w-full text-left text-sm">
							<thead className="text-xs text-stone-500 dark:text-stone-400">
								<tr>
									<th className="py-1.5 pr-3 font-medium">{m.PLAN_LIMITS_COL_PERSON}</th>
									<th className="py-1.5 pr-3 font-medium">{m.PLAN_LIMITS_COL_PLAN}</th>
									<th className="py-1.5 pr-3 font-medium">{m.PLAN_LIMITS_COL_FIVE_HOUR}</th>
									<th className="py-1.5 pr-3 font-medium">{m.PLAN_LIMITS_COL_WEEKLY}</th>
									<th className="py-1.5 pr-3 font-medium">{m.PLAN_LIMITS_COL_EXTRA}</th>
									<th className="py-1.5 font-medium">{m.PLAN_LIMITS_COL_AS_OF}</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-stone-100 text-stone-700 dark:divide-stone-800 dark:text-stone-300">
								{data.accounts.map((a) => (
									<tr key={a.account} className={a.stale ? "opacity-70" : ""}>
										<td className="py-2 pr-3 align-top">
											<div className="font-medium text-stone-900 dark:text-stone-100">{a.userName || "—"}</div>
											<div className="text-xs text-stone-500 dark:text-stone-400" title={a.hosts.join(", ")}>
												{m.PLAN_LIMITS_MACHINES(a.hosts.length)}
											</div>
										</td>
										<td className="py-2 pr-3 align-top">
											<div>{planLabel(a.plan) || a.plan || "—"}</div>
											{a.tier ? <div className="text-xs text-stone-500 dark:text-stone-400">{a.tier}</div> : null}
										</td>
										<td className="py-2 pr-3 align-top">
											<WindowCell window={a.fiveHour} />
										</td>
										<td className="py-2 pr-3 align-top">
											<WindowCell window={a.sevenDay} />
										</td>
										<td className="py-2 pr-3 align-top">
											<ExtraCell account={a} />
										</td>
										<td className="py-2 align-top text-xs">
											<div>{when(a.asOf)}</div>
											{a.stale ? <div className="mt-0.5 max-w-56 text-amber-700 dark:text-amber-400">{m.PLAN_LIMITS_STALE(data.staleAfterHours)}</div> : null}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				) : (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.PLAN_LIMITS_EMPTY}</p>
				)}
				{data.machines.length ? (
					<details className="text-sm">
						<summary className="cursor-pointer text-xs font-medium text-stone-600 dark:text-stone-300">{m.PLAN_LIMITS_HEALTH_TITLE}</summary>
						<ul className="mt-2 flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
							{data.machines.map((machine) => (
								<li key={`${machine.userName}|${machine.hostName}`} className="flex flex-wrap gap-x-2">
									<span className="font-medium">{machine.userName}</span>
									<span className="text-stone-500 dark:text-stone-400">{machine.hostName}</span>
									<span className={machine.status === "ok" ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}>
										{m.PLAN_LIMITS_HEALTH[machine.status] ?? machine.status}
									</span>
								</li>
							))}
						</ul>
						<p className="mt-1 text-[11px] text-stone-400 dark:text-stone-500">{m.PLAN_LIMITS_HEALTH_NOTE}</p>
					</details>
				) : null}
				<p className="text-[11px] text-stone-400 dark:text-stone-500">{m.PLAN_LIMITS_SOURCE}</p>
			</>
		);

	return (
		<section className="flex flex-col gap-2 rounded-md border border-stone-200 p-4 dark:border-stone-800">
			<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.PLAN_LIMITS_TITLE}</h3>
			<p className="max-w-3xl text-xs text-stone-500 dark:text-stone-400">{m.PLAN_LIMITS_INTRO}</p>
			{body}
		</section>
	);
}
