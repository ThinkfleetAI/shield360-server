/**
 * @jest-environment node
 *
 * Metering what Rex costs, per customer, through Base316.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { databaseConfig: { findUnique: jest.fn() } },
}));

import prisma from "@/lib/prisma";
import {
	meterChatUsage,
	meteringMode,
	organisationIdForDatabaseConfig,
	REX_USAGE_EVENT,
	usageIdempotencyKey,
} from "@/lib/platform/chat/metering";

const usage = {
	organisationId: "org-1",
	feature: "rex.chat" as const,
	provider: "litellm",
	model: "claude-sonnet-4-5",
	promptTokens: 1200,
	completionTokens: 300,
	costUsd: 0.0081,
	idempotencyKey: "conv-1:4:why is this session expensive",
};

const ENV = ["SHIELD360_EDITION", "SHIELD360_REX_METERING", "BASE316_API_URL", "BASE316_PUBLISHABLE_KEY", "BASE316_SECRET_KEY"];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
	for (const key of ENV) {
		saved[key] = process.env[key];
		delete process.env[key];
	}
	global.fetch = jest.fn();
});

afterEach(() => {
	for (const key of ENV) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
});

function cloudWithBase316() {
	process.env.SHIELD360_EDITION = "cloud";
	process.env.BASE316_API_URL = "https://api.base316.example";
	process.env.BASE316_PUBLISHABLE_KEY = "pk_test";
	process.env.BASE316_SECRET_KEY = "sk_test_placeholder";
}

describe("meteringMode", () => {
	it("meters through Base316 in the cloud, and nowhere else by default", () => {
		cloudWithBase316();
		expect(meteringMode()).toBe("base316");
		process.env.SHIELD360_EDITION = "enterprise";
		expect(meteringMode()).toBe("none");
	});

	it("is the operator's call when they make one", () => {
		process.env.SHIELD360_EDITION = "enterprise";
		process.env.SHIELD360_REX_METERING = "base316";
		expect(meteringMode()).toBe("base316");
		cloudWithBase316();
		process.env.SHIELD360_REX_METERING = "none";
		expect(meteringMode()).toBe("none");
	});
});

describe("meterChatUsage", () => {
	it("sends one usage event per call to the organization's customer, keyed so a retry never counts twice", async () => {
		cloudWithBase316();
		(global.fetch as jest.Mock).mockResolvedValue({ ok: true });

		expect(await meterChatUsage(usage)).toBe(true);

		const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
		expect(url).toBe("https://api.base316.example/v1/events");
		expect(init.headers.authorization).toBe("Bearer sk_test_placeholder");
		const body = JSON.parse(init.body);
		expect(body).toMatchObject({
			externalId: "org-1",
			event: REX_USAGE_EVENT,
			idempotencyKey: usageIdempotencyKey("rex.chat", usage.idempotencyKey),
			payload: {
				feature: "rex.chat",
				provider: "litellm",
				model: "claude-sonnet-4-5",
				promptTokens: 1200,
				completionTokens: 300,
				totalTokens: 1500,
				costUsd: 0.0081,
			},
		});
		expect(body.occurredAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
	});

	it("does nothing where metering is off, or when there is nothing to meter", async () => {
		process.env.SHIELD360_EDITION = "enterprise";
		expect(await meterChatUsage(usage)).toBe(false);
		cloudWithBase316();
		expect(await meterChatUsage({ ...usage, promptTokens: 0, completionTokens: 0 })).toBe(false);
		expect(await meterChatUsage({ ...usage, organisationId: "" })).toBe(false);
		expect(global.fetch).not.toHaveBeenCalled();
	});

	it("never throws: a refusal or an outage is logged and the answer goes on", async () => {
		cloudWithBase316();
		const quiet = jest.spyOn(console, "error").mockImplementation(() => undefined);
		(global.fetch as jest.Mock).mockResolvedValue({ ok: false, status: 404 });
		expect(await meterChatUsage(usage)).toBe(false);
		(global.fetch as jest.Mock).mockRejectedValue(new Error("ECONNRESET"));
		expect(await meterChatUsage(usage)).toBe(false);
		expect(quiet).toHaveBeenCalledTimes(2);
		quiet.mockRestore();
	});
});

describe("usageIdempotencyKey", () => {
	it("is stable, opaque and within Base316's limit", () => {
		const key = usageIdempotencyKey("rex.chat", "conv-1:4:" + "x".repeat(500));
		expect(key).toBe(usageIdempotencyKey("rex.chat", "conv-1:4:" + "x".repeat(500)));
		expect(key.length).toBeLessThanOrEqual(255);
		expect(key).not.toContain("xxxx");
	});
});

describe("organisationIdForDatabaseConfig", () => {
	it("walks config → project → organization", async () => {
		(prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ project: { organisationId: "org-9" } });
		expect(await organisationIdForDatabaseConfig("db-1")).toBe("org-9");
		(prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue(null);
		expect(await organisationIdForDatabaseConfig("db-2")).toBeNull();
	});
});
