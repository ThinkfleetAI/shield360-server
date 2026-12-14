/**
 * @jest-environment jsdom
 *
 * SHIELD: runtime protection (RASP) — the custom rules on RASP → Rules &
 * setup. They are rules of the security rules engine now: listed read-only
 * with a link to the Rules page (loading, error and empty states), never
 * saved from here, and a detection's "create a rule" link opens a draft rule
 * on the Rules page.
 */

const mockFetch = { data: undefined as unknown, error: undefined as unknown, isLoading: false, isFetched: true, fireRequest: jest.fn() };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({ __esModule: true, default: () => mockFetch }));
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: "ping" }));

import { fireEvent, render, screen } from "@testing-library/react";
import RaspCustomRules from "@/components/(playground)/agents/rasp-custom-rules";
import getMessage from "@/constants/messages";
import { useRootStore } from "@/store";

const m = getMessage();
let ping = "success";
const RULE = { id: "admin", name: "Admin from outside", expression: 'request.path.startsWith("/admin")', action: "block", enabled: true, apps: [] };

function serve(response: unknown) {
	mockFetch.data = response;
	mockFetch.fireRequest.mockImplementation((req: { requestType: string; successCb?: (d: unknown) => void }) => {
		if (req.requestType === "GET") req.successCb?.(response && typeof response === "object" ? response : undefined);
	});
}

beforeEach(() => {
	jest.clearAllMocks();
	ping = "success";
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: string) => (selector === "ping" ? ping : undefined));
	mockFetch.error = undefined;
	mockFetch.isLoading = false;
	mockFetch.isFetched = true;
});

describe("RaspCustomRules", () => {
	it("waits for the database to answer", () => {
		ping = "pending";
		serve({ rules: [], updatedAt: null, canManage: false });
		render(<RaspCustomRules serviceName="orders-api" />);
		expect(screen.queryByText(m.RASP_RULES_TITLE)).toBeNull();
		expect(mockFetch.fireRequest).not.toHaveBeenCalled();
	});

	it("says when the rules cannot be loaded", () => {
		serve(undefined);
		mockFetch.error = "boom";
		render(<RaspCustomRules serviceName="orders-api" />);
		expect(screen.getByText(m.RASP_RULES_LOAD_FAILED)).toBeTruthy();
	});

	it("shows the empty state, with a link to the Rules page", () => {
		serve({ rules: [], updatedAt: null, canManage: false, managedBy: "rules_engine" });
		render(<RaspCustomRules serviceName="orders-api" />);
		expect(screen.getByText(m.RASP_RULES_EMPTY)).toBeTruthy();
		expect(screen.getByText(m.SR_READ_ONLY_RASP_RULES)).toBeTruthy();
		expect(screen.getByRole("link", { name: m.SR_OPEN_RULES }).getAttribute("href")).toBe("/security/rules?app=orders-api");
	});

	it("lists the rules read-only: nothing to edit, nothing to save", () => {
		serve({ rules: [RULE, { ...RULE, id: "b", name: "Scoped", action: "alert", enabled: false, apps: ["billing"] }], updatedAt: null, canManage: false });
		render(<RaspCustomRules serviceName="orders-api" />);
		expect(screen.getByText("Admin from outside")).toBeTruthy();
		expect(screen.getAllByText(RULE.expression)).toHaveLength(2);
		expect(screen.getByText("billing")).toBeTruthy();
		expect(screen.queryByRole("textbox")).toBeNull();
		expect(screen.queryByRole("button")).toBeNull();
		expect(mockFetch.fireRequest.mock.calls.every((c) => c[0].requestType === "GET")).toBe(true);
	});

	it("sends a detection's rule to the Rules page as a draft", () => {
		serve({ rules: [], updatedAt: null, canManage: false });
		render(<RaspCustomRules serviceName="orders-api" ruleDraft={{ route: "/admin", attack: "sql_injection", action: "block" }} />);
		const links = screen.getAllByRole("link", { name: m.SR_OPEN_RULES });
		const draft = links.map((l) => l.getAttribute("href") ?? "").find((h) => h.includes("draftExpr="));
		expect(draft).toBeDefined();
		const q = new URL(`https://x${draft}`).searchParams;
		expect(q.get("app")).toBe("orders-api");
		expect(q.get("draftAction")).toBe("block");
		expect(q.get("draftExpr")).toContain("/admin");
	});
});
