"use client";

import { useCallback, useEffect } from "react";
import { ShieldCheck, Database } from "lucide-react";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { getFilterDetails } from "@/selectors/filter";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import getMessage from "@/constants/messages";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { InFlightCoverageResponse } from "@/types/evaluation";

// SHIELD: in-flight evaluation — how spans are evaluated for this environment
// and, when they are evaluated as they arrive, what became of them.

type Outcome = keyof InFlightCoverageResponse["counts"];

const TILES: Array<{ key: Outcome; label: () => string; tone: string }> = [
	{ key: "evaluated", label: () => getMessage().EVALUATION_IN_FLIGHT_EVALUATED, tone: "text-emerald-700 dark:text-emerald-400" },
	{ key: "skipped", label: () => getMessage().EVALUATION_IN_FLIGHT_SKIPPED, tone: "text-stone-700 dark:text-stone-300" },
	{ key: "expired", label: () => getMessage().EVALUATION_IN_FLIGHT_EXPIRED, tone: "text-amber-700 dark:text-amber-400" },
	{ key: "failed", label: () => getMessage().EVALUATION_IN_FLIGHT_FAILED, tone: "text-rose-700 dark:text-rose-400" },
	{ key: "capped", label: () => getMessage().EVALUATION_IN_FLIGHT_CAPPED, tone: "text-amber-700 dark:text-amber-400" },
];

/**
 * `evaluatedTraces` is how many traces the stat cards below count as evaluated
 * in the same period. The tiles count only the in-flight evaluator's log, so
 * when they are empty but evaluations exist the panel says how they ran
 * rather than "nothing was evaluated".
 */
export function InFlightCoverageBody({ data, evaluatedTraces = 0 }: { data: InFlightCoverageResponse; evaluatedTraces?: number }) {
	const m = getMessage();
	if (data.mode === "stored") {
		return (
			<div className="flex items-start gap-3 p-4">
				<Database className="mt-0.5 h-4 w-4 shrink-0 text-stone-500 dark:text-stone-400" />
				<div className="space-y-1">
					<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.EVALUATION_STORED_MODE}</p>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.EVALUATION_STORED_MODE_DESCRIPTION}</p>
				</div>
			</div>
		);
	}
	const total = TILES.reduce((sum, t) => sum + (data.counts[t.key] || 0), 0);
	return (
		<div className="space-y-3 p-4">
			<div className="flex items-start gap-3">
				<ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
				<div className="space-y-1">
					<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.EVALUATION_IN_FLIGHT_MODE}</p>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.EVALUATION_IN_FLIGHT_MODE_DESCRIPTION}</p>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.EVALUATION_IN_FLIGHT_SDK_NOTE}</p>
					{data.auto ? (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.EVALUATION_IN_FLIGHT_CAPS(data.caps.perMinute, data.caps.dailyCalls)}</p>
					) : (
						<p className="text-xs font-medium text-amber-700 dark:text-amber-400">{m.EVALUATION_IN_FLIGHT_AUTO_OFF}</p>
					)}
				</div>
			</div>
			<p className="text-[11px] font-medium text-stone-600 dark:text-stone-300">{m.EVALUATION_IN_FLIGHT_COUNTS_LABEL}</p>
			<div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
				{TILES.map((tile) => (
					<div key={tile.key} className="rounded-md border border-stone-200 px-3 py-2 dark:border-stone-800" data-outcome={tile.key}>
						<p className="text-[11px] text-stone-500 dark:text-stone-400">{tile.label()}</p>
						<p className={`text-lg font-semibold tabular-nums ${tile.tone}`}>{(data.counts[tile.key] || 0).toLocaleString()}</p>
					</div>
				))}
			</div>
			{total === 0 && (
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{evaluatedTraces > 0 ? m.EVALUATION_IN_FLIGHT_EMPTY_WITH_OTHERS(evaluatedTraces) : m.EVALUATION_IN_FLIGHT_EMPTY}
				</p>
			)}
		</div>
	);
}

export default function InFlightCoverage({ evaluatedTraces = 0 }: { evaluatedTraces?: number }) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, isLoading, isFetched, error, fireRequest } = useFetchWrapper<InFlightCoverageResponse>();

	const load = useCallback(() => {
		fireRequest({
			body: JSON.stringify({ timeLimit: filter.timeLimit }),
			requestType: "POST",
			url: "/api/evaluation/in-flight",
		});
	}, [filter.timeLimit, fireRequest]);

	useEffect(() => {
		if (filter.timeLimit.start && filter.timeLimit.end && pingStatus === "success") load();
	}, [filter.timeLimit, load, pingStatus]);

	return (
		<Card className="overflow-hidden border-stone-200 shadow-xs dark:border-stone-800">
			<CardContent className="p-0">
				<div className="border-b border-stone-200 px-4 py-2 text-[11px] font-medium uppercase tracking-wide text-stone-500 dark:border-stone-800 dark:text-stone-400">
					{m.EVALUATION_IN_FLIGHT_TITLE}
				</div>
				{isLoading || (!isFetched && !error) ? (
					<div className="p-4">
						<Skeleton className="h-16 w-full" />
					</div>
				) : error || !data?.mode ? (
					<p className="p-4 text-xs text-rose-700 dark:text-rose-400">{m.EVALUATION_IN_FLIGHT_LOAD_ERROR}</p>
				) : (
					<InFlightCoverageBody data={data} evaluatedTraces={evaluatedTraces} />
				)}
			</CardContent>
		</Card>
	);
}
