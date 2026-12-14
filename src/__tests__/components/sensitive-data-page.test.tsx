/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen } from "@testing-library/react";

// The screen reads three endpoints through useFetchWrapper. The hook only
// unwraps a `{ data: … }` envelope when told which key to read, and forgetting
// that put an object where an array was expected — which threw inside a render
// pass and took the whole page down with `S.reduce is not a function`.
//
// So these tests do two things: check the calls ask for the envelope's key, and
// check the render survives a response shape it did not expect.

const fireRequest = jest.fn();
const hookState: { data: unknown }[] = [];

jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => {
		const state = hookState.shift() || { data: null };
		return { ...state, fireRequest, isLoading: false, isFetched: true, error: null };
	},
}));

jest.mock("@/store", () => ({
	useRootStore: () => "success",
}));

jest.mock("@/selectors/database-config", () => ({
	getPingStatus: () => "success",
}));

jest.mock("sonner", () => ({
	toast: { success: jest.fn(), error: jest.fn() },
}));

import SensitiveDataPage from "@/components/(playground)/sensitive-data/sensitive-data-page";

/** Queues what each useFetchWrapper call returns, in call order. */
function withData(summary: unknown, detail: unknown) {
	hookState.length = 0;
	hookState.push({ data: summary }, { data: detail }, { data: null });
}

beforeEach(() => {
	jest.clearAllMocks();
	hookState.length = 0;
});

describe("SensitiveDataPage", () => {
	it("asks the hook to unwrap the response envelope", () => {
		withData([], []);
		render(<SensitiveDataPage />);

		const urls = fireRequest.mock.calls.map(([args]) => args.url);
		expect(urls).toContain("/api/inspection/findings");
		expect(urls).toContain("/api/inspection/findings/detail");
		for (const [args] of fireRequest.mock.calls) {
			expect(args.responseDataKey).toBe("data");
		}
	});

	it("renders findings", () => {
		withData(
			[
				{
					entity: "payment_card",
					severity: "critical",
					findings: 3,
					subjects: 2,
					distinct_values: 1,
					people: 1,
				},
			],
			[
				{
					entity: "payment_card",
					severity: "critical",
					confidence: 0.9,
					excerpt: "41************11",
					field: "gen_ai.output.messages",
					user_name: "ada",
					host_name: "mac-1",
					found_at: "2026-09-17 10:00:00",
					rule_id: "builtin.payment_card",
				},
			]
		);
		render(<SensitiveDataPage />);

		expect(screen.getAllByText("Payment Card").length).toBeGreaterThan(0);
		expect(screen.getByText("3")).toBeInTheDocument();
		// The redacted sample, which is all the table holds.
		expect(screen.getByText("41************11")).toBeInTheDocument();
		expect(screen.getByText("ada", { exact: false })).toBeInTheDocument();
	});

	it("says nothing was found rather than showing an empty table", () => {
		withData([], []);
		render(<SensitiveDataPage />);
		expect(screen.getByText(/Nothing found in the last/)).toBeInTheDocument();
	});

	// SHIELD: scan feedback — running, done and failed each say so on the page.
	describe("Run inspection", () => {
		const scanCall = () => fireRequest.mock.calls.map(([args]) => args).find((args) => args.url === "/api/inspection/scan");
		const run = () => {
			fireEvent.click(screen.getByRole("button", { name: /Run inspection/ }));
			return scanCall();
		};

		it("says what is being inspected while it runs, and that leaving is safe", () => {
			withData([], []);
			render(<SensitiveDataPage />);
			const call = run();
			expect(JSON.parse(call.body).limit).toBe(2000);
			expect(screen.getByRole("button", { name: /Inspecting/ })).toBeDisabled();
			expect(screen.getByText(/last 30 days \(the newest 2,000 recorded spans at most\)/)).toBeInTheDocument();
			expect(screen.getByText(/usually takes under a minute\. You can leave this page/)).toBeInTheDocument();
		});

		it("says how many findings are new and how many were already listed", () => {
			withData([], []);
			render(<SensitiveDataPage />);
			const call = run();
			act(() => call.successCb([{ scanId: "s", connectorType: "builtin-inspection", sentContentOffPremise: false, spansRead: 2000, subjectsInspected: 2074, findingsWritten: 12, newFindings: 3, knownFindings: 9 }]));
			expect(screen.getByText("Inspected 2,074 texts from 2,000 spans: 3 new findings, 9 already listed.")).toBeInTheDocument();
			expect(screen.queryByText(/usually takes under a minute/)).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: /Run inspection/ })).toBeEnabled();
		});

		it("says when nothing new was found", () => {
			withData([], []);
			render(<SensitiveDataPage />);
			const call = run();
			act(() => call.successCb([{ scanId: "s", connectorType: "builtin-inspection", sentContentOffPremise: false, spansRead: 2000, subjectsInspected: 2074, findingsWritten: 40, newFindings: 0, knownFindings: 40 }]));
			expect(screen.getByText(/no new findings; 40 already listed/)).toBeInTheDocument();
		});

		it("shows a failure in the page, with a way to try again", () => {
			withData([], []);
			render(<SensitiveDataPage />);
			const call = run();
			act(() => call.failureCb("Could not read content to inspect."));
			const alert = screen.getByRole("alert");
			expect(alert).toHaveTextContent("The inspection did not finish.");
			expect(alert).toHaveTextContent("Could not read content to inspect.");
			fireRequest.mockClear();
			fireEvent.click(screen.getByRole("button", { name: "Try again" }));
			expect(scanCall()).toBeDefined();
		});
	});

	// The regression: any shape that is not a list must render, not throw.
	it.each([
		["an envelope that was not unwrapped", { data: [{ entity: "email" }] }],
		["null", null],
		["a string", "unexpected"],
		["a number", 42],
	])("survives %s", (_label, shape) => {
		withData(shape, shape);
		expect(() => render(<SensitiveDataPage />)).not.toThrow();
		expect(screen.getByText(/Nothing found in the last/)).toBeInTheDocument();
	});
});
