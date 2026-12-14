/**
 * @jest-environment node
 *
 * The AI spend & risk report's builder: every section from fixture data,
 * people pseudonymised unless the reader may see them, the "connect your
 * vendors" note when no billing connector exists, a section that could not be
 * read said so rather than shown as zeros, recommendations that follow fixed
 * rules in a fixed order, and both renderers drawing the same model.
 */
import { buildAiSpendRiskModel, kindName } from "@/lib/reports/ai-spend-risk/model";
import { recommend } from "@/lib/reports/ai-spend-risk/recommendations";
import { renderAiSpendRiskHtml, renderAiSpendRiskPdf, reportFileName } from "@/lib/reports/ai-spend-risk/render";
import type { AiSpendRiskData } from "@/lib/reports/ai-spend-risk/types";
import { cellText, type ReportModel } from "@/lib/platform/governance/evidence-package/report-model";

const money = (v: number) => `$${v.toFixed(2)}`;

const { reportFixture } = require("../../../fixtures/ai-spend-risk-data");
const fixture = (overrides: Partial<AiSpendRiskData> = {}): AiSpendRiskData => reportFixture(overrides);

const text = (model: ReportModel) =>
	JSON.stringify([model.title, model.subtitle, model.details, model.footer, model.sections.map((s) => [s.title, s.summary, s.footnote, s.list, s.table?.headers, s.table?.rows.map((r) => r.map(cellText))])]);

describe("the report model", () => {
	it("has every section, in order, with the cover's facts", () => {
		const { model } = buildAiSpendRiskModel(fixture(), { showPeople: false });
		expect(model.sections.map((s) => s.id)).toEqual([
			"summary",
			"spend",
			"spend-tools",
			"spend-models",
			"spend-teams",
			"top-spenders",
			"reconciliation",
			"seats",
			"tools",
			"shadow-ai",
			"accounts",
			"data-protection",
			"prompt-injection",
			"budgets",
			"coverage",
			"recommendations",
			"analyst",
			"about",
		]);
		const details = Object.fromEntries(model.details.map((d) => [d.label, d.value]));
		expect(details.Organization).toBe("Acme Ltd");
		expect(details.Environment).toBe("Acme / production");
		expect(details.Period).toContain("Calendar month");
		expect(details.Period).toContain("October 2026");
		expect(details["AI spend"]).toBe("$12,500.00");
		expect(details["Change on the previous period"]).toBe("+38.9%");
		expect(details.Generated).toBe("2026-11-02 06:43 UTC");
		expect(model.kicker).toContain("Shield360");
		expect(model.footer).toContain("Shield360");
		expect(model.footer).toContain("Acme Ltd");
		expect(model.footer).toContain("2026-10-01 to 2026-10-31");
	});

	it("puts the top five findings in the executive summary, most important first", () => {
		const { model, recommendations } = buildAiSpendRiskModel(fixture(), { showPeople: false });
		const summary = model.sections.find((s) => s.id === "summary")!;
		expect(summary.table!.rows).toHaveLength(5);
		expect(summary.table!.rows.map((r) => cellText(r[0]))).toEqual(recommendations.slice(0, 5).map((r) => r.finding));
		expect(cellText(summary.table!.rows[0][1])).toBe("High");
		expect(summary.summary).toContain("$12,500.00");
		expect(summary.summary).toContain("+38.9%");
	});

	it("pseudonymizes people unless the reader may see them", () => {
		const hidden = text(buildAiSpendRiskModel(fixture(), { showPeople: false }).model);
		expect(hidden).not.toContain("ana.lopez");
		expect(hidden).not.toContain("bo.chen");
		expect(hidden).not.toContain("Ana Lopez");
		expect(hidden).toContain("Person 1");
		expect(hidden).toContain("Person 2");
		expect(hidden).toContain("Budget on a person (1)");
		// Teams and tools are not people.
		expect(hidden).toContain("Engineering");

		const named = text(buildAiSpendRiskModel(fixture(), { showPeople: true }).model);
		expect(named).toContain("ana.lopez");
		expect(named).toContain("Ana Lopez's agents");
		expect(named).not.toContain("Person 1");
	});

	it("asks for the vendors' admin keys when no billing connector exists", () => {
		const data = fixture({ reconciliation: { ...fixture().reconciliation!, connected: false, byVendor: [] } });
		const { model, recommendations } = buildAiSpendRiskModel(data, { showPeople: false });
		const section = model.sections.find((s) => s.id === "reconciliation")!;
		expect(section.summary).toMatch(/OpenAI and Anthropic admin keys/);
		expect(section.table).toBeNull();
		expect(recommendations.map((r) => r.id)).toContain("vendors_not_connected");
		expect(recommendations.map((r) => r.id)).not.toContain("variance");
	});

	it("says a section could not be read rather than showing zeros, and leaves the analyst out when there is none", () => {
		const data = fixture({ spend: null, accounts: null, narrative: null, coverage: null });
		const { model } = buildAiSpendRiskModel(data, { showPeople: false });
		for (const id of ["spend", "accounts", "coverage"]) {
			expect(model.sections.find((s) => s.id === id)!.summary).toMatch(/could not be read/);
		}
		expect(model.sections.some((s) => s.id === "analyst")).toBe(false);
		expect(model.sections.some((s) => s.id === "top-spenders")).toBe(false);
	});

	it("writes counts by kind for data protection and prompt injection, never content", () => {
		const { model } = buildAiSpendRiskModel(fixture(), { showPeople: false });
		const data = model.sections.find((s) => s.id === "data-protection")!;
		expect(data.table!.rows.map((r) => r.map(cellText))).toEqual([["Api key", "20", "10"]]);
		expect(data.footnote).toMatch(/No prompt, response, file or detected value/);
		expect(kindName("credit-card")).toBe("Credit card");
	});
});

describe("recommendations", () => {
	it("follow fixed rules in a fixed order, the same every time", () => {
		const ids = recommend(fixture(), money).map((r) => r.id);
		expect(ids).toEqual(recommend(fixture(), money).map((r) => r.id));
		expect(ids).toEqual([
			"personal_accounts",
			"rejected_in_use",
			"guard_off",
			"data_protection",
			"prompt_injection",
			"budgets",
			"unapproved_tools",
			"shadow_ai",
			"idle_seats",
			"unassigned_seats",
			"spend_rise",
			"variance",
			"silent_collectors",
			"unpriced",
		]);
	});

	it("turn idle seats into reclaiming them, with the monthly waste", () => {
		const idle = recommend(fixture(), money).find((r) => r.id === "idle_seats")!;
		expect(idle.finding).toContain("8 seats");
		expect(idle.finding).toContain("$240.00 a month");
		expect(idle.action).toMatch(/Reclaim/);
		expect(idle.priority).toBe("medium");
	});

	it("say nothing for a quiet environment, and ask for a budget and coverage when there are none", () => {
		const quiet = fixture({
			spend: { ...fixture().spend!, previousTotal: 12000, unpricedResponses: 0 },
			reconciliation: { ...fixture().reconciliation!, api: { actual: 5000, estimate: 4990, variance: 10, variancePct: 0.002 } },
			seats: { products: [], idleSeats: 0, idleMonthlyCost: 0, unassignedSeatCost: 0 },
			tools: { ...fixture().tools!, notApproved: 0, rejectedInUse: 0, unapproved: [], shadow: [] },
			accounts: { ...fixture().accounts!, personal: 0, otherOrg: 0, riskPeople: 0, riskMachines: 0, byTool: [] },
			dataProtection: { ...fixture().dataProtection!, events: 0, blocked: 0, redacted: 0, warned: 0, warnedSent: 0, byKind: [] },
			injection: { events: 0, blocked: 0, warned: 0, unenforced: 0, byCategory: [] },
			budgets: [],
			coverage: { machines: { enrolled: 0, reporting: 0 }, browsers: { enrolled: 0, reporting: 0 }, proxies: { enrolled: 0, reporting: 0 }, silent: 0, stale: 0, guardOn: true },
		});
		expect(recommend(quiet, money).map((r) => [r.id, r.priority])).toEqual([
			["no_coverage", "high"],
			["no_budgets", "low"],
		]);
	});
});

describe("the files", () => {
	it("draws a PDF with page numbers and an HTML page from the same model, escaping what it is given", async () => {
		const data = fixture({ organisationName: "Acme <script>alert(1)</script>" });
		const { model } = buildAiSpendRiskModel(data, { showPeople: false });
		const html = renderAiSpendRiskHtml(model);
		expect(html).toContain("<!doctype html>");
		expect(html).toContain("Shield360 · AI spend &amp; risk report");
		expect(html).not.toContain("<script>alert(1)</script>");
		expect(html).toContain("&lt;script&gt;");
		for (const section of model.sections) expect(html).toContain(`id="${section.id}"`);

		const pdf = Buffer.from(await renderAiSpendRiskPdf(model, data.generatedAt));
		expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
		expect(pdf.length).toBeGreaterThan(2_000);
		expect(reportFileName(data, "pdf")).toBe("shield360-ai-spend-risk_2026-10.pdf");
	});
});
