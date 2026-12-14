/**
 * @jest-environment node
 *
 * SHIELD: the assessment routes. Reporting is off unless an origin is
 * configured, answers only that origin, refuses malformed input with 400,
 * is rate limited by caller, address and deployment, and sends nothing for a
 * filled honeypot. Unsubscribe changes nothing on GET and needs the row's
 * own token on POST. The retake reminder job sends once and purges old rows.
 */
const mockConsume = jest.fn();
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: mockConsume }) }));
const mockSend = jest.fn();
jest.mock("@/lib/alerts/email/transport", () => ({
	emailSetup: () => ({ available: true }),
	getEmailTransport: async () => ({ name: "ses", send: mockSend }),
}));
const mockDb = {
	assessmentLead: {
		create: jest.fn(),
		update: jest.fn(),
		delete: jest.fn(),
		findUnique: jest.fn(),
		updateMany: jest.fn(),
		findMany: jest.fn(),
		deleteMany: jest.fn(),
	},
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));

class TestResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new TestResponse(body, init);
	}
	async json() {
		return this.body;
	}
	async text() {
		return String(this.body);
	}
}
(global as any).Response = TestResponse;

import { OPTIONS, POST } from "@/app/api/assessment/report/route";
import { GET as UNSUB_GET, POST as UNSUB_POST } from "@/app/api/assessment/unsubscribe/route";
import { unsubscribeToken } from "@/lib/platform/assessment/email";
import { runAssessmentLeadRetention } from "@/lib/platform/assessment/leads";

const ORIGIN = "https://shield360.ai";
const CODE = "s333000999222111330";
const LEAD_ID = "clxassessmentlead00001";

function post({ origin = ORIGIN, body, raw }: { origin?: string | null; body?: unknown; raw?: string }) {
	const headers = new Headers({ "content-type": "application/json", "x-forwarded-for": "203.0.113.9" });
	if (origin) headers.set("origin", origin);
	const text = raw ?? JSON.stringify(body);
	return {
		headers,
		json: async () => JSON.parse(text),
	} as unknown as Request;
}

const env = process.env;
beforeEach(() => {
	jest.clearAllMocks();
	process.env = { ...env, SHIELD360_ASSESSMENT_ORIGINS: ORIGIN, SHIELD360_ASSESSMENT_SECRET: "test-secret-value", NEXTAUTH_URL: "https://app.example.com", SHIELD360_ASSESSMENT_NOTIFY_TO: "sales@example.com" };
	mockConsume.mockResolvedValue({ allowed: true, remaining: 1, resetMs: 1000 });
	mockDb.assessmentLead.create.mockResolvedValue({ id: LEAD_ID });
	mockDb.assessmentLead.update.mockResolvedValue({});
	mockSend.mockResolvedValue(undefined);
});
afterAll(() => {
	process.env = env;
});

describe("POST /api/assessment/report", () => {
	const BODY = { email: "ada@example.com", company: "Acme", result: CODE, followUp: false, remind: true };

	it("is not found where no origin is configured", async () => {
		delete process.env.SHIELD360_ASSESSMENT_ORIGINS;
		const res: any = await POST(post({ body: BODY }));
		expect(res.status).toBe(404);
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("refuses any other origin", async () => {
		expect(((await POST(post({ origin: "https://evil.example", body: BODY }))) as any).status).toBe(403);
		expect(((await POST(post({ origin: null, body: BODY }))) as any).status).toBe(403);
		expect(mockDb.assessmentLead.create).not.toHaveBeenCalled();
	});

	it("refuses malformed JSON and incomplete results with 400", async () => {
		expect(((await POST(post({ raw: "{nope" }))) as any).status).toBe(400);
		expect(((await POST(post({ body: { ...BODY, result: "s333" } }))) as any).status).toBe(400);
		expect(((await POST(post({ body: { ...BODY, email: "nope" } }))) as any).status).toBe(400);
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("answers a honeypot as success and sends nothing", async () => {
		const res: any = await POST(post({ body: { ...BODY, website: "x" } }));
		expect(res.status).toBe(200);
		expect(mockDb.assessmentLead.create).not.toHaveBeenCalled();
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("rate limits, keyed without the raw address", async () => {
		mockConsume.mockResolvedValueOnce({ allowed: true, remaining: 1, resetMs: 1000 }).mockResolvedValueOnce({ allowed: false, remaining: 0, resetMs: 5000 });
		const res: any = await POST(post({ body: BODY }));
		expect(res.status).toBe(429);
		expect(res.headers.get("retry-after")).toBe("5");
		expect(mockConsume.mock.calls.map((c) => c[0]).join(" ")).not.toContain("ada@example.com");
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("records the lead without the answers, sends the report, then tells the inbox", async () => {
		const res: any = await POST(post({ body: BODY }));
		expect(res.status).toBe(200);
		expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
		const data = mockDb.assessmentLead.create.mock.calls[0][0].data;
		expect(data).toMatchObject({ email: "ada@example.com", company: "Acme", score: 45, band: "Emerging", followUp: false, followUpAt: null });
		expect(data.remindAt).toBeInstanceOf(Date);
		expect(JSON.stringify(data)).not.toContain(CODE);
		expect(mockSend).toHaveBeenCalledTimes(2);
		expect(mockSend.mock.calls[0][0].to).toEqual(["ada@example.com"]);
		expect(mockSend.mock.calls[0][0].text).toContain(`/api/assessment/unsubscribe?id=${LEAD_ID}`);
		expect(mockSend.mock.calls[1][0].to).toEqual(["sales@example.com"]);
	});

	it("removes the lead and answers 502 when the report cannot be sent", async () => {
		mockSend.mockRejectedValueOnce(new Error("ses down"));
		mockDb.assessmentLead.delete.mockResolvedValue({});
		const res: any = await POST(post({ body: BODY }));
		expect(res.status).toBe(502);
		expect(mockDb.assessmentLead.delete).toHaveBeenCalledWith({ where: { id: LEAD_ID } });
		expect(mockSend).toHaveBeenCalledTimes(1);
	});

	it("answers preflight with CORS only for the configured origin", async () => {
		const ok: any = OPTIONS(post({ body: {} }));
		expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
		const other: any = OPTIONS(post({ origin: "https://evil.example", body: {} }));
		expect(other.headers.get("access-control-allow-origin")).toBeNull();
	});
});

describe("/api/assessment/unsubscribe", () => {
	const token = () => unsubscribeToken(LEAD_ID)!;

	it("shows a confirmation on GET and changes nothing", async () => {
		const res: any = await UNSUB_GET({ url: `https://app.example.com/api/assessment/unsubscribe?id=${LEAD_ID}&t=${token()}` } as Request);
		expect(res.status).toBe(200);
		expect(mockDb.assessmentLead.updateMany).not.toHaveBeenCalled();
	});

	it("refuses a token made for another row", async () => {
		const other = unsubscribeToken("clxassessmentlead00002")!;
		const res: any = await UNSUB_POST({ text: async () => `id=${LEAD_ID}&t=${encodeURIComponent(other)}` } as Request);
		expect(res.status).toBe(400);
		expect(mockDb.assessmentLead.updateMany).not.toHaveBeenCalled();
	});

	it("stops reminders and withdraws follow-up for that address on POST", async () => {
		mockDb.assessmentLead.findUnique.mockResolvedValue({ email: "ada@example.com" });
		const res: any = await UNSUB_POST({ text: async () => `id=${LEAD_ID}&t=${encodeURIComponent(token())}` } as Request);
		expect(res.status).toBe(200);
		expect(mockDb.assessmentLead.updateMany).toHaveBeenCalledWith({
			where: { email: "ada@example.com" },
			data: expect.objectContaining({ followUp: false, remindAt: null, unsubscribedAt: expect.any(Date) }),
		});
	});
});

describe("runAssessmentLeadRetention", () => {
	it("sends each due reminder once and deletes rows older than two years", async () => {
		const now = new Date("2027-01-01T00:00:00Z");
		mockDb.assessmentLead.findMany.mockResolvedValue([{ id: LEAD_ID, email: "ada@example.com", score: 45, band: "Emerging" }]);
		mockDb.assessmentLead.deleteMany.mockResolvedValue({ count: 2 });
		const out = await runAssessmentLeadRetention({ now });
		expect(mockDb.assessmentLead.findMany.mock.calls[0][0].where).toEqual({ remindAt: { lte: now }, remindedAt: null, unsubscribedAt: null });
		expect(mockDb.assessmentLead.update).toHaveBeenCalledWith({ where: { id: LEAD_ID }, data: { remindedAt: now } });
		expect(mockSend.mock.calls[0][0].subject).toMatch(/retake/i);
		expect(mockDb.assessmentLead.deleteMany).toHaveBeenCalledWith({ where: { createdAt: { lt: new Date("2025-01-01T00:00:00Z") } } });
		expect(out).toEqual({ assessmentRemindersSent: 1, assessmentLeadsDeleted: 2 });
	});
});
