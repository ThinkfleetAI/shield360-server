/** @jest-environment node */
// SHIELD: demo — the live trickle must not change what the inventory sees.
//
// The nightly seed writes Northwind's telemetry, the inventory scan baselines
// it, and the trickle then adds a minute at a time. Each hourly scan compares
// every asset's material attributes (vendor, models, providers) with that
// baseline and raises "AI asset changed" for any difference, so trickled data
// that differs from the seed's (a script's vendor read from another machine's
// row, an application whose quiet hour missed one of its models) filled the
// demo's alert inbox while visitors watched. This replays the seed and hours
// of trickle through the inventory's own assembly and comparison, reading
// each source the way the app reads it, and expects no change at all.
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));

import { EMPTY_INPUT, assembleInventory, type InventoryInput } from "@/lib/platform/governance/inventory/assemble";
import { fingerprint, materialAttributes } from "@/lib/platform/governance/inventory/lifecycle/model";
import type { ApprovedModelsPolicy } from "@/lib/platform/governance/approved-models";

const { buildWorld } = require("../../../scripts/demo/lib/world");
const { generateTelemetry } = require("../../../scripts/demo/lib/telemetry");
const { generateLiveSlice } = require("../../../scripts/demo/lib/live");

type Row = Record<string, any>;

const TENANT = "demo_cfg_northwind";
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** The materializer reads an application's models from its last hour of traces (agents/snapshot.ts). */
const MATERIALIZER_LOOKBACK = HOUR;
/** The inventory reads 30 days of collector rows (inventory/sources.ts). */
const INVENTORY_LOOKBACK = 30 * DAY;
const OFF: ApprovedModelsPolicy = { enabled: false, providers: [], models: [] };
const world = buildWorld("northwind");

const ms = (value: string) => Date.parse(/[zZ]$|T/.test(value) ? value : `${value.replace(" ", "T")}Z`);

/** What the inventory's agents come from: model calls and coding sessions, not Edge's, the sandboxes' or plain request spans. */
const fromSdk = (row: Row) => row.SpanAttributes["gen_ai.request.model"] || String(row.SpanName).startsWith("coding_agent");

/** The demo's ClickHouse state, as the seed leaves it and the trickle grows it. */
function seeded(now: number) {
	const telemetry = generateTelemetry(world, { now, days: 28, tenant: TENANT });
	const network = new Map<string, Row>();
	for (const row of telemetry.shield360_collector_network_observations as Row[]) network.set(`${row.host_name}|${row.process}|${row.pid}|${row.provider}`, row);
	return {
		traces: telemetry.otel_traces.filter(fromSdk) as Row[],
		usage: [...telemetry.shield360_collector_usage] as Row[],
		apps: [...telemetry.shield360_collector_app_activity] as Row[],
		sites: [...telemetry.shield360_collector_site_activity] as Row[],
		network,
		summary: telemetry.shield360_agents_summary as Row[],
	};
}
type State = ReturnType<typeof seeded>;

function grouped<T>(rows: Row[], keyOf: (row: Row) => string, make: (rows: Row[]) => T): T[] {
	const groups = new Map<string, Row[]>();
	for (const row of rows) groups.set(keyOf(row), [...(groups.get(keyOf(row)) || []), row]);
	return Array.from(groups.values()).map(make);
}

/**
 * What the inventory reads at `now`. The applications' models are the
 * materializer's: those in the last hour of traces, or the previous ones
 * when the hour has none (`models`, carried between calls).
 */
function inputAt(state: State, now: number, models: Map<string, string[]>): InventoryInput {
	const since = now - INVENTORY_LOOKBACK;
	const recent = (rows: Row[], field = "timestamp") => rows.filter((r) => ms(r[field]) >= since && ms(r[field]) <= now);
	const span = (rows: Row[]) => ({ first: rows.map((r) => r.timestamp).sort()[0], last: rows.map((r) => r.timestamp).sort().at(-1) });
	const input = EMPTY_INPUT();
	input.usage = grouped(recent(state.usage), (r) => `${r.tool}|${r.model}|${r.user_name}|${r.host_name}`, (rows) => ({
		tool: rows[0].tool,
		model: rows[0].model,
		user: rows[0].user_name,
		host: rows[0].host_name,
		responses: rows.length,
		tokens: 0,
		...span(rows),
	}));
	input.apps = grouped(recent(state.apps), (r) => `${r.app_name}|${r.user_name}|${r.host_name}`, (rows) => ({
		name: rows[0].app_name,
		user: rows[0].user_name,
		host: rows[0].host_name,
		seconds: rows.reduce((n, r) => n + Number(r.seconds), 0),
		...span(rows),
	}));
	input.sites = grouped(recent(state.sites), (r) => `${r.service}|${r.user_name}|${r.host_name}`, (rows) => ({
		name: rows[0].service,
		user: rows[0].user_name,
		host: rows[0].host_name,
		seconds: rows.reduce((n, r) => n + Number(r.seconds), 0),
		...span(rows),
	}));
	const network = Array.from(state.network.values()).filter((r) => ms(r.last_seen) >= since && r.provider && (r.provider !== "google" || r.key_fingerprints));
	input.network = grouped(network, (r) => `${r.provider}|${r.process}|${r.user_name}|${r.host_name}`, (rows) => ({
		provider: rows[0].provider,
		process: rows[0].process,
		user: rows[0].user_name,
		host: rows[0].host_name,
		samples: rows.reduce((n, r) => n + Number(r.samples), 0),
		first: rows.map((r) => r.first_seen).sort()[0],
		last: rows.map((r) => r.last_seen).sort().at(-1),
	}));
	input.telemetry = state.summary.map((row) => {
		let list: string[] = row.models;
		if (row.source === "sdk") {
			const hour = state.traces.filter((s) => s.ServiceName === row.service_name && ms(s.Timestamp) > now - MATERIALIZER_LOOKBACK && ms(s.Timestamp) <= now);
			const seen = Array.from(new Set(hour.map((s) => s.SpanAttributes["gen_ai.request.model"] as string)));
			list = seen.length ? seen : models.get(row.agent_key) || row.models;
			models.set(row.agent_key, list);
		}
		return {
			agentKey: row.agent_key,
			serviceName: row.service_name,
			source: row.source,
			codingVendor: row.coding_agent_vendor || "",
			models: list,
			providers: Array.from(new Set(list.map((m: string) => world.models[m]?.provider).filter(Boolean))) as string[],
			toolCount: row.tool_count,
			requests: row.request_count_24h,
			users: row.coding_active_users_24h || 0,
			first: row.first_seen,
			last: row.last_seen,
		};
	});
	return input;
}

/** Each asset's fingerprint, as the lifecycle compares them. */
function fingerprints(input: InventoryInput, now: number): Map<string, { fp: string; attributes: unknown }> {
	const out = new Map<string, { fp: string; attributes: unknown }>();
	for (const asset of assembleInventory(input, OFF, new Map(), new Date(now))) {
		const attributes = materialAttributes(asset.type, asset.attributes);
		out.set(asset.key, { fp: fingerprint(asset.type, attributes), attributes });
	}
	return out;
}

function trickle(state: State, from: number, to: number) {
	const rows = generateLiveSlice(world, { from, to, tenant: TENANT, existing: { network: Array.from(state.network.values()), machineStates: [] } });
	state.traces.push(...rows.otel_traces.filter(fromSdk));
	state.usage.push(...rows.shield360_collector_usage);
	state.apps.push(...rows.shield360_collector_app_activity);
	state.sites.push(...rows.shield360_collector_site_activity);
	for (const row of rows.shield360_collector_network_observations as Row[]) state.network.set(`${row.host_name}|${row.process}|${row.pid}|${row.provider}`, row);
}

/** The assets whose attributes moved from the baseline, after `hours` of one-minute trickle slices. */
function changesAfter(seedAt: number, hours: number): string[] {
	const state = seeded(seedAt);
	const models = new Map<string, string[]>();
	// The seed's own inventory scan baselines what the seed wrote, the summary included.
	const baseInput = inputAt(state, seedAt, new Map());
	baseInput.telemetry = baseInput.telemetry.map((row) => {
		const written = state.summary.find((s) => s.agent_key === row.agentKey)!;
		return { ...row, models: written.models, providers: written.providers };
	});
	const baseline = fingerprints(baseInput, seedAt);
	expect(baseline.size).toBeGreaterThan(30);
	const changed = new Set<string>();
	for (let tick = 1; tick <= hours * 60; tick++) {
		const to = seedAt + tick * MIN;
		trickle(state, to - MIN, to);
		// Every scan the materializer and the hourly inventory scan could run.
		if (tick % 10 !== 0) continue;
		for (const [key, now] of Array.from(fingerprints(inputAt(state, to, models), to))) {
			const before = baseline.get(key);
			if (before && before.fp !== now.fp) changed.add(`${key} ${JSON.stringify(before.attributes)} -> ${JSON.stringify(now.attributes)}`);
		}
	}
	return Array.from(changed);
}

describe("the demo inventory under the live trickle", () => {
	it("sees no change through a quiet weekend night", () => {
		// Sunday 23:00 UTC: the weekend rate, outside working hours.
		expect(changesAfter(Date.UTC(2026, 9, 11, 23, 0), 6)).toEqual([]);
	});

	it("sees no change through a working day", () => {
		// Tuesday 07:00 to 13:00 UTC.
		expect(changesAfter(Date.UTC(2026, 9, 13, 7, 0), 6)).toEqual([]);
	});

	it("gives every script one vendor: the provider its key is for", () => {
		const { network } = seeded(Date.UTC(2026, 9, 12, 23, 0));
		const providers = new Map<string, Set<string>>();
		for (const row of Array.from(network.values())) providers.set(row.process, new Set([...Array.from(providers.get(row.process) || []), row.provider]));
		for (const [process, set] of Array.from(providers)) expect([process, set.size]).toEqual([process, 1]);
		expect(Array.from(providers.get("curl") || [])).toEqual(["anthropic"]);
		for (const row of Array.from(network.values()).filter((r) => r.process === "curl")) expect(row.key_fingerprints).toContain("ANTHROPIC_API_KEY");
	});
});
