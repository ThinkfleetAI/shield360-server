/** @jest-environment node */
// SHIELD: trust center — the public access-request form: origin, size, rate
// limit, Bot Check, validation, and nothing kept but the form's fields.
const mockCreate = jest.fn();
const mockNotify = jest.fn();
const mockConsume = jest.fn();
const mockBotCheck = jest.fn();
const mockRequestable = jest.fn();
jest.mock("@/lib/trust/store", () => ({ createAccessRequest: (...a: unknown[]) => mockCreate(...a) }));
jest.mock("@/lib/trust/public", () => ({ requestablePolicies: (...a: unknown[]) => mockRequestable(...a) }));
jest.mock("@/lib/mail/trust-access-requests", () => ({ notifyTrustAccessRequest: (...a: unknown[]) => mockNotify(...a) }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: (...a: unknown[]) => mockConsume(...a) }) }));
jest.mock("@/lib/trust/bot-check", () => ({ verifyTrustBotCheck: (...a: unknown[]) => mockBotCheck(...a) }));

import { POST } from "@/app/api/trust/access-requests/route";

const saved = { ...process.env };
const form = {
	name: "Ada Lovelace",
	email: "ada@example.com",
	company: "Analytical Mutual",
	reason: "",
	policies: ["incident-response"],
	nda: true,
	website: "",
	"s360-bot-check-response": "token",
};

function post(body: unknown, { origin = "https://app.shield360.ai", host = "app.shield360.ai" }: { origin?: string | null; host?: string } = {}) {
	const headers: Record<string, string> = { "content-type": "application/json", host };
	if (origin) headers.origin = origin;
	return POST(new Request("https://app.shield360.ai/api/trust/access-requests", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));
}

beforeEach(() => {
	jest.clearAllMocks();
	process.env.SHIELD360_EDITION = "cloud";
	mockConsume.mockResolvedValue({ allowed: true, remaining: 4, resetMs: 1000 });
	mockBotCheck.mockResolvedValue("pass");
	mockRequestable.mockResolvedValue(new Set(["incident-response"]));
	mockCreate.mockResolvedValue({ id: "r1" });
	mockNotify.mockResolvedValue(true);
});
afterAll(() => {
	process.env = saved;
});

describe("POST /api/trust/access-requests", () => {
	it("keeps only the form's fields, tells the platform administrators, and echoes nothing", async () => {
		const res = await post({ ...form, phone: "555-0100" });
		expect(res.status).toBe(201);
		expect(await res.json()).toEqual({ ok: true });
		const value = { name: "Ada Lovelace", email: "ada@example.com", company: "Analytical Mutual", reason: "", policies: ["incident-response"] };
		expect(mockCreate).toHaveBeenCalledWith(value);
		expect(mockNotify).toHaveBeenCalledWith(value);
		expect(mockBotCheck).toHaveBeenCalledWith("token", null);
		expect(res.headers.get("cache-control")).toBe("no-store");
	});

	it("does not exist outside the cloud edition", async () => {
		process.env.SHIELD360_EDITION = "oss";
		expect((await post(form)).status).toBe(404);
		expect(mockCreate).not.toHaveBeenCalled();
	});

	it("refuses another origin and a request with none", async () => {
		expect((await post(form, { origin: "https://evil.example" })).status).toBe(403);
		expect((await post(form, { origin: null })).status).toBe(403);
		expect(mockCreate).not.toHaveBeenCalled();
	});

	it("accepts the trust host's own origin", async () => {
		expect((await post(form, { origin: "https://trust.shield360.ai", host: "trust.shield360.ai" })).status).toBe(201);
	});

	it("answers 400 for malformed JSON, an oversized body or a policy that cannot be requested", async () => {
		expect((await post("{not json")).status).toBe(400);
		expect((await post({ ...form, reason: "x".repeat(20_000) })).status).toBe(400);
		const res = await post({ ...form, policies: ["information-security"] });
		expect(res.status).toBe(400);
		expect((await res.json()).code).toBe("invalid");
		expect(mockCreate).not.toHaveBeenCalled();
	});

	it("answers 422 for a personal email or a missing NDA acknowledgement", async () => {
		expect((await (await post({ ...form, email: "ada@gmail.com" })).json()).code).toBe("work-email");
		expect((await (await post({ ...form, nda: false })).json()).code).toBe("nda");
		expect(mockBotCheck).not.toHaveBeenCalled();
	});

	it("rate limits each address before reading the body", async () => {
		mockConsume.mockResolvedValue({ allowed: false, remaining: 0, resetMs: 30_000 });
		const res = await post(form);
		expect(res.status).toBe(429);
		expect(res.headers.get("retry-after")).toBe("30");
		expect(mockConsume.mock.calls[0][0]).toMatch(/^trust:access:/);
		expect(mockCreate).not.toHaveBeenCalled();
	});

	it("needs a Bot Check pass, and is off without a Bot Check site", async () => {
		mockBotCheck.mockResolvedValueOnce("fail");
		expect((await post(form)).status).toBe(422);
		mockBotCheck.mockResolvedValueOnce("unavailable");
		expect((await post(form)).status).toBe(503);
		expect(mockCreate).not.toHaveBeenCalled();
	});

	it("tells a bot that filled the hidden field it worked, and keeps nothing", async () => {
		expect((await post({ ...form, website: "http://spam.example" })).status).toBe(202);
		expect(mockCreate).not.toHaveBeenCalled();
		expect(mockNotify).not.toHaveBeenCalled();
	});
});
