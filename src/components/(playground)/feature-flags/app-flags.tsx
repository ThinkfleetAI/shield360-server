"use client";

// SHIELD: feature flags — an app's Flags tab. The flags this app evaluated in
// the range, from its spans (which variation it served, how often, and the
// error rate and p95 of the spans it was served in), joined with each flag's
// definition when the viewer may read flags: on or off, archived, and flags
// defined for this app that it has not evaluated yet. Compare variants opens
// the Feature flags page's comparison (whole traces, significance tests).

import { useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { AppFlag } from "@/lib/platform/flags/app-flags";
import type { FlagList, FlagView } from "@/lib/platform/flags/types";
import { useApm } from "@/components/(playground)/apm/use-apm";
import { errorTone, fmtCount, fmtMs, fmtPct } from "@/components/(playground)/apm/format";
import { FLAGS_URL, useFlagData } from "./api";
import VariantsDialog from "./variants-dialog";
import { FlagDetailSheet } from "@/components/(playground)/workspaces/drawers/engineering-records";

const RANGES = ["1h", "24h", "7d"] as const;
type Range = (typeof RANGES)[number];

export type AppFlagRow = { key: string; evaluated: AppFlag | null; flag: FlagView | null };

/** Evaluated flags first (most evaluated first), then flags defined for the app but not evaluated. */
export function mergeAppFlags(evaluated: AppFlag[], defined: FlagView[], service: string): AppFlagRow[] {
	const byKey = new Map(defined.map((f) => [f.key, f]));
	const rows: AppFlagRow[] = evaluated.map((e) => ({ key: e.key, evaluated: e, flag: byKey.get(e.key) ?? null }));
	const seen = new Set(rows.map((r) => r.key));
	for (const f of defined) {
		if (!seen.has(f.key) && f.appName === service && !f.archived) rows.push({ key: f.key, evaluated: null, flag: f });
	}
	return rows;
}

export default function AppFlags({ service }: { service: string }) {
	const m = getMessage();
	const [range, setRange] = useState<Range>("24h");
	const [compare, setCompare] = useState<FlagView | null>(null);
	// SHIELD: workspace detail drawers — the flag's read-only panel, in place of Engineering's flags page.
	const [shown, setShown] = useState<FlagView | null>(null);
	const evaluations = useApm<{ flags: AppFlag[] }>(`/api/telemetry/services/flags?service=${encodeURIComponent(service)}&range=${range}`);
	const [definitions] = useFlagData<FlagList>(FLAGS_URL);
	const defined = definitions.state === "ready" ? definitions.data.flags : [];
	const rows = useMemo(() => mergeAppFlags(evaluations.data?.flags || [], defined, service), [evaluations.data, defined, service]);

	return (
		<section className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.APP_FLAGS_HELP}</p>
				<div role="group" aria-label={m.APM_RANGE_LABEL} className="inline-flex rounded-md border border-stone-200 dark:border-stone-700">
					{RANGES.map((r) => (
						<button
							key={r}
							type="button"
							aria-pressed={range === r}
							onClick={() => setRange(r)}
							className={`px-2.5 py-1 text-xs font-medium first:rounded-l-md last:rounded-r-md ${range === r ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"}`}
						>
							{r.toUpperCase()}
						</button>
					))}
				</div>
			</div>
			{definitions.state === "forbidden" ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.APP_FLAGS_NO_DEFINITIONS}</p> : null}
			{evaluations.error ? (
				<div role="alert" className="flex items-center justify-between gap-2 rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
					<span>{evaluations.error}</span>
					<Button size="sm" variant="outline" onClick={evaluations.retry}>
						{m.APM_RETRY}
					</Button>
				</div>
			) : evaluations.loading && !evaluations.data ? (
				<div role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-stone-500 dark:text-stone-400">
					<Loader2 className="h-4 w-4 animate-spin" aria-hidden />
					{m.CHART_LOADING}
				</div>
			) : !rows.length ? (
				<p className="rounded-md border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">{m.APP_FLAGS_EMPTY}</p>
			) : (
				<div className="flex flex-col gap-3">
					{rows.map((row) => {
						const total = row.evaluated?.spans || 0;
						return (
							<article key={row.key} className="rounded-md border border-stone-200 p-3 dark:border-stone-800">
								<header className="flex flex-wrap items-center justify-between gap-2">
									<div className="flex items-center gap-2">
										<span className="font-mono text-sm font-semibold text-stone-900 dark:text-stone-100">{row.key}</span>
										{row.flag ? (
											<span className={`rounded-sm px-1.5 py-0.5 text-[10px] font-medium ${row.flag.on ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300"}`}>
												{row.flag.archived ? m.APP_FLAGS_ARCHIVED : row.flag.on ? m.APP_FLAGS_ON : m.APP_FLAGS_OFF}
											</span>
										) : definitions.state === "ready" ? (
											<span className="rounded-sm bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-300">{m.APP_FLAGS_UNKNOWN}</span>
										) : null}
										{row.flag?.name && row.flag.name !== row.key ? <span className="text-xs text-stone-500 dark:text-stone-400">{row.flag.name}</span> : null}
									</div>
									<div className="flex items-center gap-2">
										{row.flag ? (
											<Button size="sm" variant="outline" onClick={() => setCompare(row.flag)}>
												{m.APP_FLAGS_COMPARE}
											</Button>
										) : null}
										{/* SHIELD: workspace isolation — the flags page is Engineering's; the flag's state shows here and Details opens its panel. */}
										{row.flag ? (
											<Button size="sm" variant="ghost" onClick={() => setShown(row.flag)}>
												{m.WORKSPACE_DETAIL_FLAG_SHOW}
											</Button>
										) : null}
									</div>
								</header>
								{row.evaluated ? (
									<table className="mt-2 w-full text-sm">
										<thead>
											<tr className="text-left text-xs text-stone-500 dark:text-stone-400">
												<th className="py-1 pr-3 font-medium">{m.APP_FLAGS_VARIATION}</th>
												<th className="py-1 pr-3 text-right font-medium">{m.APP_FLAGS_SPANS}</th>
												<th className="py-1 pr-3 text-right font-medium">{m.APP_FLAGS_SHARE}</th>
												<th className="py-1 pr-3 text-right font-medium">{m.APP_FLAGS_THROUGHPUT}</th>
												<th className="py-1 pr-3 text-right font-medium">{m.APM_COL_ERRORS}</th>
												<th className="py-1 text-right font-medium">{m.APM_COL_P95}</th>
											</tr>
										</thead>
										<tbody>
											{row.evaluated.variations.map((v) => (
												<tr key={v.variation} className="border-t border-stone-100 dark:border-stone-800">
													<td className="py-1 pr-3 font-mono text-xs">{v.variation}</td>
													<td className="py-1 pr-3 text-right tabular-nums">{fmtCount(v.spans)}</td>
													<td className="py-1 pr-3 text-right tabular-nums text-stone-500 dark:text-stone-400">{fmtPct(total ? v.spans / total : 0, 1)}</td>
													<td className="py-1 pr-3 text-right tabular-nums">{(v.perMinute ?? 0).toLocaleString("en-US", { maximumFractionDigits: v.perMinute >= 10 ? 0 : 2 })}</td>
													<td className={`py-1 pr-3 text-right tabular-nums ${errorTone(v.errorRate)}`}>{fmtPct(v.errorRate, 2)}</td>
													<td className="py-1 text-right tabular-nums">{fmtMs(v.p95)}</td>
												</tr>
											))}
										</tbody>
									</table>
								) : (
									<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.APP_FLAGS_NOT_EVALUATED}</p>
								)}
							</article>
						);
					})}
				</div>
			)}
			<VariantsDialog flag={compare} onClose={() => setCompare(null)} />
			{shown ? <FlagDetailSheet id={shown.id} label={shown.key} open onOpenChange={(next) => (next ? null : setShown(null))} /> : null}
		</section>
	);
}
