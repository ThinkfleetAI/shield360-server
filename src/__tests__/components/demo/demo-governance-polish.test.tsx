/**
 * @jest-environment jsdom
 *
 * SHIELD: demo governance polish — the read-only demo's actions are visible
 * but disabled with a "Read-only demo" tooltip; the vault is left out of the
 * demo; unknown addresses get Shield360's own 404; a control that does not
 * apply says so instead of "Met 0% of days"; a rejected asset is asked about
 * again ("Request re-review"); an impact assessment edit lists the sections
 * it changed and a workflow step lists none.
 */
import { render, screen } from "@testing-library/react";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import DemoGate from "@/components/(playground)/demo/demo-gate";
import { DemoProvider } from "@/components/(playground)/demo/demo-banner";
import { ControlHistorySummaryLine } from "@/components/(playground)/compliance/control-timeline";
import { RequestApprovalLink } from "@/components/(playground)/compliance/ai-request-form";
import { changedSections } from "@/components/(playground)/compliance/impact-assessment-parts";
import { effectivenessText, eventHeadline } from "@/components/(playground)/compliance/findings";
import NotFound from "@/app/not-found";
import { SIDEBAR_ITEMS_V2 } from "@/constants/sidebar-v2";
import getMessage from "@/constants/messages";
import { isDemoHiddenRoute } from "@/lib/demo/hidden-routes";
import type { ControlHistory } from "@/lib/platform/governance/controls/history-model";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));

const m = getMessage();
const inDemo = (node: React.ReactNode) => <DemoProvider snapshot={{ signUpUrl: "https://example.test/sign-up" }}>{node}</DemoProvider>;

describe("read-only demo actions", () => {
	it("are shown disabled with a tooltip in the demo", () => {
		const click = jest.fn();
		render(
			inDemo(
				<DemoReadOnly>
					<button type="button" onClick={click}>
						Approve
					</button>
				</DemoReadOnly>
			)
		);
		const button = screen.getByRole("button", { name: "Approve" });
		expect(button).toHaveProperty("disabled", true);
		expect(screen.getByTestId("demo-read-only").getAttribute("title")).toBe(m.DEMO_READ_ONLY_HINT);
		button.click();
		expect(click).not.toHaveBeenCalled();
	});

	it("are unchanged outside the demo", () => {
		render(
			<DemoReadOnly>
				<button type="button">Approve</button>
			</DemoReadOnly>
		);
		expect(screen.getByRole("button", { name: "Approve" })).toHaveProperty("disabled", false);
		expect(screen.queryByTestId("demo-read-only")).toBeNull();
	});
});

describe("the vault and unknown pages", () => {
	type Item = { link?: string; hiddenInDemo?: boolean; children?: Item[]; groups?: { children: Item[] }[] };
	const flat = (items: Item[]): Item[] => items.flatMap((i) => [i, ...flat(i.children || []), ...flat((i.groups || []).flatMap((g) => g.children))]);

	it("leaves the vault out of the demo with the friendly notice", () => {
		expect(isDemoHiddenRoute("/vault")).toBe(true);
		expect(flat(SIDEBAR_ITEMS_V2 as unknown as Item[]).find((i) => i.link === "/vault")?.hiddenInDemo).toBe(true);
		render(inDemo(<DemoGate feature="vault">vault page</DemoGate>));
		expect(screen.getByTestId("demo-unavailable-vault").textContent).toContain(m.DEMO_VAULT_TITLE);
		expect(screen.queryByText("vault page")).toBeNull();
	});

	it("shows Shield360's 404 with a way home", () => {
		render(<NotFound />);
		expect(screen.getByText(m.NOT_FOUND_TITLE)).toBeTruthy();
		expect(screen.getByRole("link", { name: m.NOT_FOUND_HOME }).getAttribute("href")).toBe("/home");
		expect(screen.queryByText(/Bug or Feature/)).toBeNull();
	});
});

describe("controls history line", () => {
	const history = (summary: Partial<ControlHistory["summary"]>): ControlHistory =>
		({
			controlId: "A.7.4",
			days: [],
			summary: { days: 30, recorded: 30, notRecorded: 0, met: 0, gap: 0, noEvidence: 0, notApplicable: 0, metPercent: 0, firstGap: null, lastGap: null, ...summary },
		}) as ControlHistory;

	it("says Not applicable for a control that never applied, not Met 0% of days", () => {
		render(<ControlHistorySummaryLine history={history({ notApplicable: 30 })} />);
		expect(screen.getByText(m.CONTROLS_HISTORY_NOT_APPLICABLE)).toBeTruthy();
		expect(screen.queryByText(/Met 0%/)).toBeNull();
	});

	it("keeps the percentage for a control that applied", () => {
		render(<ControlHistorySummaryLine history={history({ met: 30, metPercent: 100 })} />);
		expect(screen.getByText(new RegExp(m.CONTROLS_HISTORY_SUMMARY(100, 0).replace(/[.*+?^${}()|[\]\\%]/g, "\\$&")))).toBeTruthy();
	});
});

describe("asking about an asset", () => {
	it("asks for re-review of a rejected asset, and approval of one nobody approved", () => {
		const { rerender } = render(<RequestApprovalLink asset={{ key: "tool:v0", type: "tool", name: "v0", vendor: "vercel", status: "rejected" }} />);
		expect(screen.getByTestId("request-approval").textContent).toContain(m.INTAKE_UI_REQUEST_REREVIEW);
		rerender(<RequestApprovalLink asset={{ key: "tool:granola", type: "tool", name: "Granola", vendor: "granola", status: "not_approved" }} />);
		expect(screen.getByTestId("request-approval").textContent).toContain(m.INTAKE_UI_REQUEST_APPROVAL);
	});
});

describe("findings timeline", () => {
	const event = (patch: Record<string, unknown>) => ({ id: "e", action: "contain", fromStatus: "open", toStatus: "contained", changed: ["containment"], basis: null, actorUserId: "u1", at: "2026-10-01T10:00:00.000Z", ...patch }) as never;
	const names = { u1: "Ben Kestrel", u2: "Grace Whitlow" };

	it("says each step as done and by whom", () => {
		expect(eventHeadline(event({}), names)).toBe("Contained by Ben Kestrel");
		expect(eventHeadline(event({ action: "close", toStatus: "closed" }), names)).toBe("Closed by Ben Kestrel");
		expect(eventHeadline(event({ actorUserId: null }), names)).toBe(m.FINDING_EVENT_DONE.contain);
		expect(eventHeadline(event({ actorUserId: "gone" }), names)).toBe(`${m.FINDING_EVENT_DONE.contain} by ${m.FINDING_PERSON_UNRESOLVED}`);
		expect(eventHeadline(event({ action: "verify_effectiveness", basis: "manual", toStatus: "action_planned", actorUserId: "u2" }), names)).toBe("Judged not effective by Grace Whitlow");
	});

	it("names who judged a corrective action effective", () => {
		const finding = { effectivenessBasis: "manual", events: [event({ action: "verify_effectiveness", basis: "manual", toStatus: "effectiveness_verified", actorUserId: "u2" })] } as never;
		expect(effectivenessText(finding, names)).toBe(m.FINDING_EFFECTIVENESS_JUDGED_BY("Grace Whitlow", true));
		expect(effectivenessText({ effectivenessBasis: "history", events: [] } as never, names)).toBe(m.FINDING_EFFECTIVENESS_BASIS_LABELS.history);
	});
});

describe("impact assessment timeline", () => {
	it("lists the sections an edit changed, and nothing for a step or internal fields", () => {
		expect(changedSections("update", ["purpose", "harms", "updatedAt"])).toEqual([m.IMPACT_SECTION_NAMES.purpose, m.IMPACT_SECTION_NAMES.harms]);
		expect(changedSections("approve", ["approvedAt", "nextReviewDate", "factsFrozenAt"])).toEqual([]);
		expect(changedSections("create", ["carriedFrom"])).toEqual([]);
	});
});
