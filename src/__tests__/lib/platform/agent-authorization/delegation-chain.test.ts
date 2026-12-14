/**
 * @jest-environment node
 *
 * SHIELD: the person behind an agent, carried through hand-offs — tokens that
 * verify only for the agent they name, chains that only narrow, and a refusal
 * when a token does not verify.
 */
import { generateKeyPairSync } from "crypto";

const mockAgents = [
	{ id: "agent_a", name: "planner", databaseConfigId: "t1", revokedAt: null },
	{ id: "agent_b", name: "researcher", databaseConfigId: "t1", revokedAt: null },
	{ id: "agent_c", name: "writer", databaseConfigId: "t1", revokedAt: null },
	{ id: "agent_x", name: "other-env", databaseConfigId: "t2", revokedAt: null },
];
const mockKeys: Record<string, { databaseConfigId: string; keyId: string; publicKeyPem: string }> = {};
const mockDb = {
	agentIdentity: {
		findFirst: jest.fn(async ({ where }: { where: { databaseConfigId: string; OR: { id?: string; name?: string }[] } }) => {
			const [byId, byName] = where.OR;
			return mockAgents.find((a) => a.databaseConfigId === where.databaseConfigId && (a.id === byId.id || a.name === byName.name)) ?? null;
		}),
	},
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
const mockRole: { actions: string[] } = { actions: ["read", "write"] };
jest.mock("@/lib/platform/agent-authorization/delegation", () => ({
	delegatorRef: (label: string) => `ref_${label.length}`,
	resolveDelegator: jest.fn(async (_t: string, label: string) => (label === "u_jane" ? { label, userId: "u_jane", actions: mockRole.actions } : { label, userId: null, actions: [] })),
}));

import { decide } from "@/lib/platform/agent-authorization/decide";
import { delegatorFromClaims, mintDelegation, verifyDelegation } from "@/lib/platform/agent-authorization/delegation-chain";
import type { AgentState } from "@/lib/platform/agent-authorization/types";

function key(tenant: string, kid: string) {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	mockKeys[kid] = { databaseConfigId: tenant, keyId: kid, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString() };
	return { keyId: kid, privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
}
const k1 = key("t1", "k1");
const deps = { key: async () => k1 };
const A = { id: "agent_a", name: "planner", tenantId: "t1" };
const B = { id: "agent_b", name: "researcher", tenantId: "t1" };
const jane = { label: "u_jane", userId: "u_jane", actions: ["read", "write"] as ("read" | "write")[], verified: true };
const now = new Date("2026-11-09T12:00:00Z");

beforeEach(() => {
	mockRole.actions = ["read", "write"];
});

describe("delegation tokens", () => {
	it("starts a chain for the person and verifies only for the agent it names", async () => {
		const { token, claims } = await mintDelegation(A, { to: "researcher" }, jane, now, deps);
		expect(claims).toMatchObject({ env: "t1", sub: "u_jane", verified: true, aud: "agent_b", actions: ["read", "write"], chain: [{ id: "agent_a", name: "planner" }] });
		expect(claims.exp - claims.iat).toBe(3600);
		expect(await verifyDelegation("t1", token, "agent_b", now)).toMatchObject({ ok: true });
		expect(await verifyDelegation("t1", token, "agent_c", now)).toEqual({ ok: false, reason: "audience" });
		expect(await verifyDelegation("t2", token, "agent_b", now)).toEqual({ ok: false, reason: "signature" });
		expect(await verifyDelegation("t1", token, "agent_b", new Date(now.getTime() + 3601_000))).toEqual({ ok: false, reason: "expired" });
		const [h, , s] = token.split(".");
		const forged = Buffer.from(JSON.stringify({ ...claims, actions: ["read", "write", "delete"] })).toString("base64url");
		expect(await verifyDelegation("t1", `${h}.${forged}.${s}`, "agent_b", now)).toEqual({ ok: false, reason: "signature" });
		expect(await verifyDelegation("t1", "not-a-token", "agent_b", now)).toEqual({ ok: false, reason: "malformed" });
	});

	it("hands on: extends the chain, only narrows, never outlives its parent", async () => {
		const first = await mintDelegation(A, { to: "agent_b", ttlSeconds: 600 }, jane, now, deps);
		const later = new Date(now.getTime() + 60_000);
		const second = await mintDelegation(B, { to: "writer", parent: first.token, actions: ["read"] }, null, later, deps);
		expect(second.claims).toMatchObject({ sub: "u_jane", aud: "agent_c", actions: ["read"], chain: [{ id: "agent_a" }, { id: "agent_b" }] });
		expect(second.claims.exp).toBe(first.claims.exp);
		await expect(mintDelegation(B, { to: "writer", parent: first.token, actions: ["delete"] }, null, later, deps)).rejects.toMatchObject({ status: 403, code: "delegation_widening" });
		// Only the agent a token names may hand it on.
		await expect(mintDelegation(A, { to: "writer", parent: first.token }, null, later, deps)).rejects.toMatchObject({ status: 403 });
		// No loops back into the chain.
		await expect(mintDelegation(B, { to: "planner", parent: first.token }, null, later, deps)).rejects.toMatchObject({ status: 403 });
	});

	it("refuses an unknown target, another environment's agent, and a start with no person", async () => {
		await expect(mintDelegation(A, { to: "nobody" }, jane, now, deps)).rejects.toMatchObject({ status: 404 });
		await expect(mintDelegation(A, { to: "agent_x" }, jane, now, deps)).rejects.toMatchObject({ status: 404 });
		await expect(mintDelegation(A, { to: "researcher" }, null, now, deps)).rejects.toMatchObject({ status: 400 });
		await expect(mintDelegation(A, { to: "researcher", ttlSeconds: 5 }, jane, now, deps)).rejects.toMatchObject({ status: 400 });
	});

	it("decides with the person's role as it is today, intersected with the token", async () => {
		const { claims } = await mintDelegation(A, { to: "agent_b", actions: ["read", "write"] }, jane, now, deps);
		mockRole.actions = ["read"];
		expect(await delegatorFromClaims("t1", claims)).toMatchObject({ userId: "u_jane", actions: ["read"], verified: true, chain: ["planner"] });
		// A person Shield360 does not know: the agents' own grants decide.
		const unknown = await mintDelegation(A, { to: "agent_b" }, { label: "someone@else.example", userId: null, actions: [] }, now, deps);
		expect(unknown.claims).toMatchObject({ sub: null, verified: false, actions: ["read", "write", "delete"] });
		expect((await delegatorFromClaims("t1", unknown.claims)).userId).toBeNull();
	});

	it("is refused, never ignored, when it does not verify", () => {
		const state = { agent: { id: "agent_b", name: "researcher", tenantId: "t1", revokedAt: null }, profile: null, grants: [], dataAuthorizations: [], elevations: [], pending: [], orgModels: null, spend: { todayUsd: 0, monthUsd: 0 } } as unknown as AgentState;
		const d = decide(state, { target: { kind: "destination", host: "api.example.com", action: "read" }, environment: "", delegator: { label: "", userId: null, actions: [], invalid: "audience" } } as never, now);
		expect(d).toMatchObject({ outcome: "deny", reason: "delegation_invalid", dimension: "delegation" });
	});
});
