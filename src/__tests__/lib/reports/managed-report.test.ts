/**
 * @jest-environment node
 *
 * SHIELD: managed tiers — the monthly managed service report's sections by
 * tier (Watch: AI spend, risk, findings; Guard: + attacks, virtual-patch
 * coverage, top attackers; Guard+: + compliance evidence, quarterly review),
 * a part that could not be read saying so, the response-target statistics,
 * addresses shortened for readers who may not see them, and the report
 * center accepting the new type.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { buildManagedReportModel, TIER_SECTIONS, type ManagedReportData } from "@/lib/reports/managed/managed-report";
import { actionStats, findingStats, maskAddress } from "@/lib/reports/managed/gather";
import { parseGenerateInput, REPORT_TYPE_MODULES } from "@/lib/reports/center/types";
import type { ReportSection } from "@/lib/platform/governance/evidence-package/report-model";

const NOW = new Date("2026-11-23T12:00:00Z");
const section = (id: string): ReportSection => ({ id, title: id, summary: null, table: null, list: null, footnote: null });
const findings = findingStats(
	[
		{ severity: "critical", createdAt: new Date("2026-11-01T10:00:00Z"), dueAt: new Date("2026-11-01T10:30:00Z"), firstResponseAt: new Date("2026-11-01T10:20:00Z"), resolvedAt: new Date("2026-11-01T14:00:00Z") },
		{ severity: "high", createdAt: new Date("2026-11-02T10:00:00Z"), dueAt: new Date("2026-11-02T14:00:00Z"), firstResponseAt: new Date("2026-11-02T15:00:00Z"), resolvedAt: null },
		{ severity: "low", createdAt: new Date("2026-11-03T10:00:00Z"), dueAt: null, firstResponseAt: null, resolvedAt: null },
	],
	{ open: 2, acknowledged: 0, overdueNow: 1 }
);
const actions = actionStats([
	{ status: "executed", source: "request", decidedAt: NOW },
	{ status: "declined", source: "request", decidedAt: NOW },
	{ status: "reverted", source: "playbook", decidedAt: NOW },
]);

const data = (tier: ManagedReportData["tier"], over: Partial<ManagedReportData> = {}): ManagedReportData => ({
	tier,
	providerName: "Shield360 Managed Services",
	organisationName: "Acme",
	environmentName: "Shop / production",
	period: { key: "2026-10", start: new Date("2026-10-01"), end: new Date("2026-11-01") },
	generatedAt: NOW,
	spendSections: [section("summary"), section("spend"), section("shadow-ai"), section("seats"), section("data-protection")],
	findings,
	actions,
	attacks: { blocked: 12, challenged: 3, alerted: 4 },
	posture: { cves: { open: 5, kev: 1, critical: 1, high: 2, unprotected: 1, monitor: 1, block: 2, upgradeOnly: 1 }, alerts: { critical: 1, warning: 2, info: 0, raised: 9 } } as never,
	attackers: [{ target: "203.0.113.0/24", actions: 7, lastAction: "2026-10-30T10:00:00.000Z" }],
	evidence: { auditEvents: 400, approvals: 3, declines: 1, undos: 1, playbooksActive: 2 },
	quarter: { findings, actions },
	...over,
});
const top = (model: { sections: ReportSection[] }) => model.sections.map((s) => s.id).filter((id) => !id.startsWith("ai-spend-risk-"));

describe("sections by tier", () => {
	it("Watch: AI spend, risk and findings", () => {
		expect(top(buildManagedReportModel(data("watch")))).toEqual(TIER_SECTIONS.watch);
	});

	it("Guard: plus attacks, virtual-patch coverage and top attackers", () => {
		expect(top(buildManagedReportModel(data("guard")))).toEqual(["summary", "ai-spend-risk", "findings", "attacks", "virtual-patching", "top-attackers"]);
	});

	it("Guard+: plus compliance evidence and the quarterly review", () => {
		expect(top(buildManagedReportModel(data("guard_plus")))).toEqual(TIER_SECTIONS.guard_plus);
	});

	it("keeps only the AI spend and risk sections of that report", () => {
		const ids = buildManagedReportModel(data("watch")).sections.map((s) => s.id).filter((id) => id.startsWith("ai-spend-risk-"));
		expect(ids).toEqual(["ai-spend-risk-spend", "ai-spend-risk-shadow-ai", "ai-spend-risk-data-protection"]);
	});

	it("says when a part could not be read rather than reading as zero", () => {
		const model = buildManagedReportModel(data("guard_plus", { spendSections: null, posture: null, attackers: null, evidence: null, quarter: null }));
		for (const id of ["ai-spend-risk", "virtual-patching", "top-attackers", "compliance-evidence", "quarterly-review"]) {
			expect(model.sections.find((s) => s.id === id)?.summary).toBe("This part could not be read for this report.");
		}
		expect(model.title).toContain("Guard+");
		expect(model.packageId).toBe("managed-guard_plus-2026-10");
	});
});

describe("the statistics", () => {
	it("count findings, targets met and medians", () => {
		expect(findings).toMatchObject({ opened: { critical: 1, high: 1, low: 1, medium: 0, info: 0 }, withTarget: 2, metTarget: 1, medianResponseMinutes: 160, resolved: 1, medianResolveMinutes: 240, overdueNow: 1 });
		expect(actions).toMatchObject({ requested: 2, executed: 2, declined: 1, reverted: 1, playbookRuns: 1 });
	});

	it("shorten addresses to their network", () => {
		expect(maskAddress("203.0.113.7")).toBe("203.0.113.0/24");
		expect(maskAddress("2001:db8:1:2::5")).toBe("2001:db8:1::/48");
	});
});

describe("the report center", () => {
	it("accepts the managed report with a period, and needs no module", () => {
		expect(parseGenerateInput({ type: "managed_monthly", period: "month", month: "2026-10" })[1]).toEqual({ type: "managed_monthly", period: "month", month: "2026-10" });
		expect(parseGenerateInput({ type: "managed_monthly", period: "year" })[0]).not.toBeNull();
		expect(REPORT_TYPE_MODULES.managed_monthly).toBe("core");
	});
});
