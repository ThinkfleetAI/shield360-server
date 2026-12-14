/**
 * @jest-environment jsdom
 *
 * SHIELD: security per app — an app's Security tab: counts for the app,
 * calls and requests instead of people and computers, and links into each
 * report filtered to the app.
 */

const mockFetch = { data: undefined as unknown, error: undefined as unknown, isLoading: false, isFetched: true, fireRequest: jest.fn() };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({ __esModule: true, default: () => mockFetch }));
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/selectors/filter", () => ({ getFilterDetails: "filter" }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: "ping" }));
jest.mock("recharts", () => {
	const Stub = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return { Bar: Stub, BarChart: Stub, CartesianGrid: Stub, Legend: Stub, ResponsiveContainer: Stub, Tooltip: Stub, XAxis: Stub, YAxis: Stub };
});

import { render, screen } from "@testing-library/react";
import AgentSecurityTab, { appLink } from "@/components/(playground)/agents/agent-security-tab";
import getMessage from "@/constants/messages";
import { useRootStore } from "@/store";

const m = getMessage();
const FILTER = { timeLimit: { start: "2026-10-20T00:00:00Z", end: "2026-10-27T00:00:00Z" }, selectedConfig: {} };

beforeEach(() => {
	jest.clearAllMocks();
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: string) => (selector === "ping" ? "success" : FILTER));
	mockFetch.error = undefined;
	mockFetch.data = {
		app: "Checkout API",
		traffic: { calls: 1200, requests: 300 },
		guard: { events: 9, blocked: 4, redacted: 3, warned: 2, byKind: [{ kind: "email", events: 5, blocked: 2 }], byGuard: [{ guard: "pii", events: 9 }] },
		injection: { events: 2, blocked: 1, warned: 1, byCategory: [], topRules: [{ rule: "ignore-previous", events: 2 }] },
		evaluations: { evaluated: 50, failed: 6, byType: [{ evaluation: "Prompt Injection", evaluated: 50, failed: 6 }] },
		findings: { findings: 3, distinctValues: 2, byEntity: [{ entity: "email", severity: "medium", findings: 3 }] },
		trend: [{ bucket: "2026/10/21", guard: 9, injection: 2, evaluations: 6 }],
		unavailable: [],
	};
});

describe("AgentSecurityTab", () => {
	it("asks for the app's report over the dashboard's window", () => {
		render(<AgentSecurityTab serviceName="Checkout API" />);
		const [request] = mockFetch.fireRequest.mock.calls[0];
		expect(request.url).toBe("/api/app-security");
		expect(JSON.parse(request.body)).toMatchObject({ app: "Checkout API", timeLimit: FILTER.timeLimit });
	});

	it("shows calls and requests, never people or computers", () => {
		render(<AgentSecurityTab serviceName="Checkout API" />);
		expect(screen.getByText(m.APP_SECURITY_CALLS)).toBeTruthy();
		expect(screen.getByText(m.APP_SECURITY_REQUESTS)).toBeTruthy();
		// No tile counts people or computers (only the footnote explains why).
		const tiles = Array.from(document.querySelectorAll(".text-xs.font-medium")).map((el) => el.textContent || "");
		expect(tiles.length).toBeGreaterThan(5);
		for (const label of tiles) expect(label).not.toMatch(/people|computers/i);
		expect(screen.getByText("ignore-previous")).toBeTruthy();
	});

	it("links into each report with the app filter", () => {
		render(<AgentSecurityTab serviceName="Checkout API" />);
		const hrefs = Array.from(document.querySelectorAll("a")).map((a) => a.getAttribute("href"));
		expect(hrefs).toEqual(
			expect.arrayContaining([
				"/compliance/data-protection?app=Checkout%20API",
				"/compliance/prompt-injection?app=Checkout%20API",
				"/sensitive-data?app=Checkout%20API",
			])
		);
		// SHIELD: workspace isolation — evaluations are Engineering's page.
		expect(hrefs.some((href) => (href || "").startsWith("/evaluations"))).toBe(false);
		expect(appLink("/x?tab=a", "b")).toBe("/x?tab=a&app=b");
	});

	it("leaves out sections the caller's role does not read, and says when data is not there yet", () => {
		mockFetch.data = { ...(mockFetch.data as object), injection: null, evaluations: null, traffic: null, unavailable: ["findings"] };
		render(<AgentSecurityTab serviceName="Checkout API" />);
		expect(screen.queryByText(m.APP_SECURITY_OPEN_INJECTION)).toBeNull();
		expect(screen.queryByText(m.APP_SECURITY_CALLS)).toBeNull();
		expect(screen.getByText(m.APP_SECURITY_UNAVAILABLE([m.APP_SECURITY_SECTION_LABELS.findings]))).toBeTruthy();
	});

	it("shows an empty state, and an error", () => {
		mockFetch.data = { app: "a", traffic: null, guard: { events: 0, blocked: 0, redacted: 0, warned: 0, byKind: [], byGuard: [] }, injection: null, evaluations: null, findings: null, trend: [], unavailable: [] };
		const { unmount } = render(<AgentSecurityTab serviceName="a" />);
		expect(screen.getByText(m.APP_SECURITY_EMPTY_TITLE)).toBeTruthy();
		unmount();
		mockFetch.error = "boom";
		render(<AgentSecurityTab serviceName="a" />);
		expect(screen.getByText(m.APP_SECURITY_LOAD_FAILED)).toBeTruthy();
	});
});
