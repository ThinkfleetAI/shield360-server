/** @jest-environment node */
// SHIELD: compliance toolkit — the form's rules and the signed links.
const mockSignedUrl = jest.fn();
jest.mock("@aws-sdk/s3-request-presigner", () => ({ getSignedUrl: (...a: unknown[]) => mockSignedUrl(...a) }));

import { parseToolkitLead, toolkitLeadsPerHour } from "@/lib/toolkit/leads";
import { resetToolkitClients, signedToolkits, TOOLKIT_LINK_SECONDS } from "@/lib/toolkit/files";

const valid = { name: "Ada Lovelace", email: "Ada@Example.com", company: "Analytical Mutual", role: "actuarial", kit: "iso-42001", consent: true };

describe("parseToolkitLead", () => {
	it("keeps a valid form, lower-casing the email", () => {
		expect(parseToolkitLead({ ...valid, source: "newsletter" })).toEqual({
			ok: true,
			value: { name: "Ada Lovelace", email: "ada@example.com", company: "Analytical Mutual", role: "actuarial", kits: ["iso-42001"], source: "newsletter" },
		});
	});

	it("turns both into the two kits", () => {
		const parsed = parseToolkitLead({ ...valid, kit: "both" });
		expect(parsed.ok && parsed.value.kits).toEqual(["naic", "iso-42001"]);
	});

	it("refuses what the form should not send", () => {
		expect(parseToolkitLead(null)).toEqual({ ok: false, reason: "invalid" });
		expect(parseToolkitLead([])).toEqual({ ok: false, reason: "invalid" });
		expect(parseToolkitLead({ ...valid, kit: undefined })).toEqual({ ok: false, reason: "invalid" });
		expect(parseToolkitLead({ ...valid, role: "ceo" })).toEqual({ ok: false, reason: "invalid" });
		expect(parseToolkitLead({ ...valid, name: "x".repeat(121) })).toEqual({ ok: false, reason: "invalid" });
		expect(parseToolkitLead({ ...valid, consent: "yes" })).toEqual({ ok: false, reason: "consent" });
		expect(parseToolkitLead({ ...valid, email: "ada@yahoo.com" })).toEqual({ ok: false, reason: "work-email" });
		expect(parseToolkitLead({ ...valid, website: "x" })).toEqual({ ok: false, reason: "spam" });
	});

	it("strips control characters so nothing reaches the email headers", () => {
		const parsed = parseToolkitLead({ ...valid, company: "Evil\r\nBcc: x@y.z" });
		expect(parsed.ok && parsed.value.company).toBe("Evil Bcc: x@y.z");
	});

	it("reads the per-address limit, falling back to 5", () => {
		expect(toolkitLeadsPerHour({})).toBe(5);
		expect(toolkitLeadsPerHour({ SHIELD360_TOOLKIT_LEADS_PER_IP_PER_HOUR: "12" })).toBe(12);
		expect(toolkitLeadsPerHour({ SHIELD360_TOOLKIT_LEADS_PER_IP_PER_HOUR: "-1" })).toBe(5);
	});
});

describe("signedToolkits", () => {
	beforeEach(() => {
		resetToolkitClients();
		mockSignedUrl.mockReset();
		mockSignedUrl.mockImplementation(async (_client: unknown, command: { input: { Bucket: string; Key: string } }) => `https://s3.example/${command.input.Bucket}/${command.input.Key}?sig`);
	});

	it("is off without a bucket", async () => {
		expect(await signedToolkits(["naic"], {})).toBeNull();
		expect(mockSignedUrl).not.toHaveBeenCalled();
	});

	it("signs each kit under toolkits/ for an hour", async () => {
		const now = new Date("2026-10-29T12:00:00Z");
		const links = await signedToolkits(["naic", "iso-42001"], { SHIELD360_TOOLKIT_BUCKET: "media" }, now);
		expect(links).toEqual([
			{ kit: "naic", file: "shield360-naic-ai-toolkit.zip", url: "https://s3.example/media/toolkits/shield360-naic-ai-toolkit.zip?sig", expiresAt: "2026-10-29T13:00:00.000Z" },
			{ kit: "iso-42001", file: "shield360-iso-42001-toolkit.zip", url: "https://s3.example/media/toolkits/shield360-iso-42001-toolkit.zip?sig", expiresAt: "2026-10-29T13:00:00.000Z" },
		]);
		expect(mockSignedUrl.mock.calls[0][2]).toEqual({ expiresIn: TOOLKIT_LINK_SECONDS });
	});
});
