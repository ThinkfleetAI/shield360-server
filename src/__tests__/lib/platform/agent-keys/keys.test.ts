/**
 * @jest-environment node
 *
 * SHIELD: agent model keys — settings validation, a key shown once and kept
 * only as its sha256, and the list Edge reads (cli/internal/edge/agent_keys.go).
 */
const mockDb = {
	agentIdentity: { findFirst: jest.fn() },
	agentModelKey: { count: jest.fn(), create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
const db = mockDb;

import { createHash } from "crypto";
import { createModelKey, edgeKeyList, parseModelKeySettings, recordModelKeysUsed, revokeModelKey, MODEL_KEY_PREFIX } from "@/lib/platform/agent-keys/keys";
import { modelMapFromText } from "@/components/(playground)/agent-authorization/model-keys";

const now = new Date("2026-11-09T12:00:00Z");
const row = (patch: Record<string, unknown> = {}) => ({
	id: "k1",
	agentId: "a1",
	name: "prod",
	vendors: [],
	models: [],
	modelMap: {},
	budgetUsd: null,
	budgetPeriod: "day",
	requestsPerMinute: null,
	expiresAt: null,
	revokedAt: null,
	revokeReason: "",
	lastUsedAt: null,
	createdAt: now,
	...patch,
});

beforeEach(() => jest.clearAllMocks());

describe("agent model key settings", () => {
	it("normalizes a full body", () => {
		const s = parseModelKeySettings(
			{ name: " prod ", vendors: ["OpenAI", "openai"], models: ["gpt-4o-mini", "claude-*"], modelMap: { "gpt-4o": "gpt-4o-mini" }, budgetUsd: 12.345, budgetPeriod: "month", requestsPerMinute: 60, expiresAt: "2027-01-01T00:00:00Z" },
			null,
			now
		);
		expect(s).toEqual({ name: "prod", vendors: ["openai"], models: ["gpt-4o-mini", "claude-*"], modelMap: { "gpt-4o": "gpt-4o-mini" }, budgetUsd: 12.35, budgetPeriod: "month", requestsPerMinute: 60, expiresAt: new Date("2027-01-01T00:00:00Z") });
	});

	it.each([
		[{}],
		[{ name: "" }],
		[{ name: "x", vendors: ["Open AI"] }],
		[{ name: "x", models: ["gpt 4o"] }],
		[{ name: "x", modelMap: { a: "a" } }],
		[{ name: "x", modelMap: { a: 1 } }],
		[{ name: "x", budgetUsd: 0 }],
		[{ name: "x", budgetPeriod: "week" }],
		[{ name: "x", requestsPerMinute: 1.5 }],
		[{ name: "x", expiresAt: "2026-01-01T00:00:00Z" }],
		[{ name: "x", expiresAt: "2030-01-01T00:00:00Z" }],
		[[]],
	])("refuses %j", (body) => {
		expect(() => parseModelKeySettings(body, null, now)).toThrow();
	});

	it("an update keeps what the body leaves out", () => {
		const base = parseModelKeySettings({ name: "prod", budgetUsd: 5, models: ["gpt-4o"] }, null, now);
		expect(parseModelKeySettings({ budgetUsd: null }, base, now)).toEqual({ ...base, budgetUsd: null });
	});

	it("reads Send instead lines", () => {
		expect(modelMapFromText("gpt-4o gpt-4o-mini\n\n o1  o4-mini ")).toEqual({ "gpt-4o": "gpt-4o-mini", o1: "o4-mini" });
		expect(modelMapFromText("gpt-4o")).toBeNull();
	});
});

describe("agent model keys", () => {
	it("shows the key once and keeps only its sha256", async () => {
		db.agentIdentity.findFirst.mockResolvedValue({ id: "a1", name: "bot", revokedAt: null });
		db.agentModelKey.count.mockResolvedValue(0);
		db.agentModelKey.create.mockImplementation(async ({ data }) => row({ ...data, id: "k1" }));
		const { key, secret } = await createModelKey("t1", "a1", "u1", { name: "prod" }, now);
		expect(secret.startsWith(MODEL_KEY_PREFIX)).toBe(true);
		const data = db.agentModelKey.create.mock.calls[0][0].data;
		expect(data.tokenHash).toBe(createHash("sha256").update(secret).digest("hex"));
		expect(JSON.stringify(data)).not.toContain(secret);
		expect(JSON.stringify(key)).not.toContain(secret);
		expect(key.label).toBe(`${MODEL_KEY_PREFIX}… #k1`);
	});

	it("refuses keys for a revoked agent and past 20 active keys", async () => {
		db.agentIdentity.findFirst.mockResolvedValue({ id: "a1", name: "bot", revokedAt: now });
		await expect(createModelKey("t1", "a1", "u1", { name: "prod" }, now)).rejects.toThrow();
		db.agentIdentity.findFirst.mockResolvedValue({ id: "a1", name: "bot", revokedAt: null });
		db.agentModelKey.count.mockResolvedValue(20);
		await expect(createModelKey("t1", "a1", "u1", { name: "prod" }, now)).rejects.toThrow();
		db.agentIdentity.findFirst.mockResolvedValue(null);
		await expect(createModelKey("t1", "other-tenant-agent", "u1", { name: "prod" }, now)).rejects.toMatchObject({ status: 404 });
	});

	it("revokes within the agent and environment only", async () => {
		db.agentModelKey.findFirst.mockResolvedValue(row());
		db.agentModelKey.update.mockImplementation(async ({ data }) => row(data));
		const key = await revokeModelKey("t1", "a1", "k1", "u1", "leaked", now);
		expect(db.agentModelKey.findFirst).toHaveBeenCalledWith({ where: { id: "k1", agentId: "a1", databaseConfigId: "t1" } });
		expect(key.status).toBe("revoked");
	});

	it("gives Edge hashes, the agent's approved models and both budgets, never a killed agent's keys", async () => {
		db.agentModelKey.findMany.mockResolvedValue([
			{ ...row({ budgetUsd: 5, modelMap: { "gpt-4o": "gpt-4o-mini" } }), tokenHash: "h1", agent: { name: "bot", authorizationProfile: { models: ["gpt-4o-mini"], dailySpendUsd: 10, monthlySpendUsd: null, killedAt: null } } },
			{ ...row({ id: "k2" }), tokenHash: "h2", agent: { name: "unenrolled", authorizationProfile: null } },
			{ ...row({ id: "k3" }), tokenHash: "h3", agent: { name: "killed", authorizationProfile: { models: [], dailySpendUsd: null, monthlySpendUsd: null, killedAt: now } } },
		]);
		const list = await edgeKeyList("t1", now);
		const where = db.agentModelKey.findMany.mock.calls[0][0].where;
		expect(where).toMatchObject({ databaseConfigId: "t1", revokedAt: null, agent: { revokedAt: null } });
		expect(list.keys.map((k) => k.id)).toEqual(["k1", "k2"]);
		expect(list.keys[0]).toMatchObject({
			hash: "h1",
			agentModels: ["gpt-4o-mini"],
			modelMap: { "gpt-4o": "gpt-4o-mini" },
			budgets: [
				{ scope: "key", limitUsd: 5, period: "day" },
				{ scope: "agent", limitUsd: 10, period: "day" },
			],
		});
		expect(list.keys[1].agentModels).toBeNull();
		expect(list.version).toMatch(/^[0-9a-f]{16}$/);
		expect(JSON.stringify(list)).not.toContain("tokenHash");
	});

	it("marks used keys of the environment only", async () => {
		db.agentModelKey.updateMany.mockResolvedValue({ count: 1 });
		expect(await recordModelKeysUsed("t1", ["k1", "k1", "../x", 5], now)).toBe(1);
		expect(db.agentModelKey.updateMany).toHaveBeenCalledWith({ where: { databaseConfigId: "t1", id: { in: ["k1"] } }, data: { lastUsedAt: now } });
		expect(await recordModelKeysUsed("t1", "nope", now)).toBe(0);
	});
});
