import { GENERIC_SDK_LAYER, LIMITS_LAYER, SDK_GUARD_LAYER, type Exposure, type ExposureAsset, type FlowLayer, type LayerMode, type LayerState } from "./exposure";
import { classesCanBlock } from "./generic";

// SHIELD: virtual patching — the one "Protect" a Known CVEs row offers for
// one app: the best layer that can protect it now, in this order:
//
//   1. a virtual patch made for this CVE (SDK rule, then Edge rule pack);
//   2. generic protection in the SDK (the advisory's RASP attack classes);
//   3. SHIELD: CVE function guards — a guard on the package's vulnerable
//      function (monitor only: it never offers block);
//   4. generic protection at Edge (the WAF's CRS classes), shown only: Edge
//      runs every CRS group together on a route, so it is never switched on
//      from here (the row says where to turn the route's WAF on).
//
// Each step goes monitor first, then block, as the layer cells do. Pure and
// browser-safe; the server plans and checks every action again.

export type ProtectChoice =
	/** Switch this layer to this mode (allowed: this user may change the layer). */
	| { kind: "act"; layer: FlowLayer; mode: "monitor" | "block"; state: LayerState; allowed: boolean }
	/** Already at its strongest here (block, or monitor where the layer cannot block). */
	| { kind: "protected"; layer: FlowLayer | "edge_class"; mode: LayerMode }
	/** Edge's WAF covers the class on this app's routes. */
	| { kind: "edge_class_on"; mode: LayerMode }
	/** Edge's WAF would cover it, but is off on the app's routes. */
	| { kind: "edge_class_off" }
	/**
	 * SHIELD: a protection exists for the CVE (via: a virtual patch, a function guard or an attack class), but this app has
	 * neither the SDK (sdk) nor Edge (edge) where it would run.
	 */
	| { kind: "needs_agent"; sdk: boolean; edge: boolean; via: "patch" | "guard" | "generic" }
	/** SHIELD: only a code scan found it and no running app has this name: nothing runs to protect; upgrade it in the code. */
	| { kind: "not_running" }
	/** SHIELD: a layer that could protect it could not be read, or Edge here needs an update. */
	| { kind: "unavailable"; reason: "unknown" | "edge_outdated" }
	/** Nothing can protect it: upgrade. */
	| { kind: "none" };

type Candidate = { layer: FlowLayer; state: LayerState; canBlock: boolean };

const next = (c: Candidate): "monitor" | "block" | null => {
	if (c.state.mode === "off") return "monitor";
	if (c.state.mode === "monitor" && c.canBlock) return "block";
	return null;
};

/** The primary action for one app of one exposure; `canAct(layer)`: whether this user may change that layer. */
export function protectChoice(exposure: Pick<Exposure, "generic" | "protections">, asset: Pick<ExposureAsset, "edge" | "sdk" | "generic" | "guard" | "deployment">, canAct: (layer: FlowLayer) => boolean): ProtectChoice {
	// SHIELD: not running anywhere: no layer applies, and saying "not behind Edge" or "no SDK" would read as a gap to close.
	if (asset.deployment === "code_only") return { kind: "not_running" };
	const candidates: Candidate[] = [];
	if (asset.sdk.available) candidates.push({ layer: "sdk", state: asset.sdk, canBlock: true });
	// An Edge pack on follows its routes' WAF mode: there is no block step for it here.
	if (asset.edge.available) candidates.push({ layer: "edge", state: asset.edge, canBlock: false });
	const sdkClass = asset.generic?.sdk;
	if (sdkClass?.available) candidates.push({ layer: GENERIC_SDK_LAYER, state: sdkClass, canBlock: classesCanBlock(sdkClass.sdkClasses) });
	// SHIELD: per-route request limits — a denial-of-service class: the app's Edge request limits (protect-limits.ts).
	const limits = asset.generic?.limits;
	if (limits?.available) candidates.push({ layer: LIMITS_LAYER, state: limits, canBlock: true });
	// SHIELD: CVE function guards — after the layers that can block, so a guard in monitor never hides them.
	if (asset.guard?.available) candidates.push({ layer: SDK_GUARD_LAYER, state: asset.guard, canBlock: false });
	// The first candidate is the best layer; a stronger one already in force wins over switching a weaker one on.
	const strongest = candidates.find((c) => next(c) === null);
	if (strongest) return { kind: "protected", layer: strongest.layer, mode: strongest.state.mode };
	const actable = candidates.find((c) => next(c) && canAct(c.layer)) ?? candidates.find((c) => next(c));
	if (actable) return { kind: "act", layer: actable.layer, mode: next(actable)!, state: actable.state, allowed: canAct(actable.layer) };
	const edgeClass = asset.generic?.edge;
	if (edgeClass?.available) return edgeClass.mode === "off" ? { kind: "edge_class_off" } : { kind: "edge_class_on", mode: edgeClass.mode };
	// A protection exists, but nothing runs on this app to enforce it: say what to install instead of "nothing",
	// so the row never says "no protection" under a Virtual patch, Function guard or Generic coverage badge.
	const missing = (reason: LayerState["reason"], states: (LayerState | undefined)[]) => states.some((s) => s?.reason === reason);
	const patchSdk = asset.sdk.reason === "no_sdk";
	const patchEdge = asset.edge.reason === "not_behind_edge";
	const sdk = missing("no_sdk", [asset.sdk, asset.generic?.sdk, asset.guard]);
	const edge = missing("not_behind_edge", [asset.edge, edgeClass, asset.generic?.limits]);
	if (sdk || edge) return { kind: "needs_agent", sdk, edge, via: patchSdk || patchEdge ? "patch" : asset.guard?.reason === "no_sdk" ? "guard" : "generic" };
	const states = [asset.sdk, asset.edge, asset.generic?.sdk, edgeClass, asset.generic?.limits, asset.guard];
	if (missing("unknown", states)) return { kind: "unavailable", reason: "unknown" };
	if (missing("edge_outdated", states)) return { kind: "unavailable", reason: "edge_outdated" };
	return { kind: "none" };
}
