/** @jest-environment node */
// SHIELD: demo — the live trickle (scripts/demo/trickle.js, lib/live.js) and
// its scheduling (lib/demo/trickle-cron.ts). No database is touched here.
import { demoEnabled } from "@/lib/demo/config";
import { DEMO_TRICKLE_CRON_ID, DEMO_TRICKLE_DEFAULT_SCHEDULE, restoreDemoTrickleCron } from "@/lib/demo/trickle-cron";

const { buildWorld } = require("../../../scripts/demo/lib/world");
const { generateLiveSlice, slicesToFill } = require("../../../scripts/demo/lib/live");
const { isSilent } = require("../../../scripts/demo/lib/telemetry");
const { demoOn, plan, MAX_SLICES, SLICE_MS, STALE_AFTER_MS } = require("../../../scripts/demo/trickle");

const TENANT = "demo_cfg_northwind";
const MIN = 60_000;
// A Tuesday, mid-afternoon UTC: the working day.
const BUSY = Date.UTC(2026, 9, 13, 14, 0);
const world = buildWorld("northwind");

const timestampOf = (table: string, row: Record<string, any>): number | null => {
	const value = row.Timestamp ?? row.timestamp ?? row.occurred_at ?? row.found_at ?? row.created_at ?? row.visited_at ?? row.written_at ?? row.updated_at ?? row.last_seen ?? row.ended_at;
	if (!value) return null;
	return Date.parse(/[zZ]$|T/.test(value) ? value : `${value.replace(" ", "T")}Z`);
};

describe("the live slice", () => {
	const slice = { from: BUSY - 5 * MIN, to: BUSY };
	const rows = generateLiveSlice(world, { ...slice, tenant: TENANT });

	it("is the same every time for the same minutes, and different for the next ones", () => {
		expect(JSON.stringify(generateLiveSlice(world, { ...slice, tenant: TENANT }))).toBe(JSON.stringify(rows));
		const next = generateLiveSlice(world, { from: BUSY, to: BUSY + 5 * MIN, tenant: TENANT });
		expect(JSON.stringify(next)).not.toBe(JSON.stringify(rows));
	});

	it("puts every row inside its minutes: nothing earlier, nothing in the future", () => {
		for (const [table, list] of Object.entries(rows) as [string, Record<string, any>[]][]) {
			for (const row of list) {
				const ts = timestampOf(table, row);
				if (ts === null) continue;
				expect([table, ts > slice.from - 10 * MIN && ts <= slice.to]).toEqual([table, true]);
			}
		}
	});

	it("looks like a company at work: calls, coding tools, browsing and every running machine checking in", () => {
		expect(rows.otel_traces.length).toBeGreaterThan(0);
		expect(rows.shield360_collector_heartbeats).toHaveLength(world.people.length - world.people.filter(isSilent).length);
		const hosts = new Set(rows.shield360_collector_heartbeats.map((r: any) => r.host_name));
		for (const p of world.people) expect([p.hostName, hosts.has(p.hostName)]).toEqual([p.hostName, !isSilent(p)]);
		// An hour of slices gives every kind of activity the live views read.
		const hour = Array.from({ length: 12 }, (_, i) => generateLiveSlice(world, { from: BUSY - (i + 1) * 5 * MIN, to: BUSY - i * 5 * MIN, tenant: TENANT }));
		for (const table of ["shield360_collector_usage", "shield360_collector_site_activity", "shield360_collector_app_activity", "shield360_agent_tool_calls", "shield360_evaluation"]) {
			expect([table, hour.reduce((n, s) => n + s[table].length, 0) > 0]).toEqual([table, true]);
		}
	});

	it("stays small: a busy five minutes is a few hundred rows at most, beside the cluster's fixed metrics", () => {
		const { otel_metrics_gauge: gauge, otel_metrics_sum: sum, ...rest } = rows;
		const total = Object.values(rest).reduce((n: number, list: any) => n + list.length, 0);
		expect(total).toBeLessThan(600);
		// A reading a minute per pod and node metric, whatever the hour.
		expect(gauge.length + sum.length).toBeLessThan(150 * 5);
	});

	it("writes only the demo's own rows, and nothing from the quiet laptop", () => {
		const quiet = new Set(world.people.filter(isSilent).flatMap((p: any) => [p.hostName, p.browserHost]));
		for (const [table, list] of Object.entries(rows) as [string, Record<string, any>[]][]) {
			for (const row of list) {
				if ("database_config_id" in row) expect([table, row.database_config_id]).toEqual([table, TENANT]);
				if (row.host_name) expect([table, quiet.has(row.host_name)]).toEqual([table, false]);
			}
		}
		expect(() => generateLiveSlice(world, { ...slice })).toThrow();
	});

	it("moves what is updated in place forward: network observations and today's machine states", () => {
		const network = [{ database_config_id: TENANT, host_name: "NWD-MBP-002", provider: "openai", process: "python3", process_path: "/usr/bin/python3", os_user: "x", first_seen: "2026-10-01T00:00:00.000Z", last_seen: "2026-10-12T00:00:00.000Z", samples: 10 }];
		const machineStates = world.people.slice(0, 3).map((p: any) => ({ database_config_id: TENANT, host_name: p.hostName, state: "active", started_at: "2026-10-13T08:00:00.000Z", ended_at: "2026-10-13T12:00:00.000Z" }));
		const many = Array.from({ length: 12 }, (_, i) => generateLiveSlice(world, { from: BUSY - (i + 1) * 5 * MIN, to: BUSY - i * 5 * MIN, tenant: TENANT, existing: { network, machineStates } }));
		const seenAgain = many.flatMap((s) => s.shield360_collector_network_observations);
		expect(seenAgain.length).toBeGreaterThan(0);
		for (const row of seenAgain) expect({ ...row, last_seen: undefined, samples: undefined }).toEqual({ ...network[0], last_seen: undefined, samples: undefined });
		const states = many[0].shield360_collector_machine_states;
		expect(states.map((s: any) => s.ended_at)).toEqual(machineStates.map(() => new Date(BUSY).toISOString()));
		// Nobody is at work at three in the morning.
		const night = generateLiveSlice(world, { from: Date.UTC(2026, 9, 13, 3, 0), to: Date.UTC(2026, 9, 13, 3, 5), tenant: TENANT, existing: { machineStates } });
		expect(night.shield360_collector_machine_states).toEqual([]);
	});
});

// SHIELD: the live traffic map's five-minute window, filled one minute at a time.
describe("what the live traffic map reads from the trickle", () => {
	const minutes = (end: number, n: number) =>
		Array.from({ length: n }, (_, i) => generateLiveSlice(world, { from: end - (n - i) * MIN, to: end - (n - i - 1) * MIN, tenant: TENANT }));
	const appSpans = (slices: any[]) => slices.flatMap((s) => s.otel_traces).filter((s: any) => s.SpanAttributes["gen_ai.request.model"] && !s.ResourceAttributes["coding_agent.session.id"]);
	// A Sunday, half past midnight UTC: the quietest the demo company gets.
	const QUIET = Date.UTC(2026, 9, 11, 0, 30);

	it("has agents calling models, with tokens and cost, in five quiet minutes", () => {
		const spans = appSpans(minutes(QUIET, 5));
		expect(spans.length).toBeGreaterThan(0);
		for (const span of spans) {
			expect(span.ServiceName).not.toBe("");
			expect(span.SpanAttributes["gen_ai.request.model"]).not.toBe("");
			expect(Number(span.SpanAttributes["gen_ai.usage.input_tokens"])).toBeGreaterThan(0);
			expect(span.SpanAttributes["gen_ai.provider.name"]).not.toBe("");
		}
		expect(spans.reduce((n: number, s: any) => n + Number(s.SpanAttributes["gen_ai.usage.cost"]), 0)).toBeGreaterThan(0);
	});

	it("leaves no five minutes of a day without an agent call, weekday or weekend", () => {
		for (const end of [QUIET + 23.5 * 60 * MIN, BUSY + 10 * 60 * MIN]) {
			const times = minutes(end, 24 * 60).flatMap((s) => appSpans([s]).map((x: any) => Date.parse(x.Timestamp))).sort((a, b) => a - b);
			const gaps = times.slice(1).map((t, i) => t - times[i]);
			expect(Math.max(...gaps)).toBeLessThan(5 * MIN);
		}
	});

	it("keeps the seed's volume: a busy hour of minutes is about a busy hour of five-minute slices", () => {
		const byMinute = appSpans(minutes(BUSY, 60)).length;
		const byFive = appSpans(Array.from({ length: 12 }, (_, i) => generateLiveSlice(world, { from: BUSY - (12 - i) * 5 * MIN, to: BUSY - (11 - i) * 5 * MIN, tenant: TENANT }))).length;
		expect(byMinute).toBeGreaterThan(byFive * 0.6);
		expect(byMinute).toBeLessThan(byFive * 1.6);
	});

	it("checks every machine in every five minutes, and leaves a heartbeat in every minute to resume from", () => {
		const slices = minutes(BUSY, 5);
		for (const s of slices) expect(s.shield360_collector_heartbeats.length).toBeGreaterThan(0);
		const hosts = new Set(slices.flatMap((s) => s.shield360_collector_heartbeats.map((h: any) => h.host_name)));
		expect(hosts.size).toBe(world.people.length - world.people.filter(isSilent).length);
		const total = slices.reduce((n, s) => n + s.shield360_collector_heartbeats.length, 0);
		expect(total).toBeLessThan(2 * hosts.size);
	});

	it("keeps a coding session minutes long though its slice is one minute", () => {
		const slices = minutes(BUSY, 30);
		const sessions = slices.flatMap((s) => s.otel_traces).filter((s: any) => s.ResourceAttributes["coding_agent.session.id"]);
		expect(sessions.length).toBeGreaterThan(0);
		const byId = new Map<string, number[]>();
		for (const s of sessions) {
			const id = s.ResourceAttributes["coding_agent.session.id"];
			byId.set(id, [...(byId.get(id) ?? []), Date.parse(s.Timestamp)]);
		}
		const longest = Math.max(...Array.from(byId.values()).map((ts) => Math.max(...ts) - Math.min(...ts)));
		expect(longest).toBeGreaterThan(2 * MIN);
	});
});

describe("what the trickle writes on each run", () => {
	it("fills the slices since the last one, a bounded number at a time", () => {
		const now = BUSY + 2 * MIN;
		expect(slicesToFill(BUSY - 10 * MIN, now)).toEqual([
			{ from: BUSY - 10 * MIN, to: BUSY - 5 * MIN },
			{ from: BUSY - 5 * MIN, to: BUSY },
		]);
		expect(slicesToFill(BUSY, now)).toEqual([]);
		const behind = slicesToFill(BUSY - 24 * 60 * MIN, now, SLICE_MS, MAX_SLICES);
		expect(behind).toHaveLength(MAX_SLICES);
		expect(behind[behind.length - 1].to).toBe(Math.floor(now / SLICE_MS) * SLICE_MS);
	});

	it("stops growing a demo whose nightly reset has stopped, and waits for the first seed", () => {
		const now = BUSY;
		expect(plan({ now, organisationUpdatedAt: new Date(now - STALE_AFTER_MS - 1), lastHeartbeat: now - 10 * MIN }).skip).toMatch(/three days/);
		expect(plan({ now, organisationUpdatedAt: null, lastHeartbeat: now - 10 * MIN }).skip).toBeDefined();
		expect(plan({ now, organisationUpdatedAt: new Date(now - 60 * MIN), lastHeartbeat: null }).skip).toMatch(/not been seeded/);
		const ok = plan({ now: BUSY + 30_000, organisationUpdatedAt: new Date(now - 60 * MIN), lastHeartbeat: BUSY - 2 * MIN - 30_000 });
		expect(ok.slices).toEqual([
			{ from: BUSY - 2 * MIN, to: BUSY - MIN },
			{ from: BUSY - MIN, to: BUSY },
		]);
		// One-minute slices, every minute, catching up at most an hour.
		expect(SLICE_MS).toBe(MIN);
		expect(MAX_SLICES * SLICE_MS).toBe(60 * MIN);
		expect(DEMO_TRICKLE_DEFAULT_SCHEDULE).toBe("* * * * *");
	});

	it("is on exactly when the app says the demo is", () => {
		const envs = [
			{},
			{ SHIELD360_EDITION: "cloud" },
			{ SHIELD360_EDITION: "cloud", SHIELD360_DEMO_ORGANISATION_ID: "demo_org_northwind" },
			{ SHIELD360_EDITION: "oss", SHIELD360_DEMO_ORGANISATION_ID: "demo_org_northwind", SHIELD360_DEMO_USER_ID: "demo_user_northwind" },
			{ SHIELD360_EDITION: "cloud", SHIELD360_DEMO_ORGANISATION_ID: "x';drop", SHIELD360_DEMO_USER_ID: "demo_user_northwind" },
			{ SHIELD360_EDITION: "cloud", SHIELD360_DEMO_ORGANISATION_ID: "demo_org_northwind", SHIELD360_DEMO_USER_ID: "demo_user_northwind" },
		];
		for (const env of envs) expect([env, demoOn(env)]).toEqual([env, demoEnabled(env)]);
	});
});

describe("scheduling the trickle", () => {
	const fakeCron = () => ({ updateCrontab: jest.fn(async () => undefined), deleteCronJob: jest.fn(async () => undefined) });
	const on = { SHIELD360_EDITION: "cloud", SHIELD360_DEMO_ORGANISATION_ID: "demo_org_northwind", SHIELD360_DEMO_USER_ID: "demo_user_northwind" };

	it("runs every minute while the demo is on", async () => {
		const cron = fakeCron();
		expect(await restoreDemoTrickleCron("http://app", on, cron as any)).toBe(true);
		expect(cron.updateCrontab).toHaveBeenCalledWith(expect.objectContaining({ cronId: DEMO_TRICKLE_CRON_ID, cronSchedule: DEMO_TRICKLE_DEFAULT_SCHEDULE }));
		expect((cron.updateCrontab.mock.calls[0] as any[])[0].cronScriptPath).toMatch(/scripts\/demo\/trickle\.js$/);
		expect(cron.deleteCronJob).not.toHaveBeenCalled();
	});

	it("is removed when the demo is off", async () => {
		const cron = fakeCron();
		expect(await restoreDemoTrickleCron("http://app", { SHIELD360_EDITION: "cloud" }, cron as any)).toBe(false);
		expect(cron.deleteCronJob).toHaveBeenCalledWith(DEMO_TRICKLE_CRON_ID);
		expect(cron.updateCrontab).not.toHaveBeenCalled();
	});
});
