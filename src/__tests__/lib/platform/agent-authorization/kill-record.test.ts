/**
 * @jest-environment node
 *
 * SHIELD: the kill switch's record — chained, signed, and checkable; and
 * automatic stop on spend and refusal bursts.
 */
import { generateKeyPairSync } from "crypto";

type Rec = Record<string, unknown> & { seq: number; databaseConfigId: string; createdAt: Date };
const mockRows: Rec[] = [];
const mockKeys: Record<string, { databaseConfigId: string; keyId: string; publicKeyPem: string }> = {};
const mockAgg = { sum: 0, count: 0 };
const mockProfile: { value: Record<string, unknown> | null } = { value: null };
const mockDb = {
	agentKillRecord: {
		findFirst: jest.fn(async ({ where }: { where: { databaseConfigId: string } }) => mockRows.filter((r) => r.databaseConfigId === where.databaseConfigId).sort((a, b) => b.seq - a.seq)[0] ?? null),
		create: jest.fn(async ({ data }: { data: Rec }) => {
			if (mockRows.some((r) => r.databaseConfigId === data.databaseConfigId && r.seq === data.seq)) throw Object.assign(new Error("unique"), { code: "P2002" });
			const row = { id: `r${mockRows.length + 1}`, ...data };
			mockRows.push(row);
			return row;
		}),
		findMany: jest.fn(async ({ where }: { where: { databaseConfigId: string } }) => mockRows.filter((r) => r.databaseConfigId === where.databaseConfigId).sort((a, b) => a.seq - b.seq)),
	},
	agentAuthorizationProfile: { findFirst: jest.fn(async () => mockProfile.value) },
	agentAuthorizationDecision: { aggregate: jest.fn(async () => ({ _sum: { costUsd: mockAgg.sum } })), count: jest.fn(async () => mockAgg.count) },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/platform/agent-authorization/signing", () => {
	const actual = jest.requireActual("@/lib/platform/agent-authorization/signing");
	return { ...actual, signingKeyById: jest.fn(async (kid: string) => mockKeys[kid] ?? null) };
});
jest.mock("@/lib/platform/ai-code/attestation", () => ({ getAttestationKey: jest.fn() }));
jest.mock("@/lib/platform/agent-authorization/profiles", () => ({
	AuthorizationError: class AuthorizationError extends Error {
		constructor(
			message: string,
			readonly status = 400
		) {
			super(message);
		}
	},
	killAgent: jest.fn(),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { appendKillRecord, killRecordExport, killRecords, recordHash } from "@/lib/platform/agent-authorization/kill-record";
import { checkAutoStop, parseAutoStop, stopOnDrift } from "@/lib/platform/agent-authorization/auto-stop";

function newKey(tenant: string, kid: string) {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
	mockKeys[kid] = { databaseConfigId: tenant, keyId: kid, publicKeyPem };
	return { keyId: kid, privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
}

const agent = { id: "a1", name: "support-bot" };
const t0 = new Date("2026-11-09T12:00:00Z");

beforeEach(() => {
	mockRows.length = 0;
	jest.clearAllMocks();
});

describe("the kill switch's record", () => {
	it("chains and signs every stop and restart, and checks them", async () => {
		const key = newKey("t1", "k1");
		const deps = { key: async () => key };
		await appendKillRecord("t1", { agent, action: "kill", trigger: "manual", reason: "Leaked token", actorUserId: "u1", revoked: { grants: 2, modelKeys: 1 } }, t0, deps);
		await appendKillRecord("t1", { agent, action: "reinstate", trigger: "manual", reason: "", actorUserId: "u1" }, new Date(t0.getTime() + 60_000), deps);
		await appendKillRecord("t1", { agent: { id: "a2", name: "other" }, action: "kill", trigger: "spend_burn", reason: "Automatic stop", actorUserId: null }, new Date(t0.getTime() + 120_000), deps);
		expect(mockRows.map((r) => r.seq)).toEqual([1, 2, 3]);
		expect(mockRows[0].prevHash).toBe("0".repeat(64));
		expect(mockRows[1].prevHash).toBe(mockRows[0].hash);

		const mine = await killRecords("t1", "a1");
		expect(mine.chainIntact).toBe(true);
		expect(mine.total).toBe(3);
		expect(mine.records.map((r) => [r.seq, r.action])).toEqual([
			[2, "reinstate"],
			[1, "kill"],
		]);
		expect(mine.records.every((r) => r.checks.hash && r.checks.link && r.checks.signature)).toBe(true);

		const exported = await killRecordExport("t1", t0);
		expect(exported).toMatchObject({ format: "shield360.agent-kill-record.v1", environment: "t1", chainIntact: true, total: 3, keys: { k1: mockKeys.k1.publicKeyPem } });
		expect(exported.records.map((r) => r.seq)).toEqual([1, 2, 3]);
	});

	it("shows a changed reason, a removed record and a foreign key as broken", async () => {
		const key = newKey("t1", "k2");
		const deps = { key: async () => key };
		for (let i = 0; i < 3; i++) await appendKillRecord("t1", { agent, action: "kill", trigger: "manual", reason: `reason ${i}`, actorUserId: "u1" }, t0, deps);
		mockRows[0].reason = "edited later";
		let result = await killRecords("t1");
		expect(result.chainIntact).toBe(false);
		expect(result.records.find((r) => r.seq === 1)!.checks.hash).toBe(false);
		mockRows[0].reason = "reason 0";
		mockRows.splice(1, 1);
		result = await killRecords("t1");
		expect(result.chainIntact).toBe(false);
		expect(result.records.find((r) => r.seq === 3)!.checks.link).toBe(false);

		// A key of another environment never verifies this environment's record.
		mockRows.length = 0;
		const foreign = newKey("t2", "k3");
		await appendKillRecord("t1", { agent, action: "kill", trigger: "manual", reason: "x", actorUserId: "u1" }, t0, { key: async () => foreign });
		expect((await killRecords("t1")).records[0].checks.signature).toBe(false);
	});

	it("retries on the new end of the chain when another writer wins the number", async () => {
		const key = newKey("t1", "k4");
		const race = { databaseConfigId: "t1", seq: 1, hash: "f".repeat(64), createdAt: t0 };
		mockDb.agentKillRecord.findFirst.mockImplementationOnce((async () => null) as never).mockImplementationOnce(async () => race);
		mockDb.agentKillRecord.create.mockImplementationOnce(async () => {
			mockRows.push({ ...race, id: "other" });
			throw Object.assign(new Error("unique"), { code: "P2002" });
		});
		expect(await appendKillRecord("t1", { agent, action: "kill", trigger: "manual", reason: "x", actorUserId: "u1" }, t0, { key: async () => key })).toBeTruthy();
		const mine = mockRows.find((r) => r.id !== "other")!;
		expect(mine.seq).toBe(2);
		expect(mine.prevHash).toBe(race.hash);
		expect(recordHash).toBeDefined();
	});

	it("never throws: a missing key leaves the stop itself alone", async () => {
		expect(await appendKillRecord("t1", { agent, action: "kill", trigger: "manual", reason: "x", actorUserId: "u1" }, t0, { key: async () => Promise.reject(new Error("no key")) })).toBeNull();
	});
});

describe("automatic stop", () => {
	const stop = jest.fn(async () => undefined);
	const who = { id: "a1", tenantId: "t1" };

	it("validates its rules", () => {
		expect(parseAutoStop({ spendUsd: 12.345, spendMinutes: 30, refusals: 20, onDrift: true })).toEqual({ spendUsd: 12.35, spendMinutes: 30, refusals: 20, onDrift: true });
		expect(parseAutoStop({})).toEqual({ spendUsd: null, spendMinutes: 60, refusals: null, onDrift: false });
		expect(() => parseAutoStop({ onDrift: "yes" })).toThrow();
		for (const bad of [{ spendUsd: 0 }, { spendMinutes: 0 }, { spendMinutes: 2000 }, { refusals: 2 }, { refusals: 1.5 }, []]) expect(() => parseAutoStop(bad)).toThrow();
	});

	it("stops on a spend burst and on a refusal burst, and not below them", async () => {
		mockProfile.value = { autoStopSpendUsd: 10, autoStopSpendMinutes: 60, autoStopRefusals: 5 };
		mockAgg.sum = 4;
		expect(await checkAutoStop({ ...who, id: "s1" }, { dimension: "model", outcome: "allow", costUsd: 1 }, t0, stop)).toBeNull();
		mockAgg.sum = 10.5;
		expect(await checkAutoStop({ ...who, id: "s1" }, { dimension: "model", outcome: "allow", costUsd: 1 }, t0, stop)).toBe("spend_burn");
		expect(stop).toHaveBeenLastCalledWith("t1", "s1", expect.stringContaining("10.50"), "spend_burn", t0);
		// A free or refused call never counts as spend.
		expect(await checkAutoStop({ ...who, id: "s1" }, { dimension: "model", outcome: "allow", costUsd: 0 }, t0, stop)).toBeNull();
		mockAgg.count = 4;
		expect(await checkAutoStop({ ...who, id: "s2" }, { dimension: "tool", outcome: "deny", costUsd: 0 }, t0, stop)).toBeNull();
		mockAgg.count = 5;
		expect(await checkAutoStop({ ...who, id: "s2" }, { dimension: "tool", outcome: "deny", costUsd: 0 }, t0, stop)).toBe("refusal_burst");
		expect(stop).toHaveBeenCalledTimes(2);
	});

	it("does nothing without rules, and never throws", async () => {
		mockProfile.value = { autoStopSpendUsd: null, autoStopSpendMinutes: 60, autoStopRefusals: null };
		expect(await checkAutoStop({ ...who, id: "n1" }, { dimension: "tool", outcome: "deny", costUsd: 0 }, t0, stop)).toBeNull();
		mockDb.agentAuthorizationProfile.findFirst.mockRejectedValueOnce(new Error("db down"));
		expect(await checkAutoStop({ ...who, id: "n2" }, { dimension: "tool", outcome: "deny", costUsd: 0 }, t0, stop)).toBeNull();
		expect(stop).not.toHaveBeenCalled();
	});

	it("stops on Blueprint drift only when the owner turned it on", async () => {
		mockProfile.value = { autoStopSpendUsd: null, autoStopSpendMinutes: 60, autoStopRefusals: null, autoStopOnDrift: true };
		expect(await stopOnDrift({ ...who, id: "d1" }, "model", "o3", t0, stop)).toBe(true);
		expect(stop).toHaveBeenLastCalledWith("t1", "d1", expect.stringContaining("o3"), "drift", t0);
		mockProfile.value = { autoStopSpendUsd: 5, autoStopSpendMinutes: 60, autoStopRefusals: null, autoStopOnDrift: false };
		expect(await stopOnDrift({ ...who, id: "d2" }, "model", "o3", t0, stop)).toBe(false);
		expect(stop).toHaveBeenCalledTimes(1);
	});
});
