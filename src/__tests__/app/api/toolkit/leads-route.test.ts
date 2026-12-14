/** @jest-environment node */
// SHIELD: compliance toolkit — the public download form endpoint.
const mockCreateLead = jest.fn();
const mockNotice = jest.fn();
const mockConsume = jest.fn();
const mockSigned = jest.fn();
jest.mock("@/lib/toolkit/leads", () => ({
	...jest.requireActual("@/lib/toolkit/leads"),
	createToolkitLead: (...a: unknown[]) => mockCreateLead(...a),
}));
jest.mock("@/lib/mail/toolkit-leads", () => ({ sendToolkitLeadNotice: (...a: unknown[]) => mockNotice(...a) }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: (...a: unknown[]) => mockConsume(...a) }) }));
jest.mock("@/lib/toolkit/files", () => ({
	...jest.requireActual("@/lib/toolkit/files"),
	signedToolkits: (...a: unknown[]) => mockSigned(...a),
}));

import { OPTIONS, POST } from "@/app/api/toolkit/leads/route";

const saved = { ...process.env };
const form = { name: "Ada Lovelace", email: "ada@example.com", company: "Analytical Mutual", role: "compliance", kit: "both", consent: true, website: "" };
const downloads = [
	{ kit: "naic", file: "shield360-naic-ai-toolkit.zip", url: "https://media.example/naic.zip?sig", expiresAt: "2026-10-29T20:00:00.000Z" },
	{ kit: "iso-42001", file: "shield360-iso-42001-toolkit.zip", url: "https://media.example/iso.zip?sig", expiresAt: "2026-10-29T20:00:00.000Z" },
];

function post(body: unknown, origin = "https://shield360.ai") {
	return POST(
		new Request("https://app.example.com/api/toolkit/leads", {
			method: "POST",
			headers: { "content-type": "application/json", origin },
			body: typeof body === "string" ? body : JSON.stringify(body),
		})
	);
}

beforeEach(() => {
	jest.clearAllMocks();
	process.env.SHIELD360_TOOLKIT_BUCKET = "media-bucket";
	mockConsume.mockResolvedValue({ allowed: true, remaining: 4, resetMs: 1000 });
	mockCreateLead.mockResolvedValue({ id: "lead-1" });
	mockNotice.mockResolvedValue(true);
	mockSigned.mockResolvedValue(downloads);
});
afterAll(() => {
	process.env = saved;
});

describe("POST /api/toolkit/leads", () => {
	it("keeps the lead, tells sales, and returns signed links to both kits", async () => {
		const res = await post({ ...form, source: "linkedin" });
		expect(res.status).toBe(201);
		expect(await res.json()).toEqual({ downloads });
		const lead = { name: "Ada Lovelace", email: "ada@example.com", company: "Analytical Mutual", role: "compliance", kits: ["naic", "iso-42001"], source: "linkedin" };
		expect(mockCreateLead).toHaveBeenCalledWith(lead);
		expect(mockNotice).toHaveBeenCalledWith(lead);
		expect(mockSigned).toHaveBeenCalledWith(["naic", "iso-42001"]);
		expect(res.headers.get("access-control-allow-origin")).toBe("https://shield360.ai");
	});

	it("signs only the kit asked for", async () => {
		await post({ ...form, kit: "naic" });
		expect(mockSigned).toHaveBeenCalledWith(["naic"]);
	});

	it("answers 400 for malformed JSON and an incomplete form", async () => {
		expect((await post("{not json")).status).toBe(400);
		const missing = await post({ ...form, company: "" });
		expect(missing.status).toBe(400);
		expect((await missing.json()).code).toBe("invalid");
		expect((await post({ ...form, kit: "soc2" })).status).toBe(400);
		expect((await post({ ...form, role: "ceo" })).status).toBe(400);
		expect(mockCreateLead).not.toHaveBeenCalled();
	});

	it("asks for a work email and for consent", async () => {
		const personal = await post({ ...form, email: "ada@gmail.com" });
		expect(personal.status).toBe(422);
		expect((await personal.json()).code).toBe("work-email");
		const noConsent = await post({ ...form, consent: false });
		expect(noConsent.status).toBe(422);
		expect((await noConsent.json()).code).toBe("consent");
		expect(mockCreateLead).not.toHaveBeenCalled();
	});

	it("tells a bot it worked and keeps nothing", async () => {
		const res = await post({ ...form, website: "http://spam.example" });
		expect(res.status).toBe(202);
		expect(await res.json()).toEqual({ ok: true });
		expect(mockCreateLead).not.toHaveBeenCalled();
		expect(mockNotice).not.toHaveBeenCalled();
		expect(mockSigned).not.toHaveBeenCalled();
	});

	it("limits each address", async () => {
		mockConsume.mockResolvedValue({ allowed: false, remaining: 0, resetMs: 30_000 });
		const res = await post(form);
		expect(res.status).toBe(429);
		expect((await res.json()).code).toBe("rate-limited");
		expect(res.headers.get("retry-after")).toBe("30");
		expect(mockCreateLead).not.toHaveBeenCalled();
	});

	it("keeps the lead when the limiter fails", async () => {
		mockConsume.mockRejectedValueOnce(new Error("redis down"));
		expect((await post(form)).status).toBe(201);
		expect(mockCreateLead).toHaveBeenCalled();
	});

	it("refuses other sites, without opening CORS to them", async () => {
		const res = await post(form, "https://evil.example");
		expect(res.status).toBe(403);
		expect(res.headers.get("access-control-allow-origin")).toBeNull();
		expect(mockCreateLead).not.toHaveBeenCalled();
		const preflight = await OPTIONS(new Request("https://app.example.com/api/toolkit/leads", { method: "OPTIONS", headers: { origin: "https://www.shield360.ai" } }));
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-origin")).toBe("https://www.shield360.ai");
	});

	it("is not there without a toolkit bucket", async () => {
		delete process.env.SHIELD360_TOOLKIT_BUCKET;
		expect((await post(form)).status).toBe(404);
		expect(mockCreateLead).not.toHaveBeenCalled();
	});

	it("still keeps the lead when the kits cannot be signed", async () => {
		mockSigned.mockRejectedValueOnce(new Error("no credentials"));
		const res = await post(form);
		expect(res.status).toBe(201);
		expect(await res.json()).toEqual({ downloads: [] });
		expect(mockCreateLead).toHaveBeenCalled();
	});
});
