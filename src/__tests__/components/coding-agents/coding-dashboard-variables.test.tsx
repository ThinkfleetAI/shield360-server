/**
 * @jest-environment jsdom
 *
 * SHIELD: dashboard variables on the Coding Agents tab — the embedded board
 * shows its variables (without the editor: editing is on the board's own
 * page) and every widget query sends the board and the choice, which the
 * server checks against the board's saved definitions.
 */
const fireRequest = jest.fn();
const runQueries: Array<Record<string, unknown>> = [];

jest.mock("@/utils/hooks/useFetchWrapper", () => () => ({ fireRequest }));
jest.mock("@/selectors/filter", () => ({ useFilters: () => ({ details: {} }) }));
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: () => ({ timeLimit: { start: "a", end: "b" } }) }));
jest.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("var-service=api"), useRouter: () => ({ replace: jest.fn() }), usePathname: () => "/agents/claude" }));
jest.mock("@/components/(playground)/manage-dashboard/board-creator", () => ({
	__esModule: true,
	default: function FakeBoard({ runQuery }: { runQuery: (id: string, p: Record<string, unknown>) => Promise<unknown> }) {
		const { useEffect } = jest.requireActual("react");
		useEffect(() => {
			void runQuery("w1", {});
		}, [runQuery]);
		return <div data-testid="board" />;
	},
}));
jest.mock("@/components/(playground)/manage-dashboard/variables/variable-bar", () => ({
	__esModule: true,
	default: ({ variables, onEdit }: { variables: Array<{ name: string }>; onEdit?: () => void }) => (
		<div data-testid="variable-bar" data-edit={onEdit ? "yes" : "no"}>
			{variables.map((v) => v.name).join(",")}
		</div>
	),
}));

import { render, screen, waitFor } from "@testing-library/react";
import CodingDashboardTab from "@/components/(playground)/coding-agents/coding-dashboard-tab";

const BOARD = "0b6f8c1e-2f4a-4c55-9d1e-6a7b8c9d0e1f";
const VARIABLE = { name: "service", label: "Service", kind: "builtin", builtin: "service", multi: false, includeAll: true };

beforeEach(() => {
	runQueries.length = 0;
	fireRequest.mockReset();
	fireRequest.mockImplementation(async ({ url, body }: { url: string; body?: string }) => {
		if (url === "/api/manage-dashboard/board") return { response: { data: [{ id: BOARD, title: "Coding Agents" }] } };
		if (url.endsWith("/layout")) return { response: { data: { title: "Coding Agents", widgets: {}, layouts: {}, variables: [VARIABLE] } } };
		if (url.endsWith("/variables/options")) return { response: { data: { service: { values: ["api", "web"] } } } };
		if (url === "/api/manage-dashboard/query/run") {
			runQueries.push(JSON.parse(body || "{}"));
			return { response: { data: [] } };
		}
		return { response: {} };
	});
});

it("shows the board's variables read-only and sends the board and the choice with each query", async () => {
	render(<CodingDashboardTab agent={{ coding_agent_vendor: "claude" } as never} />);
	const bar = await screen.findByTestId("variable-bar");
	expect(bar.textContent).toBe("service");
	expect(bar.getAttribute("data-edit")).toBe("no");
	await waitFor(() => expect(runQueries.length).toBeGreaterThan(0));
	expect(runQueries.at(-1)).toMatchObject({ widgetId: "w1", boardId: BOARD, variables: { service: ["api"] } });
});
