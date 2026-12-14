/** @jest-environment jsdom */
import { render, screen } from "@testing-library/react";
import UsageReporting from "@/components/(playground)/settings/usage/usage-reporting";
import type { UsageReportingStatus } from "@/lib/usage/reporting-shared";

// SHIELD: usage reporting — Settings → Licence: on/off and the last report,
// the problem line after a failed report, how to turn it off, and the
// statement download for licence admins only. Hidden for callers who cannot
// read usage, and where no licence is used at all.

const mockFetch = { state: { data: null as unknown, error: null as unknown, isLoading: false }, fireRequest: jest.fn() };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => ({ ...mockFetch.state, fireRequest: mockFetch.fireRequest }),
}));

const status = (over: Partial<UsageReportingStatus> = {}): UsageReportingStatus => ({
	state: "on",
	destination: "portal.shield360.ai",
	lastSentAt: "2026-11-10T00:23:00.000Z",
	lastSentMonth: "2026-11",
	lastAttemptAt: "2026-11-10T00:23:00.000Z",
	lastError: null,
	nextAttemptAt: null,
	keyFingerprint: "0123456789abcdef",
	keyPinned: true,
	...over,
});

beforeEach(() => {
	mockFetch.fireRequest.mockReset();
	mockFetch.state = { data: null, error: null, isLoading: false };
});

describe("usage reporting card", () => {
	it("shows on, where it goes, the key, and the download for license admins", () => {
		mockFetch.state.data = status();
		render(<UsageReporting canManage />);
		expect(mockFetch.fireRequest).toHaveBeenCalledWith(expect.objectContaining({ url: "/api/usage/reporting" }));
		expect(screen.getByTestId("usage-reporting-state").textContent).toBe("On");
		expect(screen.getByText("portal.shield360.ai")).toBeTruthy();
		expect(screen.getByText("0123456789abcdef")).toBeTruthy();
		expect(screen.getByText(/SHIELD360_USAGE_REPORTING=off/)).toBeTruthy();
		expect(screen.getByTestId("usage-statement-download")).toBeTruthy();
		expect(screen.queryByTestId("usage-reporting-problem")).toBeNull();
	});

	it("shows off, and no download for someone who cannot manage the license", () => {
		mockFetch.state.data = status({ state: "off", lastSentAt: null, keyFingerprint: null });
		render(<UsageReporting canManage={false} />);
		expect(screen.getByTestId("usage-reporting-state").textContent).toBe("Off");
		expect(screen.getByText("Not yet")).toBeTruthy();
		expect(screen.queryByTestId("usage-statement-download")).toBeNull();
	});

	it("says when the last report failed and when it tries again", () => {
		mockFetch.state.data = status({ lastError: "http_503", nextAttemptAt: "2026-11-10T02:23:00.000Z" });
		render(<UsageReporting canManage />);
		expect(screen.getByTestId("usage-reporting-problem").textContent).toMatch(/http_503/);
	});

	it("renders nothing without access or where no license is used, and a placeholder while loading", () => {
		mockFetch.state.error = "Forbidden";
		const { container, rerender } = render(<UsageReporting canManage />);
		expect(container.innerHTML).toBe("");
		mockFetch.state = { data: status({ state: "not_required" }), error: null, isLoading: false };
		rerender(<UsageReporting canManage />);
		expect(container.innerHTML).toBe("");
		mockFetch.state = { data: null, error: null, isLoading: true };
		rerender(<UsageReporting canManage />);
		expect(container.querySelector("[aria-busy='true']")).not.toBeNull();
	});
});
