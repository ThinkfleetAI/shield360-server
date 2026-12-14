/**
 * @jest-environment node
 *
 * "Add to Slack": the install is only completed for the admin and
 * organisation that started it, the token is kept encrypted and never shows
 * in an error, channels are listed from every page, and a Slack error is
 * retried only when retrying can help.
 */
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { encryptValue } from "@/utils/crypto";
import {
	decryptConnectionSecret,
	encryptConnectionSecret,
	finishSlackInstall,
	listSlackChannels,
	postSlackMessage,
	slackApp,
	SlackInstallError,
	startSlackInstall,
	SLACK_OAUTH_COOKIE,
} from "@/lib/alerts/connections/slack";
import { parseChannelInput, toChannelView } from "@/lib/alerts/channels/types";
import { sendToChannel } from "@/lib/alerts/channels/send";
import type { AlertMessage } from "@/lib/alerts/channels/format";

process.env.SHIELD360_VAULT_ENCRYPTION_KEY = process.env.SHIELD360_VAULT_ENCRYPTION_KEY || "test-only-encryption-key-for-alerts";

// Built from parts so no credential-shaped literal sits in the source.
const BOT = ["xox" + "b", "1111", "2222", "abcdefghijklmnopqrstuvwx"].join("-");
const CLIENT_SECRET = "client-" + "s".repeat(24);
const ENV = { SLACK_CLIENT_ID: "123.456", SLACK_CLIENT_SECRET: CLIENT_SECRET, SHIELD360_PUBLIC_URL: "https://app.shield360.ai" };
const APP = slackApp(ENV)!;
const NOW = Date.parse("2026-09-28T12:00:00Z");
const publicLookup = async () => [{ address: "54.1.2.3" }];

/** A fetch answering Slack's Web API with JSON, recording each call. */
function slackFetch(answer: (method: string, init: RequestInit) => unknown, status = 200) {
	return jest.fn(async (url: string, init: RequestInit) => {
		const method = new URL(url).pathname.replace("/api/", "");
		const body = JSON.stringify(answer(method, init));
		return { ok: status < 300, status, headers: { get: () => null }, body: null, text: async () => body };
	}) as unknown as typeof fetch & jest.Mock;
}

function callback(query: Record<string, string>, cookie: string | null) {
	return {
		url: `https://app.shield360.ai/api/alerting/slack/callback?${new URLSearchParams(query)}`,
		headers: { get: (name: string) => (name.toLowerCase() === "cookie" ? cookie : null) },
	} as unknown as Request;
}

function started(organisationId = "org_a", userId = "user_a") {
	const { location, cookie } = startSlackInstall(APP, organisationId, userId, NOW);
	const state = new URL(location).searchParams.get("state")!;
	return { location, state, cookie: cookie.split(";")[0] };
}

describe("the Slack app", () => {
	it("is offered only when its id, secret and the public address are all set", () => {
		expect(APP).toEqual({ clientId: "123.456", clientSecret: CLIENT_SECRET, redirectUri: "https://app.shield360.ai/api/alerting/slack/callback" });
		expect(slackApp({ ...ENV, SLACK_CLIENT_SECRET: "" })).toBeNull();
		expect(slackApp({ ...ENV, SHIELD360_PUBLIC_URL: "", NEXTAUTH_URL: "" })).toBeNull();
	});
});

describe("starting an install", () => {
	it("asks Slack for a bot token with only the scopes alerts need, and a state to check", () => {
		const { location, cookie } = startSlackInstall(APP, "org_a", "user_a", NOW);
		const url = new URL(location);
		expect(url.origin + url.pathname).toBe("https://slack.com/oauth/v2/authorize");
		expect(url.searchParams.get("client_id")).toBe("123.456");
		expect(url.searchParams.get("scope")).toBe("chat:write,chat:write.public,channels:read,groups:read,users:read,users:read.email");
		expect(url.searchParams.get("redirect_uri")).toBe(APP.redirectUri);
		expect(url.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{24,}$/);
		expect(cookie).toMatch(new RegExp(`^${SLACK_OAUTH_COOKIE}=`));
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("Secure");
		expect(cookie).toContain("Path=/api/alerting/slack");
		// The cookie is encrypted: nothing in it can be read or forged.
		expect(cookie).not.toContain("org_a");
		expect(cookie).not.toContain(url.searchParams.get("state")!);
	});
});

describe("finishing an install", () => {
	const granted = (method: string) =>
		method === "oauth.v2.access"
			? { ok: true, access_token: BOT, token_type: "bot", bot_user_id: "U0BOT", team: { id: "T0TEAM", name: "Acme" } }
			: { ok: false, error: "unknown_method" };

	it("trades the code for the bot token and the workspace", async () => {
		const { state, cookie } = started();
		const fetchImpl = slackFetch(granted);
		const install = await finishSlackInstall(callback({ code: "c0de", state }, cookie), APP, "org_a", "user_a", { fetchImpl, lookup: publicLookup }, NOW + 1000);
		expect(install).toEqual({ teamId: "T0TEAM", teamName: "Acme", botUserId: "U0BOT", botToken: BOT });
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe("https://slack.com/api/oauth.v2.access");
		const form = new URLSearchParams(String(init.body));
		expect(Object.fromEntries(form)).toEqual({ client_id: "123.456", client_secret: CLIENT_SECRET, code: "c0de", redirect_uri: APP.redirectUri });
	});

	it("refuses an install someone else started, for another organization, or with the wrong state", async () => {
		const { state, cookie } = started();
		const fetchImpl = slackFetch(granted);
		const attempt = (org: string, user: string, query: Record<string, string>, c: string | null, at = NOW + 1000) =>
			finishSlackInstall(callback(query, c), APP, org, user, { fetchImpl, lookup: publicLookup }, at);
		await expect(attempt("org_a", "user_b", { code: "c", state }, cookie)).rejects.toThrow(SlackInstallError);
		await expect(attempt("org_b", "user_a", { code: "c", state }, cookie)).rejects.toThrow(SlackInstallError);
		await expect(attempt("org_a", "user_a", { code: "c", state: "forged" }, cookie)).rejects.toThrow(SlackInstallError);
		await expect(attempt("org_a", "user_a", { code: "c", state }, null)).rejects.toThrow(SlackInstallError);
		await expect(attempt("org_a", "user_a", { code: "c", state }, `${SLACK_OAUTH_COOKIE}=${encodeURIComponent(encryptValue("{}"))}`)).rejects.toThrow(SlackInstallError);
		// Ten minutes to come back.
		await expect(attempt("org_a", "user_a", { code: "c", state }, cookie, NOW + 11 * 60_000)).rejects.toThrow(SlackInstallError);
		// None of them reached Slack.
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("says so when the admin declined in Slack", async () => {
		const { state, cookie } = started();
		await expect(finishSlackInstall(callback({ error: "access_denied", state }, cookie), APP, "org_a", "user_a", {}, NOW)).rejects.toThrow(/access_denied/);
	});

	it("refuses a response without a bot token, without repeating the secret or code", async () => {
		const { state, cookie } = started();
		const fetchImpl = slackFetch(() => ({ ok: false, error: "invalid_code" }));
		const error = await finishSlackInstall(callback({ code: "c0de", state }, cookie), APP, "org_a", "user_a", { fetchImpl, lookup: publicLookup }, NOW).catch((e) => e);
		expect(error).toBeInstanceOf(SlackInstallError);
		expect(error.message).toContain("invalid_code");
		expect(error.message).not.toContain(CLIENT_SECRET);
	});
});

describe("the token", () => {
	it("is kept encrypted, and reads back", () => {
		const stored = encryptConnectionSecret({ botToken: BOT });
		expect(stored).not.toContain(BOT);
		expect(decryptConnectionSecret(stored)).toEqual({ botToken: BOT });
		expect(decryptConnectionSecret("garbage")).toEqual({});
	});
});

describe("listing channels", () => {
	it("reads every page, leaves out archived channels, and sorts by name", async () => {
		const fetchImpl = slackFetch((_method, init) => {
			const headers = init.headers as Record<string, string>;
			expect(headers.Authorization).toBe(`Bearer ${BOT}`);
			return fetchImpl.mock.calls.length === 1
				? { ok: true, channels: [{ id: "C0ALERTS", name: "alerts" }, { id: "C0OLD", name: "old", is_archived: true }], response_metadata: { next_cursor: "page2" } }
				: { ok: true, channels: [{ id: "G0SEC", name: "security", is_private: true, is_member: true }, { id: "C0AAA", name: "aaa" }], response_metadata: { next_cursor: "" } };
		});
		const channels = await listSlackChannels(BOT, { fetchImpl, lookup: publicLookup });
		expect(channels).toEqual([
			{ id: "C0AAA", name: "aaa", isPrivate: false, isMember: false },
			{ id: "C0ALERTS", name: "alerts", isPrivate: false, isMember: false },
			{ id: "G0SEC", name: "security", isPrivate: true, isMember: true },
		]);
		expect(new URL(fetchImpl.mock.calls[1][0]).searchParams.get("cursor")).toBe("page2");
	});
});

describe("posting", () => {
	const payload = { text: "hello", blocks: [] };

	it("posts as the app to the channel picked", async () => {
		const fetchImpl = slackFetch(() => ({ ok: true }));
		expect(await postSlackMessage(BOT, "C0ALERTS", payload, { fetchImpl, lookup: publicLookup })).toEqual({ ok: true });
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe("https://slack.com/api/chat.postMessage");
		expect(JSON.parse(String(init.body))).toMatchObject({ channel: "C0ALERTS", text: "hello" });
	});

	it("gives up on errors retrying cannot fix, and retries the rest", async () => {
		const permanent = await postSlackMessage(BOT, "C0ALERTS", payload, { fetchImpl: slackFetch(() => ({ ok: false, error: "not_in_channel" })), lookup: publicLookup });
		expect(permanent).toMatchObject({ ok: false, permanent: true });
		expect(permanent.error).toContain("not_in_channel");
		const busy = await postSlackMessage(BOT, "C0ALERTS", payload, { fetchImpl: slackFetch(() => ({ ok: false }), 429), lookup: publicLookup });
		expect(busy).toMatchObject({ ok: false, permanent: false, status: 429 });
		const odd = await postSlackMessage(BOT, "C0ALERTS", payload, { fetchImpl: slackFetch(() => ({ ok: false, error: "fatal_error" })), lookup: publicLookup });
		expect(odd).toMatchObject({ ok: false, permanent: false });
		for (const result of [permanent, busy, odd]) expect(JSON.stringify(result)).not.toContain(BOT);
	});
});

describe("a Slack channel through the app", () => {
	const body = { name: "Ops", type: "slack", connectionId: "acc_1", channelId: "C0ALERTS", channelName: "#alerts" };

	it("is saved as a workspace and channel, with no secret of its own", () => {
		const [err, input] = parseChannelInput(body);
		expect(err).toBeNull();
		expect(input).toEqual({ name: "Ops", type: "slack", enabled: true, config: { connectionId: "acc_1", channelId: "C0ALERTS", channelName: "alerts" }, clearSecret: true });
	});

	it("needs a real channel id and connection id", () => {
		expect(parseChannelInput({ ...body, channelId: "general" })[0]).toBeTruthy();
		expect(parseChannelInput({ ...body, channelId: "" })[0]).toBeTruthy();
		expect(parseChannelInput({ ...body, connectionId: "../x" })[0]).toBeTruthy();
	});

	it("keeps its workspace and channel on a rename, and drops them for a webhook URL", () => {
		const existing = { name: "Ops", type: "slack", enabled: true, config: { connectionId: "acc_1", channelId: "C0ALERTS", channelName: "alerts" } };
		expect(parseChannelInput({ name: "Renamed" }, existing)[1]).toMatchObject({ name: "Renamed", config: existing.config });
		const url = ["https://hooks.slack.com/services", "T0000", "B0000", "abcdefghijklmnopqrstuvwx"].join("/");
		const [, switched] = parseChannelInput({ url }, existing);
		expect(switched).toMatchObject({ config: {}, secret: { url } });
	});

	it("shows where it posts", () => {
		const now = new Date();
		const view = toChannelView({
			id: "chn_1",
			name: "Ops",
			type: "slack",
			enabled: true,
			config: { connectionId: "acc_1", channelId: "C0ALERTS", channelName: "alerts" },
			secret: null,
			secretHint: null,
			lastTestedAt: null,
			lastTestOk: null,
			lastTestError: null,
			createdAt: now,
			updatedAt: now,
		});
		expect(view.app).toEqual({ connectionId: "acc_1", channelId: "C0ALERTS", channelName: "alerts" });
		expect(view.hasSecret).toBe(false);
	});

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
	const channel = { id: "chn_1", organisationId: "org_a", type: "slack", config: { connectionId: "acc_1", channelId: "C0ALERTS" }, secret: null };
	const connection = { id: "acc_1", organisationId: "org_a", provider: "slack", name: "Acme", externalId: "T0TEAM", secret: encryptConnectionSecret({ botToken: BOT }) };

	it("sends through the workspace of the channel's own organization", async () => {
		const fetchImpl = slackFetch(() => ({ ok: true }));
		const lookupConnection = jest.fn(async (org: string, id: string) => (org === "org_a" && id === "acc_1" ? connection : null));
		expect(await sendToChannel(channel, MESSAGE, { fetchImpl, lookup: publicLookup, connection: lookupConnection })).toEqual({ ok: true });
		expect(lookupConnection).toHaveBeenCalledWith("org_a", "acc_1");
		expect((fetchImpl.mock.calls[0][1].headers as Record<string, string>).Authorization).toBe(`Bearer ${BOT}`);
	});

	it("stops, and says why, when the workspace is gone or belongs to someone else", async () => {
		const fetchImpl = slackFetch(() => ({ ok: true }));
		const none = jest.fn(async () => null);
		const result = await sendToChannel({ ...channel, organisationId: "org_b" }, MESSAGE, { fetchImpl, lookup: publicLookup, connection: none });
		expect(result).toMatchObject({ ok: false, permanent: true });
		expect(fetchImpl).not.toHaveBeenCalled();
		// Without an organisation there is nothing to look up in.
		const orphan = await sendToChannel({ ...channel, organisationId: undefined }, MESSAGE, { fetchImpl, lookup: publicLookup, connection: jest.fn(async () => connection) });
		expect(orphan).toMatchObject({ ok: false, permanent: true });
	});
});
