"use client";

// SHIELD: cost behind everything — a trace's cost in its side panel: the
// model usage of every span in the trace plus its app's compute per request,
// read for this one trace over the two hours around it. Engineering's figure:
// where the panel opens without Engineering (Security's copy of the
// explorer), the read is refused and the stat is left out.

import { DollarSign } from "lucide-react";
import getMessage from "@/constants/messages";
import { ENTITY_COST_API, entityCostQuery } from "@/lib/platform/cost/entity-cost-shared";
import CostCell from "./cost-cell";
import { useEntityCosts } from "./use-entity-costs";

const HOUR_MS = 3_600_000;

/** A span timestamp as ClickHouse returns it ("2026-11-17 10:00:00.123", UTC) or ISO, in ms; null when unreadable. */
export function spanTimeMs(at: unknown): number | null {
	if (typeof at === "number" && Number.isFinite(at)) return at;
	if (typeof at !== "string" || !at) return null;
	const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(at) ? at.replace(" ", "T") : `${at.replace(" ", "T")}Z`;
	const ms = Date.parse(iso);
	return Number.isNaN(ms) ? null : ms;
}

export function traceCostWindow(at: unknown, now = Date.now()): { from: string; to: string } {
	const ms = spanTimeMs(at);
	const end = ms === null ? now : Math.min(now, ms + HOUR_MS);
	const start = ms === null ? now - 24 * HOUR_MS : Math.min(ms - HOUR_MS, end - HOUR_MS);
	return { from: new Date(start).toISOString(), to: new Date(end).toISOString() };
}

export default function TraceCostStat({ traceId, at }: { traceId?: string | null; at?: unknown }) {
	const m = getMessage();
	const id = (traceId || "").toLowerCase();
	const valid = /^[0-9a-f]{16,32}$/.test(id);
	const w = traceCostWindow(at);
	const { state, report } = useEntityCosts(valid ? `${ENTITY_COST_API.engineering}?${entityCostQuery({ kind: "trace", ids: [id], from: w.from, to: w.to })}` : null);
	if (!valid || state === "denied") return null;
	return (
		<div className="rounded-md bg-stone-100 px-2.5 py-1.5 dark:bg-stone-900">
			<div className="flex items-center gap-1.5 text-[11px] text-stone-500 dark:text-stone-400">
				<DollarSign className="h-3.5 w-3.5" aria-hidden />
				{m.COST_TRACE_LABEL}
			</div>
			<div className="mt-0.5 text-xs font-semibold">
				<CostCell state={state} cost={report?.costs[id]} window={report?.window} />
			</div>
		</div>
	);
}
