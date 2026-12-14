/**
 * @jest-environment node
 */
// The exporter: a cursor moves only past events the destination accepted
// (at-least-once), batches and runs are bounded, failures back off, a
// backfill is not overwritten by a run in flight, and a destination is
// claimed by one run at a time.
const updateMany = jest.fn();
const update = jest.fn();
const findMany = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		siemDestination: {
			updateMany: (...a: unknown[]) => updateMany(...a),
			update: (...a: unknown[]) => update(...a),
			findMany: (...a: unknown[]) => findMany(...a),
		},
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(),
	intelligenceDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));

import { encryptSecrets } from "@/lib/platform/siem/config";
import {
	addSent,
	claimDestination,
	exportDestination,
	nextBackoffMs,
	runDueExports,
	sendTestEvent,
	type DestinationRow,
	type ExportDeps,
} from "@/lib/platform/siem/exporter";
import { guardEventToOcsf } from "@/lib/platform/siem/ocsf";
import { DeliveryError } from "@/lib/platform/siem/senders";
import type { Cursor, ReadResult, StreamSpec } from "@/lib/platform/siem/sources";
import type { SecurityEvent } from "@/lib/platform/siem/types";

const SIGNING = "k".repeat(40);
const NOW = new Date("2026-09-28T12:00:00Z");
const START = new Date("2026-09-28T00:00:00Z");

const env = { ...process.env };
beforeAll(() => {
	process.env.SHIELD360_VAULT_ENCRYPTION_KEY = "unit-test-encryption-key";
});
afterAll(() => {
	process.env = env;
});

beforeEach(() => {
	jest.clearAllMocks();
	updateMany.mockResolvedValue({ count: 1 });
	update.mockResolvedValue({});
});

const row = (over: Partial<DestinationRow> = {}): DestinationRow => ({
	id: "cdest00000000000001",
	organisationId: "org_1",
	projectId: null,
	name: "Hook",
	type: "webhook",
	settings: { url: "https://hooks.example.com" },
	credentials: encryptSecrets({ signingSecret: SIGNING }),
	categories: ["data_protection"],
	paused: false,
	startFrom: START,
	cursors: {},
	consecutiveFailures: 0,
	sentByHour: {},
	...over,
});

const event = (n: number, at = NOW.getTime() - 60_000): SecurityEvent =>
	guardEventToOcsf({ event_id: `e${n}`, occurred_ms: at, action: "block" }, { organisationId: "org_1", databaseConfigId: "cfg_1" });

/** A source with `total` events for each stream, served from the cursor in pages. */
function source(total: number) {
	const reads: { stream: string; cursor: Cursor; limit: number }[] = [];
	const read = async (stream: StreamSpec, _org: string, _cfgs: unknown, _cats: unknown, cursor: Cursor, limit: number): Promise<ReadResult> => {
		reads.push({ stream: stream.key, cursor, limit });
		const from = cursor.id ? Number(cursor.id) + 1 : 0;
		const ids = Array.from({ length: Math.max(0, Math.min(limit, total - from)) }, (_, i) => from + i);
		return {
			events: ids.map((n) => event(n)),
			next: ids.length ? { t: new Date(NOW.getTime() - 60_000).toISOString(), id: String(ids[ids.length - 1]) } : null,
			more: from + ids.length < total,
		};
	};
	return { read, reads };
}

const written = () => updateMany.mock.calls.map(([args]) => args).find((a) => a.data?.cursors !== undefined)!;

const deps = (over: Partial<ExportDeps> = {}): ExportDeps => ({
	now: () => NOW,
	configs: async () => [{ id: "cfg_1", projectId: "proj_1", environment: "production" }],
	...over,
});

describe("cursor and delivery", () => {
	it("moves the cursor past every event the destination accepted", async () => {
		const { read } = source(3);
		const send = jest.fn(async () => undefined);
		const outcome = await exportDestination(row(), deps({ read, send, batchSize: 2 }));
		expect(outcome).toMatchObject({ sent: 3, failed: false });
		expect(send).toHaveBeenCalledTimes(2);
		const w = written();
		expect(w.where).toEqual({ id: "cdest00000000000001", startFrom: START });
		expect(w.data.cursors["guard.cfg_1"].id).toBe("2");
		expect(w.data).toMatchObject({ consecutiveFailures: 0, lockedUntil: null, nextAttemptAt: null, lastSuccessAt: NOW, lagSeconds: 0 });
		expect(w.data.sentByHour).toEqual({ "2026-09-28T12": 3 });
	});

	it("leaves the cursor where it was when a batch is refused, and backs off", async () => {
		const { read } = source(5);
		let calls = 0;
		const send = jest.fn(async () => {
			if (++calls === 2) throw new DeliveryError("503 from destination", true, 503);
		});
		const outcome = await exportDestination(row({ consecutiveFailures: 1 }), deps({ read, send, batchSize: 2 }));
		expect(outcome.failed).toBe(true);
		const w = written();
		// The first batch (0,1) was accepted; the second (2,3) was not, so the cursor stops at 1.
		expect(w.data.cursors["guard.cfg_1"].id).toBe("1");
		expect(w.data.consecutiveFailures).toBe(2);
		expect(w.data.lastError).toMatch(/503/);
		expect(w.data.nextAttemptAt).toEqual(new Date(NOW.getTime() + 2 * 60_000));
		expect(w.data).not.toHaveProperty("lastSuccessAt");
		expect(w.data.lagSeconds).toBe(60);
	});

	it("sends the refused batch again on the next run, from the same cursor", async () => {
		const { read, reads } = source(4);
		const failing = jest.fn(async () => {
			throw new DeliveryError("down", true, 502);
		});
		await exportDestination(row(), deps({ read, send: failing, batchSize: 2 }));
		const cursors = written().data.cursors;
		updateMany.mockClear();
		const ok = jest.fn(async () => undefined);
		await exportDestination(row({ cursors }), deps({ read, send: ok, batchSize: 2 }));
		expect(reads[0].cursor).toEqual(reads[1].cursor);
		expect((ok.mock.calls[0] as unknown as [unknown, SecurityEvent[]])[1].map((e) => e.id)).toEqual((failing.mock.calls[0] as unknown as [unknown, SecurityEvent[]])[1].map((e) => e.id));
	});

	it("starts a stream it has never read at the destination's start date", async () => {
		const { read, reads } = source(0);
		await exportDestination(row(), deps({ read, send: jest.fn() }));
		expect(reads[0].cursor).toEqual({ t: START.toISOString(), id: "" });
	});

	it("does not overwrite a backfill requested while it ran", async () => {
		updateMany.mockResolvedValueOnce({ count: 0 });
		const { read } = source(1);
		await exportDestination(row(), deps({ read, send: jest.fn() }));
		expect(updateMany).toHaveBeenLastCalledWith({ where: { id: "cdest00000000000001" }, data: { lockedUntil: null } });
	});

	it("records an unreadable source without backing off the destination", async () => {
		const read = jest.fn(async () => {
			throw new Error("UNKNOWN_TABLE shield360_agent_tool_calls");
		});
		const outcome = await exportDestination(row({ categories: ["agent_gateway"] }), deps({ read, send: jest.fn() }));
		expect(outcome.failed).toBe(true);
		const w = written();
		expect(w.data.lastError).toMatch(/Could not read gateway events/);
		expect(w.data.nextAttemptAt).toBeNull();
		expect(w.data.cursors).toEqual({});
	});

	it("never stores a secret in the recorded error", async () => {
		const { read } = source(1);
		const send = jest.fn(async () => {
			throw new DeliveryError(`rejected signature for ${SIGNING}`, false, 401);
		});
		await exportDestination(row(), deps({ read, send }));
		expect(written().data.lastError).not.toContain(SIGNING);
	});
});

describe("bounds", () => {
	it("asks for at most the batch size, and stops after the batch budget, showing lag", async () => {
		const { read, reads } = source(10_000);
		const send = jest.fn(async () => undefined);
		const outcome = await exportDestination(row(), deps({ read, send, batchSize: 500, maxBatches: 3 }));
		expect(reads.every((r) => r.limit === 500)).toBe(true);
		expect(send).toHaveBeenCalledTimes(3);
		expect(outcome.sent).toBe(1500);
		expect(written().data.lagSeconds).toBeGreaterThan(0);
	});

	// SHIELD: Wazuh — 5 batches of 500 is 25 requests a minute, under the manager API's 30.
	it("sends a Wazuh destination fewer batches a run, to stay under its request rate", async () => {
		const { read } = source(10_000);
		const send = jest.fn(async () => undefined);
		const wazuh = row({ type: "wazuh", settings: { host: "wazuh.example.com", port: "55000", username: "shield360-ingest" }, credentials: encryptSecrets({ password: "x".repeat(12) }) });
		const outcome = await exportDestination(wazuh, deps({ read, send }));
		expect(send).toHaveBeenCalledTimes(5);
		expect(outcome.sent).toBe(2500);
	});

	it("stops when the run's time budget is spent", async () => {
		let t = NOW.getTime();
		const { read } = source(10_000);
		const send = jest.fn(async () => {
			t += 30_000;
		});
		await exportDestination(row(), deps({ read, send, now: () => new Date(t), batchSize: 10, budgetMs: 40_000 }));
		expect(send.mock.calls.length).toBeLessThanOrEqual(3);
	});

	it("reads one stream per category and config, and the audit log once", async () => {
		const { read, reads } = source(0);
		await exportDestination(
			row({ categories: ["audit", "authentication", "data_protection", "shadow_ai", "agent_gateway"] }),
			deps({
				read,
				send: jest.fn(),
				configs: async () => [
					{ id: "cfg_1", projectId: "p", environment: "production" },
					{ id: "cfg_2", projectId: "p", environment: "staging" },
				],
			})
		);
		expect(reads.map((r) => r.stream)).toEqual(["audit", "guard.cfg_1", "network.cfg_1", "gateway.cfg_1", "guard.cfg_2", "network.cfg_2", "gateway.cfg_2"]);
	});
});

describe("claiming and scheduling", () => {
	it("claims a destination only when no live lease holds it", async () => {
		updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
		expect(await claimDestination("d1", NOW)).toBe(true);
		expect(await claimDestination("d1", NOW)).toBe(false);
		expect(updateMany.mock.calls[0][0]).toEqual({
			where: { id: "d1", paused: false, OR: [{ lockedUntil: null }, { lockedUntil: { lt: NOW } }] },
			data: { lockedUntil: new Date(NOW.getTime() + 5 * 60_000) },
		});
	});

	it("runs only due, unpaused, unleased destinations, bounded per tick", async () => {
		findMany.mockResolvedValue([row()]);
		const { read } = source(1);
		const result = await runDueExports(deps({ read, send: jest.fn() }));
		expect(result).toEqual({ destinations: 1, sent: 1, failed: 0 });
		const args = findMany.mock.calls[0][0];
		expect(args.where.paused).toBe(false);
		expect(args.take).toBe(50);
		expect(JSON.stringify(args.where)).toContain("nextAttemptAt");
		expect(JSON.stringify(args.where)).toContain("lockedUntil");
	});

	it("skips a destination another run already claimed", async () => {
		findMany.mockResolvedValue([row()]);
		updateMany.mockResolvedValue({ count: 0 });
		const send = jest.fn();
		expect(await runDueExports(deps({ read: source(1).read, send }))).toEqual({ destinations: 0, sent: 0, failed: 0 });
		expect(send).not.toHaveBeenCalled();
	});

	it("backs off exponentially between failed runs, capped at 30 minutes", () => {
		expect([1, 2, 3, 4, 10].map((n) => nextBackoffMs(n) / 60_000)).toEqual([1, 2, 4, 8, 30]);
		expect(nextBackoffMs(1, 300)).toBe(300_000);
	});

	it("keeps a day of hourly delivery counts", () => {
		const counts = addSent({ "2026-09-28T11": 4, "2026-09-26T11": 9 }, 3, NOW);
		expect(counts).toEqual({ "2026-09-28T11": 4, "2026-09-28T12": 3 });
	});
});

describe("test event", () => {
	it("sends one labeled event and reports the outcome, without secrets", async () => {
		const send = jest.fn(async () => undefined);
		expect(await sendTestEvent(row(), { send, now: () => NOW })).toEqual({ ok: true });
		const [, events] = send.mock.calls[0] as unknown as [unknown, SecurityEvent[]];
		expect(events).toHaveLength(1);
		expect(events[0].kind).toBe("shield360.test");
		const failing = jest.fn(async () => {
			throw new DeliveryError(`bad ${SIGNING}`, false, 401);
		});
		const result = await sendTestEvent(row(), { send: failing });
		expect(result.ok).toBe(false);
		expect(result.error).not.toContain(SIGNING);
		expect(updateMany).not.toHaveBeenCalled();
	});
});
