/** @jest-environment jsdom */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { InvestigationTabs } from "@/components/(playground)/investigation-detail/investigation-detail";
import * as en from "@/constants/messages/en";
import type { InvestigationBundle } from "@/lib/investigation/shared";

// SHIELD: investigation detail pages — the three tabs: the template with its
// edited marks and edit form, real next-step links and in-place controls,
// the timeline's filters, and the evidence grid's search, columns and export
// (never offered to a provider's staff).

jest.mock("next/navigation", () => ({ useRouter: () => ({ replace: jest.fn() }), usePathname: () => "/x", useSearchParams: () => new URLSearchParams() }));
jest.mock("@/components/(playground)/detections/edge-block-button", () => ({ __esModule: true, default: ({ address }: { address: string }) => <button type="button">block {address}</button> }));
jest.mock("@/components/(playground)/alerts/parts", () => ({
	SELECT_CLASSES: "",
	alertsApi: jest.fn(),
	useAlertsData: jest.fn(),
	Loading: () => null,
	Failed: () => null,
	Forbidden: () => null,
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const bundle = (over: Partial<InvestigationBundle> = {}): InvestigationBundle => ({
	source: "alert",
	id: "alert1",
	title: "Too many denied requests",
	severity: "critical",
	status: { label: "Firing", tone: "danger" },
	facts: [{ key: "kind", label: "Kind", value: "detection.match" }],
	template: {
		what: { text: "Generated what" },
		where: { entities: [{ kind: "ip", value: "203.0.113.7", href: "/security/investigate?ip=203.0.113.7" }] },
		when: { firstSeen: "2026-12-01T00:00:00.000Z", lastSeen: "2026-12-01T00:10:00.000Z" },
		why: { text: "Generated why", severity: "critical" },
		how: { layer: "detection_rule", ruleId: "rule1", ruleName: null, ruleHref: "/rule-engine/detections/rule1", text: "Generated how" },
		next: {
			expected: [{ key: "maintenance_window", label: "Add a maintenance window", href: "/alerts/maintenance" }],
			notExpected: [{ key: "block_ip", label: "Block this address at Edge", inline: { kind: "block_address", address: "203.0.113.7" } }],
		},
		harden: { items: [{ text: "Route these alerts", href: "/alerts/routing" }] },
	},
	edits: { why: { field: "why", value: "Analyst why", editedByUserId: "u1", editedByName: "Ana", editedAt: "2026-12-01T01:00:00.000Z" } },
	timeline: [
		{ id: "1", at: "2026-12-01T00:00:00.000Z", category: "automation", actor: { type: "system", name: null }, title: "Alert raised" },
		{ id: "2", at: "2026-12-01T00:05:00.000Z", category: "status", actor: { type: "person", name: "ana@example.com" }, title: "Acknowledged" },
	],
	evidence: {
		columns: [
			{ key: "at", label: "Time", time: true },
			{ key: "name", label: "What" },
			{ key: "rule", label: "Rule", visible: false },
		],
		rows: [
			{ id: "r1", values: { at: "2026-12-01T00:00:00.000Z", name: "GET /login", rule: "942100" }, href: "/logs?x=1", hrefLabel: "Open logs" },
			{ id: "r2", values: { at: "2026-12-01T00:01:00.000Z", name: "POST /orders", rule: null }, href: null },
		],
		truncated: false,
		note: null,
	},
	advisory: null,
	canEdit: true,
	viewer: { provider: false },
	listHref: "/alerts",
	...over,
});

function renderTabs(over: Partial<InvestigationBundle> = {}, tab: "details" | "timeline" | "evidence" = "details", onSaveEdit = jest.fn(async () => ({}))) {
	const onTab = jest.fn();
	render(<InvestigationTabs bundle={bundle(over)} tab={tab} onTab={onTab} onSaveEdit={onSaveEdit} reload={jest.fn()} />);
	return { onTab, onSaveEdit };
}

describe("details", () => {
	it("shows the key facts, the edited text with who edited it, and real next steps", () => {
		const { onTab } = renderTabs();
		expect(screen.getByText("Too many denied requests")).toBeTruthy();
		expect(screen.getByText("Analyst why")).toBeTruthy();
		expect(screen.queryByText("Generated why")).toBeNull();
		expect(screen.getByTestId("investigation-edited-why").textContent).toContain("Ana");
		expect(screen.getByText("Add a maintenance window").closest("a")?.getAttribute("href")).toBe("/alerts/maintenance");
		expect(screen.getByText("block 203.0.113.7")).toBeTruthy();
		fireEvent.click(screen.getByRole("tab", { name: /Timeline/ }));
		expect(onTab).toHaveBeenCalledWith("timeline");
	});

	it("edits a section and reverts to the generated text", async () => {
		const { onSaveEdit } = renderTabs();
		const what = screen.getByTestId("investigation-section-what");
		fireEvent.click(within(what).getByText(en.INVT_EDIT));
		const box = within(what).getByRole("textbox");
		expect((box as HTMLTextAreaElement).value).toBe("Generated what");
		fireEvent.change(box, { target: { value: "Analyst what" } });
		await act(async () => {
			fireEvent.click(within(what).getByText(en.INVT_SAVE));
		});
		expect(onSaveEdit).toHaveBeenCalledWith("what", "Analyst what");
		await act(async () => {
			fireEvent.click(within(screen.getByTestId("investigation-section-why")).getByText(en.INVT_REVERT));
		});
		expect(onSaveEdit).toHaveBeenCalledWith("why", "");
	});

	it("offers no editing to a reader", () => {
		renderTabs({ canEdit: false });
		expect(screen.queryByText(en.INVT_EDIT)).toBeNull();
		expect(screen.queryByText(en.INVT_REVERT)).toBeNull();
		expect(screen.getByText(en.INVT_READ_ONLY)).toBeTruthy();
	});
});

describe("timeline", () => {
	it("is newest first and filters by kind", () => {
		renderTabs({}, "timeline");
		const titles = () => screen.getAllByTestId("investigation-timeline-entry").map((li) => li.textContent);
		expect(titles()[0]).toContain("Acknowledged");
		fireEvent.click(screen.getByRole("button", { name: /Automated/ }));
		expect(titles()).toHaveLength(1);
		expect(titles()[0]).toContain("Alert raised");
	});
});

describe("evidence", () => {
	it("searches, picks columns and links each row", () => {
		renderTabs({}, "evidence");
		expect(screen.getAllByTestId("investigation-evidence-row")).toHaveLength(2);
		expect(screen.queryByText("942100")).toBeNull();
		fireEvent.change(screen.getByLabelText(en.INVT_EVIDENCE_SEARCH), { target: { value: "orders" } });
		expect(screen.getAllByTestId("investigation-evidence-row")).toHaveLength(1);
		fireEvent.change(screen.getByLabelText(en.INVT_EVIDENCE_SEARCH), { target: { value: "" } });
		expect(screen.getByText("Open logs").closest("a")?.getAttribute("href")).toBe("/logs?x=1");
		expect(screen.getByText(en.INVT_EVIDENCE_EXPORT)).toBeTruthy();
	});

	it("offers no export to a provider's staff", () => {
		renderTabs({ viewer: { provider: true } }, "evidence");
		expect(screen.queryByText(en.INVT_EVIDENCE_EXPORT)).toBeNull();
	});

	it("says when there is nothing", () => {
		renderTabs({ evidence: { columns: [], rows: [], truncated: false, note: null } }, "evidence");
		expect(screen.getByText(en.INVT_EVIDENCE_EMPTY)).toBeTruthy();
	});
});
