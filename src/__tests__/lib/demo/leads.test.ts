/** @jest-environment node */
// SHIELD: gated demo — what the form may send, and how demo passes work.
const mockCreate = jest.fn();
const mockFindUnique = jest.fn();
const mockUpdate = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		demoLead: {
			create: (...a: unknown[]) => mockCreate(...a),
			findUnique: (...a: unknown[]) => mockFindUnique(...a),
			update: (...a: unknown[]) => mockUpdate(...a),
		},
	},
}));

import { createDemoLead, demoLink, demoPassValid, hashPass, isWorkEmail, parseDemoLead, passDays } from "@/lib/demo/leads";

const valid = { name: "Ada Lovelace", email: "Ada@Example.com", company: "Analytical Engines", role: "security", consent: true };

describe("who can ask for the demo", () => {
	it("wants a work email", () => {
		expect(isWorkEmail("ada@example.com")).toBe(true);
		expect(isWorkEmail("ada@gmail.com")).toBe(false);
		expect(isWorkEmail("ada@outlook.com")).toBe(false);
		expect(isWorkEmail("not an email")).toBe(false);
		expect(isWorkEmail("ada@localhost")).toBe(false);
	});

	it("accepts a complete form, lower-casing the email", () => {
		expect(parseDemoLead({ ...valid, teamSize: "51-200", source: "linkedin" })).toEqual({
			ok: true,
			value: { name: "Ada Lovelace", email: "ada@example.com", company: "Analytical Engines", role: "security", teamSize: "51-200", source: "linkedin" },
		});
	});

	it("says why a form is refused", () => {
		expect(parseDemoLead(null)).toEqual({ ok: false, reason: "invalid" });
		expect(parseDemoLead([])).toEqual({ ok: false, reason: "invalid" });
		expect(parseDemoLead({ ...valid, consent: false })).toEqual({ ok: false, reason: "consent" });
		expect(parseDemoLead({ ...valid, role: "ceo" })).toEqual({ ok: false, reason: "invalid" });
		expect(parseDemoLead({ ...valid, name: "x".repeat(121) })).toEqual({ ok: false, reason: "invalid" });
		expect(parseDemoLead({ ...valid, email: "ada@gmail.com" })).toEqual({ ok: false, reason: "work-email" });
		expect(parseDemoLead({ ...valid, website: "http://spam.example" })).toEqual({ ok: false, reason: "spam" });
	});

	it("keeps control characters out of what lands in the email", () => {
		const parsed = parseDemoLead({ ...valid, company: "Evil\r\nBcc: x@y.z" });
		expect(parsed.ok && parsed.value.company).toBe("Evil Bcc: x@y.z");
	});
});

describe("demo passes", () => {
	it("stores only the pass's hash, and the link carries the pass", async () => {
		mockCreate.mockImplementation(async ({ data }: { data: { passHash: string; expiresAt: Date } }) => ({ id: "lead-1", expiresAt: data.expiresAt }));
		const now = new Date("2026-10-26T12:00:00Z");
		const lead = await createDemoLead(
			{ name: "Ada", email: "ada@example.com", company: "AE", role: "security", teamSize: null, source: null },
			{},
			now
		);
		const stored = mockCreate.mock.calls[0][0].data;
		expect(stored.passHash).toBe(hashPass(lead.pass));
		expect(JSON.stringify(stored)).not.toContain(lead.pass);
		expect(lead.expiresAt.toISOString()).toBe("2026-11-02T12:00:00.000Z");
		expect(demoLink(lead.pass, "https://app.example.com/")).toBe(`https://app.example.com/demo?pass=${lead.pass}`);
	});

	it("lasts seven days unless configured, within reason", () => {
		expect(passDays({})).toBe(7);
		expect(passDays({ SHIELD360_DEMO_PASS_DAYS: "14" })).toBe(14);
		expect(passDays({ SHIELD360_DEMO_PASS_DAYS: "0" })).toBe(7);
		expect(passDays({ SHIELD360_DEMO_PASS_DAYS: "365" })).toBe(7);
	});

	it("checks a pass for a tour without counting it as a demo visit", async () => {
		const now = new Date("2026-10-26T12:00:00Z");
		mockFindUnique.mockResolvedValueOnce({ expiresAt: new Date("2026-11-02T12:00:00Z") });
		expect(await demoPassValid("pass-0123456789abcdefgh", now)).toBe(true);
		expect(mockFindUnique.mock.calls[0][0].where).toEqual({ passHash: hashPass("pass-0123456789abcdefgh") });
		mockFindUnique.mockResolvedValueOnce({ expiresAt: new Date("2026-10-25T12:00:00Z") });
		expect(await demoPassValid("pass-0123456789abcdefgh", now)).toBe(false);
		mockFindUnique.mockResolvedValueOnce(null);
		expect(await demoPassValid("pass-0123456789abcdefgh", now)).toBe(false);
		expect(await demoPassValid("short", now)).toBe(false);
		expect(await demoPassValid(undefined, now)).toBe(false);
		expect(mockFindUnique).toHaveBeenCalledTimes(3);
		expect(mockUpdate).not.toHaveBeenCalled();
	});
});
