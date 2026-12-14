/**
 * SHIELD: inventory — connected (activity in 10 minutes), idle (within a day)
 * or disconnected, from the later of last_seen and the guard heartbeat.
 */
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));

import { connectionOf, heartbeatQuery, storedTime, withConnection } from "@/lib/platform/agents/connection";
import type { UnifiedAgent } from "@/types/agents";

const now = new Date("2026-10-31T12:00:00Z");
const agent = (over: Partial<UnifiedAgent>) => ({ agent_key: "k", service_name: "orders", source: "sdk", last_seen: "2026-10-31 11:58:00", ...over }) as UnifiedAgent;

describe("connection", () => {
	it("reads stored ClickHouse and ISO times as UTC, and refuses empty or epoch values", () => {
		expect(storedTime("2026-10-31 11:58:00.123456")?.toISOString()).toBe("2026-10-31T11:58:00.123Z");
		expect(storedTime("2026-10-31T11:58:00Z")?.toISOString()).toBe("2026-10-31T11:58:00.000Z");
		expect(storedTime("1970-01-01 00:00:00")).toBeNull();
		expect(storedTime("")).toBeNull();
		expect(storedTime(undefined)).toBeNull();
	});

	it("is connected within 10 minutes, idle within a day, disconnected after", () => {
		expect(connectionOf(new Date("2026-10-31T11:51:00Z"), now)).toBe("connected");
		expect(connectionOf(new Date("2026-10-31T11:49:00Z"), now)).toBe("idle");
		expect(connectionOf(new Date("2026-10-30T12:01:00Z"), now)).toBe("idle");
		expect(connectionOf(new Date("2026-10-30T11:59:00Z"), now)).toBe("disconnected");
		expect(connectionOf(null, now)).toBe("disconnected");
	});

	it("takes the later of last_seen and the heartbeat; coding agents use last_seen only", () => {
		const beats = new Map([["orders", new Date("2026-10-31T11:59:00Z")], ["claude-code", new Date("2026-10-31T11:59:00Z")]]);
		const [quietApp, codingAgent, noBeat] = withConnection(
			[
				agent({ last_seen: "2026-10-28 09:00:00" }),
				agent({ service_name: "claude-code", source: "coding", last_seen: "2026-10-28 09:00:00" }),
				agent({ service_name: "billing", last_seen: "2026-10-31 08:00:00" }),
			],
			beats,
			now
		);
		expect(quietApp).toMatchObject({ connection: "connected", last_activity: "2026-10-31T11:59:00.000Z" });
		expect(codingAgent).toMatchObject({ connection: "disconnected", last_activity: "2026-10-28T09:00:00.000Z" });
		expect(noBeat).toMatchObject({ connection: "idle" });
	});

	it("reads heartbeats for one tenant only, and refuses a query without one", () => {
		expect(heartbeatQuery("cfg_1", now)).toContain("database_config_id = 'cfg_1'");
		expect(() => heartbeatQuery("x'; DROP TABLE t; --", now)).toThrow();
	});
});
