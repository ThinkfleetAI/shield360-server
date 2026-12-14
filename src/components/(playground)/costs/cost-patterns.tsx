"use client";

/**
 * SHIELD: Costs → Cost of code — costly code patterns the `shield360 scan`
 * cost rules found in the project's repositories (lib/platform/cost-of-code/
 * patterns.ts): where each one is, which app, and how much it usually costs.
 */

import { Fragment, useEffect, useMemo, useState } from "react";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel } from "@/components/(playground)/compliance/parts";
import CostFix, { type FixChannels } from "@/components/(playground)/costs/cost-fix";
import getMessage from "@/constants/messages";
import type { CostPatternReport } from "@/lib/platform/cost-of-code/patterns";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";

const SCAN_DOCS_URL = "https://docs.shield360.ai/latest/shield360/costs/cost-of-code#costly-code-patterns";
const TH = "px-3 py-2 text-left font-medium";
const TD = "px-3 py-1.5";
const SELECT =
	"h-8 rounded-md border border-stone-200 bg-white px-2 text-xs text-stone-900 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100";
const SHOWN = 200;

function money(value: number): string {
	const digits = value >= 100 ? 0 : 2;
	return value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export default function CostPatterns() {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const [data, setData] = useState<CostPatternReport | null>(null);
	const [failed, setFailed] = useState(false);
	const [rule, setRule] = useState("");
	const [open, setOpen] = useState<string | null>(null);
	const [channels, setChannels] = useState<FixChannels | null>(null);

	useEffect(() => {
		if (pingStatus === "pending") return;
		let live = true;
		(async () => {
			try {
				const response = await fetch("/api/costs/code/patterns/send", { cache: "no-store", headers: getRequestHeaders() });
				const body = (await response.json().catch(() => ({}))) as { data?: FixChannels };
				if (live) setChannels(response.ok && body.data ? body.data : { channels: [], canSend: false });
			} catch {
				if (live) setChannels({ channels: [], canSend: false });
			}
		})();
		return () => {
			live = false;
		};
	}, [pingStatus]);

	useEffect(() => {
		if (pingStatus === "pending") return;
		let live = true;
		(async () => {
			try {
				const response = await fetch("/api/costs/code/patterns", { cache: "no-store", headers: getRequestHeaders() });
				const body = (await response.json().catch(() => ({}))) as { data?: CostPatternReport };
				if (!live) return;
				if (response.ok && body.data) setData(body.data);
				else setFailed(true);
			} catch {
				if (live) setFailed(true);
			}
		})();
		return () => {
			live = false;
		};
	}, [pingStatus]);

	const shown = useMemo(() => (data ? data.findings.filter((f) => !rule || f.ruleId === rule) : []), [data, rule]);

	return (
		<Panel title={m.COST_PATTERNS_TITLE}>
			<p className="mb-2 max-w-4xl text-xs text-stone-600 dark:text-stone-300">{m.COST_PATTERNS_INTRO}</p>
			{failed ? (
				<p className="text-xs text-red-700 dark:text-red-300">{m.COST_PATTERNS_FAILED}</p>
			) : !data ? (
				<IntermediateState type="loading" classNames="w-auto p-0" />
			) : data.noScans ? (
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{m.COST_PATTERNS_NO_SCANS}{" "}
					<a href={SCAN_DOCS_URL} target="_blank" rel="noreferrer" className="text-emerald-700 hover:underline dark:text-emerald-300">
						{m.COST_PATTERNS_HOW}
					</a>
				</p>
			) : !data.findings.length ? (
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{m.COST_PATTERNS_EMPTY}{" "}
					<a href={SCAN_DOCS_URL} target="_blank" rel="noreferrer" className="text-emerald-700 hover:underline dark:text-emerald-300">
						{m.COST_PATTERNS_HOW}
					</a>
				</p>
			) : (
				<>
					<div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-stone-600 dark:text-stone-300">
						<span>{m.COST_PATTERNS_SUMMARY(data.findings.length.toLocaleString("en-US"), String(data.byRule.length))}</span>
						{data.runtime.matched ? (
							<span className="font-medium">{m.COST_PATTERNS_RUNTIME_SUMMARY(data.runtime.matched.toLocaleString("en-US"), money(data.runtime.monthly))}</span>
						) : null}
						<select className={SELECT} value={rule} onChange={(e) => setRule(e.target.value)} aria-label={m.COST_PATTERNS_COL_PATTERN}>
							<option value="">{m.COST_PATTERNS_FILTER_ALL}</option>
							{data.byRule.map((r) => (
								<option key={r.ruleId} value={r.ruleId}>
									{r.title} ({r.count})
								</option>
							))}
						</select>
					</div>
					<div className="overflow-x-auto">
						<table className="w-full text-xs">
							<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
								<tr>
									<th className={TH}>{m.COST_PATTERNS_COL_PATTERN}</th>
									<th className={TH}>{m.COST_PATTERNS_COL_WHERE}</th>
									<th className={TH}>{m.COST_PATTERNS_COL_APP}</th>
									<th className={TH}>{m.COST_PATTERNS_COL_IMPACT}</th>
									<th className={TH}>{m.COST_PATTERNS_COL_RAN}</th>
									<th className={TH}>{m.COST_PATTERNS_COL_COST}</th>
									<th className={TH}>{m.COST_PATTERNS_COL_MONTHLY}</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-stone-100 text-stone-800 dark:divide-stone-800 dark:text-stone-200">
								{shown.slice(0, SHOWN).map((f) => (
									<Fragment key={f.fingerprint}>
									<tr>
										<td className={`${TD} font-medium`} title={f.ruleId}>
											<div>{f.title}</div>
											<button
												type="button"
												onClick={() => setOpen(open === f.fingerprint ? null : f.fingerprint)}
												aria-expanded={open === f.fingerprint}
												className="text-[11px] font-normal text-emerald-700 hover:underline dark:text-emerald-300"
											>
												{open === f.fingerprint ? m.COST_FIX_CLOSE : m.COST_FIX_OPEN}
											</button>
										</td>
										<td className={`${TD} max-w-md truncate font-mono`} title={`${f.target} @ ${f.commit ?? "—"}`}>
											{f.line ? `${f.file}:${f.line}` : f.file}
										</td>
										<td className={`${TD} max-w-48 truncate`}>{f.app}</td>
										<td className={TD}>{f.severity === "LOW" ? m.COST_PATTERNS_IMPACT_LOW : m.COST_PATTERNS_IMPACT_MEDIUM}</td>
										{f.runtime ? (
											<>
												<td className={`${TD} tabular-nums`}>{m.COST_PATTERNS_RAN(f.runtime.calls.toLocaleString("en-US"), f.runtime.seconds.toLocaleString("en-US"))}</td>
												<td className={`${TD} tabular-nums`} title={m.COST_PATTERNS_COST_HINT(money(f.runtime.aiCost), money(f.runtime.computeCost))}>
													{money(f.runtime.cost)}
												</td>
												<td className={`${TD} font-medium tabular-nums`}>{money(f.runtime.monthly)}</td>
											</>
										) : (
											<td colSpan={3} className={`${TD} text-stone-400 dark:text-stone-500`}>
												{m.COST_PATTERNS_NOT_SEEN}
											</td>
										)}
									</tr>
									{open === f.fingerprint ? (
										<tr>
											<td colSpan={7} className="bg-stone-50 px-3 py-3 dark:bg-stone-900/40">
												<CostFix finding={f} channels={channels} />
											</td>
										</tr>
									) : null}
									</Fragment>
								))}
							</tbody>
						</table>
					</div>
					<p className="mt-2 max-w-4xl text-xs text-stone-500 dark:text-stone-400">{data.runtime.unavailable ? m.COST_PATTERNS_RUNTIME_UNAVAILABLE : m.COST_PATTERNS_RUNTIME_NOTE}</p>
					{shown.length > SHOWN || data.truncated ? <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.COST_PATTERNS_TRUNCATED(String(Math.min(SHOWN, shown.length)))}</p> : null}
				</>
			)}
		</Panel>
	);
}
