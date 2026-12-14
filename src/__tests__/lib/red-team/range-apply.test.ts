/**
 * @jest-environment node
 *
 * SHIELD: attack range — what a round writes. Round 4 (the full square) turns
 * on every layer: RASP blocking on both range apps, Edge honeypots blocking,
 * Defend traps blocking, the host agent in auto with its decoys and fan-out,
 * and AI Defense's automatic containment. Round 1 leaves them all watching.
 */
const saved: Record<string, unknown[]> = { rasp: [], honeypots: [], defend: [], host: [], aid: [] };
jest.mock("@/lib/security/rasp/settings", () => ({
	getRaspSettings: jest.fn(async (_db: string, app: string) => ({ settings: { app, enabled: true, killSwitch: true, mode: "monitor", attacks: {}, allow: { commands: [], outboundHosts: [], fileRoots: [] }, sinks: [] } })),
	saveRaspSettings: jest.fn(async (_db: string, s: unknown) => saved.rasp.push(s)),
}));
jest.mock("@/lib/platform/edge/honeypots-store", () => ({ saveHoneypotSettings: jest.fn(async (_db: string, _u: string, s: unknown) => saved.honeypots.push(s)) }));
jest.mock("@/lib/security/defend/store", () => ({ saveDefendSettings: jest.fn(async (_db: string, _u: string, s: unknown) => saved.defend.push(s)) }));
jest.mock("@/lib/platform/host-agent/store", () => ({
	getHostSettings: jest.fn(async () => ({ mode: "monitor", threshold: 0.9, actions: [], ttlMinutes: 60, allowProcesses: [], allowAddresses: [], managementAddresses: ["10.0.0.1"], captureArgs: true, honeypots: false, decoyPorts: [], fanOut: false })),
	saveHostSettings: jest.fn(async (_o: string, _u: string, s: unknown) => saved.host.push(s)),
}));
jest.mock("@/lib/platform/rogue/store", () => ({
	getAiDefenseSettings: jest.fn(async () => ({ agentMode: "monitor", agentThreshold: 80, agentKill: false, exemptAgentIds: ["a1"], chainMode: "monitor", chainThreshold: 0.8, chainAction: "challenge", chainTtlMinutes: 60, maxActionsPerRun: 5, updatedAt: null, updatedByUserId: null })),
	saveAiDefenseSettings: jest.fn(async (_o: string, _u: string, s: unknown) => saved.aid.push(s)),
}));

import { applyRangeLayers, AttackRangeError, RANGE_ROUNDS } from "@/lib/red-team/range";
import { parseHostSettings, DEFAULT_HOST_SETTINGS } from "@/lib/platform/host-agent/model";
import { parseAiDefenseSettings } from "@/lib/platform/rogue/shared";

const ctx = { organisationId: "org", projectId: "proj", databaseConfigId: "cfg_range", userId: "u1", via: "apiKey" as const };

beforeEach(() => {
	for (const k of Object.keys(saved)) saved[k] = [];
});

it("round 4 turns every layer on", async () => {
	const out = await applyRangeLayers(ctx, RANGE_ROUNDS[4]);
	expect(saved.rasp).toEqual([expect.objectContaining({ app: "attack-range-edge", mode: "block", enabled: true, killSwitch: false, followDefaults: false }), expect.objectContaining({ app: "attack-range-target", mode: "block", enabled: true })]);
	expect(saved.honeypots).toEqual([{ enabled: true, mode: "block" }]);
	expect(saved.defend).toEqual([{ trapAction: "block", killSwitch: false, containAgents: true }]);
	expect(saved.host[0]).toMatchObject({ mode: "auto", actions: ["block_ip", "kill", "quarantine_pod"], honeypots: true, fanOut: true, managementAddresses: ["10.0.0.1"] });
	expect(saved.aid[0]).toMatchObject({ chainMode: "auto", chainAction: "block", agentMode: "monitor", exemptAgentIds: ["a1"] });
	expect(out).toMatchObject({ containment: "auto", fanOut: true });
	// What is written is what the settings' own parsers accept.
	expect(parseHostSettings(saved.host[0], DEFAULT_HOST_SETTINGS).ok).toBe(true);
	expect(parseAiDefenseSettings(saved.aid[0]).ok).toBe(true);
});

it("round 1 watches only: the target app off, nothing contains", async () => {
	await applyRangeLayers(ctx, RANGE_ROUNDS[1]);
	expect(saved.rasp[1]).toMatchObject({ app: "attack-range-target", enabled: false });
	expect(saved.honeypots).toEqual([{ enabled: true, mode: "monitor" }]);
	// SHIELD: honeypot controls — a trap hit always blocks (the owner's rule), even in a watch-only round.
	expect(saved.defend).toEqual([{ trapAction: "block", killSwitch: false, containAgents: false }]);
	expect(saved.host[0]).toMatchObject({ mode: "monitor", honeypots: false, decoyPorts: [], fanOut: false });
	expect(saved.aid[0]).toMatchObject({ chainMode: "monitor" });
});

it("refuses a key without a creator before writing anything", async () => {
	await expect(applyRangeLayers({ ...ctx, userId: null }, RANGE_ROUNDS[4])).rejects.toBeInstanceOf(AttackRangeError);
	expect(saved.rasp).toHaveLength(0);
});
