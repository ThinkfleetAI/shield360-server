"use client";

/**
 * Finance.
 *
 * The CFO's view of AI spend, laid out like Compliance's overview: a parent
 * page whose every figure is its child page's own, with a link to that page
 * and the working behind it. Built on the cost ledger, which is the same
 * total Home, Costs and Executive show.
 */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Download, Landmark } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel } from "@/components/(playground)/compliance/parts";
import FinanceWorking, { BasisTag, money } from "@/components/(playground)/finance/finance-working";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { FinanceLedger, LedgerPart } from "@/lib/platform/finance/ledger";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const HEADER_TONE = "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300";

type BudgetList = { budgets: { enabled: boolean; status: string }[] };
type CodeReport = { currency: string; findings: unknown[]; savings: { monthlyLow: number; monthlyHigh: number } };

type Working = { tile: string; only?: LedgerPart["key"][] } | null;

function FinanceTile({
	label,
	value,
	hint,
	href,
	working,
	open,
	onToggle,
	tone,
}: {
	label: string;
	value: string;
	hint: React.ReactNode;
	href: string;
	working: boolean;
	open: boolean;
	onToggle: () => void;
	tone?: string;
}) {
	const m = getMessage();
	return (
		<div className={`flex flex-col rounded-lg border bg-white p-4 dark:bg-stone-900 ${open ? "border-sky-300 dark:border-sky-800" : "border-stone-200 dark:border-stone-800"}`}>
			<div className="flex items-start justify-between gap-2">
				<div className="text-xs font-medium text-stone-500 dark:text-stone-400">{label}</div>
				<Link href={href} className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-400" aria-label={`${m.FINANCE_OPEN}: ${label}`}>
					{m.FINANCE_OPEN}
					<ArrowRight className="h-3 w-3" />
				</Link>
			</div>
			<div className={`mt-1 text-2xl font-semibold tabular-nums ${tone || "text-stone-900 dark:text-stone-100"}`}>{value}</div>
			<div className="mt-1 flex-1 text-xs text-stone-500 dark:text-stone-400">{hint}</div>
			{working ? (
				<button type="button" onClick={onToggle} aria-expanded={open} className="mt-2 self-start text-xs font-medium text-sky-700 underline-offset-2 hover:underline dark:text-sky-400">
					{open ? m.FINANCE_HIDE_HOW : m.FINANCE_HOW}
				</button>
			) : null}
		</div>
	);
}

/** SHIELD: an estimate split (by app, by customer): the amount and the part the total counts. */
function SplitRows({ rows, currency, empty, unnamed, note, limit }: { rows: { key: string; label: string; amount: number; estimated: number }[]; currency: string; empty: string; unnamed: string; note: string; limit?: number }) {
	const m = getMessage();
	if (!rows.length) return <p className="text-sm text-stone-500 dark:text-stone-400">{empty}</p>;
	const shown = limit ? rows.slice(0, limit) : rows;
	return (
		<>
			<table className="w-full text-sm">
				<thead className="text-xs text-stone-500 dark:text-stone-400">
					<tr>
						<th className="py-1.5 text-left font-medium">{m.FINANCE_COL_NAME}</th>
						<th className="py-1.5 text-right font-medium">{m.FINANCE_COL_AMOUNT}</th>
						<th className="py-1.5 text-right font-medium">{m.FINANCE_COL_COUNTED}</th>
					</tr>
				</thead>
				<tbody>
					{shown.map((row) => (
						<tr key={row.key} className="border-t border-stone-100 dark:border-stone-800">
							<td className="max-w-56 truncate py-1.5" title={row.label || unnamed}>
								{row.label || unnamed}
							</td>
							<td className="py-1.5 text-right tabular-nums">{money(row.amount, currency)}</td>
							<td className="py-1.5 text-right tabular-nums text-amber-700 dark:text-amber-300">{row.estimated ? money(row.estimated, currency) : ""}</td>
						</tr>
					))}
				</tbody>
			</table>
			{rows.length > shown.length ? <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{m.FINANCE_MORE_ROWS(rows.length - shown.length)}</p> : null}
			<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{note}</p>
		</>
	);
}

function exportHref(ledger: FinanceLedger, format: "pdf" | "csv") {
	const q = new URLSearchParams({ format, start: ledger.window.start, end: ledger.window.end, tz: ledger.window.zone });
	return `/api/finance/export?${q.toString()}`;
}

export default function FinanceOverview() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const ledgerReq = useFetchWrapper<FinanceLedger>();
	const budgetsReq = useFetchWrapper<BudgetList>();
	const codeReq = useFetchWrapper<CodeReport>();
	const [working, setWorking] = useState<Working>(null);

	const load = useCallback(() => {
		const body = JSON.stringify(getFilterParamsForDashboard(filter));
		ledgerReq.fireRequest({ body, requestType: "POST", url: "/api/finance/ledger", responseDataKey: "data" });
		// The child pages' own figures, read from their own routes, so each tile matches its page.
		budgetsReq.fireRequest({ requestType: "GET", url: "/api/budgets", responseDataKey: "data" });
		codeReq.fireRequest({ body: JSON.stringify({ ...getFilterParamsForDashboard(filter), service: "" }), requestType: "POST", url: "/api/costs/code", responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter.timeLimit.start, filter.timeLimit.end]);

	useEffect(() => {
		if (pingStatus !== "pending") load();
	}, [pingStatus, load]);

	const ledger = ledgerReq.data;
	const toggle = (tile: string, only?: LedgerPart["key"][]) => setWorking((w) => (w?.tile === tile ? null : { tile, only }));

	let body: React.ReactNode;
	if (ledgerReq.error && !ledger) {
		body = (
			<div className="flex flex-col items-start gap-2 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300">
				<p>{m.FINANCE_LOAD_FAILED}</p>
				<button type="button" onClick={load} className="rounded-md border border-red-300 px-2.5 py-1 text-xs font-medium hover:bg-red-100 dark:border-red-800 dark:hover:bg-red-900/40">
					{m.FINANCE_RETRY}
				</button>
			</div>
		);
	} else if (!ledger) {
		body = <IntermediateState type={ledgerReq.isLoading || !ledgerReq.isFetched ? "loading" : "nodata"} />;
	} else {
		const c = ledger.currency;
		const change =
			ledger.previousTotal && ledger.previousTotal > 0
				? m.FINANCE_TILE_SPEND_CHANGE(`${ledger.total >= ledger.previousTotal ? "+" : ""}${(((ledger.total - ledger.previousTotal) / ledger.previousTotal) * 100).toFixed(1)}%`, money(ledger.previousTotal, c))
				: m.FINANCE_TILE_SPEND_NO_PREVIOUS;
		const budgets = (budgetsReq.data?.budgets ?? []).filter((b) => b.enabled);
		const atRisk = budgets.filter((b) => b.status === "over" || b.status === "at_risk").length;
		const code = codeReq.data;
		const findings = code?.findings?.length ?? 0;
		const savings = code && findings ? `${money(code.savings.monthlyLow, c)}–${money(code.savings.monthlyHigh, c)}` : money(0, c);
		const waste = ledger.waste.unassignedSeatCost;

		body = (
			<>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
					<FinanceTile label={m.FINANCE_TILE_SPEND} value={money(ledger.total, c)} hint={change} href="/costs" working open={working?.tile === "spend"} onToggle={() => toggle("spend")} />
					<FinanceTile
						label={m.FINANCE_TILE_BILLED}
						value={`${(ledger.billedShare * 100).toFixed(1)}%`}
						hint={m.FINANCE_TILE_BILLED_HINT(money(ledger.estimated, c))}
						href="/costs?tab=reconcile"
						working
						open={working?.tile === "billed"}
						onToggle={() => toggle("billed", ledger.estimated > 0 ? ["estimated"] : ["api", "cloud", "charges"])}
						tone={ledger.estimated > 0 ? "text-amber-700 dark:text-amber-300" : undefined}
					/>
					<FinanceTile
						label={m.FINANCE_TILE_BUDGET}
						value={budgets.length ? `${atRisk} / ${budgets.length}` : "—"}
						hint={budgetsReq.isLoading && !budgetsReq.data ? "…" : m.FINANCE_TILE_BUDGET_HINT(atRisk, budgets.length)}
						href="/costs?tab=budgets"
						working={false}
						open={false}
						onToggle={() => undefined}
						tone={atRisk ? "text-red-700 dark:text-red-300" : undefined}
					/>
					<FinanceTile
						label={m.FINANCE_TILE_WASTE}
						value={money(waste, c)}
						hint={m.FINANCE_TILE_WASTE_HINT(money(waste, c), ledger.waste.idleSeats)}
						href="/costs?tab=subscriptions"
						working
						open={working?.tile === "waste"}
						onToggle={() => toggle("waste", ["seats"])}
						tone={waste > 0 ? "text-amber-700 dark:text-amber-300" : undefined}
					/>
					<FinanceTile
						label={m.FINANCE_TILE_SAVINGS}
						value={codeReq.isLoading && !code ? "…" : savings}
						hint={findings ? m.FINANCE_TILE_SAVINGS_HINT(findings) : m.FINANCE_TILE_SAVINGS_NONE}
						href="/costs?tab=code"
						working={false}
						open={false}
						onToggle={() => undefined}
						tone={findings ? "text-emerald-700 dark:text-emerald-300" : undefined}
					/>
					<FinanceTile
						label={m.FINANCE_TILE_PLAN_VALUE}
						value={money(ledger.planValue.covered + ledger.planValue.untracked, c)}
						hint={m.FINANCE_TILE_PLAN_VALUE_HINT(money(ledger.planValue.seatCost, c))}
						href="/costs"
						working={false}
						open={false}
						onToggle={() => undefined}
					/>
				</div>

				{working ? <FinanceWorking ledger={ledger} only={working.only} /> : null}

				<div className="grid gap-4 lg:grid-cols-2">
					<Panel title={m.FINANCE_SECTION_COMPOSITION}>
						{ledger.parts.length ? (
							<table className="w-full text-sm">
								<thead className="text-xs text-stone-500 dark:text-stone-400">
									<tr>
										<th className="py-1.5 text-left font-medium">{m.FINANCE_COL_PART}</th>
										<th className="py-1.5 text-left font-medium">{m.FINANCE_COL_BASIS}</th>
										<th className="py-1.5 text-right font-medium">{m.FINANCE_COL_AMOUNT}</th>
										<th className="py-1.5 text-right font-medium">{m.FINANCE_COL_SHARE}</th>
									</tr>
								</thead>
								<tbody>
									{ledger.parts.map((p) => (
										<tr key={p.key} className="border-t border-stone-100 dark:border-stone-800">
											<td className="py-1.5">
												<Link href={p.href} className="text-stone-900 hover:underline dark:text-stone-100">
													{m.FINANCE_PART_LABELS[p.key]}
												</Link>
											</td>
											<td className="py-1.5">
												<BasisTag basis={p.basis} />
											</td>
											<td className="py-1.5 text-right tabular-nums">{money(p.amount, c)}</td>
											<td className="py-1.5 text-right tabular-nums text-stone-500 dark:text-stone-400">{ledger.total ? `${((p.amount / ledger.total) * 100).toFixed(1)}%` : ""}</td>
										</tr>
									))}
								</tbody>
							</table>
						) : (
							<p className="text-sm text-stone-500 dark:text-stone-400">{m.FINANCE_NO_PARTS}</p>
						)}
					</Panel>

					<Panel title={m.FINANCE_SECTION_VENDORS} actions={<Link href="/costs?tab=reconcile" className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-400">{m.FINANCE_OPEN}<ArrowRight className="h-3 w-3" /></Link>}>
						{ledger.byVendor.length ? (
							<table className="w-full text-sm">
								<thead className="text-xs text-stone-500 dark:text-stone-400">
									<tr>
										<th className="py-1.5 text-left font-medium">{m.FINANCE_COL_VENDOR}</th>
										<th className="py-1.5 text-right font-medium">{m.FINANCE_COL_AMOUNT}</th>
										<th className="py-1.5 text-right font-medium">{m.FINANCE_COL_ESTIMATED}</th>
									</tr>
								</thead>
								<tbody>
									{ledger.byVendor.map((v) => (
										<tr key={v.key} className="border-t border-stone-100 dark:border-stone-800">
											<td className="py-1.5 capitalize">{v.label}</td>
											<td className="py-1.5 text-right tabular-nums">{money(v.amount, c)}</td>
											<td className="py-1.5 text-right tabular-nums text-amber-700 dark:text-amber-300">{v.estimated ? money(v.estimated, c) : ""}</td>
										</tr>
									))}
								</tbody>
							</table>
						) : (
							<p className="text-sm text-stone-500 dark:text-stone-400">{m.FINANCE_NO_PARTS}</p>
						)}
					</Panel>

					{/* SHIELD: cost per app and per end customer — estimates from the apps' traces, not splits of the total. */}
					<Panel title={m.FINANCE_SECTION_APPS} actions={<Link href="/costs?tab=apps" className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-400">{m.FINANCE_OPEN}<ArrowRight className="h-3 w-3" /></Link>}>
						<SplitRows rows={ledger.byApplication ?? []} currency={c} empty={m.FINANCE_NO_APPS} unnamed={m.APP_COSTS_UNNAMED} note={m.FINANCE_APPS_NOTE} />
					</Panel>

					<Panel title={m.FINANCE_SECTION_CUSTOMERS} actions={<Link href="/costs?tab=customers" className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-400">{m.FINANCE_OPEN}<ArrowRight className="h-3 w-3" /></Link>}>
						<SplitRows
							rows={(ledger.byCustomer ?? []).map((row) => ({ ...row, label: row.key === "untagged" ? m.END_CUSTOMERS_UNTAGGED : row.key === "other" ? m.FINANCE_OTHER_CUSTOMERS : row.label }))}
							currency={c}
							empty={m.FINANCE_NO_CUSTOMERS}
							unnamed={m.END_CUSTOMERS_UNTAGGED}
							note={m.FINANCE_CUSTOMERS_NOTE}
							limit={10}
						/>
					</Panel>

					<Panel title={m.FINANCE_SECTION_DEPARTMENTS} actions={<Link href="/executive" className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-400">{m.FINANCE_OPEN}<ArrowRight className="h-3 w-3" /></Link>}>
						{ledger.byDepartment.length ? null : <p className="mb-2 text-xs text-stone-500 dark:text-stone-400">{m.FINANCE_NO_DEPARTMENTS}</p>}
						<table className="w-full text-sm">
							<tbody>
								{ledger.byDepartment.map((d) => (
									<tr key={d.key} className="border-t border-stone-100 first:border-t-0 dark:border-stone-800">
										<td className="py-1.5">{d.label}</td>
										<td className="py-1.5 text-right tabular-nums">{money(d.amount, c)}</td>
									</tr>
								))}
								<tr className="border-t border-stone-200 dark:border-stone-700">
									<td className="py-1.5 text-stone-500 dark:text-stone-400" title={m.FINANCE_UNATTRIBUTED_HINT}>
										{m.FINANCE_UNATTRIBUTED}
									</td>
									<td className="py-1.5 text-right tabular-nums text-stone-500 dark:text-stone-400">{money(ledger.unattributed, c)}</td>
								</tr>
							</tbody>
						</table>
					</Panel>

					<Panel title={m.FINANCE_SECTION_EXCLUDED}>
						{ledger.excluded.length ? (
							<ul className="space-y-2 text-sm">
								{ledger.excluded.map((e) => (
									<li key={e.key}>
										<div className="flex justify-between gap-3">
											<span className="text-stone-800 dark:text-stone-200">{e.label}</span>
											<span className="tabular-nums text-stone-500 dark:text-stone-400">{money(e.amount, c)}</span>
										</div>
										<p className="text-xs text-stone-500 dark:text-stone-400">{e.reason}</p>
									</li>
								))}
							</ul>
						) : (
							<p className="text-sm text-stone-500 dark:text-stone-400">{m.FINANCE_NOTHING_EXCLUDED}</p>
						)}
					</Panel>
				</div>
			</>
		);
	}

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.NAV_GROUP_SPEND} title={m.FINANCE_TITLE} description={m.FINANCE_DESCRIPTION} icon={<Landmark className="h-4 w-4" />} tone={HEADER_TONE} />
			<div className="flex flex-wrap items-center justify-end gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
				{/* SHIELD: chargeback — cost centre statements built on this ledger. */}
				<Link href="/finance/chargeback" className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
					{m.CHARGEBACK_LINK}
				</Link>
				{ledger ? (
					<span className="flex items-center gap-1 text-xs text-stone-500 dark:text-stone-400">
						<Download className="h-3.5 w-3.5" />
						{m.FINANCE_EXPORT}:
						<a href={exportHref(ledger, "pdf")} className="font-medium text-sky-700 hover:underline dark:text-sky-400">
							{m.FINANCE_EXPORT_PDF}
						</a>
						·
						<a href={exportHref(ledger, "csv")} className="font-medium text-sky-700 hover:underline dark:text-sky-400">
							{m.FINANCE_EXPORT_CSV}
						</a>
					</span>
				) : null}
				<Filter />
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">{body}</div>
		</div>
	);
}

