import { isOsEcosystem } from "@/lib/security/os-packages/ecosystems";
import type { Exposure, ExposureAsset } from "@/lib/security/patch-feed/exposure";
import { CONTAINMENT_LAYER, enforcementOf, isHostTarget, type ContainmentMode, type EnforcementKind, type MechanismsIn } from "./containment";
import { edgeShieldOf, type EdgeShield, type Listener } from "./edge-shield";

// SHIELD: virtual patching, OS layer — what protects an OS package
// exposure's asset, beside the upgrade that fixes it:
//
//   Edge rule     a feed Edge pack for the CVE (its exploit arrives in HTTP
//                 traffic), on the workload's Edge routes: exposure.ts
//                 edgeStateOf, exactly as for an app. Never on a host target.
//   Edge shield   Edge terminates the protocol the bug is in (edge-shield.ts;
//                 coverage, not a patch).
//   containment   what the controller does about what an exploit does next.
//
// The SDK never applies to an OS package (exposure.ts sdkRulesFor). This file
// fills in the last two; pure and browser-safe; exposure-read.ts reads the
// inputs.

export type ContainmentLayerState = {
	/** No controller has reported this target, or containment could not be read. */
	available: boolean;
	reason?: "unknown";
	mode: ContainmentMode;
	/** This screen switched it on (for this advisory). */
	viaFlow: boolean;
	learning: boolean;
	learnUntil: string | null;
	/** What block does on the controller that reported last: deny (BPF LSM), kill (SIGKILL after the fact), report only, or unknown (never reported). */
	enforcement: EnforcementKind;
	reportedAt: string | null;
};

export type OsLayer = {
	target: "host" | "workload";
	shield: EdgeShield;
	containment: ContainmentLayerState;
};

export type ContainmentPolicyView = { target: string; mode: ContainmentMode; learnUntil: string | null; reported: { mechanisms?: MechanismsIn } | null; reportedAt: string | null };

export type OsLayerContext = {
	/** Each app's Edge routes; null: the Edge settings could not be read. */
	appRoutes: Record<string, string[]> | null;
	/** Each service's listeners from the service map; null: not read. */
	listeners: Record<string, Listener[]> | null;
	/** Containment policies by target; null: could not be read. */
	policies: Map<string, ContainmentPolicyView> | null;
	/** Active flow records: "advisory\u0000asset" of containment records in force. */
	flows: Set<string>;
};

export const osFlowKey = (advisory: string, asset: string) => `${advisory}\u0000${asset}`;

export const isOsAsset = (a: Pick<ExposureAsset, "ecosystem">) => isOsEcosystem(a.ecosystem);

const OFF: ContainmentLayerState = { available: false, reason: "unknown", mode: "off", viaFlow: false, learning: false, learnUntil: null, enforcement: "unknown", reportedAt: null };

export function containmentStateOf(advisory: string, asset: string, ctx: OsLayerContext, now: Date): ContainmentLayerState {
	const viaFlow = ctx.flows.has(osFlowKey(advisory, asset));
	if (!ctx.policies) return { ...OFF, viaFlow };
	const p = ctx.policies.get(asset);
	const learnUntil = p?.learnUntil ?? null;
	const mode = p?.mode ?? "off";
	return {
		available: true,
		mode,
		viaFlow,
		learning: mode !== "off" && !!learnUntil && Date.parse(learnUntil) > now.getTime(),
		learnUntil,
		enforcement: p?.reported?.mechanisms ? enforcementOf(p.reported.mechanisms) : "unknown",
		reportedAt: p?.reportedAt ?? null,
	};
}

/** The exposures with each OS package asset's kind and OS layer filled in; other assets as they were. */
export function withOsLayer(exposures: Exposure[], ctx: OsLayerContext, now: Date): Exposure[] {
	return exposures.map((e) => {
		if (!e.assets.some(isOsAsset)) return e;
		return {
			...e,
			assets: e.assets.map((a) => {
				if (!isOsAsset(a)) return a;
				const host = isHostTarget(a.name);
				const routes = ctx.appRoutes === null ? null : (ctx.appRoutes[a.name] ?? []);
				const os: OsLayer = {
					target: host ? "host" : "workload",
					shield: edgeShieldOf({ package: a.package, routes, host, listeners: ctx.listeners ? (ctx.listeners[a.name] ?? null) : null }),
					containment: containmentStateOf(e.advisory, a.name, ctx, now),
				};
				return { ...a, kind: os.target, os };
			}),
		};
	});
}

export { CONTAINMENT_LAYER };
