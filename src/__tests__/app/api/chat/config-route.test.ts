/**
 * @jest-environment node
 *
 * Rex's configuration: read with its health, saved only once the model answered,
 * and only by someone who may change the AI analyst's settings (the analyst runs
 * on Rex's model and key).
 */
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/platform/chat/config", () => ({
	getChatConfig: jest.fn(),
	resolveChatApiKey: jest.fn(),
	upsertChatConfig: jest.fn(),
}));
jest.mock("@/lib/platform/chat/health", () => ({
	cachedChatHealth: jest.fn(),
	getChatHealth: jest.fn(async () => null),
	probeChatModel: jest.fn(),
}));
jest.mock("@/lib/platform/chat/litellm", () => ({ platformChatConfig: jest.fn(() => null) }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/licensing/enforcement", () => ({
	refuseChangeForAccess: jest.fn(async () => null),
	refuseWhenLicenseReadOnly: jest.fn(async () => null),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "u1", organisationId: "org" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));

import { GET, POST } from "@/app/api/chat/config/route";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { getChatConfig, resolveChatApiKey, upsertChatConfig } from "@/lib/platform/chat/config";
import { cachedChatHealth, getChatHealth, probeChatModel } from "@/lib/platform/chat/health";
import { platformChatConfig } from "@/lib/platform/chat/litellm";
import { currentPrincipal } from "@/lib/rbac/permissions";

const request = (body?: unknown, method = "POST") =>
	({
		method,
		url: "https://app.shield360.ai/api/chat/config",
		headers: { get: () => null },
		json: async () => (body === "not json" ? Promise.reject(new SyntaxError("bad")) : body),
		clone() {
			return this;
		},
	}) as any;

const as = (permissions: string[]) =>
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "u1", organisationId: "org", roleKey: "custom", permissions: new Set(permissions) });

beforeEach(() => {
	jest.clearAllMocks();
	(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { userId: "u1", databaseConfigId: "db-1" }]);
	as(["analyst.settings"]);
});

describe("GET /api/chat/config", () => {
	it("returns the saved configuration with its last known health", async () => {
		(getChatConfig as jest.Mock).mockResolvedValue({ data: { provider: "anthropic", model: "claude-sonnet-5" } });
		(cachedChatHealth as jest.Mock).mockReturnValue({ ok: false, provider: "anthropic", model: "claude-sonnet-5", checkedAt: "t", error: "404" });

		const body = await (await GET(request())).json();

		expect(body.data).toMatchObject({ provider: "anthropic", model: "claude-sonnet-5" });
		expect(body.health).toMatchObject({ ok: false, error: "404" });
		expect(getChatHealth).not.toHaveBeenCalled();
	});

	it("refreshes a missing verdict in the background rather than making the page wait", async () => {
		(getChatConfig as jest.Mock).mockResolvedValue({ data: { provider: "anthropic", model: "m" } });
		(cachedChatHealth as jest.Mock).mockReturnValue(null);

		const body = await (await GET(request())).json();

		expect(body.health).toBeNull();
		expect(getChatHealth).toHaveBeenCalledWith("db-1");
	});

	it("answers with the platform gateway when the tenant configured nothing", async () => {
		(getChatConfig as jest.Mock).mockResolvedValue({ data: undefined });
		(platformChatConfig as jest.Mock).mockReturnValue({ provider: "litellm", model: "claude-sonnet-4-5", apiKey: "k", managed: true });
		(cachedChatHealth as jest.Mock).mockReturnValue(null);

		const body = await (await GET(request())).json();

		expect(body.data).toEqual({ provider: "litellm", model: "claude-sonnet-4-5", managed: true });
		expect(JSON.stringify(body)).not.toContain('"apiKey"');
	});
});

describe("POST /api/chat/config", () => {
	const form = { provider: "anthropic", model: "claude-3-5-haiku-20241022", vaultId: "v1" };

	it("refuses a model that does not answer, with the provider's words, and saves nothing", async () => {
		(resolveChatApiKey as jest.Mock).mockResolvedValue({ apiKey: "k" });
		(probeChatModel as jest.Mock).mockResolvedValue({ ok: false, error: "404 model: claude-3-5-haiku-20241022" });

		const res = await POST(request(form));

		expect(res.status).toBe(400);
		expect(await res.json()).toMatch(/did not answer.*claude-3-5-haiku-20241022/);
		expect(upsertChatConfig).not.toHaveBeenCalled();
	});

	it("saves a model once it has answered", async () => {
		(resolveChatApiKey as jest.Mock).mockResolvedValue({ apiKey: "k" });
		(probeChatModel as jest.Mock).mockResolvedValue({ ok: true });
		(upsertChatConfig as jest.Mock).mockResolvedValue("cfg-1");

		const res = await POST(request({ ...form, model: "claude-sonnet-5" }));

		expect(res.status).toBe(200);
		expect(probeChatModel).toHaveBeenCalledWith({ provider: "anthropic", model: "claude-sonnet-5", apiKey: "k" });
		expect(upsertChatConfig).toHaveBeenCalledWith(
			expect.objectContaining({ provider: "anthropic", model: "claude-sonnet-5", vaultId: "v1" }),
			"db-1"
		);
	});

	it("refuses anyone who may not change the AI analyst's settings, before reading the key", async () => {
		as(["analyst.read", "metrics.read"]);
		const res = await POST(request(form));
		expect(res.status).toBe(403);
		expect(resolveChatApiKey).not.toHaveBeenCalled();
		expect(upsertChatConfig).not.toHaveBeenCalled();
	});

	it("refuses a body that is not JSON with 400", async () => {
		const res = await POST(request("not json"));
		expect(res.status).toBe(400);
		expect(resolveChatApiKey).not.toHaveBeenCalled();
	});

	it("refuses when the vault secret cannot be read", async () => {
		(resolveChatApiKey as jest.Mock).mockResolvedValue({ err: "API key not found in vault." });
		const res = await POST(request(form));
		expect(res.status).toBe(400);
		expect(probeChatModel).not.toHaveBeenCalled();
	});
});
