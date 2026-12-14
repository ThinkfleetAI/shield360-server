/**
 * @jest-environment jsdom
 *
 * SHIELD: Compliance → Controls — control status history: the timeline (one
 * cell per day, a day without a snapshot drawn as not recorded and never as
 * met), the period summary, and the page's history states: loading, nothing
 * recorded yet (history starts when the feature shipped), recorded since a
 * day, and a failed load with a retry.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
	useSearchParams: () => new URLSearchParams("framework=eu_ai_act&period=7d"),
	usePathname: () => "/compliance/controls",
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn(), loading: jest.fn() } }));

type Reply = { body: any } | { pending: true };
let routes: Record<string, Reply> = {};
const mockCalls: string[] = [];
jest.mock("@/utils/api", () => ({
	getRequestHeaders: () => ({}),
	getData: jest.fn(async ({ url, method }: { url: string; method?: string }) => {
		mockCalls.push(String(url));
		const reply = routes[`${method || "POST"} ${String(url).split("?")[0]}`] || { body: { err: "Not found" } };
		if ("pending" in reply) return new Promise(() => undefined);
		return reply.body;
	}),
}));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import Controls from "@/components/(playground)/compliance/controls";
import { ControlHistorySummaryLine, ControlTimeline } from "@/components/(playground)/compliance/control-timeline";
import getMessage from "@/constants/messages";
import { buildControlsReport } from "@/lib/platform/governance/controls/evaluate";
import { controlHistory, historyRangeForPeriod, type ControlDay } from "@/lib/platform/governance/controls/history-model";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { goodEvidence } from "../../../../test-support/controls-evidence";

const m = getMessage();
const day = (d: string, status: ControlDay["status"]): ControlDay => ({ day: d, status, checks: { met: 0, gap: 0, no_evidence: 0, not_applicable: 0 }, reasons: [] });

describe("ControlTimeline", () => {
	it("draws one cell per day, with days without a snapshot as not recorded", () => {
		const history = controlHistory("Art. 9", "2026-10-01", "2026-10-05", [day("2026-10-01", "met"), day("2026-10-03", "gap"), day("2026-10-04", "no_evidence")]);
		render(<ControlTimeline controlId="Art. 9" from="2026-10-01" to="2026-10-05" history={history} />);
		const strip = screen.getByRole("img");
		const cells = Array.from(strip.querySelectorAll("[data-status]"));
		expect(cells.map((c) => c.getAttribute("data-status"))).toEqual(["met", "not_recorded", "gap", "no_evidence", "not_recorded"]);
		expect(cells[1].getAttribute("title")).toContain(m.CONTROLS_HISTORY_STATUS_LABELS.not_recorded);
		expect(strip.getAttribute("aria-label")).toContain("Art. 9");
	});

	it("draws every day as not recorded when there is no history at all", () => {
		render(<ControlTimeline controlId="Art. 9" from="2026-10-01" to="2026-10-07" />);
		const statuses = Array.from(screen.getByRole("img").querySelectorAll("[data-status]")).map((c) => c.getAttribute("data-status"));
		expect(statuses).toEqual(Array(7).fill("not_recorded"));
	});

	it("summarizes the period: met share of days, gap days, first and last gap, days not recorded", () => {
		const history = controlHistory("Art. 9", "2026-10-01", "2026-10-04", [day("2026-10-01", "gap"), day("2026-10-02", "met"), day("2026-10-03", "gap")]);
		render(<ControlHistorySummaryLine history={history} />);
		const text = document.body.textContent || "";
		expect(text).toContain(m.CONTROLS_HISTORY_SUMMARY(25, 2));
		expect(text).toContain("first gap");
		expect(text).toContain(m.CONTROLS_HISTORY_NOT_RECORDED(1));
	});
});

describe("Controls → daily history", () => {
	const report = () => buildControlsReport(goodEvidence(), "7d", "eu_ai_act", []);
	const range = historyRangeForPeriod("7d");

	beforeEach(() => {
		(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
			if (selector === getPingStatus) return "success";
			if (selector === getCurrentProject) return { id: "proj_a" };
			return "production";
		});
		routes = { "GET /api/governance/controls": { body: { data: report() } } };
		mockCalls.length = 0;
	});

	it("asks for the selected framework over the period's days, ending yesterday", async () => {
		routes["GET /api/governance/controls/history"] = { pending: true };
		render(<Controls />);
		expect(await screen.findByText(m.CONTROLS_HISTORY_LOADING)).toBeTruthy();
		const call = mockCalls.find((u) => u.startsWith("/api/governance/controls/history"))!;
		expect(call).toContain("framework=eu_ai_act");
		expect(call).toContain(`from=${range.from}`);
		expect(call).toContain(`to=${range.to}`);
	});

	it("says history starts when the feature shipped, and shows every day as not recorded", async () => {
		const controls = report().framework.controls.map((c) => controlHistory(c.controlId, range.from, range.to, []));
		routes["GET /api/governance/controls/history"] = { body: { data: { framework: "eu_ai_act", ...range, firstRecordedDay: null, presenceWindowDays: 7, breachWindowDays: 1, retentionDays: 1096, controls } } };
		render(<Controls />);
		expect(await screen.findByText(m.CONTROLS_HISTORY_EMPTY)).toBeTruthy();
		const first = report().framework.controls[0].controlId;
		const statuses = Array.from(screen.getByTestId(`control-timeline-${first}`).querySelectorAll("[data-status]")).map((c) => c.getAttribute("data-status"));
		expect(statuses).toEqual(Array(7).fill("not_recorded"));
		expect(screen.getAllByText(new RegExp(m.CONTROLS_HISTORY_SUMMARY(0, 0).replace(/[.*+?^${}()|[\]\\%]/g, "\\$&"))).length).toBeGreaterThan(0);
	});

	it("shows each control's timeline and since when history was recorded", async () => {
		const first = report().framework.controls[0].controlId;
		const controls = report().framework.controls.map((c) =>
			controlHistory(c.controlId, range.from, range.to, c.controlId === first ? [day(range.from, "gap"), day(range.to, "met")] : [day(range.to, "met")])
		);
		routes["GET /api/governance/controls/history"] = { body: { data: { framework: "eu_ai_act", ...range, firstRecordedDay: range.from, presenceWindowDays: 7, breachWindowDays: 1, retentionDays: 1096, controls } } };
		render(<Controls />);
		await waitFor(() => expect(screen.getByTestId(`control-timeline-${first}`)).toBeTruthy());
		expect(document.body.textContent).toContain("History has been recorded since");
		const statuses = Array.from(screen.getByTestId(`control-timeline-${first}`).querySelectorAll("[data-status]")).map((c) => c.getAttribute("data-status"));
		expect(statuses[0]).toBe("gap");
		expect(statuses[6]).toBe("met");
		expect(statuses.slice(1, 6)).toEqual(Array(5).fill("not_recorded"));
	});

	it("says when the history could not be loaded, and tries again", async () => {
		routes["GET /api/governance/controls/history"] = { body: { err: "Operation failed!" } };
		render(<Controls />);
		expect(await screen.findByText(m.CONTROLS_HISTORY_FAILED)).toBeTruthy();
		// The controls themselves still show.
		expect(screen.getByText(m.CONTROLS_PANEL_TITLE(report().framework.name, report().framework.controls.length))).toBeTruthy();
		const before = mockCalls.filter((u) => u.startsWith("/api/governance/controls/history")).length;
		const retry = screen.getAllByRole("button", { name: m.CONTROLS_RETRY }).at(-1)!;
		fireEvent.click(retry);
		await waitFor(() => expect(mockCalls.filter((u) => u.startsWith("/api/governance/controls/history")).length).toBe(before + 1));
	});
});
