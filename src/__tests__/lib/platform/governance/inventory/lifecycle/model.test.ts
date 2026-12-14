/**
 * @jest-environment node
 */
// Inventory lifecycle — the pure rules: the comparator (normalised material
// attributes and their fingerprint), classification into new / unchanged /
// changed / vanished / unknown / retired with the grace period and the
// unhealthy-source guard, snapshot deltas, settings bounds, and source health.
import {
	classify,
	clampSettings,
	diffAttributes,
	diffSnapshots,
	fingerprint,
	materialAttributes,
	parseSettingsUpdate,
	sourcesHealthy,
	viewState,
	type LifecycleRecord,
	type Observation,
	type SnapshotEntry,
	type SourceHealth,
} from "@/lib/platform/governance/inventory/lifecycle/model";
import { computeSourceHealth, devicesFor, observedAt } from "@/lib/platform/governance/inventory/lifecycle/health";
import { assembleInventory, EMPTY_INPUT } from "@/lib/platform/governance/inventory/assemble";
import { catalogToolNames, endpointHost } from "@/lib/platform/governance/inventory/sources";
import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";

jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));

const DAY = 86_400_000;
const NOW = new Date("2026-10-16T12:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

const HEALTHY: SourceHealth = {
	sources: { collector_usage: true, app_activity: true, site_activity: true, network: true, traces: true, gateway: true, subscription: true, connector: true, vendor_keys: true },
	devices: { dev1: true, dev2: true },
	anyDeviceReporting: true,
};
const SILENT_DEVICE: SourceHealth = { ...HEALTHY, devices: { dev1: false, dev2: true } };

function obs(attributes: Record<string, string[]>, at: Date | null = NOW, patch: Partial<Observation> = {}): Observation {
	const attrs = materialAttributes("mcp_server", attributes);
	return { type: "mcp_server", observedAt: at, attributes: attrs, fingerprint: fingerprint("mcp_server", attrs), sources: ["gateway"], devices: [], ...patch };
}

function record(o: Observation, patch: Partial<LifecycleRecord> = {}): LifecycleRecord {
	return {
		assetKey: "mcp:r1",
		assetType: o.type,
		state: "unchanged",
		baselineFingerprint: o.fingerprint,
		baselineAttributes: o.attributes,
		currentFingerprint: o.fingerprint,
		currentAttributes: o.attributes,
		sources: o.sources,
		devices: o.devices,
		firstObservedAt: ago(30),
		lastObservedAt: o.observedAt ?? ago(30),
		changedAt: null,
		vanishedAt: null,
		acceptedAt: ago(20),
		acceptedByUserId: "user_a",
		retiredAt: null,
		retiredByUserId: null,
		...patch,
	};
}

const run = (prev: LifecycleRecord | null, o: Observation | null, extra: { reviewed?: boolean; health?: SourceHealth; graceDays?: number } = {}) =>
	classify({ key: "mcp:r1", prev, obs: o, reviewed: extra.reviewed ?? false, health: extra.health ?? HEALTHY, graceDays: extra.graceDays ?? 7, now: NOW });

describe("the comparator", () => {
	it("compares only the type's material attributes, normalized, so order and case do not matter", () => {
		const a = materialAttributes("mcp_server", { tools: ["Search", "fetch", "search"], kind: ["mcp_server"], enabled: ["yes"], endpoint: ["MCP.example.com"], people: ["ana"] });
		const b = materialAttributes("mcp_server", { tools: ["fetch", "search"], endpoint: ["mcp.example.com"], kind: ["mcp_server"], enabled: ["yes"] });
		expect(a).toEqual({ kind: ["mcp_server"], enabled: ["yes"], tools: ["fetch", "search"], endpoint: ["mcp.example.com"] });
		expect(fingerprint("mcp_server", a)).toBe(fingerprint("mcp_server", b));
		expect(fingerprint("mcp_server", a)).toMatch(/^[0-9a-f]{16}$/);
		const more = materialAttributes("mcp_server", { ...a, tools: ["fetch", "search", "delete_all"] });
		expect(fingerprint("mcp_server", more)).not.toBe(fingerprint("mcp_server", a));
	});

	it("tells the reviewer what was added and removed, field by field", () => {
		const before = materialAttributes("agent", { models: ["gpt-4o"], providers: ["openai"], tools: ["3"] });
		const after = materialAttributes("agent", { models: ["gpt-5", "claude-sonnet-4"], providers: ["openai", "anthropic"], tools: ["3"] });
		expect(diffAttributes("agent", before, after)).toEqual([
			{ field: "models", added: ["claude-sonnet-4", "gpt-5"], removed: ["gpt-4o"] },
			{ field: "providers", added: ["anthropic"], removed: [] },
		]);
	});

	it("is filled in by the assembly from what the sources already read", () => {
		const input = EMPTY_INPUT();
		input.gatewayResources = [{ id: "r1", kind: "mcp_server", name: "Docs", enabled: true, tools: 2, createdAt: "2026-10-01T00:00:00Z", toolNames: ["search", "fetch"], endpoint: "mcp.example.com" }];
		input.telemetry = [
			{ agentKey: "svc|prod", serviceName: "support-bot", source: "sdk", codingVendor: "", models: ["gpt-4o"], providers: ["openai"], toolCount: 4, requests: 10, users: 0, first: "2026-10-10", last: "2026-10-15" },
		];
		input.usage = [{ tool: "Codex", model: "gpt-5", user: "ana", host: "ana-mac", responses: 3, tokens: 30, first: "2026-10-10", last: "2026-10-15" }];
		const assets = assembleInventory(input, { enabled: false, providers: [], models: [] } as never, new Map(), NOW);
		const by = (key: string) => assets.find((a) => a.key === key)!;
		expect(materialAttributes("mcp_server", by("mcp:r1").attributes)).toEqual({ kind: ["mcp_server"], enabled: ["yes"], tools: ["fetch", "search"], endpoint: ["mcp.example.com"] });
		expect(materialAttributes("agent", by("otel:svc|prod").attributes)).toEqual({ models: ["gpt-4o"], providers: ["openai"], tools: ["4"], grants: [], linked: [] });
		expect(materialAttributes("tool", by("tool:codex").attributes)).toEqual({ vendor: ["openai"], models: ["gpt-5"], providers: [] });
		// People and machines are never compared.
		expect(JSON.stringify(by("tool:codex").attributes)).not.toContain("ana");
	});

	it("keeps only an endpoint's host and the catalog's tool names", () => {
		expect(endpointHost({ url: "https://user:" + "pw@mcp.example.com:8443/path?token=abc" })).toBe("mcp.example.com:8443");
		expect(endpointHost({ url: "not a url" })).toBeUndefined();
		expect(endpointHost(null)).toBeUndefined();
		expect(catalogToolNames([{ name: "search", inputSchema: {} }, { description: "no name" }, null])).toEqual(["search"]);
	});
});

describe("classification", () => {
	const base = obs({ kind: ["mcp_server"], tools: ["search"] });

	it("first sighting: pending review until someone reviews or accepts it, and the baseline follows what is seen", () => {
		const first = run(null, base)!;
		expect(first.next.state).toBe("new");
		expect(first.transition).toBeNull();
		const moved = obs({ kind: ["mcp_server"], tools: ["search", "fetch"] }, new Date(NOW.getTime() + 1000));
		const again = classify({ key: "mcp:r1", prev: { ...first.next, lastObservedAt: ago(1) }, obs: moved, reviewed: false, health: HEALTHY, graceDays: 7, now: new Date(NOW.getTime() + 2000) })!;
		expect(again.next.state).toBe("new");
		expect(again.next.baselineFingerprint).toBe(moved.fingerprint);
		expect(again.transition).toBeNull();
		expect(run(null, base, { reviewed: true })!.next.state).toBe("unchanged");
	});

	it("a first sighting starts at the asset's first seen use, never later", () => {
		const firstSeen = ago(25);
		expect(run(null, { ...base, firstSeen })!.next.firstObservedAt).toEqual(firstSeen);
		expect(run(null, { ...base, firstSeen })!.next.lastObservedAt).toEqual(base.observedAt);
		// Unknown, or (clock skew) later than the sighting: the sighting.
		expect(run(null, base)!.next.firstObservedAt).toEqual(base.observedAt);
		expect(run(null, { ...base, firstSeen: new Date(NOW.getTime() + 1000) })!.next.firstObservedAt).toEqual(base.observedAt);
	});

	it("a register entry never observed is not tracked", () => {
		expect(run(null, null)).toBeNull();
		expect(run(null, obs({}, null))).toBeNull();
	});

	it("changed: material attributes differ from the accepted baseline; raised once per new fingerprint", () => {
		const prev = record(base, { lastObservedAt: ago(1) });
		const moved = obs({ kind: ["mcp_server"], tools: ["search", "delete_all"] });
		const changed = run(prev, moved)!;
		expect(changed.next.state).toBe("changed");
		expect(changed.transition).toBe("changed");
		expect(changed.next.baselineFingerprint).toBe(base.fingerprint);
		expect(changed.next.currentFingerprint).toBe(moved.fingerprint);
		expect(changed.next.changedAt).toEqual(NOW);
		// The same change seen again is not raised again.
		const later = new Date(NOW.getTime() + 3_600_000);
		const again = classify({ key: "mcp:r1", prev: changed.next, obs: { ...moved, observedAt: later }, reviewed: true, health: HEALTHY, graceDays: 7, now: later })!;
		expect(again.next.state).toBe("changed");
		expect(again.transition).toBeNull();
		expect(again.next.changedAt).toEqual(NOW);
		// Back to the baseline: unchanged.
		const back = classify({ key: "mcp:r1", prev: again.next, obs: { ...base, observedAt: new Date(later.getTime() + 1) }, reviewed: true, health: HEALTHY, graceDays: 7, now: new Date(later.getTime() + 2) })!;
		expect(back.next.state).toBe("unchanged");
	});

	it("unchanged while seen inside the grace period, even when this run has no sighting", () => {
		const prev = record(base, { lastObservedAt: ago(6) });
		expect(run(prev, null)!.next.state).toBe("unchanged");
	});

	it("vanished after the grace period when every source that reported it is healthy", () => {
		const prev = record(base, { lastObservedAt: ago(8) });
		const gone = run(prev, null)!;
		expect(gone.next.state).toBe("vanished");
		expect(gone.transition).toBe("vanished");
		expect(gone.next.vanishedAt).toEqual(NOW);
		// Raised once: the next run keeps it vanished without a transition.
		expect(run(gone.next, null)!.transition).toBeNull();
		// A longer grace period keeps it unchanged.
		expect(run(prev, null, { graceDays: 14 })!.next.state).toBe("unchanged");
	});

	it("unknown, never vanished, while a source that reported it is unhealthy", () => {
		const prev = record(base, { lastObservedAt: ago(10) });
		const unreadable = run(prev, null, { health: { ...HEALTHY, sources: { ...HEALTHY.sources, gateway: false } } })!;
		expect(unreadable.next.state).toBe("unknown");
		expect(unreadable.transition).toBeNull();

		const onMachine = record(obs({}, ago(10), { type: "mcp_server", sources: ["collector_usage"], devices: ["dev1"] }), { lastObservedAt: ago(10) });
		expect(run(onMachine, null, { health: SILENT_DEVICE })!.next.state).toBe("unknown");
		expect(run(onMachine, null, { health: HEALTHY })!.next.state).toBe("vanished");

		// No source known at all: it cannot be judged.
		expect(run(record(base, { lastObservedAt: ago(10), sources: [] }), null)!.next.state).toBe("unknown");
		// Once the source is healthy again, it vanishes.
		expect(run(unreadable.next, null)!.transition).toBe("vanished");
	});

	it("a vanished asset seen again is back to unchanged; a retired one seen again is pending review", () => {
		const vanished = record(base, { state: "vanished", lastObservedAt: ago(9), vanishedAt: ago(2) });
		expect(run(vanished, base)!.next.state).toBe("unchanged");

		const retired = record(base, { state: "retired", lastObservedAt: ago(9), retiredAt: ago(1), retiredByUserId: "user_a" });
		expect(run(retired, null)!.next.state).toBe("retired");
		const back = run(retired, base)!;
		expect(back.next.state).toBe("new");
		expect(back.transition).toBe("reappeared");
		expect(back.next.acceptedAt).toBeNull();
		expect(back.next.retiredAt).toBeNull();
	});

	it("shows a pending asset someone has since reviewed as no longer pending", () => {
		expect(viewState({ state: "new", currentFingerprint: "a", baselineFingerprint: "a" }, true)).toBe("unchanged");
		expect(viewState({ state: "new", currentFingerprint: "a", baselineFingerprint: "a" }, false)).toBe("new");
		expect(viewState({ state: "vanished", currentFingerprint: "a", baselineFingerprint: "a" }, true)).toBe("vanished");
	});
});

describe("source health", () => {
	const asset = (patch: Partial<InventoryAsset>): InventoryAsset =>
		({ key: "tool:x", type: "tool", active: true, evidence: [], lastSeen: null, machines: [], ...patch }) as InventoryAsset;

	it("marks unreadable sources, silent traces and stale connectors unhealthy, and each device by its last report", () => {
		const assets = [
			asset({ evidence: [{ source: "traces", name: "svc", count: 1, unit: "requests", first: null, last: "2026-10-16T02:00:00Z" }] }),
			asset({ evidence: [{ source: "connector", name: "openai_costs", count: 1, unit: "amount", first: null, last: "2026-10-01" }] }),
		];
		const devices = [
			{ id: "dev1", hostname: "Ana-Mac", lastSeenAt: ago(0.5), enrolledAt: ago(90), revokedAt: null },
			{ id: "dev2", hostname: "ben-pc", lastSeenAt: ago(3), enrolledAt: ago(90), revokedAt: null },
			{ id: "dev3", hostname: "old", lastSeenAt: ago(0.1), enrolledAt: ago(90), revokedAt: ago(1) },
		];
		const health = computeSourceHealth({ assets, unavailable: ["usage"] }, devices, NOW);
		expect(health.sources.collector_usage).toBe(false);
		expect(health.sources.traces).toBe(true);
		expect(health.sources.connector).toBe(false);
		expect(health.sources.gateway).toBe(true);
		expect(health.devices).toEqual({ dev1: true, dev2: false, dev3: false });
		expect(health.anyDeviceReporting).toBe(true);
		expect(computeSourceHealth({ assets: [], unavailable: [] }, [], NOW).sources.traces).toBe(false);

		expect(devicesFor(["ana-mac", "nobody"], devices)).toEqual(["dev1"]);
		expect(sourcesHealthy(health, ["app_activity"], ["dev1"])).toBe(true);
		expect(sourcesHealthy(health, ["app_activity"], ["dev2"])).toBe(false);
		expect(sourcesHealthy(health, ["app_activity"], [])).toBe(true);
		expect(sourcesHealthy({ ...health, anyDeviceReporting: false }, ["app_activity"], [])).toBe(false);
	});

	it("treats an asset a declared source lists as seen now, and others by their last evidence", () => {
		const gateway = asset({ evidence: [{ source: "gateway", name: "r", count: 2, unit: "tools", first: null, last: "2026-10-01T00:00:00Z" }], lastSeen: "2026-10-01T00:00:00.000Z" });
		expect(observedAt(gateway, NOW)).toEqual(NOW);
		expect(observedAt(asset({ lastSeen: "2026-10-01T00:00:00.000Z", evidence: [{ source: "app_activity", name: "x", count: 1, unit: "seconds", first: null, last: null }] }), NOW)).toEqual(new Date("2026-10-01T00:00:00.000Z"));
		expect(observedAt(asset({ active: false }), NOW)).toBeNull();
	});
});

describe("snapshot deltas", () => {
	const e = (k: string, s: SnapshotEntry["s"], f = "0000000000000001"): SnapshotEntry => ({ k, t: "tool", n: k, v: "", s, f });

	it("counts added, removed, changed and state changes between consecutive snapshots", () => {
		const before = [e("tool:a", "unchanged"), e("tool:b", "unchanged"), e("tool:c", "new"), e("tool:d", "unchanged"), e("tool:e", "unknown")];
		const after = [e("tool:a", "unchanged"), e("tool:b", "vanished"), e("tool:c", "unchanged"), e("tool:d", "changed", "0000000000000002"), e("tool:e", "vanished"), e("tool:f", "new")];
		const delta = diffSnapshots(before, after);
		expect(delta).toEqual(expect.objectContaining({ added: 1, removed: 1, changed: 1, stateChanges: 2 }));
		expect(delta.changes.map((c) => [c.assetKey, c.kind])).toEqual([
			["tool:b", "removed"],
			["tool:c", "state"],
			["tool:d", "changed"],
			["tool:e", "state"],
			["tool:f", "added"],
		]);
		expect(delta.changes.find((c) => c.assetKey === "tool:d")).toEqual(expect.objectContaining({ fromFingerprint: "0000000000000001", toFingerprint: "0000000000000002" }));
		// A key missing from the later snapshot is removed too.
		expect(diffSnapshots([e("tool:z", "unchanged")], []).removed).toBe(1);
		expect(diffSnapshots(after, after).changes).toEqual([]);
	});
});

describe("settings", () => {
	it("defaults to a 7-day grace period and about 400 days of history, and clamps what is stored", () => {
		expect(clampSettings(null)).toEqual({ vanishGraceDays: 7, historyRetentionDays: 400 });
		expect(clampSettings({ vanishGraceDays: 0, historyRetentionDays: 99_999 })).toEqual({ vanishGraceDays: 1, historyRetentionDays: 1096 });
	});

	it("accepts whole numbers within the bounds and names the first field that is wrong", () => {
		expect(parseSettingsUpdate({ vanishGraceDays: 14 })).toEqual([null, { vanishGraceDays: 14 }]);
		expect(parseSettingsUpdate({ vanishGraceDays: 91 })[0]).toBe("vanishGraceDays");
		expect(parseSettingsUpdate({ vanishGraceDays: 2.5 })[0]).toBe("vanishGraceDays");
		expect(parseSettingsUpdate({ historyRetentionDays: "400" })[0]).toBe("historyRetentionDays");
		expect(parseSettingsUpdate({ historyRetentionDays: 29 })[0]).toBe("historyRetentionDays");
		expect(parseSettingsUpdate({})[0]).toBe("body");
		expect(parseSettingsUpdate([])[0]).toBe("body");
		expect(parseSettingsUpdate(null)[0]).toBe("body");
	});
});
