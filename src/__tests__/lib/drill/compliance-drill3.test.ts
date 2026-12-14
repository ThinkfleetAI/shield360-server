/**
 * @jest-environment node
 *
 * SHIELD: drill-down (drill3) — the filters Compliance's tiles now set are
 * validated, and each keeps exactly what its tile counts.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));

import { parseAuditFilters } from "@/lib/platform/compliance/audit-log";
import { parseFindingFilters } from "@/lib/platform/governance/findings/input";
import { filterFindings } from "@/lib/platform/governance/findings/view";
import { filterRisks, parseRiskFilters } from "@/lib/platform/governance/risk";
import { interactionWhere, parseInteractionFilters } from "@/lib/platform/compliance/ai-interactions";

describe("Compliance drill filters", () => {
	it("the audit log opens one record by a well-formed id only (C10)", () => {
		expect(parseAuditFilters({ id: "ckabc123" }).id).toBe("ckabc123");
		expect(parseAuditFilters({ id: "x' OR 1=1" }).id).toBeUndefined();
		expect(parseAuditFilters({ outcome: "failed" }).outcome).toBe("failed");
	});

	it("findings narrow to the open ones or those awaiting review (C14)", () => {
		expect(parseFindingFilters(new URLSearchParams("stage=live"))[1]?.stage).toBe("live");
		expect(parseFindingFilters(new URLSearchParams("stage=bogus"))[0]).toBeTruthy();
		const rows = [
			{ status: "open", reviewDue: false },
			{ status: "action_done", reviewDue: true },
			{ status: "closed", reviewDue: false },
			{ status: "accepted", reviewDue: false },
		].map((r, i) => ({ id: String(i), severity: "high", owner: "", framework: "", controlIds: [], overdue: false, ...r })) as never[];
		const base = { status: null, severity: null, owner: null, control: null, framework: null, overdue: false };
		expect(filterFindings(rows, { ...base, stage: "live" }).map((f: { id: string }) => f.id)).toEqual(["0", "1"]);
		expect(filterFindings(rows, { ...base, stage: "review_due" }).map((f: { id: string }) => f.id)).toEqual(["1"]);
	});

	it("risks narrow to high or critical, and to overdue reviews (C14)", () => {
		const [, f] = parseRiskFilters(new URLSearchParams("level=high_plus&review=overdue"));
		expect(f).toEqual({ level: "high_plus", review: "overdue" });
		expect(parseRiskFilters(new URLSearchParams("review=soon"))[0]).toBeTruthy();
		const risks = [
			{ level: "critical", reviewDate: "2020-01-01" },
			{ level: "high", reviewDate: "2999-01-01" },
			{ level: "low", reviewDate: "2020-01-01" },
		].map((r, i) => ({ id: String(i), status: "open", source: "manual", owner: "", assetKeys: [], title: "", description: "", category: "privacy", ...r })) as never[];
		expect(filterRisks(risks, { level: "high_plus" }).map((r: { id: string }) => r.id)).toEqual(["0", "1"]);
		expect(filterRisks(risks, { review: "overdue" }).map((r: { id: string }) => r.id)).toEqual(["0", "2"]);
	});

	it("AI interactions narrow to sensitive and unsent ones (C11)", () => {
		const f = parseInteractionFilters({ sensitive: true, notSent: true });
		expect(f).toMatchObject({ sensitive: true, notSent: true });
		expect(parseInteractionFilters({ sensitive: "yes" }).sensitive).toBeUndefined();
		const where = interactionWhere("cfg_a", { start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-11-02T00:00:00Z") }, f);
		expect(where).toContain("kinds != ''");
		expect(where).toContain("sent = 0");
	});
});
