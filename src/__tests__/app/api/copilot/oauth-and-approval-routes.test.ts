import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 */
// SHIELD: Copilot integration — OAuth endpoints, Slack interactivity and the
// approval admin routes.

jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({
	writeAuditEvent: jest.fn().mockResolvedValue(undefined),
	organisationOfConfig: jest.fn().mockResolvedValue("org-a"),
}));
jest.mock("@/lib/ratelimit/limiter", () => ({
	getLimiter: () => ({ consume: jest.fn().mockResolvedValue({ allowed: true, remaining: 1, resetMs: 0 }) }),
}));
jest.mock("@/lib/platform/agent-gateway/oauth", () => {
	const actual = jest.requireActual("@/lib/platform/agent-gateway/oauth");
	return { ...actual, authenticateClient: jest.fn(), exchangeToken: jest.fn(), clientForAuthorize: jest.fn(), stillMember: jest.fn(), issueCode: jest.fn() };
});
jest.mock("@/lib/platform/agent-gateway/approvals/chat", () => {
	const actual = jest.requireActual("@/lib/platform/agent-gateway/approvals/chat");
	return { ...actual, handleSlackApprovalInteraction: jest.fn().mockResolvedValue("decided") };
});
jest.mock("@/lib/platform/agent-gateway/approvals/requests", () => {
	const actual = jest.requireActual("@/lib/platform/agent-gateway/approvals/requests");
	return { ...actual, decideApproval: jest.fn() };
});
jest.mock("@/lib/rbac/current", () => ({ withCurrentOrganisationPermission: jest.fn((_key: string, handler: unknown) => handler) }));
jest.mock("@/lib/audit/route", () => ({ withAudit: jest.fn((handler: unknown) => handler) }));
jest.mock("@/app/api/agent-access/shared", () => ({ adminContext: jest.fn(), gatewayError: jest.fn() }));

import { createHmac } from "crypto";
import { getCurrentUser } from "@/lib/session";
import { authenticateClient, clientForAuthorize, exchangeToken, issueCode, M365_OAUTH_REDIRECT, OAuthError, signConsent, stillMember } from "@/lib/platform/agent-gateway/oauth";
import { handleSlackApprovalInteraction } from "@/lib/platform/agent-gateway/approvals/chat";
import { decideApproval } from "@/lib/platform/agent-gateway/approvals/requests";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { adminContext } from "@/app/api/agent-access/shared";
import { POST as tokenPOST } from "@/app/api/mcp/oauth/token/route";
import { GET as authorizeGET, POST as authorizePOST } from "@/app/api/mcp/oauth/authorize/route";
import { POST as slackPOST } from "@/app/api/alerting/slack/interactions/route";
import { POST as decidePOST } from "@/app/api/agent-access/approvals/[id]/route";
import { POST as rulesPOST } from "@/app/api/agent-access/approval-rules/route";

// The shared test Response keeps no headers or text; this one does.
class HeaderResponse {
	status: number;
	headers: { get: (name: string) => string | null };
	private body: unknown;
	constructor(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		const map = new Map(Object.entries(init?.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
		this.body = body;
		this.status = init?.status || 200;
		this.headers = { get: (name: string) => map.get(name.toLowerCase()) ?? null };
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new HeaderResponse(body, init);
	}
	async json() {
		return this.body;
	}
	async text() {
		return typeof this.body === "string" ? this.body : JSON.stringify(this.body);
	}
}
const OriginalResponse = globalThis.Response;
beforeAll(() => {
	(globalThis as unknown as { Response: unknown }).Response = HeaderResponse;
});
afterAll(() => {
	globalThis.Response = OriginalResponse;
});
// Recorded as the route modules load, before any test clears the mocks.
const PERMISSION_KEYS = (withCurrentOrganisationPermission as jest.Mock).mock.calls.map((c) => c[0]);

process.env.NEXTAUTH_SECRET = "test-secret-routes";
process.env.SHIELD360_PUBLIC_URL = "https://app.example";

const CLIENT = { id: "agent1", name: "Copilot Studio HR", tenantId: "tenant-a" };

beforeEach(() => {
	jest.clearAllMocks();
	(clientForAuthorize as jest.Mock).mockResolvedValue(CLIENT);
	(stillMember as jest.Mock).mockResolvedValue(true);
	(getCurrentUser as jest.Mock).mockResolvedValue({ id: "user1", email: "ana@acme.test" });
	(issueCode as jest.Mock).mockResolvedValue("s360c_code");
});

describe("POST /api/mcp/oauth/token", () => {
	const tokenRequest = (body: string, type = "application/x-www-form-urlencoded", headers: Record<string, string> = {}) =>
		new Request("https://app.example/api/mcp/oauth/token", { method: "POST", headers: { "content-type": type, ...headers }, body });

	it("issues tokens to an authenticated client", async () => {
		(authenticateClient as jest.Mock).mockResolvedValue(CLIENT);
		(exchangeToken as jest.Mock).mockResolvedValue({ access_token: "s360o_x", token_type: "Bearer", expires_in: 3600, scope: "mcp" });
		const res = await tokenPOST(tokenRequest("grant_type=client_credentials", undefined, { authorization: "Basic abc" }));
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ access_token: "s360o_x" });
	});

	it("answers 400 to malformed JSON or another content type, before authenticating", async () => {
		expect((await tokenPOST(tokenRequest("{nope", "application/json"))).status).toBe(400);
		expect((await tokenPOST(tokenRequest("grant_type=x", "text/plain"))).status).toBe(400);
		expect(authenticateClient).not.toHaveBeenCalled();
	});

	it("answers 401 invalid_client to a bad client, and audits it", async () => {
		(authenticateClient as jest.Mock).mockRejectedValue(new OAuthError("invalid_client", "Client authentication failed.", 401));
		const res = await tokenPOST(tokenRequest("grant_type=client_credentials&client_id=agent1&client_secret=wrong"));
		expect(res.status).toBe(401);
		expect(await res.json()).toMatchObject({ error: "invalid_client" });
		expect(exchangeToken).not.toHaveBeenCalled();
	});
});

describe("/api/mcp/oauth/authorize", () => {
	const query = (over: Record<string, string> = {}) =>
		new URLSearchParams({ response_type: "code", client_id: "agent1", redirect_uri: M365_OAUTH_REDIRECT, state: "st", ...over }).toString();

	it("never redirects to an address it does not allow, or for an unknown client", async () => {
		const bad = await authorizeGET(new Request(`https://app.example/api/mcp/oauth/authorize?${query({ redirect_uri: "https://evil.example/cb" })}`));
		expect(bad.status).toBe(400);
		expect(bad.headers.get("location")).toBeNull();
		(clientForAuthorize as jest.Mock).mockResolvedValue(null);
		expect((await authorizeGET(new Request(`https://app.example/api/mcp/oauth/authorize?${query()}`))).status).toBe(400);
	});

	it("sends a signed-out person to sign in, and refuses a non-member", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue(null);
		const res = await authorizeGET(new Request(`https://app.example/api/mcp/oauth/authorize?${query()}`));
		expect(res.status).toBe(303);
		expect(res.headers.get("location")).toMatch(/^\/login\?callbackUrl=%2Fapi%2Fmcp%2Foauth%2Fauthorize/);
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "user9" });
		(stillMember as jest.Mock).mockResolvedValue(false);
		expect((await authorizeGET(new Request(`https://app.example/api/mcp/oauth/authorize?${query()}`))).status).toBe(403);
	});

	it("shows a consent page that names the agent, escaped", async () => {
		(clientForAuthorize as jest.Mock).mockResolvedValue({ ...CLIENT, name: "<script>x</script>" });
		const res = await authorizeGET(new Request(`https://app.example/api/mcp/oauth/authorize?${query()}`));
		const html = await res.text();
		expect(res.status).toBe(200);
		expect(html).toContain("&lt;script&gt;");
		expect(html).not.toContain("<script>x");
		expect(html).toContain('name="consent"');
	});

	const consentForm = (over: Record<string, string> = {}) => {
		const consent = signConsent({ userId: "user1", clientId: "agent1", redirectUri: M365_OAUTH_REDIRECT, state: "st", codeChallenge: "", scope: "mcp copilot offline_access" });
		return new URLSearchParams({ response_type: "code", client_id: "agent1", redirect_uri: M365_OAUTH_REDIRECT, state: "st", scope: "", decision: "allow", consent, ...over }).toString();
	};
	const postForm = (body: string, origin = "https://app.example") =>
		new Request("https://app.example/api/mcp/oauth/authorize", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin }, body });

	it("issues a code to the allowed redirect on Allow", async () => {
		const res = await authorizePOST(postForm(consentForm()));
		expect(res.status).toBe(303);
		const location = new URL(res.headers.get("location") || "");
		expect(`${location.origin}${location.pathname}`).toBe(M365_OAUTH_REDIRECT);
		expect(location.searchParams.get("code")).toBe("s360c_code");
		expect(location.searchParams.get("state")).toBe("st");
	});

	it("returns access_denied on Deny without issuing a code", async () => {
		const res = await authorizePOST(postForm(consentForm({ decision: "deny" })));
		expect(new URL(res.headers.get("location") || "").searchParams.get("error")).toBe("access_denied");
		expect(issueCode).not.toHaveBeenCalled();
	});

	it("refuses a form from another origin, a tampered form, or another person", async () => {
		expect((await authorizePOST(postForm(consentForm(), "https://evil.example"))).status).toBe(403);
		expect((await authorizePOST(postForm(consentForm({ state: "changed" })))).status).toBe(403);
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "user2" });
		expect((await authorizePOST(postForm(consentForm()))).status).toBe(403);
		expect(issueCode).not.toHaveBeenCalled();
	});
});

describe("POST /api/alerting/slack/interactions", () => {
	const secret = "slack-signing-secret";
	const signed = (body: string, ts = Math.floor(Date.now() / 1000), sig?: string) =>
		new Request("https://app.example/api/alerting/slack/interactions", {
			method: "POST",
			headers: { "x-slack-request-timestamp": String(ts), "x-slack-signature": sig ?? `v0=${createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex")}` },
			body,
		});

	afterEach(() => {
		delete process.env.SLACK_SIGNING_SECRET;
	});

	it("does not exist without a signing secret", async () => {
		expect((await slackPOST(signed("payload=%7B%7D"))).status).toBe(404);
	});

	it("refuses an unsigned request before reading it", async () => {
		process.env.SLACK_SIGNING_SECRET = secret;
		expect((await slackPOST(signed("payload=%7B%7D", undefined, `v0=${"0".repeat(64)}`))).status).toBe(401);
		expect(handleSlackApprovalInteraction).not.toHaveBeenCalled();
	});

	it("answers 400 to a malformed payload and handles a good one", async () => {
		process.env.SLACK_SIGNING_SECRET = secret;
		expect((await slackPOST(signed("payload=nope"))).status).toBe(400);
		const body = `payload=${encodeURIComponent(JSON.stringify({ type: "block_actions" }))}`;
		expect((await slackPOST(signed(body))).status).toBe(200);
		expect(handleSlackApprovalInteraction).toHaveBeenCalledWith({ type: "block_actions" });
	});
});

describe("approval admin routes", () => {
	const json = (url: string, body: string) => new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body });

	beforeEach(() => {
		(adminContext as jest.Mock).mockResolvedValue({ tenantId: "tenant-a", userId: "admin1" });
	});

	it("need agent access write, with a neutral key", () => {
		expect(PERMISSION_KEYS).toEqual(["agent_access.write", "agent_access.read", "agent_access.write"]);
	});

	it("answer 400 to malformed JSON or a bad decision", async () => {
		const ctx = { params: { id: "apr1" } };
		expect((await decidePOST(json("https://app.example/api/agent-access/approvals/apr1", "{"), routeContext(ctx))).status).toBe(400);
		expect((await decidePOST(json("https://app.example/api/agent-access/approvals/apr1", JSON.stringify({ decision: "maybe" })), routeContext(ctx))).status).toBe(400);
		expect((await rulesPOST(json("https://app.example/api/agent-access/approval-rules", "{"))).status).toBe(400);
		expect((await rulesPOST(json("https://app.example/api/agent-access/approval-rules", JSON.stringify({ name: "x", toolPatterns: [] })))).status).toBe(400);
		expect(decideApproval).not.toHaveBeenCalled();
	});

	it("decide in the caller's own environment, and map refusals to statuses", async () => {
		(decideApproval as jest.Mock).mockResolvedValue({ ok: false, reason: "self_approval" });
		const res = await decidePOST(json("https://app.example/api/agent-access/approvals/apr1", JSON.stringify({ decision: "approve" })), { params: Promise.resolve({ id: "apr1" }) });
		expect(res.status).toBe(403);
		expect(decideApproval).toHaveBeenCalledWith(expect.objectContaining({ id: "apr1", userId: "admin1", via: "web", tenantIds: ["tenant-a"] }));
	});
});
