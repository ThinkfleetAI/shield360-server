/** @jest-environment node */
// SHIELD: gated demo — a demo pass exchanged for signed tour links.
const mockPassValid = jest.fn();
const mockSignedTour = jest.fn();
const mockConsume = jest.fn();
jest.mock("@/lib/demo/leads", () => ({
	...jest.requireActual("@/lib/demo/leads"),
	demoPassValid: (...a: unknown[]) => mockPassValid(...a),
}));
jest.mock("@/lib/demo/videos", () => ({
	...jest.requireActual("@/lib/demo/videos"),
	signedTour: (...a: unknown[]) => mockSignedTour(...a),
}));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: (...a: unknown[]) => mockConsume(...a) }) }));
jest.mock("server-only", () => ({}));

import { OPTIONS, POST } from "@/app/api/demo/video/route";

const saved = { ...process.env };
const tour = { video: "https://media.example/security.mp4?sig", captions: "https://media.example/security.vtt?sig", expiresAt: "2026-10-26T20:00:00.000Z" };

function post(body: unknown, origin = "https://shield360.ai") {
	return POST(
		new Request("https://app.example.com/api/demo/video", {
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
	mockConsume.mockResolvedValue({ allowed: true, remaining: 59, resetMs: 1000 });
	mockPassValid.mockResolvedValue(true);
	mockSignedTour.mockResolvedValue(tour);
});
afterAll(() => {
	process.env = saved;
});

describe("POST /api/demo/video", () => {
	it("gives a valid pass fresh links to the tour it asks for", async () => {
		const res = await post({ pass: "pass-0123456789abcdefgh", tour: "security" });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(tour);
		expect(mockPassValid).toHaveBeenCalledWith("pass-0123456789abcdefgh");
		expect(mockSignedTour).toHaveBeenCalledWith("security");
		expect(res.headers.get("access-control-allow-origin")).toBe("https://shield360.ai");
	});

	it("refuses without a valid pass, and signs nothing", async () => {
		mockPassValid.mockResolvedValue(false);
		const res = await post({ pass: "expired-0123456789abcdef", tour: "full" });
		expect(res.status).toBe(403);
		expect((await res.json()).code).toBe("pass");
		expect(mockSignedTour).not.toHaveBeenCalled();
	});

	it("answers 400 for malformed JSON, an unknown tour or a missing pass", async () => {
		expect((await post("{not json")).status).toBe(400);
		expect((await post({ pass: "pass-0123456789abcdefgh", tour: "teaser-of-everything" })).status).toBe(400);
		expect((await post({ tour: "full" })).status).toBe(400);
		expect(mockPassValid).not.toHaveBeenCalled();
	});

	it("refuses other sites' browsers", async () => {
		const res = await post({ pass: "pass-0123456789abcdefgh", tour: "full" }, "https://elsewhere.example");
		expect(res.status).toBe(403);
		expect(mockPassValid).not.toHaveBeenCalled();
	});

	it("is limited per address", async () => {
		mockConsume.mockResolvedValue({ allowed: false, remaining: 0, resetMs: 30_000 });
		const res = await post({ pass: "pass-0123456789abcdefgh", tour: "full" });
		expect(res.status).toBe(429);
		expect(res.headers.get("retry-after")).toBe("30");
	});

	it("says so when no video bucket is configured", async () => {
		mockSignedTour.mockResolvedValue(null);
		expect((await post({ pass: "pass-0123456789abcdefgh", tour: "full" })).status).toBe(503);
	});

	it("is off with the demo off", async () => {
		delete process.env.SHIELD360_DEMO_ORGANISATION_ID;
		expect((await post({ pass: "pass-0123456789abcdefgh", tour: "full" })).status).toBe(404);
	});

	it("answers the browser's preflight for the marketing site", async () => {
		const res = await OPTIONS(new Request("https://app.example.com/api/demo/video", { method: "OPTIONS", headers: { origin: "https://shield360.ai" } }));
		expect(res.status).toBe(204);
		expect(res.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS");
	});
});
