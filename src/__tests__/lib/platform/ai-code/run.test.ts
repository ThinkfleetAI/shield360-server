jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { connectorInstance: { findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() } } }));
jest.mock("@/lib/scheduler/lease", () => ({ withLease: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));
jest.mock("@/lib/platform/connectors/datasource/http/secret", () => ({ resolveSourceSecret: jest.fn() }));
jest.mock("@/lib/platform/coding-agents/source", () => ({ resolveCodingAgentsClickHouseDbConfigId: jest.fn() }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ tracesTableRef: jest.fn() }));

import { analyseCommitFile, readWalkState } from "@/lib/platform/ai-code/run";
import { lineFingerprint } from "@/lib/platform/ai-code/fingerprint";
import type { ProvenanceRow } from "@/lib/platform/ai-code/ledger";

// The heart of the walk: one commit file, the ledger rows for its
// fingerprints, and what comes out.

const AI_LINE = "const users = await db.users.findMany();";
const HUMAN_LINE = "const users = await db.users.findMany({ take: 100 });";

function ledgerRow(overrides: Partial<ProvenanceRow> = {}): ProvenanceRow {
	return {
		repo_key: "github.com/acme/app",
		file_path: "/work/app/src/users.ts",
		fingerprint: lineFingerprint(AI_LINE)!,
		session_id: "sess-1",
		vendor: "claude-code",
		user_name: "dev@example.com",
		decision: "auto_accepted",
		tool: "Edit",
		language: "typescript",
		model: "claude-opus-5-5",
		permission_mode: "acceptEdits",
		written_at: "2026-09-20 10:00:00.000",
		trace_id: "t1",
		span_id: "s1",
		...overrides,
	};
}

const commit = (message: string, overrides: Record<string, unknown> = {}) => ({
	sha: "abcdef1234567",
	parents: ["p1"],
	committedAt: "2026-09-22T10:00:00Z",
	authorLogin: "jo",
	authorEmail: "jo@example.com",
	authorName: "Jo",
	message,
	url: "https://github.com/acme/app/commit/abcdef1234567",
	files: [],
	...overrides,
});

const patch = `@@ -5,3 +5,3 @@ export async function list() {
 export async function list() {
-${AI_LINE}
+${HUMAN_LINE}
 return users;`;

describe("analyseCommitFile", () => {
	it("records a person fixing an agent's line, with the session that wrote it", () => {
		const result = analyseCommitFile({
			tenantId: "db-1",
			repoKey: "github.com/acme/app",
			commit: commit("fix: bound the users query"),
			file: { filename: "src/users.ts", patch },
			ledger: [ledgerRow()],
			shaSeenByHook: false,
			windowDays: 30,
		});
		expect(result.reworkRow).toMatchObject({
			database_config_id: "db-1",
			repo_key: "github.com/acme/app",
			commit_sha: "abcdef1234567",
			file_path: "src/users.ts",
			author_kind: "human",
			author_login: "jo",
			tier: "medium",
			signal: "fix_message",
			commit_title: "fix: bound the users query",
			ai_lines_changed: 1,
			human_lines_added: 1,
			agent_lines_added: 0,
			session_ids: ["sess-1"],
			vendors: ["claude-code"],
			ai_authors: ["dev@example.com"],
			ai_models: ["claude-opus-5-5"],
			ai_permission_modes: ["acceptEdits"],
			first_ai_written_at: "2026-09-20 10:00:00.000",
			hours_since_ai_write: 48,
			edit_trace_id: "t1",
			edit_span_id: "s1",
			measured_minutes: 0,
			measured_user: "",
		});
	});

	it("does not count an agent iterating on its own lines as rework", () => {
		const result = analyseCommitFile({
			tenantId: "db-1",
			repoKey: "github.com/acme/app",
			commit: commit("tighten query"),
			file: { filename: "src/users.ts", patch },
			ledger: [ledgerRow(), ledgerRow({ fingerprint: lineFingerprint(HUMAN_LINE)!, written_at: "2026-09-21 10:00:00.000" })],
			shaSeenByHook: false,
			windowDays: 30,
		});
		expect(result.reworkRow).toBeNull();
	});

	it("attributes the commit to an agent when a hook saw it, but still records another session's line being changed", () => {
		const result = analyseCommitFile({
			tenantId: "db-1",
			repoKey: "github.com/acme/app",
			commit: commit("fix query"),
			file: { filename: "src/users.ts", patch },
			ledger: [ledgerRow(), ledgerRow({ fingerprint: lineFingerprint(HUMAN_LINE)!, session_id: "sess-2", written_at: "2026-09-22 09:00:00.000" })],
			shaSeenByHook: true,
			windowDays: 30,
		});
		expect(result.reworkRow).toMatchObject({ author_kind: "agent", ai_lines_changed: 1, agent_lines_added: 1, human_lines_added: 0, session_ids: ["sess-1"] });
	});

	it("ignores ledger rows for a different file, and lines older than the window", () => {
		const elsewhere = analyseCommitFile({
			tenantId: "db-1",
			repoKey: "github.com/acme/app",
			commit: commit("fix"),
			file: { filename: "src/users.ts", patch },
			ledger: [ledgerRow({ file_path: "/work/app/src/other.ts" })],
			shaSeenByHook: false,
			windowDays: 30,
		});
		expect(elsewhere.reworkRow).toBeNull();

		const stale = analyseCommitFile({
			tenantId: "db-1",
			repoKey: "github.com/acme/app",
			commit: commit("fix"),
			file: { filename: "src/users.ts", patch },
			ledger: [ledgerRow({ written_at: "2026-06-01 10:00:00.000" })],
			shaSeenByHook: false,
			windowDays: 30,
		});
		expect(stale.reworkRow).toBeNull();
	});

	it("tags cost findings with whoever wrote the added line", () => {
		const expensive = `@@ -1,2 +1,3 @@
 for (const user of users) {
+  const orders = await db.orders.findMany({ where: { userId: user.id } });
 }`;
		const line = "const orders = await db.orders.findMany({ where: { userId: user.id } });";
		const result = analyseCommitFile({
			tenantId: "db-1",
			repoKey: "github.com/acme/app",
			commit: commit("add orders"),
			file: { filename: "src/orders.ts", patch: expensive },
			ledger: [ledgerRow({ file_path: "/work/app/src/orders.ts", fingerprint: lineFingerprint(line)! })],
			shaSeenByHook: false,
			windowDays: 30,
		});
		expect(result.reworkRow).toBeNull();
		expect(result.findingRows).toHaveLength(1);
		expect(result.findingRows[0]).toMatchObject({ rule_id: "query.in_loop", cost_driver: "db_iops", author_kind: "agent", session_id: "sess-1", edit_trace_id: "t1", edit_span_id: "s1", line: 2 });
	});
});

describe("readWalkState", () => {
	it("reads the walk state off the connector metadata, tolerating anything else in it", () => {
		expect(readWalkState(JSON.stringify({ jobs: [], aiCode: { at: "2026-09-22T00:00:00Z", ok: true } }))).toEqual({ at: "2026-09-22T00:00:00Z", ok: true });
		expect(readWalkState("{}")).toEqual({});
		expect(readWalkState(null)).toEqual({});
	});
});
