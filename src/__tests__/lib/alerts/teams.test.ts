/**
 * @jest-environment node
 *
 * The Shield360 bot for Microsoft Teams: only a request signed by the Bot
 * Framework for this bot is believed, a team is linked only with a live,
 * single-use code and only from one of its channels, removal forgets the
 * team, alerts go only to Microsoft's Bot Connector for the channel's own
 * organisation, and the app package is a valid zip naming this bot.
 */
const { createAlertsDb } = require("../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { generateKeyPairSync, sign } from "crypto";
import { unzipSync } from "fflate";
import {
	BotAuthError,
	checkServiceUrl,
	postToTeamsChannel,
	resetBotTokenCache,
	teamsBot,
	verifyBotRequest,
	type TeamsBot,
} from "@/lib/alerts/connections/teams/bot";
import { commandText, handleTeamsActivity, type TeamsActivity } from "@/lib/alerts/connections/teams/activity";
import { teamsAppPackage, teamsManifest } from "@/lib/alerts/connections/teams/package";
import { createConnectCode, normaliseConnectCode, saveTeamsConnection } from "@/lib/alerts/connections/store";
import { decryptConnectionSecret } from "@/lib/alerts/connections/slack";
import { sendToChannel } from "@/lib/alerts/channels/send";
import type { AlertMessage } from "@/lib/alerts/channels/format";

process.env.SHIELD360_VAULT_ENCRYPTION_KEY = process.env.SHIELD360_VAULT_ENCRYPTION_KEY || "test-only-encryption-key-for-alerts";

const APP_ID = "00000000-1111-2222-3333-444444444444";
// Built from parts so no credential-shaped literal sits in the source.
const PASSWORD = "pw-" + "p".repeat(30);
const ENV = { TEAMS_BOT_APP_ID: APP_ID, TEAMS_BOT_APP_PASSWORD: PASSWORD, SHIELD360_PUBLIC_URL: "https://app.shield360.ai" };
const BOT = teamsBot(ENV) as TeamsBot;
const SERVICE_URL = "https://smba.trafficmanager.net/amer/";
const TEAM_ID = "19:teamgeneral@thread.tacv2";
const CHANNEL_ID = "19:alerts@thread.tacv2";
const NOW = Date.parse("2026-09-28T12:00:00Z");
const publicLookup = async () => [{ address: "52.1.2.3" }];

// A signing key standing in for Microsoft's.
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWK = { ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "key-1", use: "sig", endorsements: ["msteams"] };

function token(claims: Record<string, unknown>, header: Record<string, unknown> = { alg: "RS256", kid: "key-1", typ: "JWT" }) {
	const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
	const body = `${part(header)}.${part(claims)}`;
	return `${body}.${sign("RSA-SHA256", Buffer.from(body), privateKey).toString("base64url")}`;
}

const goodClaims = () => ({
	iss: "https://api.botframework.com",
	aud: APP_ID,
	exp: Math.floor(NOW / 1000) + 3600,
	nbf: Math.floor(NOW / 1000) - 60,
	serviceUrl: SERVICE_URL,
});

type Call = { url: string; method: string; headers: Record<string, string>; body: any };

/** Microsoft, answered here: the key discovery, Entra's token endpoint and the Bot Connector. */
function microsoft(overrides: Record<string, (call: Call) => unknown> = {}) {
	const calls: Call[] = [];
	const fetchImpl = jest.fn(async (url: string, init: RequestInit) => {
		const call: Call = {
			url,
			method: String(init.method || "GET"),
			headers: (init.headers || {}) as Record<string, string>,
			body: typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : init.body,
		};
		calls.push(call);
		const key = Object.keys(overrides).find((k) => url.includes(k));
		let answer: unknown;
		if (key) answer = overrides[key](call);
		else if (url.endsWith("/openidconfiguration")) answer = { jwks_uri: "https://login.botframework.com/v1/.well-known/keys" };
		else if (url.endsWith("/.well-known/keys")) answer = { keys: [JWK] };
		else if (url.includes("login.microsoftonline.com")) answer = { access_token: "bot-access", expires_in: 3600 };
		else answer = { id: "ok" };
		const status = (answer as { __status?: number })?.__status || 200;
		const text = JSON.stringify(answer);
		return { ok: status < 300, status, headers: { get: () => null }, body: null, text: async () => text };
	}) as unknown as typeof fetch & jest.Mock;
	return { fetchImpl, calls, deps: { fetchImpl, lookup: publicLookup, now: () => NOW } };
}

beforeEach(() => {
	mockHolder.db = createAlertsDb();
	resetBotTokenCache();
});

describe("the bot", () => {
	it("runs only when its app id, password and public address are set", () => {
		expect(BOT).toEqual({ appId: APP_ID, appPassword: PASSWORD, tenantId: null });
		expect(teamsBot({ ...ENV, TEAMS_BOT_APP_PASSWORD: "" })).toBeNull();
		expect(teamsBot({ ...ENV, TEAMS_BOT_TENANT_ID: "tenant-1" })?.tenantId).toBe("tenant-1");
	});

	it("calls back only to Microsoft's Bot Connector", () => {
		expect(checkServiceUrl("https://smba.trafficmanager.net/amer/")).toBe("https://smba.trafficmanager.net/amer/");
		expect(checkServiceUrl("https://smba.trafficmanager.net/emea")).toBe("https://smba.trafficmanager.net/emea/");
		expect(checkServiceUrl("https://smba.infra.gov.teams.microsoft.us/")).toBeTruthy();
		for (const bad of ["http://smba.trafficmanager.net/amer/", "https://evil.example.com/", "https://smba.trafficmanager.net.evil.com/", "https://user:pw@smba.trafficmanager.net/", 42]) {
			expect(checkServiceUrl(bad)).toBeNull();
		}
	});
});

describe("verifying a request from Teams", () => {
	const activity = { channelId: "msteams", serviceUrl: SERVICE_URL };

	it("accepts a Bot Framework token for this bot", async () => {
		const { deps } = microsoft();
		await expect(verifyBotRequest(`Bearer ${token(goodClaims())}`, BOT, activity, deps)).resolves.toBeUndefined();
	});

	it("refuses anything else", async () => {
		const { deps } = microsoft();
		const cases: [string | null, typeof activity][] = [
			[null, activity],
			["Bearer not-a-jwt", activity],
			[`Bearer ${token({ ...goodClaims(), aud: "someone-else" })}`, activity],
			[`Bearer ${token({ ...goodClaims(), iss: "https://evil.example.com" })}`, activity],
			[`Bearer ${token({ ...goodClaims(), exp: Math.floor(NOW / 1000) - 3600 })}`, activity],
			[`Bearer ${token({ ...goodClaims(), nbf: Math.floor(NOW / 1000) + 3600 })}`, activity],
			// Issued for another serviceUrl than the activity claims.
			[`Bearer ${token(goodClaims())}`, { ...activity, serviceUrl: "https://smba.trafficmanager.net/emea/" }],
			// The key is endorsed for Teams only.
			[`Bearer ${token(goodClaims())}`, { ...activity, channelId: "webchat" }],
			// An algorithm other than RS256, and a key Microsoft does not publish.
			[`Bearer ${token(goodClaims(), { alg: "HS256", kid: "key-1" })}`, activity],
			[`Bearer ${token(goodClaims(), { alg: "RS256", kid: "key-unknown" })}`, activity],
		];
		for (const [header, act] of cases) {
			await expect(verifyBotRequest(header, BOT, act, deps)).rejects.toBeInstanceOf(BotAuthError);
		}
	});

	it("refuses a token whose signature was tampered with", async () => {
		const { deps } = microsoft();
		const [h, , s] = token(goodClaims()).split(".");
		const forged = Buffer.from(JSON.stringify({ ...goodClaims(), aud: APP_ID, extra: "x" })).toString("base64url");
		await expect(verifyBotRequest(`Bearer ${h}.${forged}.${s}`, BOT, activity, deps)).rejects.toBeInstanceOf(BotAuthError);
	});
});

describe("linking a team", () => {
	const message = (text: string, overrides: Partial<TeamsActivity> = {}): TeamsActivity => ({
		type: "message",
		id: "act-1",
		channelId: "msteams",
		serviceUrl: SERVICE_URL,
		text,
		recipient: { id: `28:${APP_ID}` },
		conversation: { id: `${CHANNEL_ID};messageid=1`, conversationType: "channel", tenantId: "tenant-1" },
		channelData: { team: { id: TEAM_ID, name: "Platform" }, tenant: { id: "tenant-1" } },
		...overrides,
	});

	it("reads the command out of a mention", () => {
		expect(commandText("<at>Shield360</at> link abcd-efgh&nbsp;")).toBe("link abcd-efgh");
		expect(normaliseConnectCode("abcd efgh")).toBe("ABCDEFGH");
		expect(normaliseConnectCode("ABCD-EFG0")).toBeNull();
	});

	it("links the team to the organization that made the code, once", async () => {
		const { code } = await createConnectCode("org_a", "user_admin", new Date(NOW));
		expect(mockHolder.db.alertConnectCode.rows[0].codeHash).not.toContain(code.replace("-", ""));
		const { deps, calls } = microsoft();
		expect(await handleTeamsActivity(message(`<at>Shield360</at> link ${code.toLowerCase()}`), BOT, deps, new Date(NOW + 60_000))).toBe("linked");
		const [row] = mockHolder.db.alertChatConnection.rows;
		expect(row).toMatchObject({ organisationId: "org_a", provider: "teams", externalId: TEAM_ID, name: "Platform", installedByUserId: "user_admin" });
		expect(decryptConnectionSecret(row.secret)).toEqual({ serviceUrl: SERVICE_URL, tenantId: "tenant-1" });
		// It said so in the channel, as the bot.
		const replied = calls.find((c) => c.url.includes("/v3/conversations/"));
		expect(replied?.headers.Authorization).toBe("Bearer bot-access");
		// The code is spent.
		expect(await handleTeamsActivity(message(`link ${code}`), BOT, deps, new Date(NOW + 120_000))).toBe("link-refused");
		expect(mockHolder.db.alertConnectCode.rows).toHaveLength(0);
	});

	it("refuses an expired or unknown code", async () => {
		const { code } = await createConnectCode("org_a", "user_admin", new Date(NOW));
		const { deps } = microsoft();
		expect(await handleTeamsActivity(message(`link ${code}`), BOT, deps, new Date(NOW + 16 * 60_000))).toBe("link-refused");
		expect(await handleTeamsActivity(message("link ZZZZ-ZZZZ"), BOT, deps, new Date(NOW))).toBe("link-refused");
		expect(mockHolder.db.alertChatConnection.rows).toHaveLength(0);
	});

	it("links only from a team channel, never a personal chat, and keeps the code", async () => {
		const { code } = await createConnectCode("org_a", "user_admin", new Date(NOW));
		const { deps } = microsoft();
		const personal = message(`link ${code}`, { conversation: { id: "a-personal", conversationType: "personal", tenantId: "tenant-1" }, channelData: { tenant: { id: "tenant-1" } } });
		expect(await handleTeamsActivity(personal, BOT, deps, new Date(NOW))).toBe("not-in-team");
		expect(mockHolder.db.alertConnectCode.rows).toHaveLength(1);
	});

	it("ignores anything not from Teams or not from Microsoft's connector", async () => {
		const { code } = await createConnectCode("org_a", "user_admin", new Date(NOW));
		const { deps, fetchImpl } = microsoft();
		expect(await handleTeamsActivity(message(`link ${code}`, { serviceUrl: "https://evil.example.com/" }), BOT, deps, new Date(NOW))).toBe("ignored");
		expect(await handleTeamsActivity(message(`link ${code}`, { channelId: "webchat" }), BOT, deps, new Date(NOW))).toBe("ignored");
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(mockHolder.db.alertChatConnection.rows).toHaveLength(0);
	});

	it("answers anything else with how to link", async () => {
		const { deps } = microsoft();
		expect(await handleTeamsActivity(message("<at>Shield360</at> hello"), BOT, deps, new Date(NOW))).toBe("help");
	});

	it("forgets the team when the bot is removed, switching off its channels", async () => {
		const id = await saveTeamsConnection("org_a", null, { teamId: TEAM_ID, teamName: "Platform", serviceUrl: SERVICE_URL, tenantId: "tenant-1" });
		mockHolder.db.alertChannel.rows.push({ id: "chn_1", organisationId: "org_a", name: "Ops", type: "teams", enabled: true, config: { connectionId: id, channelId: CHANNEL_ID } });
		const { deps } = microsoft();
		const removed: TeamsActivity = {
			type: "conversationUpdate",
			channelId: "msteams",
			serviceUrl: SERVICE_URL,
			recipient: { id: `28:${APP_ID}` },
			membersRemoved: [{ id: `28:${APP_ID}` }],
			channelData: { team: { id: TEAM_ID }, eventType: "teamMemberRemoved" },
		};
		expect(await handleTeamsActivity(removed, BOT, deps, new Date(NOW))).toBe("removed");
		expect(mockHolder.db.alertChatConnection.rows).toHaveLength(0);
		expect(mockHolder.db.alertChannel.rows[0].enabled).toBe(false);
	});

	it("says hello when added to a team", async () => {
		const { deps, calls } = microsoft();
		const added: TeamsActivity = {
			type: "conversationUpdate",
			channelId: "msteams",
			serviceUrl: SERVICE_URL,
			recipient: { id: `28:${APP_ID}` },
			membersAdded: [{ id: `28:${APP_ID}` }],
			conversation: { id: TEAM_ID, conversationType: "channel" },
			channelData: { team: { id: TEAM_ID }, eventType: "teamMemberAdded" },
		};
		expect(await handleTeamsActivity(added, BOT, deps, new Date(NOW))).toBe("welcomed");
		expect(calls.some((c) => c.url.startsWith(`${SERVICE_URL}v3/conversations/`))).toBe(true);
	});
});

describe("posting an alert", () => {
	const MESSAGE: AlertMessage = {
		deliveryId: "dlv_1",
		alertId: "evt_1",
		kind: "spend.threshold",
		severity: "critical",
		status: "firing",
		action: "fire",
		title: "AI spend is over budget",
		body: null,
		url: null,
		firedAt: "2026-09-28T12:00:00.000Z",
		resolvedAt: null,
		occurrences: 1,
		value: 150,
		projectId: "proj_a",
		projectName: "Production",
		attributes: {},
	};

	it("starts a thread in the channel, as the bot, with the alert's card", async () => {
		const id = await saveTeamsConnection("org_a", null, { teamId: TEAM_ID, teamName: "Platform", serviceUrl: SERVICE_URL, tenantId: "tenant-1" });
		const { deps, calls } = microsoft();
		const channel = { id: "chn_1", organisationId: "org_a", type: "teams", config: { connectionId: id, channelId: CHANNEL_ID }, secret: null };
		expect(await sendToChannel(channel, MESSAGE, { fetchImpl: deps.fetchImpl, lookup: deps.lookup, teamsBot: BOT })).toEqual({ ok: true });
		const post = calls.find((c) => c.url === `${SERVICE_URL}v3/conversations`)!;
		expect(post.headers.Authorization).toBe("Bearer bot-access");
		expect(post.body).toMatchObject({ isGroup: true, channelData: { channel: { id: CHANNEL_ID }, tenant: { id: "tenant-1" } } });
		expect(post.body.activity.attachments[0].contentType).toBe("application/vnd.microsoft.card.adaptive");
		// The app password went only to Microsoft's token endpoint.
		for (const call of calls.filter((c) => !c.url.includes("login.microsoftonline.com"))) expect(JSON.stringify(call)).not.toContain(PASSWORD);
	});

	it("will not post through another organization's team", async () => {
		const id = await saveTeamsConnection("org_b", null, { teamId: TEAM_ID, teamName: "Theirs", serviceUrl: SERVICE_URL, tenantId: "tenant-2" });
		const { deps, fetchImpl } = microsoft();
		const channel = { id: "chn_1", organisationId: "org_a", type: "teams", config: { connectionId: id, channelId: CHANNEL_ID }, secret: null };
		expect(await sendToChannel(channel, MESSAGE, { fetchImpl: deps.fetchImpl, lookup: deps.lookup, teamsBot: BOT })).toMatchObject({ ok: false, permanent: true });
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("gives up when the bot was removed, and retries when Teams is busy", async () => {
		const target = { serviceUrl: SERVICE_URL, tenantId: "tenant-1", channelId: CHANNEL_ID };
		const gone = microsoft({ "/v3/conversations": () => ({ __status: 403 }) });
		expect(await postToTeamsChannel(BOT, target, {}, gone.deps)).toMatchObject({ ok: false, permanent: true, status: 403 });
		resetBotTokenCache();
		const busy = microsoft({ "/v3/conversations": () => ({ __status: 429 }) });
		expect(await postToTeamsChannel(BOT, target, {}, busy.deps)).toMatchObject({ ok: false, permanent: false, status: 429 });
		expect(await postToTeamsChannel(BOT, { ...target, serviceUrl: "https://evil.example.com/" }, {}, busy.deps)).toMatchObject({ ok: false, permanent: true });
	});
});

describe("the Teams app package", () => {
	it("is a zip with a manifest naming this bot, for teams only, and both icons", () => {
		const files = unzipSync(new Uint8Array(teamsAppPackage(BOT, ENV)));
		expect(Object.keys(files).sort()).toEqual(["color.png", "manifest.json", "outline.png"]);
		const manifest = JSON.parse(Buffer.from(files["manifest.json"]).toString("utf8"));
		expect(manifest.bots).toEqual([expect.objectContaining({ botId: APP_ID, scopes: ["team"] })]);
		expect(manifest.validDomains).toEqual(["app.shield360.ai"]);
		expect(manifest.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		// The same bot always gets the same app id, so a new package updates the app.
		expect(teamsManifest(BOT, ENV).id).toBe(manifest.id);
		expect(Buffer.from(files["color.png"]).subarray(1, 4).toString()).toBe("PNG");
		expect(JSON.stringify(manifest)).not.toContain(PASSWORD);
	});
});
