jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { connectorInstance: { findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() } } }));
jest.mock("@/lib/scheduler/lease", () => ({ withLease: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));
jest.mock("@/lib/platform/connectors/datasource/http/secret", () => ({ resolveSourceSecret: jest.fn() }));
jest.mock("@/lib/platform/coding-agents/source", () => ({ resolveCodingAgentsClickHouseDbConfigId: jest.fn() }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ tracesTableRef: jest.fn() }));

import { lineFingerprint } from "@/lib/platform/ai-code/fingerprint";
import type { GitHubPull, GitHubPullsClient } from "@/lib/platform/ai-code/github";
import type { ProvenanceRow } from "@/lib/platform/ai-code/ledger";
import { analysePull, checkPulls, PR_CHECK_MARKER, renderComment, renderStatus } from "@/lib/platform/ai-code/pr-check";

const AGENT_LINE = "const orders = await db.orders.findMany({ where: { userId: user.id } });";
const HUMAN_LINE = "const orders = await db.orders.findMany({ where: { userId: user.id }, take: 50 });";

function ledgerRow(over: Partial<ProvenanceRow> = {}): ProvenanceRow {
	return {
		repo_key: "github.com/acme/app",
		file_path: "/work/app/src/orders.ts",
		fingerprint: lineFingerprint(AGENT_LINE)!,
		session_id: "sess-1",
		vendor: "claude-code",
		user_name: "ana",
		decision: "auto_accepted",
		tool: "Edit",
		language: "typescript",
		model: "claude-opus-5-5",
		permission_mode: "acceptEdits",
		written_at: "2026-09-20 10:00:00.000",
		trace_id: "t1",
		span_id: "s1",
		...over,
	};
}

const pull: GitHubPull = { number: 7, title: "fix orders paging", url: "https://github.com/acme/app/pull/7", headSha: "abc1234abc1234", baseSha: "base", authorLogin: "jo", updatedAt: "2026-09-22T10:00:00Z", draft: false };

const patch = `@@ -1,3 +1,3 @@
 for (const user of users) {
-${AGENT_LINE}
+${HUMAN_LINE}
 }`;

describe("analysePull", () => {
	it("says how much an agent wrote, which agent lines the PR changes, and the patterns it adds", () => {
		const check = analysePull({
			tenantId: "db-1",
			repoKey: "github.com/acme/app",
			pull,
			files: [{ filename: "src/orders.ts", status: "modified", additions: 1, deletions: 1, patch }],
			ledger: [ledgerRow()],
			shaSeenByHook: false,
			windowDays: 30,
		});
		expect(check).toMatchObject({ number: 7, addedLines: 1, agentLines: 0, agentShare: 0, aiLinesChanged: 1, reworkTier: "medium", fileCount: 1, truncated: false });
		expect(check.findings[0]).toMatchObject({ file: "src/orders.ts", line: 2, title: "Query inside a loop (N+1)", severity: "high", driver: "db_iops", authorKind: "human" });
	});

	it("counts agent-written added lines and their sessions", () => {
		const added = `@@ -1,2 +1,3 @@
 export function total() {
+${AGENT_LINE}
 }`;
		const check = analysePull({
			tenantId: "db-1",
			repoKey: "github.com/acme/app",
			pull,
			files: [{ filename: "src/orders.ts", status: "modified", additions: 1, deletions: 0, patch: added }],
			ledger: [ledgerRow()],
			shaSeenByHook: true,
			windowDays: 30,
		});
		expect(check).toMatchObject({ addedLines: 1, agentLines: 1, agentShare: 1, sessions: ["sess-1"], vendors: ["claude-code"], aiLinesChanged: 0, reworkTier: null });
	});
});

describe("rendering", () => {
	const check = analysePull({
		tenantId: "db-1",
		repoKey: "github.com/acme/app",
		pull,
		files: [{ filename: "src/orders.ts", status: "modified", additions: 1, deletions: 1, patch }],
		ledger: [ledgerRow()],
		shaSeenByHook: false,
		windowDays: 30,
	});

	it("starts the comment with the marker so it can be found and updated, and keeps one shape", () => {
		const body = renderComment(check, "https://app.shield360.ai/ai-code");
		expect(body.startsWith(PR_CHECK_MARKER)).toBe(true);
		expect(body).toContain("**1 added lines** across 1 files: 0% agent-written");
		expect(body).toContain("fixes **1 agent-written lines**");
		expect(body).toContain("| 🔴 Query inside a loop (N+1) | `src/orders.ts:2` | database I/O | person |");
		expect(body).toContain("[Details](https://app.shield360.ai/ai-code)");
	});

	it("fits the status in 140 characters", () => {
		const status = renderStatus(check);
		expect(status).toBe("0% agent-written · 1 agent lines changed · 1 cost pattern (1 high)");
		expect(status.length).toBeLessThanOrEqual(140);
	});
});

describe("checkPulls", () => {
	function fakeClient(over: Partial<Record<keyof GitHubPullsClient, unknown>> = {}) {
		return {
			listOpenPulls: jest.fn(async () => [pull, { ...pull, number: 8, headSha: "same0000same", draft: false }, { ...pull, number: 9, draft: true }]),
			pullFiles: jest.fn(async () => [{ filename: "src/orders.ts", status: "modified", additions: 1, deletions: 1, patch }]),
			listIssueComments: jest.fn(async () => [{ id: 55, body: `${PR_CHECK_MARKER}\nold`, userLogin: "bot" }]),
			createComment: jest.fn(async () => 99),
			updateComment: jest.fn(async () => undefined),
			setCommitStatus: jest.fn(async () => undefined),
			...over,
		} as unknown as GitHubPullsClient;
	}
	const common = {
		owner: "acme",
		repo: "app",
		tenantId: "db-1",
		repoKey: "github.com/acme/app",
		windowDays: 30,
		minutesPerLine: 3,
		seenByHook: async () => new Set<string>(),
		lookup: async () => [ledgerRow()],
	};

	it("checks only pull requests whose head moved, skips drafts, reuses its own earlier comment, and remembers the head", async () => {
		const client = fakeClient();
		const result = await checkPulls({ ...common, client, previous: { "8": { headSha: "same0000same", commentId: 3, at: "x" }, "12": { headSha: "gone", at: "x" } } });
		expect(client.pullFiles).toHaveBeenCalledTimes(1);
		expect(client.updateComment).toHaveBeenCalledWith("acme", "app", 55, expect.stringContaining(PR_CHECK_MARKER));
		expect(client.createComment).not.toHaveBeenCalled();
		expect(client.setCommitStatus).toHaveBeenCalledWith("acme", "app", "abc1234abc1234", expect.objectContaining({ state: "success", context: "shield360/ai-code" }));
		expect(result.checked).toBe(1);
		expect(result.state["7"]).toMatchObject({ headSha: "abc1234abc1234", commentId: 55 });
		expect(result.state["8"]).toMatchObject({ headSha: "same0000same", commentId: 3 });
		expect(result.state["12"]).toBeUndefined();
	});

	it("creates the comment when none exists, and records a write failure without failing the walk", async () => {
		const client = fakeClient({ listIssueComments: jest.fn(async () => []), setCommitStatus: jest.fn(async () => { throw new Error("The token cannot write to this repository (pull request comments and statuses need write access)."); }) });
		const result = await checkPulls({ ...common, client, previous: {} });
		expect(client.createComment).toHaveBeenCalledTimes(2);
		expect(result.message).toContain("could not write to GitHub");
		expect(result.state["7"]?.commentId).toBe(99);
	});
});
