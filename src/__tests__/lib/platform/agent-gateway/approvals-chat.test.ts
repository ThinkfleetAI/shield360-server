/**
 * @jest-environment node
 */
// SHIELD: Copilot integration — Approve/Reject from Teams and Slack.

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		alertChatConnection: { findMany: jest.fn() },
		databaseConfig: { findMany: jest.fn() },
		user: { findFirst: jest.fn() },
	},
}));
jest.mock("@/lib/alerts/connections/teams/bot", () => {
	const actual = jest.requireActual("@/lib/alerts/connections/teams/bot");
	return { ...actual, teamsMember: jest.fn() };
});
jest.mock("@/lib/alerts/connections/slack", () => {
	const actual = jest.requireActual("@/lib/alerts/connections/slack");
	return { ...actual, slackUserEmail: jest.fn(), respondToSlackInteraction: jest.fn().mockResolvedValue(undefined), decryptConnectionSecret: jest.fn() };
});
jest.mock("@/lib/platform/agent-gateway/approvals/requests", () => {
	const actual = jest.requireActual("@/lib/platform/agent-gateway/approvals/requests");
	return { ...actual, decideApproval: jest.fn() };
});
jest.mock("@/lib/platform/agent-gateway/approvals/notify", () => ({ approvalLink: () => "https://app.example/agent-access" }));

import { createHmac } from "crypto";
import prisma from "@/lib/prisma";
import { teamsMember } from "@/lib/alerts/connections/teams/bot";
import { decryptConnectionSecret, respondToSlackInteraction, slackUserEmail, verifySlackSignature } from "@/lib/alerts/connections/slack";
import { decideApproval } from "@/lib/platform/agent-gateway/approvals/requests";
import { handleSlackApprovalInteraction, handleTeamsApprovalInvoke } from "@/lib/platform/agent-gateway/approvals/chat";

const db = prisma as unknown as { alertChatConnection: { findMany: jest.Mock }; databaseConfig: { findMany: jest.Mock }; user: { findFirst: jest.Mock } };
const BOT = { appId: "bot-app", appPassword: "pw", tenantId: null };
const APPROVAL = {
	id: "apr1",
	tool: "github.delete_repository",
	agentId: "ag1",
	agentName: "ops",
	requestedByUserId: null,
	status: "approved",
	summary: [],
	reason: "",
	decidedByUserId: "u1",
	decidedVia: "teams",
	decidedAt: new Date(),
	expiresAt: new Date(Date.now() + 3600_000),
	createdAt: new Date(),
};

const invoke = (over: Record<string, unknown> = {}) => ({
	type: "invoke",
	name: "adaptiveCard/action",
	channelId: "msteams",
	serviceUrl: "https://smba.trafficmanager.net/emea/",
	from: { id: "29:abc", aadObjectId: "aad-1" },
	conversation: { id: "19:chan@thread.tacv2;messageid=1", tenantId: "ms-tenant" },
	channelData: { team: { id: "19:team@thread.tacv2" }, tenant: { id: "ms-tenant" } },
	value: { action: { type: "Action.Execute", verb: "shield360.approval", data: { approvalId: "apr1", decision: "approve" } } },
	...over,
});

beforeEach(() => {
	jest.clearAllMocks();
	db.alertChatConnection.findMany.mockResolvedValue([{ organisationId: "org-a", secret: "enc" }]);
	db.databaseConfig.findMany.mockResolvedValue([{ id: "tenant-a" }]);
	db.user.findFirst.mockResolvedValue({ id: "u1" });
	(decryptConnectionSecret as jest.Mock).mockReturnValue({ tenantId: "ms-tenant", serviceUrl: "https://smba.trafficmanager.net/emea/", botToken: "xoxb-1" });
	(teamsMember as jest.Mock).mockResolvedValue({ email: "approver@acme.test", aadObjectId: "aad-1" });
	(decideApproval as jest.Mock).mockResolvedValue({ ok: true, approval: APPROVAL });
});

describe("Teams Action.Execute", () => {
	it("decides as the Shield360 user Teams says clicked, within the linked organization", async () => {
		const res = await handleTeamsApprovalInvoke(invoke(), BOT);
		expect(res).toMatchObject({ statusCode: 200, type: "application/vnd.microsoft.card.adaptive" });
		expect(decideApproval).toHaveBeenCalledWith(
			{ id: "apr1", decision: "approve", userId: "u1", via: "teams", tenantIds: ["tenant-a"], approverEmail: "approver@acme.test" },
			expect.any(Date)
		);
		expect(db.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { email: { equals: "approver@acme.test", mode: "insensitive" } } }));
	});

	it("refuses a click from another Microsoft tenant, or a team nobody linked", async () => {
		(decryptConnectionSecret as jest.Mock).mockReturnValue({ tenantId: "other-tenant" });
		expect(await handleTeamsApprovalInvoke(invoke(), BOT)).toMatchObject({ type: "application/vnd.microsoft.activity.message" });
		db.alertChatConnection.findMany.mockResolvedValue([]);
		expect(await handleTeamsApprovalInvoke(invoke(), BOT)).toMatchObject({ type: "application/vnd.microsoft.activity.message" });
		expect(decideApproval).not.toHaveBeenCalled();
	});

	it("refuses someone with no Shield360 account", async () => {
		db.user.findFirst.mockResolvedValue(null);
		const res = await handleTeamsApprovalInvoke(invoke(), BOT);
		expect(String(res.value)).toMatch(/could not match you/);
		expect(decideApproval).not.toHaveBeenCalled();
	});

	it("ignores other verbs and malformed data", async () => {
		await handleTeamsApprovalInvoke(invoke({ value: { action: { type: "Action.Execute", verb: "other", data: {} } } }), BOT);
		await handleTeamsApprovalInvoke(invoke({ value: { action: { type: "Action.Execute", verb: "shield360.approval", data: { approvalId: "apr1", decision: "maybe" } } } }), BOT);
		await handleTeamsApprovalInvoke(invoke({ channelId: "slack" }), BOT);
		expect(decideApproval).not.toHaveBeenCalled();
	});

	it("explains a refusal", async () => {
		(decideApproval as jest.Mock).mockResolvedValue({ ok: false, reason: "self_approval" });
		expect(String((await handleTeamsApprovalInvoke(invoke(), BOT)).value)).toMatch(/someone else must decide/);
		(decideApproval as jest.Mock).mockResolvedValue({ ok: false, reason: "untrusted_email" });
		expect(String((await handleTeamsApprovalInvoke(invoke(), BOT)).value)).toMatch(/company domains/);
	});

	it("refuses a member Teams reports no email for", async () => {
		(teamsMember as jest.Mock).mockResolvedValue({ email: null, aadObjectId: "aad-1" });
		expect(String((await handleTeamsApprovalInvoke(invoke(), BOT)).value)).toMatch(/could not match you/);
		expect(decideApproval).not.toHaveBeenCalled();
	});
});

describe("Slack interactivity", () => {
	const secret = "slack-signing-secret";
	const sign = (ts: number, body: string) => `v0=${createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex")}`;

	it("verifies Slack's signature and timestamp", () => {
		const now = Date.now();
		const ts = Math.floor(now / 1000);
		expect(verifySlackSignature(secret, { timestamp: String(ts), signature: sign(ts, "payload=x") }, "payload=x", now)).toBe(true);
		expect(verifySlackSignature(secret, { timestamp: String(ts), signature: sign(ts, "payload=x") }, "payload=y", now)).toBe(false);
		expect(verifySlackSignature(secret, { timestamp: String(ts - 600), signature: sign(ts - 600, "payload=x") }, "payload=x", now)).toBe(false);
		expect(verifySlackSignature(secret, { timestamp: null, signature: null }, "payload=x", now)).toBe(false);
	});

	const payload = { type: "block_actions", team: { id: "T123" }, user: { id: "U123" }, response_url: "https://hooks.slack.com/actions/x", actions: [{ action_id: "shield360_approval_reject", value: "apr1" }] };

	it("decides as the workspace member, matched by email", async () => {
		(slackUserEmail as jest.Mock).mockResolvedValue("approver@acme.test");
		await expect(handleSlackApprovalInteraction(payload)).resolves.toBe("decided");
		expect(decideApproval).toHaveBeenCalledWith(
			{ id: "apr1", decision: "reject", userId: "u1", via: "slack", tenantIds: ["tenant-a"], approverEmail: "approver@acme.test" },
			expect.any(Date)
		);
		expect(respondToSlackInteraction).toHaveBeenCalledWith(payload.response_url, expect.objectContaining({ replace_original: true }), {});
	});

	it("asks for a reconnect when the app cannot read emails", async () => {
		(slackUserEmail as jest.Mock).mockResolvedValue(null);
		await expect(handleSlackApprovalInteraction(payload)).resolves.toBe("refused");
		expect(respondToSlackInteraction).toHaveBeenCalledWith(payload.response_url, expect.objectContaining({ response_type: "ephemeral", text: expect.stringMatching(/connect the Slack workspace again/) }), {});
		expect(decideApproval).not.toHaveBeenCalled();
	});

	it("ignores other interactions", async () => {
		await expect(handleSlackApprovalInteraction({ ...payload, type: "view_submission" })).resolves.toBe("ignored");
		await expect(handleSlackApprovalInteraction({ ...payload, actions: [{ action_id: "something_else", value: "apr1" }] })).resolves.toBe("ignored");
	});
});
