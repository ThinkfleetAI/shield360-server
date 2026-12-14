/**
 * @jest-environment jsdom
 */
import { render, screen, waitFor } from "@testing-library/react";
import SessionsBehind, { runFiltersOf } from "@/components/(playground)/costs/sessions-behind";
import type { FilterType } from "@/types/store/filter";

jest.mock("@/utils/api", () => ({
	getRequestHeaders: (headers: Record<string, string>) => headers,
}));

// The sessions behind a project, repository, model or tool row on the Costs page.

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
	user: "ryanrader",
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

describe("run filters", () => {
	it("passes the scope to the sessions API", () => {
		expect(runFiltersOf({ vendor: "claude-code", user: "a" })).toEqual({ vendor: "claude-code", user: "a" });
	});
});

describe("SessionsBehind", () => {
	beforeEach(() => {
		global.fetch = jest.fn();
	});

	it("asks for the scope's costliest sessions and, when compact, shows the person instead of the repository", async () => {
		(global.fetch as jest.Mock).mockResolvedValue({
			ok: true,
			json: async () => ({ records: [row], total: 3 }),
		});

		render(
			<SessionsBehind
				compact
				scope={{ project: "shield-ai", user: "ryanrader" }}
				title="Sessions behind shield-ai"
				filter={filter}
			/>
		);

		await waitFor(() => expect(screen.getByText("claude-code")).toBeInTheDocument());
		const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
		expect(url).toBe("/api/coding-agents/sessions");
		expect(JSON.parse(init.body)).toMatchObject({
			runFilters: { project: "shield-ai", user: "ryanrader" },
			sorting: { type: "cost", direction: "desc" },
			limit: 8,
		});

		expect(screen.getByText("$88.48")).toBeInTheDocument();
		expect(screen.queryByText("Shield360-AI/shield360-marketing")).not.toBeInTheDocument();
		// SHIELD: workspace isolation — no links to Security's agent page.
		expect(screen.queryAllByRole("link")).toEqual([]);
		expect(screen.getByText("All 3 claude-code sessions")).toBeInTheDocument();
	});

	it("names the person when the scope is not one already", async () => {
		(global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ records: [row], total: 1 }) });
		render(<SessionsBehind compact scope={{ vendor: "claude-code" }} title="Sessions behind claude-code" filter={filter} />);
		await waitFor(() => expect(screen.getByText("ryanrader")).toBeInTheDocument());
		expect(JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body).runFilters).toEqual({ vendor: "claude-code" });
	});
});
