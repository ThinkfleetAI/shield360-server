/**
 * @jest-environment node
 *
 * SHIELD: evidence packages — the report model's Controls table. A control
 * that does not apply shows no "days met" percentage (a dash), because "0%"
 * reads as a control that failed every day; an applicable control keeps its
 * percentage, even when it is 0.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));

import getMessage from "@/constants/messages";
import { buildReportModel, cellText } from "@/lib/platform/governance/evidence-package/report-model";
import { sampleReportInput } from "../../../../../../test-support/evidence-package";

const m = getMessage();
const DAYS_MET = m.EVIDENCE_REPORT_CONTROL_HEADERS.indexOf("Days met");

function controlsTable(input = sampleReportInput()) {
	const section = buildReportModel(input).sections.find((s) => s.id === "controls");
	return new Map((section?.table?.rows ?? []).map((row) => [cellText(row[0]), row]));
}

describe("evidence report model: days met", () => {
	it("shows a dash, not 0%, for a control whose status is not applicable", () => {
		const input = sampleReportInput();
		const control = input.controls!.controls.find((c) => c.status === "not_applicable")!;
		const history = input.history!.controls.find((h) => h.controlId === control.controlId)!;
		history.summary = { ...history.summary, met: 0, gap: 0, notApplicable: history.summary.recorded, metPercent: 0 };
		expect(cellText(controlsTable(input).get(control.controlId)![DAYS_MET])).toBe(m.EVIDENCE_REPORT_NOT_APPLICABLE_PERCENT);
	});

	it("shows a dash for a control the Statement of Applicability excludes", () => {
		const input = sampleReportInput();
		const excluded = input.soa.find((e) => e.applicability === "not_applicable")!;
		expect(cellText(controlsTable(input).get(excluded.controlId)![DAYS_MET])).toBe(m.EVIDENCE_REPORT_NOT_APPLICABLE_PERCENT);
	});

	it("shows a dash when every recorded day was not applicable", () => {
		const input = sampleReportInput();
		const control = input.controls!.controls.find((c, i) => c.status === "met" && input.soa[i].applicability === "applicable")!;
		const history = input.history!.controls.find((h) => h.controlId === control.controlId)!;
		history.summary = { ...history.summary, recorded: 10, notRecorded: 81, met: 0, gap: 0, noEvidence: 0, notApplicable: 10, metPercent: 0 };
		expect(cellText(controlsTable(input).get(control.controlId)![DAYS_MET])).toBe(m.EVIDENCE_REPORT_NOT_APPLICABLE_PERCENT);
	});

	it("keeps the percentage for an applicable control, including 0%", () => {
		const input = sampleReportInput();
		const control = input.controls!.controls.find((c, i) => c.status === "gap" && input.soa[i].applicability === "applicable")!;
		const history = input.history!.controls.find((h) => h.controlId === control.controlId)!;
		history.summary = { ...history.summary, met: 0, gap: history.summary.recorded, notApplicable: 0, metPercent: 0 };
		expect(cellText(controlsTable(input).get(control.controlId)![DAYS_MET])).toBe("0%");
		const met = input.controls!.controls.find((c, i) => c.status === "met" && input.soa[i].applicability === "applicable")!;
		const metHistory = input.history!.controls.find((h) => h.controlId === met.controlId)!;
		expect(cellText(controlsTable(input).get(met.controlId)![DAYS_MET])).toBe(`${metHistory.summary.metPercent}%`);
	});
});

describe("evidence report model: the audit table", () => {
	it("lists each label once, adding up the actions that read the same", () => {
		const input = sampleReportInput();
		input.audit.actions = [
			{ action: "risk.update", count: 1 },
			{ action: "governance.risks.update", count: 2 },
			{ action: "risk.create", count: 1 },
		] as typeof input.audit.actions;
		const rows = (buildReportModel(input).sections.find((s) => s.id === "audit-log")?.table?.rows ?? []).map((r) => [cellText(r[0]), cellText(r[1])]);
		expect(rows.filter(([label]) => label === "Updated a risk")).toEqual([["Updated a risk", "3"]]);
		expect(rows[0]).toEqual(["Updated a risk", "3"]);
	});
});
