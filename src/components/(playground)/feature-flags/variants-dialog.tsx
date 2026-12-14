"use client";

/**
 * SHIELD: feature flags — one flag's variations side by side, from the spans
 * stamped with shield360.flag.<key>: traces, model calls, cost per call,
 * latency p50/p95, error rate, and the share of evaluations that passed with
 * their mean score. Read-only.
 */

import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, Failed, Forbidden, Loading, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { VARIANT_RANGES, type FlagView, type VariantRange, type VariantReport } from "@/lib/platform/flags/types";
import { flagUrl, useFlagData } from "./api";
import { cn } from "@/lib/utils";

const TH = "px-3 py-2 text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400";
const TD = "px-3 py-2 align-top text-stone-700 dark:text-stone-300";

const pct = (v: number | null) => (v === null ? "—" : `${(v * 100).toFixed(1)}%`);
const ms = (v: number | null) => (v === null ? "—" : `${Math.round(v).toLocaleString()} ms`);
const usd = (v: number | null) => (v === null ? "—" : `$${v < 0.01 ? v.toPrecision(3) : v.toFixed(4)}`);

export default function VariantsDialog({ flag, onClose }: { flag: FlagView | null; onClose: () => void }) {
	const m = getMessage();
	const [range, setRange] = useState<VariantRange>("7d");
	const [load, reload] = useFlagData<VariantReport>(flag ? `${flagUrl(flag.id)}/variants?range=${range}` : null);
	const report = load.state === "ready" && Array.isArray(load.data?.variants) ? load.data : null;

	return (
		<Dialog open={!!flag} onOpenChange={(next) => (!next ? onClose() : undefined)}>
			<DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{flag ? m.FLAGS_VARIANTS_TITLE(flag.key) : ""}</DialogTitle>
					<DialogDescription>{m.FLAGS_VARIANTS_HELP}</DialogDescription>
				</DialogHeader>
				<label className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
					{m.FLAGS_VARIANTS_RANGE}
					<select className={cn(SELECT_CLASSES, "w-auto")} value={range} onChange={(e) => setRange(e.target.value as VariantRange)}>
						{VARIANT_RANGES.map((r) => (
							<option key={r} value={r}>
								{m.FLAGS_RANGE_LABELS[r]}
							</option>
						))}
					</select>
				</label>
				{load.state === "loading" ? <Loading /> : null}
				{load.state === "forbidden" ? <Forbidden message={load.message} /> : null}
				{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
				{report && !report.variants.length ? <Empty>{m.FLAGS_VARIANTS_EMPTY}</Empty> : null}
				{report && report.variants.length ? (
					<div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-800">
						<table className="w-full text-left text-sm">
							<thead>
								<tr>
									<th className={TH}>{m.FLAGS_VARIATION}</th>
									<th className={TH}>{m.FLAGS_VARIANTS_TRACES}</th>
									<th className={TH}>{m.FLAGS_VARIANTS_CALLS}</th>
									<th className={TH}>{m.FLAGS_VARIANTS_COST}</th>
									<th className={TH}>{m.FLAGS_VARIANTS_P50}</th>
									<th className={TH}>{m.FLAGS_VARIANTS_P95}</th>
									<th className={TH}>{m.FLAGS_VARIANTS_ERRORS}</th>
									<th className={TH}>{m.FLAGS_VARIANTS_EVAL_PASS}</th>
									<th className={TH}>{m.FLAGS_VARIANTS_EVAL_SCORE}</th>
								</tr>
							</thead>
							<tbody>
								{report.variants.map((v) => (
									<tr key={v.variation} className="border-t border-stone-200 dark:border-stone-800">
										<td className={TD}>
											<code>{v.variation}</code>
										</td>
										<td className={TD}>{v.traces.toLocaleString()}</td>
										<td className={TD}>{v.calls.toLocaleString()}</td>
										<td className={TD}>{usd(v.costPerCall)}</td>
										<td className={TD}>{ms(v.latencyP50Ms)}</td>
										<td className={TD}>{ms(v.latencyP95Ms)}</td>
										<td className={TD}>{pct(v.errorRate)}</td>
										<td className={TD}>{v.evaluations ? `${pct(v.evalPassRate)} (${v.evaluations.toLocaleString()})` : "—"}</td>
										<td className={TD}>{v.evalMeanScore === null ? "—" : v.evalMeanScore.toFixed(3)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				) : null}
				{report && !report.evaluationsAvailable ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.FLAGS_VARIANTS_NO_EVALUATIONS}</p> : null}
			</DialogContent>
		</Dialog>
	);
}
