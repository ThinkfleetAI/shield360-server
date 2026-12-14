/** @jest-environment node */
// SHIELD: gated demo — the public form endpoint.
const mockCreateLead = jest.fn();
const mockNotice = jest.fn();
const mockConsume = jest.fn();
jest.mock("@/lib/demo/leads", () => ({
	...jest.requireActual("@/lib/demo/leads"),
	createDemoLead: (...a: unknown[]) => mockCreateLead(...a),
}));
jest.mock("@/lib/mail/demo-leads", () => ({ sendDemoLeadNotice: (...a: unknown[]) => mockNotice(...a) }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: (...a: unknown[]) => mockConsume(...a) }) }));
const mockSignedTour = jest.fn();
jest.mock("@/lib/demo/videos", () => ({ signedTour: (...a: unknown[]) => mockSignedTour(...a) }));

import { OPTIONS, POST } from "@/app/api/demo/leads/route";

const saved = { ...process.env };
const form = { name: "Ada Lovelace", email: "ada@example.com", company: "Analytical Engines", role: "compliance", consent: true };

function post(body: unknown, origin = "https://shield360.ai") {
	return POST(
		new Request("https://app.example.com/api/demo/leads", {
			method: "POST",
			headers: { "content-type": "application/json", origin },
			body: typeof body === "string" ? body : JSON.stringify(body),
		})
	);
}

beforeEach(() => {
	jest.clearAllMocks();
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_DEMO_ORGANISATION_ID = "demoorg_northwind01";
	process.env.SHIELD360_DEMO_USER_ID = "demouser_northwind01";
	process.env.NEXTAUTH_URL = "https://app.example.com";
	mockConsume.mockResolvedValue({ allowed: true, remaining: 4, resetMs: 1000 });
	mockCreateLead.mockResolvedValue({ id: "lead-1", pass: "pass-0123456789abcdefgh", expiresAt: new Date("2026-11-02T00:00:00Z") });
	mockNotice.mockResolvedValue(true);
	mockSignedTour.mockResolvedValue({ video: "https://media.example/full.mp4?sig", captions: "https://media.example/full.vtt?sig", expiresAt: "2026-10-26T20:00:00.000Z" });
});
afterAll(() => {
	process.env = saved;
});

describe("POST /api/demo/leads", () => {
	it("keeps the lead, tells sales, and returns the demo link and tour", async () => {
		const res = await post(form);
		expect(res.status).toBe(201);
		expect(await res.json()).toEqual({
			demoUrl: "https://app.example.com/demo?pass=pass-0123456789abcdefgh",
			track: "compliance",
			expiresAt: "2026-11-02T00:00:00.000Z",
			tour: { video: "https://media.example/full.mp4?sig", captions: "https://media.example/full.vtt?sig", expiresAt: "2026-10-26T20:00:00.000Z" },
		});
		expect(mockSignedTour).toHaveBeenCalledWith("compliance");
		expect(mockNotice).toHaveBeenCalledWith(expect.objectContaining({ email: "ada@example.com", company: "Analytical Engines" }));
		expect(res.headers.get("access-control-allow-origin")).toBe("https://shield360.ai");
	});

	it("answers 400 for malformed JSON and an incomplete form", async () => {
		expect((await post("{not json")).status).toBe(400);
		expect((await post({ ...form, name: "" })).status).toBe(400);
		expect(mockCreateLead).not.toHaveBeenCalled();
	});

	it("asks for a work email and for consent", async () => {
		const personal = await post({ ...form, email: "ada@gmail.com" });
		expect(personal.status).toBe(422);
		expect((await personal.json()).code).toBe("work-email");
		expect((await post({ ...form, consent: false })).status).toBe(422);
		expect(mockCreateLead).not.toHaveBeenCalled();
	});

	it("tells a bot it worked and keeps nothing", async () => {
		const res = await post({ ...form, website: "http://spam.example" });
		expect(res.status).toBe(202);
		expect(mockCreateLead).not.toHaveBeenCalled();
		expect(mockNotice).not.toHaveBeenCalled();
	});

	it("limits each address", async () => {
		mockConsume.mockResolvedValue({ allowed: false, remaining: 0, resetMs: 30_000 });
		const res = await post(form);
		expect(res.status).toBe(429);
		expect(res.headers.get("retry-after")).toBe("30");
		expect(mockCreateLead).not.toHaveBeenCalled();
	});

	it("refuses other sites, without opening CORS to them", async () => {
		const res = await post(form, "https://evil.example");
		expect(res.status).toBe(403);
		expect(res.headers.get("access-control-allow-origin")).toBeNull();
		expect(mockCreateLead).not.toHaveBeenCalled();
		const preflight = await OPTIONS(new Request("https://app.example.com/api/demo/leads", { method: "OPTIONS", headers: { origin: "https://www.shield360.ai" } }));
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-origin")).toBe("https://www.shield360.ai");
	});

	it("is not there without a demo", async () => {
		delete process.env.SHIELD360_DEMO_ORGANISATION_ID;
		expect((await post(form)).status).toBe(404);
	});

	it("still keeps the lead when the tour cannot be signed", async () => {
		mockSignedTour.mockRejectedValueOnce(new Error("no credentials"));
		const res = await post(form);
		expect(res.status).toBe(201);
		expect((await res.json()).tour).toBeNull();
		expect(mockCreateLead).toHaveBeenCalled();
	});
});
