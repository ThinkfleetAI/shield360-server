/**
 * @jest-environment jsdom
 */
import { render, screen, waitFor } from "@testing-library/react";
import PersonSessions from "@/components/(playground)/costs/person-sessions";
import type { FilterType } from "@/types/store/filter";

jest.mock("@/utils/api", () => ({
	getRequestHeaders: (headers: Record<string, string>) => headers,
}));

// The sessions behind a person's number on the Costs page.

const filter = {
	timeLimit: { type: "7D" },
	limit: 25,
	offset: 0,
	selectedConfig: {},
	sorting: { type: "latest", direction: "desc" },
	refreshRate: "Never",
} as unknown as FilterType;

const row = {
	session_id: "s1",
	agent_key: "edf4a311fbd09793",
	vendor: "claude-code",
	started_at: "2026-09-24T01:37:34Z",
	duration_ms: 7_920_000,
	tool_call_count: 445,
	cost_usd: 88.48,
	model: "claude-fable-5-1",
	input_tokens: 60_000_000,
	output_tokens: 536_410,
	total_tokens: 60_536_410,
	trace_id: "704900d1c622c02006b5cb1a148f7266",
	session_root_span_id: "b0c93315858fd778",
	lines_added: 3962,
	lines_removed: 120,
	repo_url: "https://github.com/Shield360-AI/shield360-marketing",
	branch: "main",
};

describe("PersonSessions", () => {
	beforeEach(() => {
		global.fetch = jest.fn();
	});

	it("asks the sessions API for the person's costliest sessions in the window without linking to Security", async () => {
		(global.fetch as jest.Mock).mockResolvedValue({
			ok: true,
			json: async () => ({ records: [row], total: 12 }),
		});

		render(<PersonSessions person="ryanrader" filter={filter} />);

		await waitFor(() => expect(screen.getByText("claude-code")).toBeInTheDocument());
		const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
		expect(url).toBe("/api/coding-agents/sessions");
		expect(JSON.parse(init.body)).toMatchObject({
			runFilters: { user: "ryanrader" },
			sorting: { type: "cost", direction: "desc" },
			limit: 8,
			timeLimit: { type: "7D" },
		});

		expect(screen.getByText("$88.48")).toBeInTheDocument();
		expect(screen.getByText("445")).toBeInTheDocument();
		expect(screen.getByText("claude-fable-5-1")).toBeInTheDocument();
		expect(screen.getByText("Shield360-AI/shield360-marketing")).toBeInTheDocument();
		// SHIELD: workspace isolation — the agent page is Security's; Finance shows the rows without links to it.
		expect(screen.queryAllByRole("link")).toEqual([]);
		expect(screen.getByText("All 12 claude-code sessions")).toBeInTheDocument();
	});

	it("says when there are none, and when it could not ask", async () => {
		(global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ records: [], total: 0 }) });
		const { unmount } = render(<PersonSessions person="ada" filter={filter} />);
		await waitFor(() => expect(screen.getByText(/No coding-agent sessions/)).toBeInTheDocument());
		unmount();

		(global.fetch as jest.Mock).mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
		render(<PersonSessions person="ada" filter={filter} />);
		await waitFor(() => expect(screen.getByText(/could not be loaded/)).toBeInTheDocument());
	});
});
