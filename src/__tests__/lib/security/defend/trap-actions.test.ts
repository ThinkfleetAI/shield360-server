/**
 * @jest-environment node
 *
 * SHIELD: Defend — a trap hit becomes a shared block (a response action) with
 * the response rules' guardrails: never a private address, an allow-listed
 * client or an address people use the console from; one action per client
 * while one is in force; monitor records without stopping anyone. A block
 * invalidates the delivery cache so Edge and Defend see it on their next check.
 */
const mockCreate = jest.fn(async () => ({}));
const mockFindFirst = jest.fn(async () => null);
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { responseAction: { create: (...a: unknown[]) => (mockCreate as jest.Mock)(...a), findFirst: (...a: unknown[]) => (mockFindFirst as jest.Mock)(...a) } } }));
jest.mock("@/lib/platform/response-rules/store", () => ({ guardFor: jest.fn(async () => ({ allow: ["192.0.2.0/24"], protectedAddresses: new Set(["198.51.100.77"]) })) }));
jest.mock("@/lib/platform/response-rules/delivery-cache", () => ({ invalidateDelivery: jest.fn() }));

import { invalidateDelivery } from "@/lib/platform/response-rules/delivery-cache";
import { actOnTrapHits, TRAP_RULE_ID } from "@/lib/security/defend/store";
import type { ReportedEvent } from "@/lib/security/defend/settings";

const env = { databaseConfigId: "cfg-1", projectId: "p1", organisationId: "o1" };
const hit = (ip: string, count = 1): ReportedEvent => ({ kind: "trap_hit", decision: "", monitored: false, clientType: "suspected_ai_agent", clientIp: ip, path: "/.env", method: "GET", reasons: [], ruleIds: [], count, occurredAt: new Date() });
// SHIELD: honeypot controls — a stored "monitor" or "challenge" (from before the owner's rule) is cast in to prove it never lowers a block.
const settings = (trapAction: "block" | "challenge" | "monitor") => ({ trapAction, trapTtlMinutes: 30, killSwitch: false, containAgents: false, updatedAt: null }) as unknown as Parameters<typeof actOnTrapHits>[2];

beforeEach(() => jest.clearAllMocks());

it("blocks a public client for the trap TTL and tells delivery at once", async () => {
	const now = new Date("2026-11-19T12:00:00Z");
	expect(await actOnTrapHits(env, [hit("203.0.113.5", 2), hit("203.0.113.5")], settings("block"), now)).toEqual([{ ip: "203.0.113.5", outcome: "blocked" }]);
	expect(mockCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ ruleId: TRAP_RULE_ID, target: "203.0.113.5", outcome: "blocked", intended: "block", observed: 3, mode: "enforce", expiresAt: new Date(now.getTime() + 30 * 60_000) }) });
	expect(invalidateDelivery).toHaveBeenCalledWith("cfg-1");
});

it("never acts on private, allow-listed or console addresses", async () => {
	const out = await actOnTrapHits(env, [hit("10.0.0.5"), hit("192.0.2.9"), hit("198.51.100.77")], settings("block"));
	expect(out.map((o) => o.outcome)).toEqual(["skipped", "skipped", "skipped"]);
	expect(invalidateDelivery).not.toHaveBeenCalled();
});

it("blocks even when an old setting said monitor or challenge (the floor), and does not repeat while an action is in force", async () => {
	expect(await actOnTrapHits(env, [hit("203.0.113.6")], settings("monitor"))).toEqual([{ ip: "203.0.113.6", outcome: "blocked" }]);
	expect(mockCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ outcome: "blocked", intended: "block", mode: "enforce" }) });
	expect(await actOnTrapHits(env, [hit("203.0.113.7")], settings("challenge"))).toEqual([{ ip: "203.0.113.7", outcome: "blocked" }]);
	mockFindFirst.mockResolvedValueOnce({ id: "x" } as never);
	expect(await actOnTrapHits(env, [hit("203.0.113.6")], settings("block"))).toEqual([{ ip: "203.0.113.6", outcome: "already" }]);
});

it("ignores events that are not trap hits", async () => {
	expect(await actOnTrapHits(env, [{ ...hit("203.0.113.8"), kind: "decision" }], settings("block"))).toEqual([]);
});
