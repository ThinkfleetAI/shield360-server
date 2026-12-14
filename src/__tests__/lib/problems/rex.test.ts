/** @jest-environment node */
jest.mock("@/lib/platform/analyst/service", () => ({ runAnalystTask: jest.fn() }));
jest.mock("@/lib/platform/analyst/privacy", () => ({ revealText: (t: string) => t }));

import { runAnalystTask } from "@/lib/platform/analyst/service";
import { problemBrief, summarizeProblem } from "@/lib/problems/rex";
import type { ProblemDetailView } from "@/lib/problems/shared";

// SHIELD: problems — Rex reads the problem's structure, never free text, and is told the root cause is decided.

const problem: ProblemDetailView = {
	id: "pb1",
	status: "open",
	title: "api degraded",
	severity: "critical",
	rootNode: "service:api",
	rootLabel: "api",
	signalCount: 1,
	affectedNodes: ["service:api"],
	affectedServices: 1,
	failedRequests: 3,
	incidentId: null,
	startedAt: "2026-11-09T10:00:00.000Z",
	lastSignalAt: "2026-11-09T10:05:00.000Z",
	closedAt: null,
	acknowledgedAt: null,
	acknowledgedByEmail: null,
	rootCause: {
		node: "service:api",
		label: "api",
		kind: "service",
		rule: "only_node",
		startedAt: 1,
		metrics: { requests: 10, errorRate: 0.3, p95: 9 },
		signalTypes: ["alert"],
		alternatives: [],
		topErrors: [{ operation: "GET /x", type: "TimeoutError", message: "secret customer jane@example.com", count: 4, traceId: "t", spanId: "s" }],
		change: { kind: "deploy", label: "v2", at: "", minutesBefore: 3, sameEntity: true },
	},
	blastRadius: { nodes: [], requests: 10, failedRequests: 3 },
	signals: [{ type: "alert", sourceId: "a", node: "service:api", severity: "critical", title: "Alert body with token abc", startedAt: 1, lastAt: 2 }],
	graph: { nodes: [], edges: [] },
	incident: null,
	summary: null,
	canManage: true,
};

it("leaves error messages and signal titles out of the brief", () => {
	const text = JSON.stringify(problemBrief(problem));
	expect(text).not.toContain("jane@example.com");
	expect(text).not.toContain("token abc");
	expect(text).toContain("TimeoutError");
	expect(text).toContain("v2");
});

it("runs one bounded step and returns refusals as they are", async () => {
	(runAnalystTask as jest.Mock).mockResolvedValueOnce({ status: "refused", reason: "no_model" });
	expect(await summarizeProblem({ organisationId: "o", databaseConfigId: "c" }, problem)).toEqual({ status: "refused", reason: "no_model" });
	const task = (runAnalystTask as jest.Mock).mock.calls[0][0];
	expect(task.maxSteps).toBe(1);
	const prepared = await task.prepare({ pseudonymiser: { text: (t: string) => t } });
	expect(prepared.system).toMatch(/Do not choose a different one/);
});
