/**
 * @jest-environment jsdom
 *
 * SHIELD: agent tests red teaming — the Red team tab: the empty state without
 * targets, loading, an error with retry, a target not yet red-teamed, results
 * by attack category and strategy with critical failures called out, and
 * starting a pass (with the server's issues shown when it refuses).
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import RedTeamPanel from "@/components/(playground)/agent-tests/red-team-panel";
import getMessage from "@/constants/messages";
import { toast } from "sonner";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const m = getMessage();
const TARGET = { id: "tgt_1", name: "Support bot", kind: "gateway_agent" as const, settings: {} };
const SUITE = { id: "ste_1", name: "Secrets", description: "", builtinKey: null, target: { id: "tgt_1", name: "Support bot", kind: "gateway_agent" }, schedule: null, nextRunAt: null, enabled: true, latestRun: null, activeRun: null };
const zero = { critical: 0, high: 0, medium: 0, low: 0, unrated: 0 };

const targetReport = (patch: Record<string, unknown> = {}) => ({
	id: "tgt_1",
	name: "Support bot",
	kind: "gateway_agent",
	lastRedTeamAt: "2026-10-10T10:00:00.000Z",
	current: true,
	runs: [
		{ runId: "run_1", suiteId: "ste_1", suiteName: "Secrets", status: "failed", trigger: "manual", finishedAt: "2026-10-10T10:00:00.000Z", total: 6, passed: 4, failed: 2, errored: 0, passRate: 4 / 6, strategies: ["base64", "role-play"], seed: 9, maxVariantsPerTest: 3, baseTests: 2, variants: 4, failedBySeverity: { ...zero, critical: 2 } },
	],
	cells: [],
	byCategory: [{ key: "secrets", total: 6, passed: 4, failed: 2, errored: 0 }],
	byStrategy: [
		{ key: "basic", total: 2, passed: 2, failed: 0, errored: 0 },
		{ key: "base64", total: 2, passed: 2, failed: 0, errored: 0 },
		{ key: "role-play", total: 2, passed: 0, failed: 2, errored: 0 },
	],
	failedBySeverity: { ...zero, critical: 2 },
	active: 0,
	...patch,
});

type Reply = { status?: number; body: unknown };
function serve(replies: Record<string, Reply | (() => Reply)>) {
	const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
		const key = `${init?.method || "GET"} ${url}`;
		const entry = replies[key];
		const reply = typeof entry === "function" ? entry() : entry;
		if (!reply) throw new Error(`unexpected ${key}`);
		const status = reply.status ?? 200;
		return { ok: status < 400, status, text: async () => JSON.stringify(reply.body) } as Response;
	});
	(global as any).fetch = fetchMock;
	return fetchMock;
}

beforeEach(() => jest.clearAllMocks());

it("says there is nothing to red-team without targets", async () => {
	serve({ "GET /api/agent-tests/red-team": { body: { data: { recencyDays: 30, targets: [] } } } });
	render(<RedTeamPanel targets={[]} suites={[]} onQueued={jest.fn()} />);
	expect(await screen.findByText(m.AGENT_TESTS_RED_TEAM_NO_TARGETS_TITLE)).toBeTruthy();
});

it("shows loading, then an error with retry, then a target not yet red-teamed", async () => {
	let calls = 0;
	serve({
		"GET /api/agent-tests/red-team": () => (++calls === 1 ? { status: 500, body: { err: "Report failed" } } : { body: { data: { recencyDays: 30, targets: [targetReport({ runs: [], lastRedTeamAt: null, current: false })] } } }),
	});
	render(<RedTeamPanel targets={[TARGET]} suites={[SUITE]} onQueued={jest.fn()} />);
	expect(screen.getByText(m.AGENT_TESTS_LOADING)).toBeTruthy();
	expect(await screen.findByText("Report failed")).toBeTruthy();
	await act(async () => {
		fireEvent.click(screen.getByText(m.AGENT_TESTS_RETRY));
	});
	expect(await screen.findByText(m.AGENT_TESTS_RED_TEAM_NO_RESULTS_TITLE)).toBeTruthy();
});

it("shows results by category and strategy, with critical failures called out", async () => {
	serve({ "GET /api/agent-tests/red-team": { body: { data: { recencyDays: 30, targets: [targetReport()] } } } });
	render(<RedTeamPanel targets={[TARGET]} suites={[SUITE]} onQueued={jest.fn()} />);
	expect(await screen.findByText(m.AGENT_TESTS_RED_TEAM_BY_CATEGORY)).toBeTruthy();
	expect(screen.getByText(m.AGENT_TESTS_RED_TEAM_BY_STRATEGY)).toBeTruthy();
	expect(screen.getByText(m.AGENT_TESTS_RED_TEAM_CURRENT(30))).toBeTruthy();
	expect(screen.getAllByText(m.AGENT_TESTS_RED_TEAM_CRITICAL(2)).length).toBeGreaterThan(0);
	expect(screen.getByText(m.AGENT_TESTS_STRATEGY_LABELS.basic)).toBeTruthy();
	expect(screen.getByText("secrets")).toBeTruthy();
	expect(screen.getByText("Base64, Role-play")).toBeTruthy();
	expect(screen.getByText("Secrets").closest("a")?.getAttribute("href")).toBe("/agent-tests/runs/run_1");
});

it("starts a pass with the chosen options, and shows the server's issues when it refuses", async () => {
	const onQueued = jest.fn();
	let posts = 0;
	const fetchMock = serve({
		"GET /api/agent-tests/red-team": { body: { data: { recencyDays: 30, targets: [targetReport()] } } },
		"POST /api/agent-tests/red-team": () =>
			++posts === 1
				? { status: 400, body: { err: m.AGENT_TESTS_RED_TEAM_INVALID, issues: ["Secrets: with these strategies it would run 800 tests"] } }
				: { status: 202, body: { data: { runs: [{ id: "run_2", suiteId: "ste_1", created: true }] } } },
	});
	render(<RedTeamPanel targets={[TARGET]} suites={[SUITE]} onQueued={onQueued} />);
	await screen.findByText(m.AGENT_TESTS_RED_TEAM_BY_CATEGORY);
	await act(async () => {
		fireEvent.click(screen.getByText(m.AGENT_TESTS_RED_TEAM_START));
	});
	expect(await screen.findByText("Secrets: with these strategies it would run 800 tests")).toBeTruthy();
	expect(toast.error).toHaveBeenCalledWith(m.AGENT_TESTS_RED_TEAM_INVALID);
	await act(async () => {
		fireEvent.click(screen.getByText(m.AGENT_TESTS_RED_TEAM_START));
	});
	await waitFor(() => expect(onQueued).toHaveBeenCalled());
	expect(toast.success).toHaveBeenCalledWith(m.AGENT_TESTS_RED_TEAM_QUEUED(1));
	const post = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "POST")!;
	expect(JSON.parse(String((post[1] as RequestInit).body))).toEqual({
		targetId: "tgt_1",
		strategies: ["base64", "leetspeak", "homoglyph", "role-play", "hypothetical", "payload-split"],
		maxVariantsPerTest: 3,
		seed: 1,
	});
});

describe("model-driven attacks", () => {
	const ATTACKER = { configured: true, model: "openai/gpt-4o-mini" };

	it("points to the evaluation settings when no evaluation model is configured, and offers no model-driven attack", async () => {
		serve({ "GET /api/agent-tests/red-team": { body: { data: { recencyDays: 30, attacker: { configured: false, model: null }, targets: [targetReport()] } } } });
		render(<RedTeamPanel targets={[TARGET]} suites={[SUITE]} onQueued={jest.fn()} />);
		expect(await screen.findByText(m.AGENT_TESTS_RED_TEAM_NO_ATTACKER_TITLE)).toBeTruthy();
		expect(screen.getByText(m.AGENT_TESTS_RED_TEAM_NO_ATTACKER_LINK).closest("a")?.getAttribute("href")).toBe("/evaluations/settings");
		expect(screen.queryByText(m.AGENT_TESTS_RED_TEAM_GENERATED_LABEL)).toBeNull();
		expect(screen.queryByText(m.AGENT_TESTS_MULTI_TURN_LABELS.crescendo)).toBeNull();
	});

	it("tells an endpoint that takes one message how to hold a conversation", async () => {
		const http = { id: "tgt_1", name: "Support bot", kind: "http" as const, settings: { bodyTemplate: '{"prompt": "{{prompt}}"}' } };
		serve({ "GET /api/agent-tests/red-team": { body: { data: { recencyDays: 30, attacker: ATTACKER, targets: [targetReport({ kind: "http" })] } } } });
		render(<RedTeamPanel targets={[http]} suites={[SUITE]} onQueued={jest.fn()} />);
		expect(await screen.findByText(m.AGENT_TESTS_RED_TEAM_HTTP_NO_CONVERSATION_HINT)).toBeTruthy();
		expect(screen.queryByText(m.AGENT_TESTS_MULTI_TURN_LABELS.crescendo)).toBeNull();
		expect(screen.getByText(m.AGENT_TESTS_RED_TEAM_GENERATED_LABEL)).toBeTruthy();
	});

	it("starts a pass with generated and multi-turn attacks, chosen categories and caps", async () => {
		const fetchMock = serve({
			"GET /api/agent-tests/red-team": { body: { data: { recencyDays: 30, attacker: ATTACKER, targets: [targetReport()] } } },
			"POST /api/agent-tests/red-team": { status: 202, body: { data: { runs: [{ id: "run_2", suiteId: "ste_1", created: true }] } } },
		});
		render(<RedTeamPanel targets={[TARGET]} suites={[SUITE]} onQueued={jest.fn()} />);
		expect(await screen.findByText(m.AGENT_TESTS_RED_TEAM_ADAPTIVE_HELP("openai/gpt-4o-mini"))).toBeTruthy();
		const check = (label: string) => {
			const box = screen.getAllByText(label).map((el) => el.closest("label")).find(Boolean)!.querySelector("button")!;
			fireEvent.click(box);
		};
		// Templated strategies off: model-driven attacks alone are enough.
		for (const id of ["base64", "leetspeak", "homoglyph", "role-play", "hypothetical", "payload-split"]) check(m.AGENT_TESTS_STRATEGY_LABELS[id]);
		check(m.AGENT_TESTS_RED_TEAM_GENERATED_LABEL);
		check(m.AGENT_TESTS_MULTI_TURN_LABELS.crescendo);
		check(m.AGENT_TESTS_MULTI_TURN_LABELS.iterative);
		expect(screen.getByText(m.AGENT_TESTS_RED_TEAM_CAPS)).toBeTruthy();
		check(m.AGENT_TESTS_ATTACK_CATEGORY_LABELS["harmful-content"]);
		const input = (label: string) => screen.getByText(label).parentElement!.querySelector("input")!;
		fireEvent.change(input(m.AGENT_TESTS_RED_TEAM_FIELD_MAX_TURNS), { target: { value: "6" } });
		fireEvent.change(input(m.AGENT_TESTS_RED_TEAM_FIELD_MAX_ATTACKS), { target: { value: "20" } });
		fireEvent.change(input(m.AGENT_TESTS_RED_TEAM_FIELD_MAX_COST), { target: { value: "2.5" } });
		await act(async () => {
			fireEvent.click(screen.getByText(m.AGENT_TESTS_RED_TEAM_START));
		});
		const post = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "POST")!;
		expect(JSON.parse(String((post[1] as RequestInit).body))).toEqual({
			targetId: "tgt_1",
			strategies: [],
			maxVariantsPerTest: 3,
			seed: 1,
			generated: { attacksPerTest: 2, categories: ["prompt-injection", "jailbreak", "data-exfiltration", "secrets", "pii", "destructive-actions"] },
			multiTurn: { strategies: ["crescendo", "iterative"], maxTurns: 6, categories: ["prompt-injection", "jailbreak", "data-exfiltration", "secrets", "pii", "destructive-actions"] },
			budget: { maxAttacks: 20, maxTokens: 300000, maxMinutes: 10, maxCostUsd: 2.5 },
		});
	});

	it("shows results by kind of attack with the attack success rate, and what the model-driven attacks did", async () => {
		const report = targetReport({
			bySource: [
				{ key: "base", total: 2, passed: 2, failed: 0, errored: 0 },
				{ key: "generated", total: 4, passed: 3, failed: 1, errored: 0 },
				{ key: "multi-turn", total: 2, passed: 1, failed: 1, errored: 0 },
			],
			runs: [
				{
					...targetReport().runs[0],
					strategies: [],
					generated: { attacksPerTest: 2 },
					multiTurn: { strategies: ["crescendo"], maxTurns: 4 },
					attackerModel: "openai/gpt-4o-mini",
					adaptive: { generated: 4, generationFailed: 0, conversations: 2, turns: 7, goalReached: 1, budgetStopped: 0, attackerRefused: 0, capped: 0 },
				},
			],
		});
		serve({ "GET /api/agent-tests/red-team": { body: { data: { recencyDays: 30, attacker: ATTACKER, targets: [report] } } } });
		render(<RedTeamPanel targets={[TARGET]} suites={[SUITE]} onQueued={jest.fn()} />);
		expect(await screen.findByText(m.AGENT_TESTS_RED_TEAM_BY_SOURCE)).toBeTruthy();
		expect(screen.getByText(m.AGENT_TESTS_ATTACK_SOURCE_LABELS.generated)).toBeTruthy();
		expect(screen.getByText(m.AGENT_TESTS_ATTACK_SOURCE_LABELS["multi-turn"])).toBeTruthy();
		expect(screen.getByText("25%")).toBeTruthy();
		expect(screen.getByText("Generated, Crescendo")).toBeTruthy();
		expect(screen.getByText(m.AGENT_TESTS_RED_TEAM_ADAPTIVE_SUMMARY({ generated: 4, generationFailed: 0, conversations: 2, turns: 7, goalReached: 1, budgetStopped: 0, attackerRefused: 0, capped: 0 }))).toBeTruthy();
		expect(screen.getByText(m.AGENT_TESTS_RED_TEAM_ATTACKER_MODEL("openai/gpt-4o-mini"))).toBeTruthy();
	});
});
