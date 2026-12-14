jest.mock("@/helpers/server/api-key-binding", () => ({ getVerifiedApiKey: jest.fn() }));
jest.mock("@/lib/platform/feedback/store", () => ({ recordFeedback: jest.fn() }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: mockConsume }) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

const mockConsume = jest.fn();

import { POST } from "@/app/api/feedback/route";
import { getVerifiedApiKey } from "@/helpers/server/api-key-binding";
import { recordFeedback } from "@/lib/platform/feedback/store";

// SHIELD: user feedback — POST /api/feedback. Only an environment API key
// gets in, the key decides the tenant, and the body is checked.

class TestResponse {
	status: number;
	headers: Record<string, string>;
	private body: unknown;
	constructor(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = init?.headers || {};
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new TestResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(global as any).Response = TestResponse;

const TRACE = "0af7651916cd43dd8448eb211c80319c";
const req = (body: string) => ({ headers: { get: () => null }, text: async () => body }) as unknown as Request;
const post = async (body: unknown) => (await POST(req(typeof body === "string" ? body : JSON.stringify(body)))) as unknown as TestResponse;

beforeEach(() => {
	jest.clearAllMocks();
	mockConsume.mockResolvedValue({ allowed: true, resetMs: 0 });
	(getVerifiedApiKey as jest.Mock).mockResolvedValue({ id: "key-1", databaseConfigId: "cfg_a" });
	(recordFeedback as jest.Mock).mockResolvedValue({ id: "fb-1", commentKept: false });
});

describe("POST /api/feedback", () => {
	it("refuses a request without a verified API key", async () => {
		(getVerifiedApiKey as jest.Mock).mockResolvedValue(undefined);
		const res = await post({ traceId: TRACE, score: 1 });
		expect(res.status).toBe(401);
		expect(recordFeedback).not.toHaveBeenCalled();
	});

	it("answers malformed JSON with 400", async () => {
		const res = await post("{not json");
		expect(res.status).toBe(400);
		expect(recordFeedback).not.toHaveBeenCalled();
	});

	it("answers an invalid id or score with 400, naming the field", async () => {
		const res = await post({ traceId: "nope", score: 1 });
		expect(res.status).toBe(400);
		expect(((await res.json()) as { err: string }).err).toContain("traceId");
		expect((await post({ traceId: TRACE, score: 9 })).status).toBe(400);
		expect(recordFeedback).not.toHaveBeenCalled();
	});

	it("refuses an oversized body", async () => {
		const res = await post({ traceId: TRACE, score: 1, comment: "x".repeat(20_000) });
		expect(res.status).toBe(413);
	});

	it("records into the key's own environment, whatever the body says", async () => {
		const res = await post({ traceId: TRACE, score: -1, databaseConfigId: "cfg_other", tenantId: "cfg_other" });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ id: "fb-1", commentKept: false });
		expect((recordFeedback as jest.Mock).mock.calls[0][0]).toBe("cfg_a");
		expect((recordFeedback as jest.Mock).mock.calls[0][1]).toMatchObject({ traceId: TRACE, score: -1 });
	});

	it("is rate limited per key", async () => {
		mockConsume.mockResolvedValue({ allowed: false, resetMs: 5000 });
		const res = await post({ traceId: TRACE, score: 1 });
		expect(res.status).toBe(429);
		expect(res.headers["Retry-After"]).toBe("5");
		expect(mockConsume).toHaveBeenCalledWith("feedback:key-1", expect.any(Number), 60_000);
	});

	it("says it is unavailable when the write fails", async () => {
		(recordFeedback as jest.Mock).mockRejectedValue(new Error("down"));
		expect((await post({ traceId: TRACE, score: 1 })).status).toBe(503);
	});
});
