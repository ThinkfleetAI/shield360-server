import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";
import { CONTAINMENT_MODES, containmentRank, containmentTargetOf, type ContainmentMode } from "./containment";

// SHIELD: virtual patching, OS layer — "Protect" for an OS package exposure:
// the controller's runtime containment for the asset's host or workload,
// planned without touching anything (containment-protect-store.ts writes).
// Pure.
//
//   monitor  switches the target's containment on in monitor (from off, a
//            learning period starts: DEFAULT_LEARNING_HOURS unless the
//            target says otherwise)
//   block    the second, explicit step: only from monitor (409 monitor_first
//            from off), and only with confirmBlock (409 confirm_block)
//   off      only what this screen switched on for this advisory (409
//            not_flow_enabled otherwise): the record retires, and the
//            target goes back to what it was before this screen switched it
//            on, unless another advisory's record still holds it or someone
//            changed the mode since (then it is left alone).
//
// A record (VirtualPatchProtection, layer "containment") per advisory and
// asset says this screen holds the target on for that advisory; retire
// (containment-retire.ts) drops it once the fixed OS package is reported.

export type ContainmentProtectInput = { advisory: string; asset: string; mode: ContainmentMode; confirmBlock: boolean; comment?: unknown };
export type ContainmentInputError = "advisory" | "asset" | "mode" | "confirm" | "fields";

const ADVISORY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/;
const KEYS = new Set(["advisory", "asset", "mode", "confirmBlock", CHANGE_COMMENT_FIELD]);

export function parseContainmentProtect(raw: unknown): { ok: true; input: ContainmentProtectInput } | { ok: false; error: ContainmentInputError } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "fields" };
	const b = raw as Record<string, unknown>;
	if (Object.keys(b).some((k) => !KEYS.has(k))) return { ok: false, error: "fields" };
	if (typeof b.advisory !== "string" || !ADVISORY_ID.test(b.advisory)) return { ok: false, error: "advisory" };
	const asset = containmentTargetOf(b.asset);
	if (!asset || asset !== b.asset) return { ok: false, error: "asset" };
	if (!(CONTAINMENT_MODES as readonly unknown[]).includes(b.mode)) return { ok: false, error: "mode" };
	if (b.confirmBlock !== undefined && typeof b.confirmBlock !== "boolean") return { ok: false, error: "confirm" };
	return { ok: true, input: { advisory: b.advisory, asset, mode: b.mode as ContainmentMode, confirmBlock: b.confirmBlock === true, comment: b[CHANGE_COMMENT_FIELD] } };
}

export type ContainmentRefusal = "confirm_block" | "monitor_first" | "not_flow_enabled";

export type ContainmentPrevious = { mode: ContainmentMode };

export function containmentPreviousOf(raw: unknown): ContainmentPrevious {
	const m = raw && typeof raw === "object" ? (raw as { mode?: unknown }).mode : null;
	return { mode: (CONTAINMENT_MODES as readonly unknown[]).includes(m) ? (m as ContainmentMode) : "off" };
}

export type ContainmentFlowState = {
	/** The target's mode now. */
	current: ContainmentMode;
	/** This advisory's record for the asset, while in force. */
	record: { mode: "monitor" | "block"; previous: unknown } | null;
	/** Other advisories' records in force for the same target; the first holds what was there before any of them. */
	others: { previous: unknown }[];
};

export type ContainmentPlan =
	| { kind: "refuse"; reason: ContainmentRefusal }
	| { kind: "none"; mode: ContainmentMode }
	/** Only the record changes (the target is already on, held by another advisory). */
	| { kind: "record"; mode: ContainmentMode; record: { mode: "monitor" | "block"; previous: ContainmentPrevious } }
	| {
			kind: "write";
			/** The target's new mode; startLearning: from off, a learning period begins. */
			mode: ContainmentMode;
			startLearning: boolean;
			record: { mode: "monitor" | "block"; previous: ContainmentPrevious } | "retire";
	  }
	| { kind: "retire"; reason: "changed_elsewhere" | "still_needed"; mode: ContainmentMode };

/** What a protect request does to a target's containment. */
export function planContainment(state: ContainmentFlowState, mode: ContainmentMode, confirmBlock: boolean): ContainmentPlan {
	if (mode === "off") return planContainmentOff(state);
	const inherited = state.others.length ? containmentPreviousOf(state.others[0].previous) : null;
	const previous: ContainmentPrevious = state.record ? containmentPreviousOf(state.record.previous) : (inherited ?? { mode: state.current });
	if (mode === "block") {
		if (state.current === "off") return { kind: "refuse", reason: "monitor_first" };
		if (state.current !== "block" && !confirmBlock) return { kind: "refuse", reason: "confirm_block" };
	}
	if (containmentRank(state.current) >= containmentRank(mode)) {
		// Never lowers a mode set elsewhere. Already on: with no record of its
		// own, the advisory holds it too only when this screen switched it on.
		if (state.record) {
			if (state.record.mode === mode) return { kind: "none", mode: state.current };
			// Back from block to monitor: a mode this screen set may move down,
			// while it is still what this screen set and no other advisory holds it.
			if (state.current === state.record.mode && !state.others.length) return { kind: "write", mode, startLearning: false, record: { mode: mode === "block" ? "block" : "monitor", previous } };
			return { kind: "record", mode: state.current, record: { mode: mode === "block" ? "block" : "monitor", previous } };
		}
		if (state.others.length) return { kind: "record", mode: state.current, record: { mode: mode === "block" ? "block" : "monitor", previous } };
		return { kind: "none", mode: state.current };
	}
	return { kind: "write", mode, startLearning: state.current === "off", record: { mode: mode === "block" ? "block" : "monitor", previous } };
}

/** Off (by hand or on retire): back to what it was before, while nothing else needs it and it is still as this screen left it. */
export function planContainmentOff(state: ContainmentFlowState): ContainmentPlan {
	if (!state.record) return { kind: "refuse", reason: "not_flow_enabled" };
	if (state.others.length) return { kind: "retire", reason: "still_needed", mode: state.current };
	if (state.current !== state.record.mode) return { kind: "retire", reason: "changed_elsewhere", mode: state.current };
	const before = containmentPreviousOf(state.record.previous).mode;
	return { kind: "write", mode: before, startLearning: false, record: "retire" };
}
