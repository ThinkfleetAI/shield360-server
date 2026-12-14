/**
 * @jest-environment jsdom
 *
 * SHIELD: Reports — the report center page: the report types the plan
 * includes, the generate request each type sends, the history with view and
 * PDF links (no PDF link for a monitoring provider, none at all for a report
 * that names people the reader may not see), and the AI spend & risk page as
 * before for a reader without the report center's permission.
 */

jest.mock("@/utils/hooks/useFetchWrapper", () => {
	const React = require("react");
	function useFakeFetchWrapper() {
		const [data, setData] = React.useState(null);
		return {
			data,
			error: null,
			isLoading: false,
			fireRequest: (args: { url: string; successCb?: (v: unknown) => void; body?: string }) => {
				mockFire(args);
				const response = mockRespond(args);
				if (response) {
					setData(response);
					args.successCb?.(response);
				}
			},
		};
	}
	return { __esModule: true, default: useFakeFetchWrapper };
});
const mockFire = jest.fn();
const mockRespond = jest.fn();
jest.mock("@/store", () => ({ useRootStore: (select: (s: unknown) => unknown) => select({}) }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: () => "success" }));
jest.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("") }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

import { act, fireEvent, render, screen } from "@testing-library/react";
import ReportCenter, { downloadHref, generateBody, viewHref } from "@/components/(playground)/reports/report-center";
import * as m from "@/constants/messages/en";

const view = (over: Record<string, unknown> = {}) => ({
	types: [
		{ type: "ai_spend_risk", available: false },
		{ type: "cve_impact", available: true },
		{ type: "security_posture", available: true },
	],
	history: [
		{ id: "rep1", type: "cve_impact", title: "CVE-2025-29927: impact on your apps", scope: {}, trigger: "cve_impact", named: false, generatedBy: m.RC_GENERATED_BY_SYSTEM, createdAt: "2026-11-20T12:00:00.000Z", canView: true },
		{ id: "rep2", type: "ai_spend_risk", title: "AI spend & risk", scope: {}, trigger: "on_demand", named: true, generatedBy: "Admin", createdAt: "2026-11-19T12:00:00.000Z", canView: false },
	],
	canDownload: true,
	canManage: true,
	...over,
});

function stubFetch(status: number, body: unknown) {
	(global as unknown as { fetch: jest.Mock }).fetch = jest.fn(async () => ({ status, ok: status < 400, json: async () => body }));
}

beforeEach(() => {
	jest.clearAllMocks();
	mockRespond.mockImplementation((args: { url: string }) => (args.url.includes("cve-impact/settings") ? { enabled: true, includeMedium: false, recipients: [], effectiveRecipients: 2, emailAvailable: true, canManage: false, members: null } : null));
});

async function renderCenter() {
	await act(async () => {
		render(<ReportCenter />);
	});
}

describe("the report center", () => {
	it("offers the types the plan includes and lists the history with view and PDF links", async () => {
		stubFetch(200, { data: view() });
		await renderCenter();
		expect(screen.getByText(m.RC_TITLE)).toBeTruthy();
		const options = Array.from(screen.getByLabelText(m.RC_TYPE_LABEL).querySelectorAll("option"));
		expect(options.map((o) => [o.getAttribute("value"), o.disabled])).toEqual([
			["ai_spend_risk", true],
			["cve_impact", false],
			["security_posture", false],
		]);
		const rows = screen.getAllByTestId("report-row");
		expect(rows).toHaveLength(2);
		expect(rows[0].querySelector(`a[href="${viewHref("rep1")}"]`)).toBeTruthy();
		expect(rows[0].querySelector(`a[href="${downloadHref("rep1")}"]`)).toBeTruthy();
		expect(rows[1].textContent).toContain(m.RC_NAMED_FORBIDDEN);
		expect(rows[1].querySelector("a")).toBeNull();
		expect(screen.getByTestId("cve-impact-settings").textContent).toContain(m.CVEI_SETTINGS_ON(false, 2));
	});

	it("shows no PDF link to a monitoring provider", async () => {
		stubFetch(200, { data: view({ canDownload: false }) });
		await renderCenter();
		expect(document.querySelector(`a[href="${downloadHref("rep1")}"]`)).toBeNull();
		expect(screen.getAllByText(m.RC_DOWNLOAD_FORBIDDEN).length).toBeGreaterThan(0);
	});

	it("posts the chosen type and scope, then offers the new report", async () => {
		stubFetch(200, { data: view() });
		mockRespond.mockImplementation((args: { url: string }) => (args.url === "/api/reports/center" ? { id: "rep9", title: "Open known vulnerabilities" } : null));
		await renderCenter();
		await act(async () => {
			fireEvent.click(screen.getByText(m.RC_GENERATE));
		});
		const post = mockFire.mock.calls.map((c) => c[0]).find((a: { url: string; requestType: string }) => a.url === "/api/reports/center" && a.requestType === "POST");
		expect(JSON.parse(post.body)).toMatchObject({ type: "cve_impact", windowDays: 7 });
		expect(screen.getByRole("status").textContent).toContain(m.RC_GENERATED("Open known vulnerabilities"));
	});

	it("falls back to the AI spend & risk page for a reader without the report center's permission", async () => {
		stubFetch(403, { err: "Your role does not allow this" });
		await renderCenter();
		expect(screen.getByText(m.AI_SPEND_RISK_UI_DOWNLOAD_TITLE)).toBeTruthy();
	});

	it("builds each type's request, refusing an incomplete one", () => {
		const form = { period: "last30" as const, month: "2026-10", advisory: "", cveWindow: 7, postureWindow: 30 };
		expect(generateBody("cve_impact", form)).toEqual({ type: "cve_impact", windowDays: 7 });
		expect(generateBody("cve_impact", { ...form, advisory: "CVE-2025-29927" })).toEqual({ type: "cve_impact", windowDays: 7, advisory: "CVE-2025-29927" });
		expect(generateBody("cve_impact", { ...form, advisory: "not an id" })).toBeNull();
		expect(generateBody("ai_spend_risk", { ...form, period: "month", month: "2026-13" })).toBeNull();
		expect(generateBody("ai_spend_risk", { ...form, period: "month" })).toEqual({ type: "ai_spend_risk", period: "month", month: "2026-10" });
		expect(generateBody("security_posture", form)).toEqual({ type: "security_posture", windowDays: 30 });
	});
});
