/**
 * @jest-environment node
 *
 * SHIELD: the shield360.ai assessment on the server — the result code is
 * scored the way the page scores it, input is validated before anything is
 * sent, emails carry only text built from the validated result, and
 * unsubscribe links are bound to their row.
 */
import { parseResultCode } from "@/lib/platform/assessment/result";
import { assessmentCorsHeaders, assessmentEnabled, normaliseEmail, parseReportRequest } from "@/lib/platform/assessment/request";
import { renderLeadNotification, renderReminderEmail, renderReportEmail, unsubscribeLink, unsubscribeToken, verifyUnsubscribeToken } from "@/lib/platform/assessment/email";

const ENV = { SHIELD360_ASSESSMENT_SECRET: "test-secret-value", NEXTAUTH_URL: "https://app.example.com" };
// Role "s"; Visibility all 3s, Cost all 0s, Keys "Not sure" x3, Data 2s, Audit 1s, Policy 3,3,0.
const CODE = "s333000999222111330";

function headers(values: Record<string, string>) {
	return { headers: new Headers(values) };
}

describe("parseResultCode", () => {
	it("scores each area and the overall the way the page does", () => {
		const r = parseResultCode(CODE)!;
		expect(r.role).toBe("Security");
		expect(r.areas.map((a) => a.score)).toEqual([100, 0, 0, 67, 33, 67]);
		expect(r.overall).toBe(45);
		expect(r.band).toBe("Emerging");
		expect(r.unsure).toBe(3);
		// Ties keep page order: Cost before Keys.
		expect(r.weakest).toEqual(["Cost and attribution", "Keys and access", "Audit and evidence"]);
	});

	it("bands at the page's thresholds", () => {
		expect(parseResultCode("-" + "3".repeat(18))!.band).toBe("Governed");
		expect(parseResultCode("-" + "2".repeat(18))!.band).toBe("Managed");
		expect(parseResultCode("-" + "1".repeat(18))!.band).toBe("Ad hoc");
		expect(parseResultCode("-" + "9".repeat(18))!.role).toBeNull();
	});

	it.each([undefined, 42, "", "s33300099922211133", "s3330009992221113300", "z333000999222111330", "s333000999222111334", "s33300099922211133<"])(
		"refuses %p",
		(value) => expect(parseResultCode(value)).toBeNull()
	);
});

describe("parseReportRequest", () => {
	it("accepts a complete request and normalizes the address", () => {
		const parsed = parseReportRequest({ email: "  Ada@Example.COM ", company: " Acme\r\nLtd ", result: CODE, followUp: true, remind: true })!;
		expect(parsed.bot).toBe(false);
		expect(parsed.request).toMatchObject({ email: "ada@example.com", company: "Acme Ltd", followUp: true, remind: true });
	});

	it("treats consent as given only when it is literally true", () => {
		const parsed = parseReportRequest({ email: "a@b.co", result: CODE, followUp: "true", remind: 1 })!;
		expect(parsed.request.followUp).toBe(false);
		expect(parsed.request.remind).toBe(false);
	});

	it("flags a filled honeypot", () => {
		expect(parseReportRequest({ email: "a@b.co", result: CODE, website: "http://spam" })!.bot).toBe(true);
	});

	it.each([null, [], "x", { email: "a@b.co" }, { result: CODE }, { email: "not-an-email", result: CODE }, { email: "a@b.co", result: CODE, company: 7 }])(
		"refuses %p",
		(body) => expect(parseReportRequest(body)).toBeNull()
	);

	it("refuses addresses that could inject headers or are too long", () => {
		expect(normaliseEmail("a@b.co\r\nBcc: x@y.z")).toBeNull();
		expect(normaliseEmail(`${"a".repeat(250)}@b.co`)).toBeNull();
		expect(normaliseEmail("Name <a@b.co>")).toBeNull();
	});
});

describe("origins", () => {
	it("is off without configured origins", () => {
		expect(assessmentEnabled({})).toBe(false);
		expect(assessmentCorsHeaders(headers({ origin: "https://shield360.ai" }), {})).toBeNull();
	});

	it("answers CORS only for a configured origin, without credentials", () => {
		const env = { SHIELD360_ASSESSMENT_ORIGINS: "https://shield360.ai/, http://localhost:8080" };
		expect(assessmentEnabled(env)).toBe(true);
		const cors = assessmentCorsHeaders(headers({ origin: "https://shield360.ai" }), env)!;
		expect(cors["Access-Control-Allow-Origin"]).toBe("https://shield360.ai");
		expect(cors).not.toHaveProperty("Access-Control-Allow-Credentials");
		expect(assessmentCorsHeaders(headers({ origin: "https://evil.example" }), env)).toBeNull();
		expect(assessmentCorsHeaders(headers({}), env)).toBeNull();
	});
});

describe("unsubscribe tokens", () => {
	it("verifies only the token made for that id", () => {
		const token = unsubscribeToken("lead_a", ENV)!;
		expect(verifyUnsubscribeToken("lead_a", token, ENV)).toBe(true);
		expect(verifyUnsubscribeToken("lead_b", token, ENV)).toBe(false);
		expect(verifyUnsubscribeToken("lead_a", token.slice(1), ENV)).toBe(false);
		expect(verifyUnsubscribeToken("lead_a", undefined, ENV)).toBe(false);
	});

	it("makes no link without a secret", () => {
		expect(unsubscribeLink("lead_a", { NEXTAUTH_URL: "https://app.example.com" })).toBeNull();
		expect(unsubscribeLink("lead_a", ENV)).toMatch(/^https:\/\/app\.example\.com\/api\/assessment\/unsubscribe\?id=lead_a&t=/);
	});
});

describe("emails", () => {
	const result = parseResultCode(CODE)!;

	it("sends the report with the plan for the three weakest areas and a link that rebuilds it", () => {
		const message = renderReportEmail({ to: "ada@example.com", result, remind: true, unsubscribe: "https://app.example.com/u" }, ENV);
		expect(message.to).toEqual(["ada@example.com"]);
		expect(message.subject).toContain("45/100");
		expect(message.text).toContain(`https://shield360.ai/assessment.html#r=${CODE}`);
		expect(message.text).toContain("Cost and attribution");
		expect(message.text).toContain("Week 1: list every API key");
		expect(message.text).not.toContain("Week 1: ask finance for every AI vendor"); // Visibility is strongest
		expect(message.text).toContain("90 days");
		expect(message.html).toContain('href="https://app.example.com/u"');
	});

	it("escapes the company in the lead note and says when follow-up was not agreed", () => {
		const message = renderLeadNotification({ to: ["sales@example.com"], email: "ada@example.com", company: "<script>x</script>", result, followUp: false, remind: false });
		expect(message.html).not.toContain("<script>");
		expect(message.html).toContain("&lt;script&gt;");
		expect(message.text).toContain("did NOT agree to be contacted");
	});

	it("reminds with the earlier score and a way out", () => {
		const message = renderReminderEmail({ to: "ada@example.com", overall: 45, band: "Emerging", unsubscribe: "https://app.example.com/u" });
		expect(message.text).toContain("45 out of 100");
		expect(message.text).toContain("https://app.example.com/u");
	});
});
