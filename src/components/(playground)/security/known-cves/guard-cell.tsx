"use client";

import getMessage from "@/constants/messages";
import { Button } from "@/components/ui/button";
import { SDK_GUARD_LAYER, type Exposure, type ExposureAsset, type FlowLayer, type LayerMode } from "@/lib/security/patch-feed/exposure";
import type { GuardReach, ReachState } from "@/lib/security/patch-feed/guard-reach";

/**
 * SHIELD: virtual patching — CVE function guards on a Known CVEs row: the
 * guard layer for one app (the vulnerable functions it watches, its mode,
 * monitor and off actions; never block) and what the app's SDK reported of
 * them (reached, called, loaded but not called, not loaded). Reachability
 * orders the work; it never marks a CVE fixed.
 */

const BADGE = "inline-flex rounded-sm px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset";
const MUTED = "text-stone-500 dark:text-stone-400";
const NEUTRAL = "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700";
const GUARD_TONE = "bg-violet-50 text-violet-700 ring-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-900";
const MODE_TONE: Record<LayerMode, string> = {
	off: NEUTRAL,
	monitor: "bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
	block: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
};
const REACH_TONE: Record<ReachState, string> = {
	reached: "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	called: "bg-orange-50 text-orange-700 ring-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:ring-orange-900",
	unknown: NEUTRAL,
	loaded: NEUTRAL,
	not_loaded: NEUTRAL,
};

/** The functions an app's guards watch, for people: `module.target`. */
export function guardFunctions(exposure: Pick<Exposure, "guards">, asset: Pick<ExposureAsset, "guard">): string {
	const ids = new Set(asset.guard?.guards ?? []);
	return (exposure.guards ?? [])
		.filter((g) => ids.has(g.rule.id))
		.map((g) => `${g.rule.module}.${g.rule.target}`)
		.join(", ");
}

export function ReachBadge({ reach }: { reach: GuardReach }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-0.5" data-testid="known-cve-reach">
			<span className={`${BADGE} ${REACH_TONE[reach.state]} w-fit`} title={m.KCVE_REACH_HINT[reach.state]}>
				{m.KCVE_REACH_LABEL[reach.state]}
			</span>
			{reach.calls > 0 ? <span className={MUTED}>{m.KCVE_REACH_CALLS(reach.calls, reach.inputCalls)}</span> : null}
		</div>
	);
}

type Pending = { advisory: string; asset: string; layer: FlowLayer; mode: LayerMode; what?: string };

export default function GuardCell({ exposure, asset, canAct, onAct }: { exposure: Exposure; asset: ExposureAsset; canAct: boolean; onAct: (p: Pending) => void }) {
	const m = getMessage();
	const state = asset.guard;
	if (!state) return null;
	const what = guardFunctions(exposure, asset);
	const label = m.KCVE_LAYER_LABEL[SDK_GUARD_LAYER];
	const act = (mode: LayerMode) => onAct({ advisory: exposure.advisory, asset: asset.name, layer: SDK_GUARD_LAYER, mode, what });
	return (
		<div className="mt-2 flex flex-col gap-1 text-xs" data-testid="known-cve-guard">
			<div className="flex flex-wrap items-center gap-1">
				<span className={`${BADGE} ${GUARD_TONE}`}>{m.KCVE_GUARD_LABEL}</span>
				{state.available ? <span className={`${BADGE} ${MODE_TONE[state.mode]}`}>{m.KCVE_MODE_LABEL[state.mode]}</span> : <span className={MUTED}>{m.KCVE_LAYER_UNAVAILABLE[state.reason ?? "unknown"]}</span>}
				{state.viaFlow ? <span className={MUTED}>{m.KCVE_VIA_FLOW}</span> : null}
			</div>
			{what ? <span className={`font-mono ${MUTED}`}>{m.KCVE_GUARD_FUNCTIONS(what)}</span> : null}
			{state.stale ? <span className={MUTED}>{m.KCVE_GUARD_STALE}</span> : null}
			{asset.reach ? <ReachBadge reach={asset.reach} /> : null}
			{canAct && state.available ? (
				<div className="flex flex-wrap gap-1" onClick={(e) => e.stopPropagation()}>
					{state.mode === "off" && !state.viaFlow ? (
						<Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => act("monitor")} aria-label={m.KCVE_ACTION_ARIA(m.KCVE_ACTION_MONITOR, label, exposure.advisory, asset.name)}>
							{m.KCVE_ACTION_MONITOR}
						</Button>
					) : null}
					{state.viaFlow ? (
						<Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => act("off")} aria-label={m.KCVE_ACTION_ARIA(m.KCVE_ACTION_OFF, label, exposure.advisory, asset.name)}>
							{m.KCVE_ACTION_OFF}
						</Button>
					) : null}
				</div>
			) : null}
		</div>
	);
}
