import type { RaspAttackType } from "@/lib/security/rasp/types";
import { flowKey, GENERIC_SDK_LAYER, LIMITS_LAYER, SDK_GUARD_LAYER, type Exposure } from "./exposure";
// SHIELD: per-route request limits.
import type { EdgeLimits } from "@/lib/platform/edge/request-limits";
import { limitsHeld, planEdgeLimitsOff } from "./protect-limits";
import { classesNeeded, edgePreviousOf, planEdgeOff, planSdkClassOff, planSdkGuardOff, planSdkOff, type EdgeOverrides, type EdgePackModes } from "./protect";
import type { LayerMode } from "./exposure";

// SHIELD: virtual patching — auto-retire, decided without touching anything
// (retire-run.ts applies it on a schedule). Pure.
//
// An exposure is resolved when none of the apps it affected still runs a
// vulnerable version: each reports a fixed one, or has not reported the
// vulnerable one for 7 days (exposure.ts). An advisory no longer matched at
// all in the read window is resolved too. Then each protection this screen
// switched on for it is retired, and turned back off only while its setting
// is still what this screen wrote; an Edge pack another protection in force
// still needs stays on. A protection set anywhere else has no record here,
// so it is never touched.
//
// SHIELD: generic protection — an sdk_class record (an app's RASP attack
// classes) puts each class back only when no record that stays, for the same
// app, still needs it; one still needed at monitor is lowered from block to
// monitor, never switched off.
//
// SHIELD: CVE function guards — an sdk_guard record stops its guards as it is
// retired (they reach the SDK only while it is in force); the app's
// virtual_patch mode goes back only when the record raised it (or inherited
// that from the one that did), it is still monitor and no record that stays
// for the app (sdk or sdk_guard) needs it.

export type ActiveRecord = { id: string; advisory: string; asset: string; layer: string; mode: string; previous: unknown };

/** The records whose exposure is resolved (or no longer matched). */
export function recordsToRetire(exposures: Exposure[], records: ActiveRecord[]): ActiveRecord[] {
	const byAdvisory = new Map(exposures.map((e) => [e.advisory, e]));
	return records.filter((r) => {
		const e = byAdvisory.get(r.advisory);
		return !e || e.resolved;
	});
}

export type EdgeRetirement = { overrides: EdgeOverrides; modes: EdgePackModes; changed: boolean; turnedOff: Record<string, boolean> };

/**
 * The rules engine's pack overrides after retiring `retiring`: each pack goes
 * back to its override before, unless a record that stays still needs it or
 * someone changed it since. turnedOff says, per record id, whether any of its
 * packs was switched back.
 */
export function edgeRetirement(overrides: EdgeOverrides, rulePacks: string[], retiring: ActiveRecord[], staying: ActiveRecord[], packModes: EdgePackModes = {}): EdgeRetirement {
	const stillNeeded = new Set(
		staying
			.filter((r) => r.layer === "edge")
			.flatMap((r) => {
				const prev = edgePreviousOf(r.previous);
				return [...Object.keys(prev.packs), ...Object.keys(prev.modes ?? {})];
			})
	);
	let current = { ...overrides };
	let modes = { ...packModes };
	let changed = false;
	const turnedOff: Record<string, boolean> = {};
	for (const r of retiring.filter((x) => x.layer === "edge")) {
		const prev = edgePreviousOf(r.previous);
		const packIds = Array.from(new Set([...Object.keys(prev.packs), ...Object.keys(prev.modes ?? {})]));
		const plan = planEdgeOff(
			{ packIds, rulePacks, overrides: current, modes, routesMode: null, record: { mode: r.mode === "block" ? "block" : "monitor", previous: r.previous }, others: [] },
			stillNeeded
		);
		turnedOff[r.id] = plan.kind === "write";
		if (plan.kind === "write") {
			current = plan.write.overrides;
			modes = plan.write.modes;
			changed = true;
		}
	}
	return { overrides: current, modes, changed, turnedOff };
}

/** The app's own virtual_patch mode after retiring an SDK record: what it was before, or undefined to leave it (changed since). */
export function sdkRetirement(record: ActiveRecord, own: LayerMode | null): { write: boolean; attack: LayerMode | null } {
	const plan = planSdkOff({ hasPatch: true, own, effective: own ?? "off", off: false, record: { mode: record.mode === "block" ? "block" : "monitor", previous: record.previous } });
	return plan.kind === "write" ? { write: true, attack: plan.write.attack } : { write: false, attack: own };
}

export const recordKey = (r: ActiveRecord) => flowKey(r.advisory, r.asset, r.layer);

/**
 * SHIELD: per-route request limits — the Edge settings' limits after retiring
 * `retiring` edge_limits records, in order: each limit goes back to what the
 * route had before, unless a record that stays still holds it or someone
 * changed it since. turnedOff says, per record id, whether any was put back.
 */
export function limitsRetirement(limits: EdgeLimits, retiring: ActiveRecord[], staying: ActiveRecord[]): { limits: EdgeLimits; changed: boolean; turnedOff: Record<string, boolean> } {
	const stillNeeded = limitsHeld(staying.filter((r) => r.layer === LIMITS_LAYER));
	let current = limits;
	let changed = false;
	const turnedOff: Record<string, boolean> = {};
	for (const r of retiring.filter((x) => x.layer === LIMITS_LAYER)) {
		const plan = planEdgeLimitsOff({ keys: [], routes: [], limits: current, record: { mode: r.mode === "block" ? "block" : "monitor", previous: r.previous }, others: [] }, stillNeeded);
		turnedOff[r.id] = plan.kind === "write";
		if (plan.kind === "write") {
			current = plan.write.limits;
			changed = true;
		}
	}
	return { limits: current, changed, turnedOff };
}

/**
 * SHIELD: generic protection — the app's own attack modes to write after
 * retiring an sdk_class record (null: back to the default), given the app's
 * own modes now and the records that stay in force (other apps' are ignored).
 */
export function classRetirement(record: ActiveRecord, own: Partial<Record<RaspAttackType, LayerMode>>, staying: ActiveRecord[]): { write: boolean; attacks: Partial<Record<RaspAttackType, LayerMode | null>> } {
	const needed = classesNeeded(staying.filter((r) => r.layer === GENERIC_SDK_LAYER && r.asset === record.asset && r.id !== record.id));
	const plan = planSdkClassOff({ classes: [], own, effective: (t) => own[t] ?? "off", record: { mode: record.mode === "block" ? "block" : "monitor", previous: record.previous }, others: [] }, needed);
	return plan.kind === "write" ? { write: true, attacks: plan.write.attacks } : { write: false, attacks: {} };
}

/** SHIELD: CVE function guards — the app's own virtual_patch mode to write after retiring an sdk_guard record (write false: leave it). */
export function guardRetirement(record: ActiveRecord, own: LayerMode | null, staying: ActiveRecord[]): { write: boolean; attack: LayerMode | null } {
	const othersNeedMode = staying.some(
		(r) => r.id !== record.id && r.asset === record.asset && (r.mode === "monitor" || r.mode === "block") && (r.layer === "sdk" || r.layer === SDK_GUARD_LAYER)
	);
	const plan = planSdkGuardOff({ own, effective: own ?? "off", record: { mode: record.mode === "block" ? "block" : "monitor", previous: record.previous }, othersNeedMode });
	return plan.kind === "write" && plan.write.attack !== undefined ? { write: true, attack: plan.write.attack } : { write: false, attack: own };
}
