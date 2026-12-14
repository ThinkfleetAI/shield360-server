import { appNameOf } from "@/lib/security/app-identity";
import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";
import { isRaspAttackType, type RaspAttackType } from "@/lib/security/rasp/types";
import { GENERIC_SDK_LAYER, LAYER_MODES, LIMITS_LAYER, modeRank, packModeOn, PROTECT_LAYERS, sdkClassesMode, SDK_GUARD_LAYER, type FlowLayer, type LayerMode } from "./exposure";
import { classModeFor } from "./generic";
import { parseGuardRule, type CveGuardRule } from "./guards";

// SHIELD: virtual patching — "Protect" on the Known CVEs screen, planned
// without touching anything (protect-store.ts writes the plan through the
// mechanisms that already own each setting). Pure.
//
//   edge  turns the advisory's Edge rule packs on through the rules engine's
//         managed rule group override (groups.packs). A pack is on for the
//         whole environment and acts as each route's WAF mode says: it blocks
//         on routes whose WAF blocks and reports elsewhere. SHIELD: virtual
//         patching — and with its own mode (groups.packModes): in monitor it
//         never blocks, whatever the routes' mode, so the mode an app gets is
//         its routes' mode at most.
//   sdk   sets the app's own virtual_patch attack mode in its RASP settings
//         (every SDK virtual patch of that app follows it).
//   sdk_class  SHIELD: generic protection — sets the app's own mode for the
//         advisory's RASP attack classes (generic.ts: SQL injection, path
//         traversal, …) in its RASP settings. Several advisories often need
//         the same class of the same app: each keeps its own record, the
//         first holds what was there before, and a class is put back only
//         when no other record in force for that app still needs it.
//         Edge's generic classes are never switched here: CRS scores every
//         group together on a route, so there is no switch for one class or
//         one app.
//   sdk_guard  SHIELD: CVE function guards — hands the app the advisory's
//         function guards (guards.ts) through its signed config, while the
//         record is in force (guard-delivery.ts). Monitor only: a guard's
//         action is monitor and nothing raises it (promote.ts). Guards are
//         capped by the app's virtual_patch mode, so one that is off is
//         raised to monitor, and put back on off only while it is still what
//         this record wrote and no other record of the app (sdk or
//         sdk_guard) needs it.
//
// Block gating: any change that leaves the layer blocking for the app (an SDK
// block, or an Edge pack switched on where the app's routes already block)
// needs `confirmBlock: true`; without it the answer is 409 confirm_block and
// nothing is written. "Protect in monitor" never needs it where it monitors.
//
// This flow only undoes what it did: "off" needs a protection this screen
// switched on, and puts back what was there before, and only while the
// setting is still what this screen wrote. A protection set anywhere else is
// never turned off from here.

export type ProtectInput = {
	advisory: string;
	asset: string;
	layer: FlowLayer;
	mode: LayerMode;
	confirmBlock: boolean;
	/** Passed through to change control. */
	comment?: unknown;
};

export type ProtectInputError = "advisory" | "asset" | "layer" | "mode" | "confirm" | "fields";

const ADVISORY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/;
const KEYS = new Set(["advisory", "asset", "layer", "mode", "confirmBlock", CHANGE_COMMENT_FIELD]);

export function parseProtectInput(raw: unknown): { ok: true; input: ProtectInput } | { ok: false; error: ProtectInputError } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "fields" };
	const b = raw as Record<string, unknown>;
	if (Object.keys(b).some((k) => !KEYS.has(k))) return { ok: false, error: "fields" };
	if (typeof b.advisory !== "string" || !ADVISORY_ID.test(b.advisory)) return { ok: false, error: "advisory" };
	const asset = appNameOf(b.asset);
	if (!asset || asset !== b.asset) return { ok: false, error: "asset" };
	// SHIELD: per-route request limits — edge_limits too (protect-limits.ts); SHIELD: CVE function guards — sdk_guard.
	if (!(PROTECT_LAYERS as readonly unknown[]).includes(b.layer) && b.layer !== GENERIC_SDK_LAYER && b.layer !== LIMITS_LAYER && b.layer !== SDK_GUARD_LAYER) return { ok: false, error: "layer" };
	if (!(LAYER_MODES as readonly unknown[]).includes(b.mode)) return { ok: false, error: "mode" };
	if (b.confirmBlock !== undefined && typeof b.confirmBlock !== "boolean") return { ok: false, error: "confirm" };
	return {
		ok: true,
		input: { advisory: b.advisory, asset, layer: b.layer as FlowLayer, mode: b.mode as LayerMode, confirmBlock: b.confirmBlock === true, comment: b[CHANGE_COMMENT_FIELD] },
	};
}

export type Refusal = "confirm_block" | "not_flow_enabled" | "no_patch" | "not_behind_edge" | "sdk_off" | "no_class" | "no_sdk" | "monitor_only" | /** SHIELD: per-route request limits — an Edge instance here does not read them yet. */ "edge_outdated";

/** What a protect or off does: nothing (already so), a refusal, or the write and the record to keep. */
export type Plan<W> =
	| { kind: "refuse"; reason: Refusal }
	| { kind: "none"; mode: LayerMode }
	| { kind: "write"; write: W; mode: LayerMode; record: { mode: "monitor" | "block"; previous: unknown } | "retire" };

// ------------------------------------------------------------------ edge

export type EdgeOverrides = Record<string, boolean>;
/** SHIELD: virtual patching — the rules engine's pack modes (model.ts ManagedGroups.packModes). */
export type EdgePackModes = Record<string, "monitor" | "block">;
/** `modes`: SHIELD: pack modes — each pack mode this screen set, and what it was before (null: none, the pack followed its routes). */
export type EdgePrevious = { packs: Record<string, boolean | null>; modes?: Record<string, "monitor" | "block" | null> };

export function edgePreviousOf(raw: unknown): EdgePrevious {
	const packs: Record<string, boolean | null> = {};
	const p = raw && typeof raw === "object" ? (raw as { packs?: unknown }).packs : null;
	if (p && typeof p === "object" && !Array.isArray(p)) {
		for (const [id, v] of Object.entries(p as Record<string, unknown>)) packs[id] = typeof v === "boolean" ? v : null;
	}
	const m = raw && typeof raw === "object" ? (raw as { modes?: unknown }).modes : null;
	if (!m || typeof m !== "object" || Array.isArray(m)) return { packs };
	const modes: Record<string, "monitor" | "block" | null> = {};
	for (const [id, v] of Object.entries(m as Record<string, unknown>)) modes[id] = v === "monitor" || v === "block" ? v : null;
	return { packs, modes };
}

/** The packs a record holds: those it switched on and those whose mode it set. */
const heldPacks = (raw: unknown) => {
	const prev = edgePreviousOf(raw);
	return [...Object.keys(prev.packs), ...Object.keys(prev.modes ?? {})];
};

export type EdgeState = {
	packIds: string[];
	rulePacks: string[];
	overrides: EdgeOverrides;
	/** SHIELD: virtual patching — the pack modes now (absent: every pack follows its routes). */
	modes?: EdgePackModes;
	/** The app's routes' strongest WAF mode (exposure.ts routesMode); null: the app is not behind Edge. */
	routesMode: LayerMode | null;
	/** This screen's record for this advisory and app, while in force. */
	record: { mode: "monitor" | "block"; previous: unknown } | null;
	/** The `previous` of other records in force that switched on the same packs: the first one holds what was there before any of them. */
	others: { previous: unknown }[];
};

const isOn = (id: string, s: { rulePacks: string[]; overrides: EdgeOverrides }) => s.overrides[id] ?? s.rulePacks.includes(id);

/** What the app's packs do: the strongest of those on, each in its own mode (exposure.ts packModeOn). */
function edgeModeOf(packIds: string[], s: { rulePacks: string[]; overrides: EdgeOverrides }, modes: EdgePackModes, routes: LayerMode | null): LayerMode {
	const on = packIds.filter((id) => isOn(id, s)).map((id) => packModeOn(routes ?? "off", modes[id]));
	return on.length ? on.reduce((a, b) => (modeRank(b) > modeRank(a) ? b : a)) : "off";
}

/**
 * Edge: the overrides and pack modes to write, or why not. SHIELD: virtual
 * patching — a pack this screen switches on gets the requested mode (monitor:
 * it never blocks, cli/internal/edge/pack_modes.go), so "Protect in monitor"
 * never blocks, also on routes whose WAF blocks. A pack on already (by hand or
 * by another protection) keeps its mode, unless block is asked for and it
 * monitors: that raises it. A mode this record set may move either way. A
 * pack never blocks where the app's routes only monitor.
 */
export function planEdge(state: EdgeState, mode: LayerMode, confirmBlock: boolean): Plan<{ overrides: EdgeOverrides; modes: EdgePackModes }> {
	if (!state.packIds.length) return { kind: "refuse", reason: "no_patch" };
	if (mode === "off") return planEdgeOff(state, new Set());
	if (state.routesMode === null) return { kind: "refuse", reason: "not_behind_edge" };
	const want: "monitor" | "block" = mode === "block" ? "block" : "monitor";
	const modesNow = state.modes ?? {};
	const inherited = state.others.map((o) => edgePreviousOf(o.previous));
	const mine = edgePreviousOf(state.record?.previous);
	const previous: EdgePrevious = { packs: { ...mine.packs }, modes: { ...(mine.modes ?? {}) } };
	const overrides = { ...state.overrides };
	const modes = { ...modesNow };
	let writes = false;
	let joined = false;
	for (const id of state.packIds) {
		const ours = id in mine.packs || id in (mine.modes ?? {});
		if (!isOn(id, state)) {
			const before = inherited.find((p) => id in p.packs);
			previous.packs[id] = before ? before.packs[id] : (state.overrides[id] ?? null);
			overrides[id] = true;
		} else if (ours ? modesNow[id] === want : !(want === "block" && modesNow[id] === "monitor")) {
			// On already in the mode asked for, or on by hand or by another protection at least as strong: left as it is.
			// On by another protection in force: recorded here too, with what was there before it, so the pack stays
			// on while this exposure is open (and goes back only once the last of them is off).
			const other = !ours ? inherited.find((p) => id in p.packs || (p.modes && id in p.modes)) : undefined;
			if (other) {
				if (id in other.packs) previous.packs[id] = other.packs[id];
				if (other.modes && id in other.modes) previous.modes![id] = other.modes[id];
				joined = true;
			}
			continue;
		}
		if (modesNow[id] !== want) {
			if (!(id in previous.modes!)) {
				const before = inherited.find((p) => p.modes && id in p.modes);
				previous.modes![id] = before ? (before.modes![id] ?? null) : (modesNow[id] ?? null);
			}
			modes[id] = want;
		}
		writes = true;
	}
	const after = edgeModeOf(state.packIds, { rulePacks: state.rulePacks, overrides }, modes, state.routesMode);
	if (!writes) {
		const now = edgeModeOf(state.packIds, state, modesNow, state.routesMode);
		const recordChanges = !state.record || state.record.mode !== want || JSON.stringify(previous) !== JSON.stringify({ packs: mine.packs, modes: mine.modes ?? {} });
		if (!joined || !recordChanges) return { kind: "none", mode: now };
		if (!Object.keys(previous.modes!).length) delete previous.modes;
		// Nothing to write in the rule set; only the record (edgeWriteChanges is false).
		return { kind: "write", write: { overrides: { ...state.overrides }, modes: { ...modesNow } }, mode: now, record: { mode: want, previous } };
	}
	if (after === "block" && want === "block" && !confirmBlock) return { kind: "refuse", reason: "confirm_block" };
	if (!Object.keys(previous.modes!).length) delete previous.modes;
	return { kind: "write", write: { overrides, modes }, mode: after, record: { mode: want, previous } };
}

/** Whether an Edge write changes the rule set (a record joining packs another protection switched on writes none). */
export function edgeWriteChanges(state: Pick<EdgeState, "overrides" | "modes">, write: { overrides: EdgeOverrides; modes: EdgePackModes }): boolean {
	const same = (a: Record<string, unknown>, b: Record<string, unknown>) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);
	return !same(state.overrides, write.overrides) || !same(state.modes ?? {}, write.modes);
}

/**
 * Edge off (by hand or on retire): each pack this screen switched on goes back
 * to its override before, and each pack mode it set to the mode before, unless
 * another record in force still needs the pack (`stillNeeded`, or `others`),
 * or the setting is no longer what this screen wrote (someone changed it
 * since: left alone).
 */
export function planEdgeOff(state: EdgeState, stillNeeded: Set<string>): Plan<{ overrides: EdgeOverrides; modes: EdgePackModes }> {
	if (!state.record) return { kind: "refuse", reason: "not_flow_enabled" };
	const prev = edgePreviousOf(state.record.previous);
	const othersNeed = new Set(state.others.flatMap((o) => heldPacks(o.previous)));
	const overrides = { ...state.overrides };
	const modes = { ...(state.modes ?? {}) };
	let changed = false;
	for (const [id, before] of Object.entries(prev.packs)) {
		if (stillNeeded.has(id) || othersNeed.has(id)) continue;
		if (overrides[id] !== true) continue;
		if (before === null) delete overrides[id];
		else overrides[id] = before;
		changed = true;
	}
	for (const [id, before] of Object.entries(prev.modes ?? {})) {
		if (stillNeeded.has(id) || othersNeed.has(id)) continue;
		if (modes[id] !== state.record.mode) continue;
		if (before === null) delete modes[id];
		else modes[id] = before;
		changed = true;
	}
	const after = edgeModeOf(state.packIds, { rulePacks: state.rulePacks, overrides }, modes, state.routesMode);
	if (!changed) return { kind: "none", mode: after };
	return { kind: "write", write: { overrides, modes }, mode: after, record: "retire" };
}

// ------------------------------------------------------------------- sdk

export type SdkPrevious = { attack: LayerMode | null };

export function sdkPreviousOf(raw: unknown): SdkPrevious {
	const a = raw && typeof raw === "object" ? (raw as { attack?: unknown }).attack : null;
	return { attack: (LAYER_MODES as readonly unknown[]).includes(a) ? (a as LayerMode) : null };
}

export type SdkState = {
	hasPatch: boolean;
	/** The app's own virtual_patch mode (null: it follows its default mode). */
	own: LayerMode | null;
	/** What the SDK gets now. */
	effective: LayerMode;
	/** RASP is switched off for the app (disabled or the kill switch): a mode would change nothing. */
	off: boolean;
	record: { mode: "monitor" | "block"; previous: unknown } | null;
};

/** SDK: the app's own virtual_patch mode to write (null: remove it, follow the default), or why not. */
export function planSdk(state: SdkState, mode: LayerMode, confirmBlock: boolean): Plan<{ attack: LayerMode | null }> {
	if (!state.hasPatch) return { kind: "refuse", reason: "no_patch" };
	if (mode === "off") return planSdkOff(state);
	if (state.off) return { kind: "refuse", reason: "sdk_off" };
	// Never lowers a mode set elsewhere; a mode this screen set may move either way.
	if (!state.record && modeRank(state.effective) >= modeRank(mode)) return { kind: "none", mode: state.effective };
	if (state.record && state.own === mode) return { kind: "none", mode: state.effective };
	if (mode === "block" && !confirmBlock) return { kind: "refuse", reason: "confirm_block" };
	const previous: SdkPrevious = state.record ? sdkPreviousOf(state.record.previous) : { attack: state.own };
	return { kind: "write", write: { attack: mode }, mode, record: { mode: mode === "block" ? "block" : "monitor", previous } };
}

/** SDK off: the app's own mode before, only while it is still what this screen wrote. */
export function planSdkOff(state: SdkState): Plan<{ attack: LayerMode | null }> {
	if (!state.record) return { kind: "refuse", reason: "not_flow_enabled" };
	if (state.own !== state.record.mode) return { kind: "none", mode: state.effective };
	const before = sdkPreviousOf(state.record.previous).attack;
	return { kind: "write", write: { attack: before }, mode: before ?? state.effective, record: "retire" };
}

// ------------------------------------------------------------- sdk_class

/** SHIELD: generic protection — per class, the app's own mode before any record in force switched it (null: it followed the default). */
export type ClassPrevious = { attacks: Partial<Record<RaspAttackType, LayerMode | null>> };

export function classPreviousOf(raw: unknown): ClassPrevious {
	const attacks: ClassPrevious["attacks"] = {};
	const a = raw && typeof raw === "object" ? (raw as { attacks?: unknown }).attacks : null;
	if (a && typeof a === "object" && !Array.isArray(a)) {
		for (const [type, v] of Object.entries(a as Record<string, unknown>)) {
			if (!isRaspAttackType(type)) continue;
			attacks[type] = (LAYER_MODES as readonly unknown[]).includes(v) ? (v as LayerMode) : null;
		}
	}
	return { attacks };
}

export type ClassState = {
	/** The advisory's SDK classes in its ecosystem (generic.ts). */
	classes: RaspAttackType[];
	/** The app reports the package through its SDK at runtime. */
	reports: boolean;
	/** The app's own mode per class (absent: it follows its default mode). */
	own: Partial<Record<RaspAttackType, LayerMode>>;
	/** What the SDK gets now per class (XSS never blocks). */
	effective: (type: RaspAttackType) => LayerMode;
	/** RASP is switched off for the app (disabled or the kill switch). */
	off: boolean;
	/** This screen's record for this advisory and app, while in force. */
	record: { mode: "monitor" | "block"; previous: unknown } | null;
	/** The other sdk_class records in force for the same app (never another app's or environment's). */
	others: { mode: "monitor" | "block"; previous: unknown }[];
};

type ClassWrite = { attacks: Partial<Record<RaspAttackType, LayerMode | null>> };

/** The classes other records in force hold for this app, with the highest mode any of them wrote. */
function heldByOthers(others: ClassState["others"]): Map<RaspAttackType, "monitor" | "block"> {
	const held = new Map<RaspAttackType, "monitor" | "block">();
	for (const o of others) {
		for (const t of Object.keys(classPreviousOf(o.previous).attacks) as RaspAttackType[]) {
			const wrote = classModeFor(t, o.mode);
			const had = held.get(t);
			if (!had || modeRank(wrote) > modeRank(had)) held.set(t, wrote);
		}
	}
	return held;
}

/**
 * SDK classes on: the app's own mode for each class to write, or why not.
 * Never lowers a mode set elsewhere, nor one another record in force needs;
 * a class already at the mode because another record switched it on is
 * recorded here too (so it stays on while this exposure is open), with the
 * mode before inherited from that record. A class at the mode by hand is not
 * this screen's and is left out of the record.
 */
export function planSdkClass(state: ClassState, mode: LayerMode, confirmBlock: boolean): Plan<ClassWrite> {
	if (!state.classes.length) return { kind: "refuse", reason: "no_class" };
	if (mode === "off") return planSdkClassOff(state, new Map());
	if (!state.reports) return { kind: "refuse", reason: "no_sdk" };
	if (state.off) return { kind: "refuse", reason: "sdk_off" };
	const want = mode === "block" ? "block" : "monitor";
	const held = heldByOthers(state.others);
	const inherited = state.others.map((o) => classPreviousOf(o.previous).attacks);
	const mine = classPreviousOf(state.record?.previous).attacks;
	const previous: ClassPrevious = { attacks: { ...mine } };
	const attacks: ClassWrite["attacks"] = {};
	for (const t of state.classes) {
		const target = classModeFor(t, want);
		const now = state.effective(t);
		const ours = t in mine;
		const othersHold = held.get(t);
		if (modeRank(now) < modeRank(target)) {
			attacks[t] = target;
		} else if (ours && modeRank(now) > modeRank(target) && state.own[t] === now && (!othersHold || modeRank(othersHold) <= modeRank(target))) {
			// Lowering only what this record wrote, and only to what no other record needs.
			attacks[t] = target;
		} else if (!ours && !othersHold) {
			// At the mode already, by hand or by default: not this screen's.
			continue;
		}
		if (!(t in previous.attacks)) {
			const before = inherited.find((p) => t in p);
			previous.attacks[t] = before ? (before[t] ?? null) : (state.own[t] ?? null);
		}
	}
	const after = (t: RaspAttackType) => (t in attacks ? (attacks[t] as LayerMode) : state.effective(t));
	const modeAfter = sdkClassesMode(state.classes, after);
	const writes = Object.keys(attacks).length > 0;
	const recordChanges = !state.record || state.record.mode !== want || Object.keys(previous.attacks).length !== Object.keys(mine).length;
	if (!writes && !(Object.keys(previous.attacks).length && recordChanges)) return { kind: "none", mode: modeAfter };
	if (writes && Object.values(attacks).includes("block") && !confirmBlock) return { kind: "refuse", reason: "confirm_block" };
	return { kind: "write", write: { attacks }, mode: modeAfter, record: { mode: want, previous } };
}

/**
 * SDK classes off (by hand or on retire): each class this record switched on
 * goes back to the app's own mode before, only while the app's own mode is
 * still what this record wrote (someone changed it since: left alone). Where
 * another record in force for the app still needs the class (`stillNeeded`,
 * or `others`), it stays on at the highest mode they need: lowered from this
 * record's block to their monitor, never switched off.
 */
export function planSdkClassOff(state: Pick<ClassState, "classes" | "own" | "effective" | "record" | "others">, stillNeeded: Map<RaspAttackType, "monitor" | "block">): Plan<ClassWrite> {
	if (!state.record) return { kind: "refuse", reason: "not_flow_enabled" };
	const previous = classPreviousOf(state.record.previous).attacks;
	const held = heldByOthers(state.others);
	stillNeeded.forEach((m, t) => {
		const had = held.get(t);
		if (!had || modeRank(m) > modeRank(had)) held.set(t, m);
	});
	const attacks: ClassWrite["attacks"] = {};
	for (const [t, before] of Object.entries(previous) as [RaspAttackType, LayerMode | null][]) {
		const wrote = classModeFor(t, state.record.mode);
		if (state.own[t] !== wrote) continue;
		const need = held.get(t);
		if (need) {
			if (modeRank(need) < modeRank(wrote)) attacks[t] = need;
			continue;
		}
		attacks[t] = before;
	}
	const after = (t: RaspAttackType): LayerMode => (t in attacks ? (attacks[t] ?? state.effective(t)) : state.effective(t));
	const mode = state.classes.length ? sdkClassesMode(state.classes, after) : "off";
	if (!Object.keys(attacks).length) return { kind: "none", mode };
	return { kind: "write", write: { attacks }, mode, record: "retire" };
}

/** SHIELD: generic protection — the classes the given sdk_class records hold for one app, with the highest mode each wrote. */
export function classesNeeded(records: { mode: string; previous: unknown }[]): Map<RaspAttackType, "monitor" | "block"> {
	return heldByOthers(records.map((r) => ({ mode: r.mode === "block" ? "block" : "monitor", previous: r.previous })));
}

// ------------------------------------------------------------- sdk_guard

/** SHIELD: CVE function guards — the app's own virtual_patch mode before (null: it followed its default), whether this record raised it, and the guards it hands out. */
export type GuardPrevious = { attack: LayerMode | null; raised: boolean; guards: CveGuardRule[] };

/** A stored record's `previous`, read back: guards that no longer pass the check are dropped. */
export function guardPreviousOf(raw: unknown): GuardPrevious {
	const r = raw && typeof raw === "object" ? (raw as { attack?: unknown; raised?: unknown; guards?: unknown }) : {};
	const attack = (LAYER_MODES as readonly unknown[]).includes(r.attack) ? (r.attack as LayerMode) : null;
	const guards = Array.isArray(r.guards) ? r.guards.map(parseGuardRule).filter((g): g is CveGuardRule => !!g) : [];
	return { attack, raised: r.raised === true, guards };
}

export type GuardState = {
	/** The advisory's guards for the app's package (guards.ts). */
	guards: CveGuardRule[];
	/** The app reports the package through its SDK at runtime. */
	reports: boolean;
	/** The app's own virtual_patch mode (null: it follows its default mode). */
	own: LayerMode | null;
	/** What the SDK gets now for virtual patches (and guards). */
	effective: LayerMode;
	/** RASP is switched off for the app (disabled or the kill switch). */
	off: boolean;
	record: { mode: "monitor" | "block"; previous: unknown } | null;
	/** Another record in force for the app (sdk, or sdk_guard of another advisory) that needs its virtual_patch mode. */
	othersNeedMode: boolean;
	/** Another sdk_guard record in force for the app that raised the mode: what was there before it (a new record inherits it, so the last one off puts it back). */
	inherited?: { attack: LayerMode | null } | null;
};

/** undefined: leave the app's virtual_patch mode as it is. */
type GuardWrite = { attack: LayerMode | null | undefined };

const sameGuards = (a: CveGuardRule[], b: CveGuardRule[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * SHIELD: CVE function guards on: the record to keep (it is what delivers the
 * guards) and, when the app's virtual_patch mode is off, monitor for it.
 * Block is refused: guards are monitor-only until the SDKs have per-rule
 * modes. A record in force with other guards than the advisory gives now is
 * rewritten (the curated map or the advisory changed).
 */
export function planSdkGuard(state: GuardState, mode: LayerMode): Plan<GuardWrite> {
	if (!state.guards.length) return { kind: "refuse", reason: "no_patch" };
	if (mode === "off") return planSdkGuardOff(state);
	if (mode === "block") return { kind: "refuse", reason: "monitor_only" };
	if (!state.reports) return { kind: "refuse", reason: "no_sdk" };
	if (state.off) return { kind: "refuse", reason: "sdk_off" };
	const mine = state.record ? guardPreviousOf(state.record.previous) : null;
	const raise = modeRank(state.effective) < modeRank("monitor");
	if (mine && !raise && state.record?.mode === "monitor" && sameGuards(mine.guards, state.guards)) return { kind: "none", mode: "monitor" };
	const previous: GuardPrevious = mine
		? { attack: mine.attack, raised: mine.raised || raise, guards: state.guards }
		: state.inherited
			? { attack: state.inherited.attack, raised: true, guards: state.guards }
			: { attack: state.own, raised: raise, guards: state.guards };
	return { kind: "write", write: { attack: raise ? "monitor" : undefined }, mode: "monitor", record: { mode: "monitor", previous } };
}

/**
 * SHIELD: CVE function guards off (by hand or on retire): the guards stop with
 * the record; the app's virtual_patch mode goes back to what it was only when
 * this record raised it, it is still monitor, and no other record of the app
 * needs it.
 */
export function planSdkGuardOff(state: Pick<GuardState, "own" | "effective" | "record" | "othersNeedMode">): Plan<GuardWrite> {
	if (!state.record) return { kind: "refuse", reason: "not_flow_enabled" };
	const prev = guardPreviousOf(state.record.previous);
	const restore = prev.raised && state.own === "monitor" && !state.othersNeedMode;
	return { kind: "write", write: { attack: restore ? prev.attack : undefined }, mode: "off", record: "retire" };
}
