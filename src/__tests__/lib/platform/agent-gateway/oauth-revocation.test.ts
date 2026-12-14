/**
 * @jest-environment node
 */
// SHIELD: Copilot integration — rotating or revoking an agent ends its OAuth
// tokens, and approval summaries and dead tokens age out.

jest.mock("@/lib/prisma", () => {
	const { fakeModel } = require("../../../fixtures/copilot-db");
	const db: Record<string, unknown> = {
		agentIdentity: fakeModel({ description: "", agentKey: null, lastUsedAt: null, revokedAt: null, tokenPrefix: "s360a_" }),
		agentOAuthToken: fakeModel({ usedAt: null, revokedAt: null, userId: null, scope: "mcp" }),
		gatewayApproval: fakeModel({ status: "pending" }),
		databaseConfig: { findUnique: jest.fn() },
		organisationUser: { findUnique: jest.fn() },
		// SHIELD: agent authorization — rotation checks the kill switch under the agent's lock.
		agentAuthorizationProfile: { findFirst: jest.fn(async () => null) },
		$executeRaw: jest.fn(async () => 0),
	};
	db.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(db));
	return { __esModule: true, default: db };
});

import prisma from "@/lib/prisma";
import { hashAgentToken, revokeAgent, rotateAgentToken } from "@/lib/platform/agent-gateway/identity";
import { authenticateAccessToken, authenticateClient, exchangeToken, OAuthError } from "@/lib/platform/agent-gateway/oauth";
import { APPROVAL_SUMMARY_DAYS, runAgentGatewayRetention } from "@/lib/platform/agent-gateway/retention";

process.env.NEXTAUTH_SECRET = "test-secret-for-oauth-revocation";

type Fake = { rows: Record<string, unknown>[]; update?: jest.Mock };
const db = prisma as unknown as { agentIdentity: Fake & { update: jest.Mock }; agentOAuthToken: Fake; gatewayApproval: Fake };

const TOKEN = "s360a_abcdefghijklmnopqrstuvwxyz0123456789ABCDEF";
const basic = (id: string, secret: string) => `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;

// fakeModel has no update(); the identity code updates one row by id.
(db.agentIdentity as unknown as { update: jest.Mock }).update = jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
	const row = db.agentIdentity.rows.find((r) => r.id === where.id) as Record<string, unknown>;
	Object.assign(row, data);
	return { ...row, _count: { grants: 0 } };
});

async function issue() {
	const client = await authenticateClient(basic("agent1", TOKEN), new URLSearchParams());
	return exchangeToken(client, new URLSearchParams({ grant_type: "client_credentials" }));
}

beforeEach(() => {
	db.agentIdentity.rows.length = 0;
	db.agentOAuthToken.rows.length = 0;
	db.gatewayApproval.rows.length = 0;
	db.agentIdentity.rows.push({ id: "agent1", name: "Copilot Studio", databaseConfigId: "tenant-a", tokenHash: hashAgentToken(TOKEN), revokedAt: null, createdAt: new Date() });
});

describe("agent rotation and revocation", () => {
	it("rotating revokes every OAuth token issued under the old agent token", async () => {
		const issued = await issue();
		expect(await authenticateAccessToken(issued.access_token)).toMatchObject({ id: "agent1" });
		await rotateAgentToken("tenant-a", "agent1");
		expect(await authenticateAccessToken(issued.access_token)).toBeNull();
		expect(db.agentOAuthToken.rows.every((r) => r.revokedAt instanceof Date)).toBe(true);
		// The old agent token no longer authenticates the client either.
		await expect(authenticateClient(basic("agent1", TOKEN), new URLSearchParams())).rejects.toBeInstanceOf(OAuthError);
	});

	it("revoking revokes them too, and a later rotation does not bring them back", async () => {
		const issued = await issue();
		await expect(revokeAgent("tenant-a", "agent1")).resolves.toBe(true);
		expect(await authenticateAccessToken(issued.access_token)).toBeNull();
		expect(db.agentOAuthToken.rows.every((r) => r.revokedAt instanceof Date)).toBe(true);

		const rotated = await rotateAgentToken("tenant-a", "agent1");
		expect(rotated.agent.revokedAt).toBeNull();
		expect(await authenticateAccessToken(issued.access_token)).toBeNull();
	});

	it("leaves other agents' tokens alone", async () => {
		db.agentOAuthToken.rows.push({ id: "other", agentId: "agent2", databaseConfigId: "tenant-a", kind: "access", tokenHash: "x", revokedAt: null, expiresAt: new Date(Date.now() + 60_000) });
		await revokeAgent("tenant-a", "agent1");
		expect(db.agentOAuthToken.rows.find((r) => r.id === "other")?.revokedAt).toBeNull();
	});
});

describe("retention", () => {
	const DAY = 86_400_000;

	it("blanks approval summaries a while after they lapse, keeping the record", async () => {
		const now = new Date();
		const summary = { fields: [{ name: "repo", value: "acme/x" }], omittedFields: 0 };
		db.gatewayApproval.rows.push(
			{ id: "old", status: "used", summary, expiresAt: new Date(now.getTime() - (APPROVAL_SUMMARY_DAYS + 1) * DAY) },
			{ id: "recent", status: "rejected", summary, expiresAt: new Date(now.getTime() - DAY) },
			{ id: "live", status: "pending", summary, expiresAt: new Date(now.getTime() + DAY) }
		);
		const result = await runAgentGatewayRetention({ now });
		expect(result.approvalSummariesCleared).toBe(1);
		expect(db.gatewayApproval.rows.map((r) => [r.id, r.summary])).toEqual([
			["old", []],
			["recent", summary],
			["live", summary],
		]);
		// Already blank: nothing to do the next day.
		expect((await runAgentGatewayRetention({ now })).approvalSummariesCleared).toBe(0);
	});

	it("deletes expired and revoked OAuth tokens and redeemed codes, keeping live and used refresh tokens", async () => {
		const now = new Date();
		const past = new Date(now.getTime() - 2 * DAY);
		const future = new Date(now.getTime() + 10 * DAY);
		db.agentOAuthToken.rows.push(
			{ id: "expired", kind: "access", expiresAt: past, revokedAt: null, usedAt: null },
			{ id: "revoked", kind: "refresh", expiresAt: future, revokedAt: past, usedAt: null },
			{ id: "redeemed-code", kind: "code", expiresAt: future, revokedAt: null, usedAt: past },
			{ id: "live", kind: "access", expiresAt: future, revokedAt: null, usedAt: null },
			{ id: "used-refresh", kind: "refresh", expiresAt: future, revokedAt: null, usedAt: past },
			{ id: "just-revoked", kind: "access", expiresAt: future, revokedAt: now, usedAt: null }
		);
		const result = await runAgentGatewayRetention({ now });
		expect(result.oauthTokensDeleted).toBe(3);
		expect(db.agentOAuthToken.rows.map((r) => r.id).sort()).toEqual(["just-revoked", "live", "used-refresh"]);
	});
});
