/**
 * @jest-environment jsdom
 *
 * SHIELD: the last demo polish — counts read in the singular when there is
 * one; an undecided control says so instead of "Met 0% of days"; a website
 * reads as its product's name; a person's page is headed by their name.
 */
const directoryState: { data?: unknown } = {};
jest.mock("@/utils/hooks/useFetchWrapper", () => () => ({ fireRequest: jest.fn(), isLoading: false, isFetched: true, error: null, ...directoryState }));

import { render, screen } from "@testing-library/react";
import { ControlHistorySummaryLine } from "@/components/(playground)/compliance/control-timeline";
import DirectoryCard from "@/components/(playground)/collector/directory-card";
import getMessage from "@/constants/messages";
import { assetDisplayName } from "@/lib/platform/governance/inventory/display";
import type { ControlHistory } from "@/lib/platform/governance/controls/history-model";

const m = getMessage();

describe("counts of one", () => {
	it("are singular", () => {
		expect(m.VISIBILITY_WEEK_SHOWING(1, 1)).toBe("Showing 1 of 1 machine, busiest first");
		expect(m.VISIBILITY_WEEK_SHOWING(2, 3)).toBe("Showing 2 of 3 machines, busiest first");
		expect(m.SPEND_REPORT_SHOWING_COUNT(1, 1, m.SPEND_REPORT_PLURAL_MACHINES)).toBe("Showing 1 of 1 computer");
		expect(m.SPEND_REPORT_SHOWING_COUNT(1, 1, m.SPEND_REPORT_PLURAL_PEOPLE)).toBe("Showing 1 of 1 person");
		expect(m.SPEND_REPORT_SHOWING_COUNT(10, 40, m.SPEND_REPORT_PLURAL_PEOPLE)).toBe("Showing 10 of 40 people");
		expect(m.SPEND_REPORT_SHOWING_MATCHING(1, 1, m.SPEND_REPORT_PLURAL_TOOLS)).toBe("Showing 1 of 1 matching tool");
		expect(m.AGENT_ACCESS_REVIEW_ISSUE["unused-tools"]("GitHub", ["merge_pr"])).toBe("Never called merge_pr on GitHub. Remove it from the grant.");
		expect(m.AGENT_ACCESS_REVIEW_ISSUE["unused-tools"]("GitHub", ["merge_pr", "delete_branch"])).toContain("Remove them from the grant.");
	});
});

describe("an undecided control's history", () => {
	const history: ControlHistory = {
		controlId: "A.10.4",
		days: [],
		summary: { days: 30, recorded: 30, notRecorded: 0, met: 0, gap: 0, noEvidence: 30, notApplicable: 0, metPercent: 0, firstGap: null, lastGap: null },
	} as unknown as ControlHistory;

	it("says Undecided, not Met 0% of days", () => {
		render(<ControlHistorySummaryLine history={history} applicability="undecided" />);
		expect(screen.getByTestId("control-history-undecided").textContent).toBe(m.SOA_APPLICABILITY_LABELS.undecided);
		expect(screen.queryByText(/Met 0%/)).toBeNull();
	});

	it("keeps the summary once it applies", () => {
		render(<ControlHistorySummaryLine history={history} applicability="applicable" />);
		expect(screen.queryByTestId("control-history-undecided")).toBeNull();
	});
});

describe("names on screen", () => {
	it("reads a website as its product", () => {
		expect(assetDisplayName({ key: "tool:lechat", type: "tool", name: "lechat" })).toBe("Le Chat");
		expect(assetDisplayName({ key: "tool:notebooklm", type: "tool", name: "notebooklm" })).toBe("NotebookLM");
		expect(assetDisplayName({ key: "tool:granola", type: "tool", name: "Granola" })).toBe("Granola");
		expect(assetDisplayName({ key: "vendor:vercel", type: "vendor", name: "vercel" })).toBe("Vercel");
	});

	it("hands a person's directory name to the page, for its heading", () => {
		directoryState.data = {
			connected: true,
			devices: [],
			person: { displayName: "Ben Dunmore", upn: "ben.dunmore@northwind-demo.example", email: "", source: "entra_id", match: "account", enabled: true, department: "", jobTitle: "", managerName: "", office: "", employeeId: "" },
		};
		const named = jest.fn();
		render(<DirectoryCard kind="person" name="ben.dunmore" onDisplayName={named} />);
		expect(named).toHaveBeenLastCalledWith("Ben Dunmore");
	});
});
