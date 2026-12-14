"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import getMessage from "@/constants/messages";
import type { FinanceLedger, LedgerPart } from "@/lib/platform/finance/ledger";

// SHIELD: "How is this calculated?" — a figure's working, from the ledger the
// figure came from: the sum in words, each part down to its line items and
// sources, what was left out and why, and how current the inputs are.

export function money(value: number, currency = "USD"): string {
	return value.toLocaleString(undefined, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const BASIS_TONE: Record<string, string> = {
	estimate: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
	invoice: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
	receipt: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
	contract: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300",
};

export function BasisTag({ basis }: { basis: string }) {
	const m = getMessage();
	return (
		<span className={`rounded-sm px-1.5 py-px text-[10px] font-medium uppercase ${BASIS_TONE[basis] ?? "bg-stone-100 text-stone-700"}`}>
			{m.FINANCE_BASIS_LABELS[basis] ?? basis}
		</span>
	);
}

function PartLines({ part, currency }: { part: LedgerPart; currency: string }) {
	const m = getMessage();
	return (
		<details className="group rounded-md border border-stone-200 dark:border-stone-800">
			<summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-sm">
				<span className="flex items-center gap-2">
					<span className="font-medium text-stone-900 dark:text-stone-100">{m.FINANCE_PART_LABELS[part.key]}</span>
					<BasisTag basis={part.basis} />
				</span>
				<span className="flex items-center gap-3">
					<span className="tabular-nums text-stone-900 dark:text-stone-100">{money(part.amount, currency)}</span>
					<Link href={part.href} className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-400" onClick={(e) => e.stopPropagation()}>
						{m.FINANCE_OPEN}
						<ArrowRight className="h-3 w-3" />
					</Link>
				</span>
			</summary>
			{part.lines.length ? (
				<table className="w-full border-t border-stone-200 text-xs dark:border-stone-800">
					<thead className="text-stone-500 dark:text-stone-400">
						<tr>
							<th className="px-3 py-1.5 text-left font-medium">{m.FINANCE_COL_ITEM}</th>
							<th className="px-3 py-1.5 text-left font-medium">{m.FINANCE_COL_DETAIL}</th>
							<th className="px-3 py-1.5 text-left font-medium">{m.FINANCE_COL_SOURCE}</th>
							<th className="px-3 py-1.5 text-right font-medium">{m.FINANCE_COL_AMOUNT}</th>
						</tr>
					</thead>
					<tbody>
						{part.lines.map((line, i) => (
							<tr key={`${line.label}-${i}`} className="border-t border-stone-100 dark:border-stone-800">
								<td className="px-3 py-1.5 text-stone-800 dark:text-stone-200">{line.label}</td>
								<td className="px-3 py-1.5 text-stone-500 dark:text-stone-400">{line.detail}</td>
								<td className="px-3 py-1.5 text-stone-500 dark:text-stone-400">{line.source}</td>
								<td className="px-3 py-1.5 text-right tabular-nums text-stone-800 dark:text-stone-200">{money(line.amount, currency)}</td>
							</tr>
						))}
					</tbody>
				</table>
			) : null}
		</details>
	);
}

/** The whole working behind the total, or the parts named in `only`. */
export default function FinanceWorking({ ledger, only }: { ledger: FinanceLedger; only?: LedgerPart["key"][] }) {
	const m = getMessage();
	const c = ledger.currency;
	const parts = only ? ledger.parts.filter((p) => only.includes(p.key)) : ledger.parts;
	const failed = Object.entries(ledger.checks)
		.filter(([, ok]) => !ok)
		.map(([key]) => m.FINANCE_CHECK_LABELS[key] ?? key);
	return (
		<div className="flex flex-col gap-3 rounded-lg border border-sky-200 bg-sky-50/50 p-4 dark:border-sky-900 dark:bg-sky-950/30">
			{!only ? (
				<p className="text-sm font-medium tabular-nums text-stone-900 dark:text-stone-100">
					{m.FINANCE_EQUATION(ledger.parts.map((p) => `${m.FINANCE_PART_LABELS[p.key]} ${money(p.amount, c)}`).join(" + "), money(ledger.total, c))}
				</p>
			) : null}
			{parts.length ? (
				<div className="flex flex-col gap-2">
					{parts.map((part) => (
						<PartLines key={part.key} part={part} currency={c} />
					))}
				</div>
			) : (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.FINANCE_NO_PARTS}</p>
			)}
			{!only ? (
				<>
					<div>
						<p className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.FINANCE_SECTION_EXCLUDED}</p>
						{ledger.excluded.length ? (
							<ul className="mt-1 space-y-1 text-xs text-stone-600 dark:text-stone-300">
								{ledger.excluded.map((e) => (
									<li key={e.key}>
										<span className="tabular-nums">{money(e.amount, c)}</span> · {e.label}: <span className="text-stone-500 dark:text-stone-400">{e.reason}</span>
									</li>
								))}
							</ul>
						) : (
							<p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{m.FINANCE_NOTHING_EXCLUDED}</p>
						)}
					</div>
					<ul className="space-y-0.5 text-xs text-stone-500 dark:text-stone-400">
						<li>{m.FINANCE_WINDOW(ledger.window.start.slice(0, 16).replace("T", " "), ledger.window.end.slice(0, 16).replace("T", " "), ledger.window.zone)}</li>
						<li>{m.FINANCE_LAST_BILL(ledger.freshness.lastBillDay)}</li>
						<li>{m.FINANCE_UNPRICED(ledger.freshness.unpricedResponses, ledger.freshness.unpricedModels.join(", "))}</li>
						{ledger.otherCurrencies.length ? <li>{m.FINANCE_OTHER_CURRENCIES(ledger.otherCurrencies.join(", "))}</li> : null}
						<li className={failed.length ? "font-medium text-red-700 dark:text-red-300" : "text-emerald-700 dark:text-emerald-400"}>
							{failed.length ? m.FINANCE_CHECKS_FAILED(failed.join(", ")) : m.FINANCE_CHECKS_OK}
						</li>
					</ul>
				</>
			) : null}
		</div>
	);
}
