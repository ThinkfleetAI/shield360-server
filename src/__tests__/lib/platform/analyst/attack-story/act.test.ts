/**
 * @jest-environment node
 *
 * SHIELD: AI attack story — "Block this" and "Challenge" go through the
 * response rules' guardrails: a TTL, the allow list, no private ranges, no
 * address the organization's people used in the last 7 days, never the
 * caller's own; one in force is not doubled; the record names no case.
 */
const mockStory = jest.fn();
const mockActive = jest.fn();
const mockCreate = jest.fn();
const mockGuard = jest.fn();

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		analystAttackStory: { findFirst: (...a: unknown[]) => mockStory(...a) },
		responseAction: { findFirst: (...a: unknown[]) => mockActive(...a), create: (...a: unknown[]) => mockCreate(...a) },
	},
}));
jest.mock("@/lib/platform/response-rules/store", () => ({
	guardFor: (...a: unknown[]) => mockGuard(...a),
	toActionView: (r: { outcome: string; expiresAt: Date | null }) => ({ outcome: r.outcome, expiresAt: r.expiresAt?.toISOString() ?? null }),
}));
jest.mock("@/lib/platform/cases/subjects", () => ({ unsealSubject: (v: string | null) => (v ? v.replace(/^sealed:/, "") : null) }));

import { actOnStoryStep, parseStoryAct, STORY_RULE_ID } from "@/lib/platform/analyst/case-investigation/attack-story/act";

const ENV = { databaseConfigId: "cfg1", projectId: "p1", organisationId: "o1" };
const CASE = "case00000000000000000000001";
const story = { version: 1, steps: [{ id: "s1", stage: "exploit", evidence: [{ ref: "rasp:x" }] }], path: { nodes: [], edges: [] } };
const NOW = new Date("2026-11-17T12:00:00Z");
const input = { stepId: "s1", action: "block" as const, ttlMinutes: 30 };

beforeEach(() => {
	jest.clearAllMocks();
	mockStory.mockResolvedValue({ story, targetSealed: "sealed:203.0.113.9" });
	mockActive.mockResolvedValue(null);
	mockCreate.mockImplementation(async ({ data }) => ({ ...data, id: "ra1" }));
	mockGuard.mockResolvedValue({ allow: [], protectedAddresses: new Set<string>() });
});

it("blocks for the TTL as a person's decision, naming no case", async () => {
	const res = await actOnStoryStep(ENV, CASE, input, "u1", "192.0.2.10", NOW);
	expect(res).toMatchObject({ ok: true, existing: false, network: "203.0.113.0/24" });
	const data = mockCreate.mock.calls[0][0].data;
	expect(data).toMatchObject({ ruleId: STORY_RULE_ID, target: "203.0.113.9", targetKind: "client_ip", outcome: "blocked", decidedBy: "person", decidedByUserId: "u1", mode: "enforce", ttlMinutes: 30, databaseConfigId: "cfg1" });
	expect(data.expiresAt).toEqual(new Date(NOW.getTime() + 30 * 60_000));
	expect(JSON.stringify(data)).not.toContain(CASE);
	expect(mockStory).toHaveBeenCalledWith(expect.objectContaining({ where: { caseId: CASE, databaseConfigId: "cfg1" } }));
});

it("refuses an allow-listed client", async () => {
	mockGuard.mockResolvedValue({ allow: ["203.0.113.0/24"], protectedAddresses: new Set() });
	expect(await actOnStoryStep(ENV, CASE, input, "u1", null, NOW)).toEqual({ ok: false, reason: "allow_listed" });
	expect(mockCreate).not.toHaveBeenCalled();
});

it("refuses an address the organization's people used in the last 7 days", async () => {
	mockGuard.mockResolvedValue({ allow: [], protectedAddresses: new Set(["203.0.113.9"]) });
	expect(await actOnStoryStep(ENV, CASE, input, "u1", null, NOW)).toEqual({ ok: false, reason: "protected" });
});

it("refuses the caller's own address", async () => {
	expect(await actOnStoryStep(ENV, CASE, input, "u1", "203.0.113.9", NOW)).toEqual({ ok: false, reason: "caller_address" });
});

it("refuses a private address", async () => {
	mockStory.mockResolvedValue({ story, targetSealed: "sealed:10.0.0.5" });
	expect(await actOnStoryStep(ENV, CASE, input, "u1", null, NOW)).toEqual({ ok: false, reason: "protected" });
});

it("refuses a step that is not in the story, or a story with no client", async () => {
	expect(await actOnStoryStep(ENV, CASE, { ...input, stepId: "s9" }, "u1", null, NOW)).toEqual({ ok: false, reason: "not_found" });
	mockStory.mockResolvedValue({ story, targetSealed: null });
	expect(await actOnStoryStep(ENV, CASE, input, "u1", null, NOW)).toEqual({ ok: false, reason: "no_target" });
	mockStory.mockResolvedValue(null);
	expect(await actOnStoryStep(ENV, CASE, input, "u1", null, NOW)).toEqual({ ok: false, reason: "not_found" });
});

it("does not double a block already in force", async () => {
	mockActive.mockResolvedValue({ outcome: "blocked", expiresAt: new Date(NOW.getTime() + 60_000) });
	expect(await actOnStoryStep(ENV, CASE, input, "u1", null, NOW)).toMatchObject({ ok: true, existing: true });
	expect(mockCreate).not.toHaveBeenCalled();
});

it("checks every field of the body", () => {
	expect(parseStoryAct({ stepId: "s1", action: "block" })).toEqual({ stepId: "s1", action: "block", ttlMinutes: 60 });
	expect(parseStoryAct(null)).toEqual({ field: "body" });
	expect(parseStoryAct({ stepId: "x; drop", action: "block" })).toEqual({ field: "stepId" });
	expect(parseStoryAct({ stepId: "s1", action: "allow" })).toEqual({ field: "action" });
	expect(parseStoryAct({ stepId: "s1", action: "block", ttlMinutes: 0 })).toEqual({ field: "ttlMinutes" });
	expect(parseStoryAct({ stepId: "s1", action: "block", ttlMinutes: 99_999 })).toEqual({ field: "ttlMinutes" });
});
