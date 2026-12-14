// SHIELD: AI analyst — "Explain these logs": what the model reads, and what the reader gets back.

const mockRun = jest.fn();
jest.mock("@/lib/platform/analyst/service", () => ({ runAnalystTask: (...a: unknown[]) => mockRun(...a) }));

import { explainBrief, explainLogs } from "@/lib/platform/analyst/logs/explain";
import { Pseudonymiser } from "@/lib/platform/analyst/privacy";

const pattern = (p: string, count: number) => ({ pattern: p, count, levels: ["error"], example: `${p} RAW-SECRET-LINE ana.lima@acme.test`, firstSeen: "a", lastSeen: "b", services: ["demo-api"] });
const input = {
	params: { timeLimit: { type: "CUSTOM", start: "2026-11-02T22:00:00Z", end: "2026-11-02T23:00:00Z" }, selectedConfig: { serviceNames: ["demo-api"], search: "timeout" } } as never,
	patterns: [pattern("Request timed out after <num> ms", 14), pattern("Export failed with retryable status", 3)],
	levels: [{ label: "x", level: "error", count: 17 }, { label: "y", level: "error", count: 4 }, { label: "x", level: "info", count: 100 }],
};

beforeEach(() => mockRun.mockReset());

it("reads level totals and masked patterns, never an example line", () => {
	const brief = explainBrief(input);
	expect(brief.linesByLevel).toEqual({ error: 21, info: 100 });
	expect(brief.filters).toMatchObject({ apps: ["demo-api"], search: "timeout" });
	expect(JSON.stringify(brief)).not.toContain("RAW-SECRET-LINE");
	expect((brief.patterns as { pattern: string }[]).map((p) => p.pattern)).toEqual(["Request timed out after <num> ms", "Export failed with retryable status"]);
});

it("asks the model once, through the analyst's own run (switch, budget, aliases), and puts names back for the reader", async () => {
	mockRun.mockImplementation(async (task: any) => {
		const prepared = await task.prepare({ pseudonymiser: new Pseudonymiser(true), settings: {} });
		expect(task).toMatchObject({ feature: "analyst.logs", maxSteps: 1 });
		expect(prepared.brief).not.toContain("RAW-SECRET-LINE");
		return { status: "ok", runId: "r", text: "**What's happening** timeouts", subjects: [], provider: "p", model: "m", promptTokens: 1, completionTokens: 1, costUsd: 0, steps: 1, wrappedUp: false };
	});
	await expect(explainLogs({ organisationId: "o", databaseConfigId: "c" }, input)).resolves.toEqual({ status: "ok", text: "**What's happening** timeouts", model: "m", patterns: 2 });
});

it("says why when the analyst refuses, and does not call it for an empty selection", async () => {
	mockRun.mockResolvedValue({ status: "refused", reason: "disabled" });
	await expect(explainLogs({ organisationId: "o", databaseConfigId: "c" }, input)).resolves.toEqual({ status: "refused", reason: "disabled" });
	mockRun.mockClear();
	await expect(explainLogs({ organisationId: "o", databaseConfigId: "c" }, { ...input, patterns: [], levels: [] })).resolves.toEqual({ status: "empty" });
	expect(mockRun).not.toHaveBeenCalled();
});
