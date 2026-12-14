/**
 * @jest-environment jsdom
 *
 * SHIELD: collector protection — the editor on Compliance → Policies: error
 * with retry, empty, read-only and editable states; expressions checked for
 * their context as they are typed; the save request, and a save refused
 * before it is sent.
 */

const mockFetch = { data: undefined as unknown, error: undefined as unknown, isLoading: false, isFetched: true, fireRequest: jest.fn() };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({ __esModule: true, default: () => mockFetch }));
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: "ping" }));

import { fireEvent, render, screen } from "@testing-library/react";
import CollectorProtectionSection from "@/components/(playground)/compliance/enforcement/collector-protection-section";
import getMessage from "@/constants/messages";
import { useRootStore } from "@/store";

const m = getMessage();
const RULE = { id: "no-prod", name: "No prod", context: "agent_tool", expression: 'tool.command.contains("prod")', action: "block", enabled: true };
const OFF = { enabled: false, presets: ["aws_credentials", "home_env"], envPaths: [] };

function serve(response: unknown) {
	mockFetch.data = response;
	mockFetch.fireRequest.mockImplementation((req: { requestType: string; successCb?: (d: unknown) => void }) => {
		if (req.requestType === "GET") req.successCb?.(response && typeof response === "object" ? response : undefined);
	});
}

beforeEach(() => {
	jest.clearAllMocks();
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: string) => (selector === "ping" ? "success" : undefined));
	mockFetch.error = undefined;
	mockFetch.isLoading = false;
	mockFetch.isFetched = true;
});

it("says when the settings cannot be loaded, and retries", () => {
	serve(undefined);
	mockFetch.error = "boom";
	render(<CollectorProtectionSection />);
	expect(screen.getByText(m.COLLECTOR_PROTECTION_LOAD_FAILED)).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: m.COLLECTOR_PROTECTION_RETRY }));
	expect(mockFetch.fireRequest).toHaveBeenCalledTimes(2);
});

it("shows the empty state, and flags a field of the other context", () => {
	serve({ rules: [], canary: OFF, updatedAt: null, canManage: true });
	render(<CollectorProtectionSection />);
	expect(mockFetch.fireRequest.mock.calls[0][0].url).toBe("/api/collector/protection");
	expect(screen.getByText(m.COLLECTOR_RULES_EMPTY)).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: m.COLLECTOR_RULES_ADD }));
	fireEvent.change(screen.getByLabelText(m.COLLECTOR_RULES_EXPRESSION), { target: { value: 'ai.model == "x"' } });
	expect(screen.getByText(m.RASP_RULE_EXPR_ERROR(m.RASP_RULE_EXPR_ERRORS.unknown_field, 0))).toBeTruthy();
	fireEvent.change(screen.getByLabelText(m.COLLECTOR_RULES_CONTEXT), { target: { value: "ai_proxy" } });
	expect(screen.queryByText(m.RASP_RULE_EXPR_ERROR(m.RASP_RULE_EXPR_ERRORS.unknown_field, 0))).toBeNull();
});

it("is read-only for a role that cannot manage policies", () => {
	serve({ rules: [RULE], canary: OFF, updatedAt: null, canManage: false });
	render(<CollectorProtectionSection />);
	expect(screen.getByText(m.COLLECTOR_PROTECTION_READ_ONLY)).toBeTruthy();
	expect((screen.getByLabelText(m.COLLECTOR_RULES_NAME) as HTMLInputElement).disabled).toBe(true);
	expect(screen.queryByRole("button", { name: m.COLLECTOR_PROTECTION_SAVE })).toBeNull();
});

it("saves rules and decoys, and refuses a bad path before sending", () => {
	serve({ rules: [RULE], canary: OFF, updatedAt: null, canManage: true });
	render(<CollectorProtectionSection />);
	fireEvent.click(screen.getByRole("switch", { name: m.CANARY_ENABLED }));
	fireEvent.change(screen.getByLabelText(m.CANARY_ENV_PATHS), { target: { value: "../../.env" } });
	fireEvent.click(screen.getByRole("button", { name: m.COLLECTOR_PROTECTION_SAVE }));
	expect(screen.getByRole("alert").textContent).toBe(m.CANARY_INVALID_PATH("../../.env"));
	expect(mockFetch.fireRequest).toHaveBeenCalledTimes(1);

	fireEvent.change(screen.getByLabelText(m.CANARY_ENV_PATHS), { target: { value: "projects/legacy/.env" } });
	fireEvent.click(screen.getByRole("button", { name: m.COLLECTOR_PROTECTION_SAVE }));
	const req = mockFetch.fireRequest.mock.calls[1][0];
	expect(req).toMatchObject({ url: "/api/collector/protection", requestType: "PUT" });
	expect(JSON.parse(req.body)).toEqual({ rules: [RULE], canary: { enabled: true, presets: ["aws_credentials", "home_env"], envPaths: ["projects/legacy/.env"] } });
});
