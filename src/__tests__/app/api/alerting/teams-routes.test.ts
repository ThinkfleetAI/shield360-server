/**
 * @jest-environment node
 *
 * The Teams routes: the bot's messaging endpoint believes only a Bot Framework
 * token for this bot and refuses everything else before reading the body; the
 * package and link codes need alerts.manage; a code is stored only as a hash
 * and links the team to the organisation that made it.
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
// Microsoft, answered here; nothing leaves the test.
jest.mock("@/lib/platform/connectors/datasource/http/safe-fetch", () => ({
	...jest.requireActual("@/lib/platform/connectors/datasource/http/safe-fetch"),
	safeFetch: jest.fn(),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { generateKeyPairSync, sign } from "crypto";
import * as Messages from "@/app/api/alerting/teams/messages/route";
import * as Package from "@/app/api/alerting/teams/package/route";
import * as Code from "@/app/api/alerting/teams/code/route";
import * as Meta from "@/app/api/alerting/meta/route";
import { ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN } from "@/constants/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { safeFetch } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { resetBotTokenCache } from "@/lib/alerts/connections/teams/bot";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

const APP_ID = "00000000-1111-2222-3333-444444444444";
const SERVICE_URL = "https://smba.trafficmanager.net/amer/";
const TEAM_ID = "19:teamgeneral@thread.tacv2";
process.env.SHIELD360_VAULT_ENCRYPTION_KEY = process.env.SHIELD360_VAULT_ENCRYPTION_KEY || "test-only-encryption-key-for-alerts";
process.env.SHIELD360_PUBLIC_URL = "https://app.shield360.ai";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWK = { ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "key-1", endorsements: ["msteams"] };

function botToken(claims: Record<string, unknown> = {}) {
	const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
	const now = Math.floor(Date.now() / 1000);
	const body = `${part({ alg: "RS256", kid: "key-1" })}.${part({ iss: "https://api.botframework.com", aud: APP_ID, exp: now + 3600, nbf: now - 60, serviceUrl: SERVICE_URL, ...claims })}`;
	return `${body}.${sign("RSA-SHA256", Buffer.from(body), privateKey).toString("base64url")}`;
}

let db: any;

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
	bytes() {
		return this.body as Uint8Array;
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
	const text = typeof body === "string" ? body : body === undefined ? "" : JSON.stringify(body);
	const request = {
		method,
		url: `https://app.shield360.ai${path}`,
		headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
		json: async () => JSON.parse(text),
		text: async () => text,
		clone: () => request,
	};
	return request as unknown as Request;
}

beforeEach(() => {
	jest.clearAllMocks();
	resetBotTokenCache();
	db = mockHolder.db = createAlertsDb();
	db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "A" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" });
	db.user.rows.push({ id: "user_admin", email: "admin@a.example" });
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	process.env.TEAMS_BOT_APP_ID = APP_ID;
	process.env.TEAMS_BOT_APP_PASSWORD = "pw-" + "p".repeat(30);
	as(["*"]);
	mocked(safeFetch).mockImplementation(async (url: string) => {
		if (url.endsWith("/openidconfiguration")) return { jwks_uri: "https://login.botframework.com/v1/.well-known/keys" };
		if (url.endsWith("/.well-known/keys")) return { keys: [JWK] };
		if (url.includes("login.microsoftonline.com")) return { access_token: "bot-access", expires_in: 3600 };
		return { id: "ok" };
	});
});

describe("the bot's messaging endpoint", () => {
	const link = (code: string) => ({
		type: "message",
		id: "act-1",
		channelId: "msteams",
		serviceUrl: SERVICE_URL,
		text: `<at>Shield360</at> link ${code}`,
		recipient: { id: `28:${APP_ID}` },
		conversation: { id: `${TEAM_ID};messageid=1`, conversationType: "channel", tenantId: "tenant-1" },
		channelData: { team: { id: TEAM_ID, name: "Platform" }, tenant: { id: "tenant-1" } },
	});

	it("is reachable without a session, because the handler checks Microsoft's token", () => {
		expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN).toContain("/api/alerting/teams/messages");
	});

	it("does not exist on a server without a bot", async () => {
		delete process.env.TEAMS_BOT_APP_ID;
		expect((await Messages.POST(req("POST", "/api/alerting/teams/messages", link("ABCD-EFGH"), { authorization: `Bearer ${botToken()}` }))).status).toBe(404);
	});

	it("refuses a malformed body, and a request without a valid token, acting on neither", async () => {
		const created = await Code.POST(req("POST", "/api/alerting/teams/code", {}));
		const { code } = ((await created.json()) as any).data;
		expect((await Messages.POST(req("POST", "/api/alerting/teams/messages", "{not json", { authorization: `Bearer ${botToken()}` }))).status).toBe(400);
		expect((await Messages.POST(req("POST", "/api/alerting/teams/messages", link(code)))).status).toBe(401);
		expect((await Messages.POST(req("POST", "/api/alerting/teams/messages", link(code), { authorization: `Bearer ${botToken({ aud: "another-bot" })}` }))).status).toBe(401);
		expect(db.alertChatConnection.rows).toHaveLength(0);
		expect(db.alertConnectCode.rows).toHaveLength(1);
	});

	it("links the team to the organization that made the code", async () => {
		const created = await Code.POST(req("POST", "/api/alerting/teams/code", {}));
		expect(created.status).toBe(201);
		const { code } = ((await created.json()) as any).data;
		expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
		// Only a hash is kept.
		expect(JSON.stringify(db.alertConnectCode.rows)).not.toContain(code.replace("-", ""));

		const res = await Messages.POST(req("POST", "/api/alerting/teams/messages", link(code), { authorization: `Bearer ${botToken()}` }));
		expect(res.status).toBe(200);
		expect(db.alertChatConnection.rows).toEqual([expect.objectContaining({ organisationId: "org_a", provider: "teams", externalId: TEAM_ID, name: "Platform" })]);
	});
});

describe("the app package and link codes", () => {
	it("need alerts.manage", async () => {
		as(["alerts.read"]);
		expect((await (Package.GET as unknown as (r: Request) => Promise<Response>)(req("GET", "/api/alerting/teams/package"))).status).toBe(403);
		expect((await Code.POST(req("POST", "/api/alerting/teams/code", {}))).status).toBe(403);
		expect(db.alertConnectCode.rows).toHaveLength(0);
	});

	it("download the package as a zip", async () => {
		const res = (await (Package.GET as unknown as (r: Request) => Promise<Response>)(req("GET", "/api/alerting/teams/package"))) as unknown as HeaderResponse;
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("application/zip");
		expect(res.headers.get("Content-Disposition")).toContain("shield360-teams.zip");
		expect(Buffer.from(res.bytes()).subarray(0, 4).toString("hex")).toBe("504b0304");
	});

	it("tell the screen whether the server runs a bot, and refuse codes without one", async () => {
		expect(((await (await Meta.GET(req("GET", "/api/alerting/meta"))).json()) as any).data.teamsBot).toBe(true);
		delete process.env.TEAMS_BOT_APP_PASSWORD;
		expect(((await (await Meta.GET(req("GET", "/api/alerting/meta"))).json()) as any).data.teamsBot).toBe(false);
		expect((await Code.POST(req("POST", "/api/alerting/teams/code", {}))).status).toBe(409);
	});
});
