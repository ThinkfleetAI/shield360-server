/**
 * @jest-environment jsdom
 *
 * SHIELD: Reports — the AI spend & risk report page: download links for the
 * last 30 days or a calendar month, the monthly email's state, and an
 * administrator choosing members as recipients. A reader who may not change
 * the schedule sees it but cannot change it.
 */

const mockFire = jest.fn();
const mockRespond = jest.fn();
jest.mock("@/utils/hooks/useFetchWrapper", () => {
	const React = require("react");
	function useFakeFetchWrapper() {
		const [data, setData] = React.useState(null);
		return {
			data,
			error: null,
			isLoading: false,
			fireRequest: (args: { successCb?: (v: unknown) => void }) => {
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
jest.mock("@/store", () => ({ useRootStore: (select: (s: unknown) => unknown) => select({}) }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: () => "success" }));

import { act, fireEvent, render, screen } from "@testing-library/react";
import AiSpendRiskPage, { reportHref } from "@/components/(playground)/reports/ai-spend-risk-page";
import * as m from "@/constants/messages/en";

const view = (overrides: Record<string, unknown> = {}) => ({
	enabled: false,
	recipients: [],
	lastPeriod: null,
	lastSentAt: null,
	lastError: null,
	nextPeriod: "2026-10",
	emailAvailable: true,
	canManage: true,
	members: [
		{ email: "admin@acme.example", name: "Admin" },
		{ email: "cfo@acme.example", name: "CFO" },
	],
	...overrides,
});

beforeEach(() => {
	mockFire.mockReset();
	mockRespond.mockReset();
});

describe("the Reports page", () => {
	it("links the downloads for the last 30 days, and for a chosen month", () => {
		mockRespond.mockReturnValue(view());
		render(<AiSpendRiskPage />);
		expect(screen.getByText(m.AI_SPEND_RISK_UI_DOWNLOAD_PDF).closest("a")!.getAttribute("href")).toBe("/api/reports/ai-spend-risk?format=pdf&period=last30");
		expect(screen.getByText(m.AI_SPEND_RISK_UI_DOWNLOAD_HTML).closest("a")!.getAttribute("href")).toBe("/api/reports/ai-spend-risk?format=html&period=last30");
		fireEvent.click(screen.getByLabelText(m.AI_SPEND_RISK_UI_MONTH, { selector: "input[type=radio]" }));
		fireEvent.change(screen.getByLabelText(m.AI_SPEND_RISK_UI_MONTH, { selector: "input[type=month]" }), { target: { value: "2026-09" } });
		expect(screen.getByText(m.AI_SPEND_RISK_UI_DOWNLOAD_PDF).closest("a")!.getAttribute("href")).toBe(reportHref("pdf", "month", "2026-09"));
		expect(reportHref("pdf", "month", "2026-09")).toBe("/api/reports/ai-spend-risk?format=pdf&period=month&month=2026-09");
	});

	it("lets an administrator turn the monthly email on for chosen members", async () => {
		mockRespond.mockImplementation((args: { requestType: string; body?: string }) =>
			args.requestType === "PUT" ? view({ ...JSON.parse(args.body!), lastPeriod: "2026-09" }) : view()
		);
		render(<AiSpendRiskPage />);
		expect(screen.getByTestId("ai-spend-risk-schedule-status").textContent).toBe(m.AI_SPEND_RISK_UI_SCHEDULE_OFF);
		const save = screen.getByText(m.AI_SPEND_RISK_UI_SAVE).closest("button") as HTMLButtonElement;
		expect(save.disabled).toBe(true);
		fireEvent.click(screen.getByLabelText(m.AI_SPEND_RISK_UI_ENABLE));
		// On, with nobody to send to, cannot be saved.
		expect(save.disabled).toBe(true);
		fireEvent.click(screen.getByLabelText("CFO · cfo@acme.example"));
		expect(save.disabled).toBe(false);
		await act(async () => {
			fireEvent.click(save);
		});
		expect(mockFire).toHaveBeenCalledWith(
			expect.objectContaining({ requestType: "PUT", url: "/api/reports/ai-spend-risk/schedule", body: JSON.stringify({ enabled: true, recipients: ["cfo@acme.example"] }) })
		);
		expect(screen.getByRole("status").textContent).toBe(m.AI_SPEND_RISK_UI_SAVED);
		expect(screen.getByTestId("ai-spend-risk-schedule-status").textContent).toBe(m.AI_SPEND_RISK_UI_SCHEDULE_ON(1, "2026-10"));
	});

	it("shows the schedule without its controls to someone who may not change it, and says when email is unavailable", () => {
		mockRespond.mockReturnValue(view({ canManage: false, members: null, enabled: true, recipients: ["cfo@acme.example"], emailAvailable: false, lastError: "Email is not set up on this deployment." }));
		render(<AiSpendRiskPage />);
		expect(screen.getByText(m.AI_SPEND_RISK_UI_MANAGE_DENIED)).toBeTruthy();
		expect(screen.queryByText(m.AI_SPEND_RISK_UI_SAVE)).toBeNull();
		expect(screen.getByText(m.AI_SPEND_RISK_EMAIL_UNAVAILABLE)).toBeTruthy();
		expect(screen.getByText(m.AI_SPEND_RISK_UI_LAST_ERROR("Email is not set up on this deployment."))).toBeTruthy();
	});
});
