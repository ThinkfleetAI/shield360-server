/**
 * @jest-environment node
 */
jest.mock("@/lib/prisma", () => {
	const db: Record<string, unknown> = {
		agentIdentity: { create: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
		agentAuthorizationProfile: { findFirst: jest.fn(async () => null) },
		agentOAuthToken: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
		$executeRaw: jest.fn(async () => 0),
	};
	db.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(db));
	return { __esModule: true, default: db };
});

import prisma from "@/lib/prisma";
import { AGENT_TOKEN_PREFIX, createAgent, rotateAgentToken } from "@/lib/platform/agent-gateway/identity";
import { issuedKeyLabel } from "@/lib/platform/issued-key-label";

const db = prisma as unknown as { agentIdentity: Record<string, jest.Mock> };

describe("issuedKeyLabel", () => {
	it("is the type marker and the end of the record id", () => {
		expect(issuedKeyLabel("s360p_", "ckey00000000k3x9q2ab")).toBe("s360p_… #k3x9q2ab");
		expect(issuedKeyLabel("s360p_", "")).toBe("s360p_…");
	});
});

describe("agent tokens", () => {
	const row = (data: Record<string, unknown>) => ({ id: "agent0000000k3x9q2ab", description: "", agentKey: null, lastUsedAt: null, revokedAt: null, createdAt: new Date(), ...data });

	beforeEach(() => {
		jest.clearAllMocks();
		db.agentIdentity.create.mockImplementation(async ({ data }) => row(data));
		db.agentIdentity.update.mockImplementation(async ({ data }) => row({ name: "bot", ...data }));
		db.agentIdentity.findFirst.mockResolvedValue(row({ name: "bot", tokenPrefix: `${AGENT_TOKEN_PREFIX}Ab3dEf` }));
	});

	it("store and show no character of the token, made or rotated", async () => {
		const made = await createAgent("tenant-a", "user-1", { name: "bot" });
		expect(db.agentIdentity.create.mock.calls[0][0].data.tokenPrefix).toBe(AGENT_TOKEN_PREFIX);
		expect(made.agent.tokenPrefix).toBe(`${AGENT_TOKEN_PREFIX}… #k3x9q2ab`);
		expect(JSON.stringify(made.agent)).not.toContain(made.token.slice(AGENT_TOKEN_PREFIX.length, AGENT_TOKEN_PREFIX.length + 4));

		const rotated = await rotateAgentToken("tenant-a", "agent0000000k3x9q2ab");
		expect(db.agentIdentity.update.mock.calls[0][0].data.tokenPrefix).toBe(AGENT_TOKEN_PREFIX);
		expect(rotated.agent.tokenPrefix).toBe(`${AGENT_TOKEN_PREFIX}… #k3x9q2ab`);
	});
});
