"use client";

/**
 * SHIELD: net value of AI code — hours saved, their value, the AI cost and
 * the net, each labelled measured or estimated, with the formula written out
 * (lib/platform/ai-code/net-value.ts). Until minutes per written line is set
 * the panel asks for it instead of assuming a number.
 */

import getMessage from "@/constants/messages";
import type { AiCodeNetValue } from "@/lib/platform/ai-code/net-value";

function money(value: number): string {
	return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 2 });
}

const hours = (value: number) => `${value.toLocaleString("en-US", { maximumFractionDigits: 1 })} h`;

function shortRepo(repoKey: string): string {
	const parts = repoKey.split("/").filter(Boolean);
	return parts.length >= 2 ? parts.slice(-2).join("/") : repoKey;
}

function Figure({ label, value, basis, tone }: { label: string; value: string; basis: string; tone?: string }) {
	return (
		<div className="rounded-md border border-stone-200 p-3 dark:border-stone-700">
			<div className="text-xs font-medium text-stone-500 dark:text-stone-400">{label}</div>
			<div className={`mt-1 text-xl font-semibold tabular-nums ${tone || "text-stone-900 dark:text-stone-100"}`}>{value}</div>
			<div className="mt-1 text-xs text-stone-500 dark:text-stone-400">{basis}</div>
		</div>
	);
}

export default function AiCodeValuePanel({ data, failed }: { data: AiCodeNetValue | null; failed: boolean }) {
	const m = getMessage();
	const heading = (
		<div className="flex flex-col gap-0.5">
			<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.AI_CODE_VALUE_TITLE}</h2>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.AI_CODE_VALUE_HELP}</p>
		</div>
	);
	if (failed && !data) {
		return (
			<section className="flex flex-col gap-2">
				{heading}
				<p className="text-sm text-red-600 dark:text-red-400">{m.AI_CODE_VALUE_LOAD_FAILED}</p>
			</section>
		);
	}
	if (!data) return null;
	if (!data.configured || data.minutesPerWrittenLine === null || data.hoursSaved === null || data.hoursToWrite === null) {
		return (
			<section className="flex flex-col gap-2">
				{heading}
				<p className="rounded-md border border-dashed border-stone-300 p-3 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-300">{m.AI_CODE_VALUE_UNSET}</p>
			</section>
		);
	}

	const share = data.reworkMeasuredShare;
	const reworkBasis = share !== null && share > 0 ? m.AI_CODE_VALUE_PARTLY_MEASURED(`${Math.round(share * 100)}%`) : m.AI_CODE_VALUE_ESTIMATED;
	const costText =
		data.aiCostState === "no_access" ? m.AI_CODE_VALUE_COST_NO_ACCESS : data.aiCostState === "unavailable" || data.aiCost === null ? m.AI_CODE_VALUE_COST_UNAVAILABLE : money(data.aiCost);
	const rate = data.hourlyRate > 0 ? `${money(data.hourlyRate)}/h` : null;
	const formula = m.AI_CODE_VALUE_FORMULA(
		data.linesWritten.toLocaleString("en-US"),
		String(data.minutesPerWrittenLine),
		data.hoursToWrite.toLocaleString("en-US"),
		data.reworkHours.toLocaleString("en-US"),
		data.hoursSaved.toLocaleString("en-US")
	);
	const moneyFormula =
		rate && data.value !== null && data.aiCost !== null && data.net !== null
			? m.AI_CODE_VALUE_FORMULA_MONEY(data.hoursSaved.toLocaleString("en-US"), rate, money(data.value), money(data.aiCost), money(data.net))
			: null;

	return (
		<section className="flex flex-col gap-3">
			{heading}
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
				<Figure label={m.AI_CODE_VALUE_HOURS_SAVED} value={hours(data.hoursSaved)} basis={reworkBasis} />
				<Figure label={m.AI_CODE_VALUE_VALUE} value={data.value === null ? "—" : money(data.value)} basis={data.value === null ? m.AI_CODE_VALUE_NEEDS_RATE : m.AI_CODE_VALUE_ESTIMATED} />
				<Figure
					label={m.AI_CODE_VALUE_AI_COST}
					value={costText}
					basis={data.aiCostListPrice !== null ? `${m.AI_CODE_VALUE_ESTIMATED} · ${m.AI_CODE_VALUE_COST_LIST(money(data.aiCostListPrice))}` : m.AI_CODE_VALUE_ESTIMATED}
				/>
				<Figure
					label={m.AI_CODE_VALUE_NET}
					value={data.net === null ? "—" : money(data.net)}
					basis={m.AI_CODE_VALUE_ESTIMATED}
					tone={data.net === null ? undefined : data.net >= 0 ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300"}
				/>
			</div>
			<div className="rounded-md bg-stone-50 p-3 font-mono text-xs text-stone-600 dark:bg-stone-900 dark:text-stone-300">
				<p>{formula}</p>
				{moneyFormula ? <p className="mt-1">{moneyFormula}</p> : null}
				<p className="mt-1 font-sans">{m.AI_CODE_VALUE_BASIS_NOTE}</p>
			</div>
			{data.repos.length > 1 ? (
				<div className="overflow-hidden rounded-md border border-stone-200 dark:border-stone-700">
					<table className="w-full text-sm">
						<thead className="bg-stone-50 text-stone-500 dark:bg-stone-900 dark:text-stone-400">
							<tr>
								<th className="px-3 py-2 text-left text-xs font-medium">{m.AI_CODE_COL_REPO}</th>
								<th className="px-3 py-2 text-right text-xs font-medium">{m.AI_CODE_VALUE_COL_TO_WRITE}</th>
								<th className="px-3 py-2 text-right text-xs font-medium">{m.AI_CODE_VALUE_COL_REWORK}</th>
								<th className="px-3 py-2 text-right text-xs font-medium">{m.AI_CODE_VALUE_HOURS_SAVED}</th>
								<th className="px-3 py-2 text-right text-xs font-medium">{m.AI_CODE_VALUE_AI_COST}</th>
								<th className="px-3 py-2 text-right text-xs font-medium">{m.AI_CODE_VALUE_NET}</th>
							</tr>
						</thead>
						<tbody>
							{data.repos.map((r) => (
								<tr key={r.repoKey} className="border-t border-stone-200 dark:border-stone-700">
									<td className="px-3 py-1.5 font-medium text-stone-800 dark:text-stone-200">{shortRepo(r.repoKey)}</td>
									<td className="px-3 py-1.5 text-right tabular-nums">{r.hoursToWrite === null ? "—" : hours(r.hoursToWrite)}</td>
									<td className="px-3 py-1.5 text-right tabular-nums">{hours(r.reworkHours)}</td>
									<td className="px-3 py-1.5 text-right tabular-nums">{r.hoursSaved === null ? "—" : hours(r.hoursSaved)}</td>
									<td className="px-3 py-1.5 text-right tabular-nums">{r.aiCost === null ? "—" : money(r.aiCost)}</td>
									<td className="px-3 py-1.5 text-right tabular-nums">{r.net === null ? "—" : money(r.net)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : null}
		</section>
	);
}
