import { planAutoProtect } from "@/lib/security/patch-feed/auto-protect";
import { coverageOf, genericLimitsStateOf, withLayerState, type Exposure, type ExposureAsset, type LayerContext, type LayerMode } from "@/lib/security/patch-feed/exposure";
import { genericClassesOf, limitKeysOf } from "@/lib/security/patch-feed/generic";
import { protectChoice } from "@/lib/security/patch-feed/protect-choice";
import { limitsHeld, limitsModeOf, limitsPreviousOf, limitsWriteChanges, planEdgeLimits, planEdgeLimitsOff, type LimitsState } from "@/lib/security/patch-feed/protect-limits";
import { parseProtectInput } from "@/lib/security/patch-feed/protect";
import { limitsRetirement } from "@/lib/security/patch-feed/retire";
import { suggestedLimit } from "@/lib/security/patch-feed/edge-limits";
import type { EdgeLimits } from "@/lib/platform/edge/request-limits";

// SHIELD: per-route request limits — denial-of-service CVEs at Edge
// (generic.ts LIMIT_MAPPINGS, protect-limits.ts, retire.ts).

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ queryScopedTracesSql: jest.fn(), traceReadScope: jest.fn() }));

const EXHAUSTION = ["bodyBytes", "params", "jsonDepth", "jsonElements", "multipartParts"];

describe("generic claim for denial-of-service classes", () => {
	it("maps each class to the Edge limits that bound it, in any ecosystem", () => {
		expect(limitKeysOf(["CWE-1333"])).toEqual(["fieldBytes"]);
		expect(limitKeysOf(["CWE-400"])).toEqual(EXHAUSTION);
		expect(limitKeysOf(["CWE-770"])).toEqual(EXHAUSTION);
		expect(limitKeysOf(["CWE-409"])).toEqual(["bodyBytes", "decompressRatio"]);
		expect(limitKeysOf(["CWE-776"])).toEqual(["xmlEntities"]);
		expect(limitKeysOf(["CWE-89"])).toEqual([]);
		expect(genericClassesOf(["CWE-1333"], "go")).toEqual({ sdk: [], edge: [], limits: ["fieldBytes"] });
		// Entity expansion keeps the SDK's XML check too.
		expect(genericClassesOf(["CWE-776"], "npm")).toEqual({ sdk: ["xxe"], edge: [], limits: ["xmlEntities"] });
	});

	it("claims CWE-1284 only when the advisory is about a size", () => {
		expect(limitKeysOf(["CWE-1284"], "Improper validation of array index")).toEqual([]);
		expect(limitKeysOf(["CWE-1284"], "Unbounded memory allocation from a large Content-Length")).toEqual(EXHAUSTION);
	});

	it("leaves the static coverage at upgrade: limits are claimed only once on", () => {
		expect(coverageOf({ ecosystem: "npm", protections: { edge: [], sdk: [] }, cwe: ["CWE-1333"] })).toBe("upgrade");
	});
});

const OFF = { available: false, mode: "off" as LayerMode, viaFlow: false };

function asset(name: string, extra: Partial<ExposureAsset> = {}): ExposureAsset {
	return {
		kind: "app",
		name,
		ecosystem: "npm",
		package: "pkg",
		version: "1.0.0",
		fixed: "1.0.1",
		reportedFixed: null,
		firstSeen: "2026-11-01T00:00:00.000Z",
		lastSeen: "2026-11-25T00:00:00.000Z",
		status: "affected",
		sources: ["runtime"],
		edge: OFF,
		sdk: OFF,
		...extra,
	};
}

function exposure(assets: ExposureAsset[], cwe = ["CWE-1333"]): Exposure {
	return {
		advisory: "CVE-2026-1",
		aliases: [],
		title: "ReDoS in pkg",
		severity: "high",
		ecosystem: "npm",
		packages: ["pkg"],
		ranges: [],
		references: [],
		protections: { edge: [], sdk: [] },
		assets,
		resolved: false,
		firstSeen: "",
		lastSeen: "",
		origins: [],
		osv: [],
		cvss: null,
		kev: null,
		epss: null,
		coverage: "upgrade",
		cwe,
		generic: genericClassesOf(cwe, "npm", "ReDoS in pkg"),
	};
}

function ctx(limits: EdgeLimits, supported = true, appRoutes: Record<string, string[]> = { shop: ["web", "api"] }): LayerContext {
	return {
		edge: {
			rulePacks: [],
			overrides: {},
			appRoutes,
			routeMode: () => "monitor",
			routeLimits: (route) => ({ ...(limits["*"] ?? {}), ...(limits[route] ?? {}) }),
			limitsSupported: supported,
		},
		sdkMode: () => "off",
		sdkAttackMode: () => "off",
		flows: new Map(),
	};
}

describe("the edge_limits layer state", () => {
	const on = { web: { fieldBytes: { value: 65536, mode: "monitor" as const } }, api: { fieldBytes: { value: 65536, mode: "block" as const } } };

	it("claims the class (coverage generic) only while the limit is on on every route of the app", () => {
		const [e] = withLayerState([exposure([asset("shop")])], ctx(on));
		expect(e.assets[0].generic?.limits).toMatchObject({ available: true, mode: "monitor", limitKeys: ["fieldBytes"] });
		expect(e.coverage).toBe("generic");
		const [partly] = withLayerState([exposure([asset("shop")])], ctx({ web: on.web }));
		expect(partly.assets[0].generic?.limits?.mode).toBe("off");
		expect(partly.coverage).toBe("upgrade");
		const [via] = withLayerState([exposure([asset("shop")])], ctx({ "*": on.web }));
		expect(via.assets[0].generic?.limits?.mode).toBe("monitor");
	});

	it("never claims where Edge does not enforce limits or the app is not behind Edge", () => {
		const [old] = withLayerState([exposure([asset("shop")])], ctx(on, false));
		expect(old.assets[0].generic?.limits).toMatchObject({ available: false, reason: "edge_outdated", mode: "off" });
		expect(old.coverage).toBe("upgrade");
		expect(genericLimitsStateOf(exposure([asset("cart")]), "cart", ctx(on))).toMatchObject({ available: false, reason: "not_behind_edge" });
		expect(genericLimitsStateOf(exposure([asset("shop")], ["CWE-89"]), "shop", ctx(on))).toMatchObject({ available: false, reason: "no_class" });
		const [none] = withLayerState([exposure([asset("shop")], ["CWE-89"])], ctx(on));
		expect(none.assets[0].generic).not.toHaveProperty("limits");
	});
});

function state(limits: EdgeLimits, extra: Partial<LimitsState> = {}): LimitsState {
	return { keys: ["fieldBytes", "jsonDepth"], routes: ["web", "api"], limits, suggested: (_r, k) => suggestedLimit(k, undefined), record: null, others: [], ...extra };
}

describe("planEdgeLimits", () => {
	it("switches each off limit on in monitor, at safe defaults, and records what was there", () => {
		const plan = planEdgeLimits(state({}), "monitor", false);
		expect(plan.kind).toBe("write");
		if (plan.kind !== "write" || plan.record === "retire") throw new Error("plan");
		expect(plan.write.limits).toEqual({
			web: { fieldBytes: { value: 65536, mode: "monitor" }, jsonDepth: { value: 64, mode: "monitor" } },
			api: { fieldBytes: { value: 65536, mode: "monitor" }, jsonDepth: { value: 64, mode: "monitor" } },
		});
		expect(plan.mode).toBe("monitor");
		expect(limitsPreviousOf(plan.record.previous).routes.web?.fieldBytes).toEqual({ before: null, wrote: { value: 65536, mode: "monitor" } });
	});

	it("uses the route's observed body size for the body limit", () => {
		expect(suggestedLimit("bodyBytes", 3 << 20)).toBe(16 << 20);
		expect(suggestedLimit("jsonDepth", 3 << 20)).toBe(64);
		const plan = planEdgeLimits(state({}, { keys: ["bodyBytes"], suggested: (r, k) => suggestedLimit(k, r === "api" ? 3 << 20 : undefined) }), "monitor", false);
		if (plan.kind !== "write") throw new Error("plan");
		expect(plan.write.limits.api.bodyBytes?.value).toBe(16 << 20);
		expect(plan.write.limits.web.bodyBytes?.value).toBe(1 << 20);
	});

	it("never lowers or changes a limit someone set; keeps their value for one they left off", () => {
		const set: EdgeLimits = { web: { fieldBytes: { value: 100, mode: "block" } }, api: { fieldBytes: { value: 2048, mode: "off" } }, "*": { jsonDepth: { value: 20, mode: "monitor" } } };
		const plan = planEdgeLimits(state(set), "monitor", false);
		if (plan.kind !== "write" || plan.record === "retire") throw new Error("plan");
		expect(plan.write.limits.web).toEqual({ fieldBytes: { value: 100, mode: "block" } });
		expect(plan.write.limits.api).toEqual({ fieldBytes: { value: 2048, mode: "monitor" } });
		expect(plan.write.limits["*"]).toEqual({ jsonDepth: { value: 20, mode: "monitor" } });
		expect(limitsPreviousOf(plan.record.previous).routes.api?.fieldBytes?.before).toEqual({ value: 2048, mode: "off" });
		expect(limitsPreviousOf(plan.record.previous).routes.web).toBeUndefined();
	});

	it("does nothing when every limit is on already, and refuses without routes or classes", () => {
		const all: EdgeLimits = { "*": { fieldBytes: { value: 1, mode: "monitor" }, jsonDepth: { value: 1, mode: "monitor" } } };
		expect(planEdgeLimits(state(all), "monitor", false)).toEqual({ kind: "none", mode: "monitor" });
		expect(planEdgeLimits(state({}, { routes: [] }), "monitor", false)).toEqual({ kind: "refuse", reason: "not_behind_edge" });
		expect(planEdgeLimits(state({}, { keys: [] }), "monitor", false)).toEqual({ kind: "refuse", reason: "no_class" });
	});

	it("block raises monitor limits only with confirmation", () => {
		const mon: EdgeLimits = { "*": { fieldBytes: { value: 4096, mode: "monitor" }, jsonDepth: { value: 64, mode: "monitor" } } };
		expect(planEdgeLimits(state(mon), "block", false)).toEqual({ kind: "refuse", reason: "confirm_block" });
		const plan = planEdgeLimits(state(mon), "block", true);
		if (plan.kind !== "write") throw new Error("plan");
		expect(plan.write.limits.web).toEqual({ fieldBytes: { value: 4096, mode: "block" }, jsonDepth: { value: 64, mode: "block" } });
		expect(plan.mode).toBe("block");
	});

	it("joins limits another record in force switched on, without writing", () => {
		const first = planEdgeLimits(state({}), "monitor", false);
		if (first.kind !== "write" || first.record === "retire") throw new Error("plan");
		const second = planEdgeLimits(state(first.write.limits, { others: [{ previous: first.record.previous }] }), "monitor", false);
		if (second.kind !== "write" || second.record === "retire") throw new Error("plan");
		expect(limitsWriteChanges(first.write.limits, second.write)).toBe(false);
		expect(limitsHeld([{ previous: second.record.previous }])).toEqual(limitsHeld([{ previous: first.record.previous }]));
	});
});

describe("planEdgeLimitsOff and retire", () => {
	const first = () => {
		const plan = planEdgeLimits(state({ api: { fieldBytes: { value: 2048, mode: "off" } } }), "monitor", false);
		if (plan.kind !== "write" || plan.record === "retire") throw new Error("plan");
		return { limits: plan.write.limits, record: { mode: "monitor" as const, previous: plan.record.previous } };
	};

	it("puts back exactly what was there", () => {
		const { limits, record } = first();
		const off = planEdgeLimitsOff(state(limits, { record }), new Set());
		if (off.kind !== "write") throw new Error("plan");
		expect(off.write.limits).toEqual({ api: { fieldBytes: { value: 2048, mode: "off" } } });
		expect(off.record).toBe("retire");
		expect(limitsModeOf(["fieldBytes"], ["web", "api"], off.write.limits)).toBe("off");
	});

	it("leaves a limit someone changed since, and one another record still holds", () => {
		const { limits, record } = first();
		const changed = { ...limits, web: { ...limits.web, fieldBytes: { value: 999, mode: "block" as const } } };
		const off = planEdgeLimitsOff(state(changed, { record }), new Set());
		if (off.kind !== "write") throw new Error("plan");
		expect(off.write.limits.web).toEqual({ fieldBytes: { value: 999, mode: "block" } });
		expect(planEdgeLimitsOff(state(limits, { record, others: [{ previous: record.previous }] }), new Set())).toMatchObject({ kind: "none" });
		expect(planEdgeLimitsOff(state(limits), new Set())).toEqual({ kind: "refuse", reason: "not_flow_enabled" });
	});

	it("retire puts back records in order and keeps what a staying record holds", () => {
		const { limits, record } = first();
		const r1 = { id: "l1", advisory: "CVE-2026-1", asset: "shop", layer: "edge_limits", mode: "monitor", previous: record.previous };
		const back = limitsRetirement(limits, [r1], []);
		expect(back).toMatchObject({ changed: true, turnedOff: { l1: true } });
		expect(back.limits).toEqual({ api: { fieldBytes: { value: 2048, mode: "off" } } });
		const kept = limitsRetirement(limits, [r1], [{ ...r1, id: "l2", advisory: "CVE-2026-2" }]);
		expect(kept).toMatchObject({ changed: false, turnedOff: { l1: false } });
		expect(kept.limits).toEqual(limits);
		// Other layers' records are not this function's.
		expect(limitsRetirement(limits, [{ ...r1, layer: "edge" }], [])).toMatchObject({ changed: false, turnedOff: {} });
	});
});

describe("automatic protection and the row's Protect", () => {
	const withLimits = (mode: LayerMode, available = true, reason?: "not_behind_edge" | "edge_outdated"): ExposureAsset =>
		asset("shop", {
			generic: {
				sdk: { ...OFF, sdkClasses: [], edgeClasses: [], reason: "no_class" },
				edge: { ...OFF, sdkClasses: [], edgeClasses: [], reason: "no_class" },
				limits: { available, mode, viaFlow: false, sdkClasses: [], edgeClasses: [], limitKeys: ["fieldBytes"], ...(reason ? { reason } : {}) },
			},
		});

	it("plans the limits in monitor for an exposed app behind Edge, once per app and set of limits", () => {
		const plan = planAutoProtect([exposure([withLimits("off")]), { ...exposure([withLimits("off")]), advisory: "CVE-2026-2" }], { shop: ["web"] });
		expect(plan.items).toEqual([{ advisory: "CVE-2026-1", asset: "shop", layer: "edge_limits" }]);
	});

	it("leaves limits already on, an app not behind Edge and an outdated Edge alone", () => {
		expect(planAutoProtect([exposure([withLimits("monitor")])], { shop: ["web"] }).items).toEqual([]);
		const away = planAutoProtect([exposure([withLimits("off", false, "not_behind_edge")])], {});
		expect(away.items).toEqual([]);
		expect(away.missing.notBehindEdge).toEqual(["shop"]);
		expect(planAutoProtect([exposure([withLimits("off", false, "edge_outdated")])], { shop: ["web"] }).items).toEqual([]);
	});

	it("offers the limits as the row's Protect when nothing better exists", () => {
		const e = exposure([withLimits("off")]);
		expect(protectChoice(e, e.assets[0], () => true)).toMatchObject({ kind: "act", layer: "edge_limits", mode: "monitor" });
		const m = exposure([withLimits("monitor")]);
		expect(protectChoice(m, m.assets[0], () => true)).toMatchObject({ kind: "act", layer: "edge_limits", mode: "block" });
	});

	it("accepts the layer in the protect request", () => {
		expect(parseProtectInput({ advisory: "CVE-2026-1", asset: "shop", layer: "edge_limits", mode: "monitor" })).toMatchObject({ ok: true, input: { layer: "edge_limits" } });
		expect(parseProtectInput({ advisory: "CVE-2026-1", asset: "shop", layer: "edge_limit", mode: "monitor" })).toEqual({ ok: false, error: "layer" });
	});
});
