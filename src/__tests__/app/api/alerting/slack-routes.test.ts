/**
 * @jest-environment node
 *
 * "Add to Slack" through the routes: only alerts.manage may connect or
 * disconnect a workspace, the install lands on the caller's organisation, a
 * connection is never visible or usable from another organisation, and the
 * bot token is never returned.
 */
const { createAlertsDb } = require("../../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
// Slack's Web API, answered here; nothing leaves the test.
jest.mock("@/lib/platform/connectors/datasource/http/safe-fetch", () => ({
	...jest.requireActual("@/lib/platform/connectors/datasource/http/safe-fetch"),
	safeFetch: jest.fn(),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Install from "@/app/api/alerting/slack/install/route";
import * as Callback from "@/app/api/alerting/slack/callback/route";
import * as Connections from "@/app/api/alerting/connections/route";
import * as Connection from "@/app/api/alerting/connections/[id]/route";
import * as ConnectionChannels from "@/app/api/alerting/connections/[id]/channels/route";
import * as Channels from "@/app/api/alerting/channels/route";
import * as ChannelTest from "@/app/api/alerting/channels/[id]/test/route";
import * as Meta from "@/app/api/alerting/meta/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { safeFetch } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { encryptConnectionSecret } from "@/lib/alerts/connections/slack";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

// Built from parts so no credential-shaped literal sits in the source.
const BOT = ["xox" + "b", "1111", "2222", "abcdefghijklmnopqrstuvwx"].join("-");
const OTHER_BOT = ["xox" + "b", "9999", "8888", "zyxwvutsrqponmlkjihgfedc"].join("-");
process.env.SHIELD360_VAULT_ENCRYPTION_KEY = process.env.SHIELD360_VAULT_ENCRYPTION_KEY || "test-only-encryption-key-for-alerts";
process.env.SHIELD360_PUBLIC_URL = "https://app.shield360.ai";

let db: any;

// The shared test Response keeps no headers; this one does, for Location and Set-Cookie.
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
}
const OriginalResponse = globalThis.Response;
beforeAll(() => {
	(globalThis as unknown as { Response: unknown }).Response = HeaderResponse;
});
afterAll(() => {
	globalThis.Response = OriginalResponse;
});

function as(permissions: string[], organisationId = "org_a") {
	mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId: "user_admin", organisationId, roleKey: "custom", permissions: new Set(permissions) });
}

function req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
	const text = body === undefined ? "" : JSON.stringify(body);
	const request = {
		method,
		url: `https://app.shield360.ai${path}`,
		headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
		json: async () => JSON.parse(text),
		clone: () => request,
	};
	return request as unknown as Request;
}

async function call(handler: any, request: Request, params?: Record<string, string>) {
	const response = await handler(request, { params: params || {} });
	return { status: response.status as number, body: (await response.json()) as any, headers: response.headers as HeaderResponse["headers"] };
}

/** Slack's answers, by Web API method. */
function slackAnswers(answers: Record<string, unknown>) {
	mocked(safeFetch).mockImplementation(async (url: string) => {
		const method = new URL(url).pathname.replace("/api/", "");
		return answers[method] ?? { ok: false, error: "unknown_method" };
	});
}

function connection(id: string, organisationId: string, bot = BOT) {
	db.alertChatConnection.rows.push({
		id,
		organisationId,
		provider: "slack",
		externalId: `T_${id}`,
		name: `Workspace ${id}`,
		botUserId: null,
		secret: encryptConnectionSecret({ botToken: bot }),
		installedByUserId: null,
		createdAt: new Date(),
		updatedAt: new Date(),
	});
}

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = createAlertsDb();
	db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "A" }, { id: "proj_b", organisationId: "org_b", name: "B" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	db.user.rows.push({ id: "user_admin", email: "admin@a.example" });
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	process.env.SLACK_CLIENT_ID = "123.456";
	process.env.SLACK_CLIENT_SECRET = "client-" + "s".repeat(24);
	as(["*"]);
});

describe("connecting a workspace", () => {
	it("tells the screen whether this server has a Slack app", async () => {
		expect((await call(Meta.GET, req("GET", "/api/alerting/meta"))).body.data.slackApp).toBe(true);
		delete process.env.SLACK_CLIENT_SECRET;
		expect((await call(Meta.GET, req("GET", "/api/alerting/meta"))).body.data.slackApp).toBe(false);
	});

	it("needs alerts.manage to start", async () => {
		as(["alerts.read"]);
		expect((await call(Install.GET, req("GET", "/api/alerting/slack/install"))).status).toBe(403);
		expect((await call(Callback.GET, req("GET", "/api/alerting/slack/callback?code=c&state=s"))).status).toBe(403);
	});

	it("sends a server without a Slack app back to the channels page, saying so", async () => {
		delete process.env.SLACK_CLIENT_ID;
		const res = await call(Install.GET, req("GET", "/api/alerting/slack/install"));
		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toMatch(/^https:\/\/app\.shield360\.ai\/alerts\/channels\?slackError=/);
	});

	it("installs into the caller's organization, keeping the token encrypted", async () => {
		const start = await call(Install.GET, req("GET", "/api/alerting/slack/install"));
		expect(start.status).toBe(302);
		const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
		const cookie = start.headers.get("Set-Cookie")!.split(";")[0];

		slackAnswers({ "oauth.v2.access": { ok: true, access_token: BOT, token_type: "bot", bot_user_id: "U0BOT", team: { id: "T0TEAM", name: "Acme" } } });
		const back = await call(Callback.GET, req("GET", `/api/alerting/slack/callback?code=c0de&state=${state}`, undefined, { cookie }));
		expect(back.status).toBe(302);
		const location = new URL(back.headers.get("Location")!);
		expect(location.pathname).toBe("/alerts/channels");
		expect(back.headers.get("Set-Cookie")).toContain("Max-Age=0");

		expect(db.alertChatConnection.rows).toHaveLength(1);
		const row = db.alertChatConnection.rows[0];
		expect(row).toMatchObject({ organisationId: "org_a", provider: "slack", externalId: "T0TEAM", name: "Acme", installedByUserId: "user_admin" });
		expect(location.searchParams.get("slackConnected")).toBe(row.id);
		expect(row.secret).not.toContain(BOT);
		expect(row.secret.startsWith("enc:v1:")).toBe(true);
	});

	it("stores nothing when the state does not match", async () => {
		const start = await call(Install.GET, req("GET", "/api/alerting/slack/install"));
		const cookie = start.headers.get("Set-Cookie")!.split(";")[0];
		const back = await call(Callback.GET, req("GET", "/api/alerting/slack/callback?code=c0de&state=forged", undefined, { cookie }));
		expect(new URL(back.headers.get("Location")!).searchParams.get("slackError")).toBeTruthy();
		expect(db.alertChatConnection.rows).toHaveLength(0);
		expect(safeFetch).not.toHaveBeenCalled();
	});

	it("will not finish in another organization an install started in this one", async () => {
		const start = await call(Install.GET, req("GET", "/api/alerting/slack/install"));
		const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
		const cookie = start.headers.get("Set-Cookie")!.split(";")[0];
		as(["*"], "org_b");
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		const back = await call(Callback.GET, req("GET", `/api/alerting/slack/callback?code=c0de&state=${state}`, undefined, { cookie }));
		expect(new URL(back.headers.get("Location")!).searchParams.get("slackError")).toBeTruthy();
		expect(db.alertChatConnection.rows).toHaveLength(0);
	});
});

describe("connected workspaces", () => {
	beforeEach(() => {
		connection("acc_a", "org_a");
		connection("acc_b", "org_b", OTHER_BOT);
	});

	it("lists only the organization's own, and never a token", async () => {
		const listed = await call(Connections.GET, req("GET", "/api/alerting/connections"));
		expect(listed.body.data.map((c: any) => c.id)).toEqual(["acc_a"]);
		const json = JSON.stringify(listed.body);
		expect(json).not.toContain(BOT);
		expect(json).not.toContain("enc:v1:");
	});

	it("lists a workspace's channels with its own token, and refuses another organization's", async () => {
		slackAnswers({ "conversations.list": { ok: true, channels: [{ id: "C0ALERTS", name: "alerts" }] } });
		const own = await call(ConnectionChannels.GET, req("GET", "/api/alerting/connections/acc_a/channels"), { id: "acc_a" });
		expect(own.body.data).toEqual([{ id: "C0ALERTS", name: "alerts", isPrivate: false, isMember: false }]);
		expect(mocked(safeFetch).mock.calls[0][1].headers.Authorization).toBe(`Bearer ${BOT}`);
		expect((await call(ConnectionChannels.GET, req("GET", "/api/alerting/connections/acc_b/channels"), { id: "acc_b" })).status).toBe(404);
		as(["alerts.read"]);
		expect((await call(ConnectionChannels.GET, req("GET", "/api/alerting/connections/acc_a/channels"), { id: "acc_a" })).status).toBe(403);
	});

	it("posts a channel through its own organization's workspace, and refuses another's", async () => {
		const theirs = await call(Channels.POST, req("POST", "/api/alerting/channels", { name: "Theirs", type: "slack", connectionId: "acc_b", channelId: "C0ALERTS" }));
		expect(theirs.status).toBe(400);
		expect(db.alertChannel.rows).toHaveLength(0);

		const created = await call(Channels.POST, req("POST", "/api/alerting/channels", { name: "Ops", type: "slack", connectionId: "acc_a", channelId: "C0ALERTS", channelName: "alerts" }));
		expect(created.status).toBe(201);
		expect(created.body.data).toMatchObject({ app: { connectionId: "acc_a", channelId: "C0ALERTS", channelName: "alerts" }, hasSecret: false });

		slackAnswers({ "chat.postMessage": { ok: true } });
		const tested = await call(ChannelTest.POST, req("POST", `/api/alerting/channels/${created.body.data.id}/test`, {}), { id: created.body.data.id });
		expect(tested.body.data).toMatchObject({ ok: true, lastTestOk: true });
		const [url, init] = mocked(safeFetch).mock.calls[0];
		expect(url).toBe("https://slack.com/api/chat.postMessage");
		expect(init.headers.Authorization).toBe(`Bearer ${BOT}`);
		expect(JSON.parse(init.body).channel).toBe("C0ALERTS");
	});

	it("disconnects: revokes the token and switches off the channels that used it", async () => {
		const created = await call(Channels.POST, req("POST", "/api/alerting/channels", { name: "Ops", type: "slack", connectionId: "acc_a", channelId: "C0ALERTS" }));
		slackAnswers({ "auth.revoke": { ok: true, revoked: true } });
		const removed = await call(Connection.DELETE, req("DELETE", "/api/alerting/connections/acc_a"), { id: "acc_a" });
		expect(removed.status).toBe(200);
		expect(db.alertChatConnection.rows.map((r: any) => r.id)).toEqual(["acc_b"]);
		expect(db.alertChannel.rows.find((r: any) => r.id === created.body.data.id).enabled).toBe(false);
		expect(mocked(safeFetch).mock.calls[0][0]).toBe("https://slack.com/api/auth.revoke");
	});

	it("cannot disconnect another organization's workspace, or without alerts.manage", async () => {
		expect((await call(Connection.DELETE, req("DELETE", "/api/alerting/connections/acc_b"), { id: "acc_b" })).status).toBe(404);
		as(["alerts.read"]);
		expect((await call(Connection.DELETE, req("DELETE", "/api/alerting/connections/acc_a"), { id: "acc_a" })).status).toBe(403);
		expect(db.alertChatConnection.rows).toHaveLength(2);
	});
});
