jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(),
}));

import { connectorDataCollector } from "@/lib/platform/common";
import { commitsSeenByHooks, ledgerPathMatches, lookupProvenance, parseFingerprintList, syncProvenance } from "@/lib/platform/ai-code/ledger";

const collector = connectorDataCollector as jest.Mock;

beforeEach(() => {
	jest.clearAllMocks();
	collector.mockResolvedValue({ data: [], err: null });
});

describe("parseFingerprintList", () => {
	it("reads the JSON array the OTLP ingest stores", () => {
		expect(parseFingerprintList('["dcf84a5cc591ed95","f9ad9fac0dc389a8"]')).toEqual(["dcf84a5cc591ed95", "f9ad9fac0dc389a8"]);
	});

	it("tolerates a bare list, drops junk and duplicates", () => {
		expect(parseFingerprintList("dcf84a5cc591ed95 f9ad9fac0dc389a8,dcf84a5cc591ed95")).toEqual(["dcf84a5cc591ed95", "f9ad9fac0dc389a8"]);
		expect(parseFingerprintList('["not-hex", "DCF84A5CC591ED95"]')).toEqual(["dcf84a5cc591ed95"]);
		expect(parseFingerprintList("")).toEqual([]);
	});
});

describe("ledgerPathMatches", () => {
	it("matches the machine's absolute path to the repository's relative one", () => {
		expect(ledgerPathMatches("/Users/dev/work/app/src/a.ts", "src/a.ts")).toBe(true);
		expect(ledgerPathMatches("src/a.ts", "src/a.ts")).toBe(true);
		expect(ledgerPathMatches("C:\\work\\app\\src\\a.ts", "src/a.ts")).toBe(true);
		expect(ledgerPathMatches("/work/app/other/src/a.ts", "lib/src/a.ts")).toBe(false);
		expect(ledgerPathMatches("/work/app/xsrc/a.ts", "src/a.ts")).toBe(false);
	});
});

describe("syncProvenance", () => {
	it("copies one ledger row per fingerprint, hashes only, and reports the watermark", async () => {
		collector
			.mockResolvedValueOnce({
				err: null,
				data: [
					{
						ts: "2026-09-20 10:00:00.500",
						trace_id: "t1",
						span_id: "s1",
						session_id: "sess-1",
						vendor: "claude-code",
						user_name: "dev@example.com",
						decision: "auto_accepted",
						tool: "Edit",
						language: "typescript",
						file_path: "/work/app/src/a.ts",
						fingerprints: '["dcf84a5cc591ed95","f9ad9fac0dc389a8"]',
						algo: "sha256-16/ws/v1",
					},
					{
						ts: "2026-09-21 10:00:00.000",
						trace_id: "t2",
						span_id: "s2",
						session_id: "sess-2",
						vendor: "codex",
						user_name: "",
						decision: "auto_accepted",
						tool: "apply_patch",
						language: "",
						file_path: "src/b.py",
						fingerprints: '["0000000000000001"]',
						algo: "sha1-8/v0",
					},
				],
			})
			.mockResolvedValueOnce({ err: null, data: [{ session_id: "sess-1", model: "claude-opus-5-5", permission_mode: "acceptEdits" }] })
			.mockResolvedValueOnce({ err: null, data: [] });

		const result = await syncProvenance({
			tenantId: "db-1",
			tracesTable: "otel_traces",
			repoKey: "github.com/acme/app",
			repoSlug: "acme/app",
			since: new Date("2026-09-01T00:00:00Z"),
		});

		expect(result.spans).toBe(2);
		expect(result.rows).toBe(2);
		expect(result.watermark?.toISOString()).toBe("2026-09-21T10:00:00.000Z");

		const read = collector.mock.calls[0][0].query as string;
		expect(read).toContain("SpanName = 'coding_agent.edit.decision'");
		expect(read).toContain("positionCaseInsensitive(");
		expect(read).toContain("'acme/app'");

		const facts = collector.mock.calls[1][0].query as string;
		expect(facts).toContain("SpanAttributes['coding_agent.session.id'] IN ('sess-1','sess-2')");
		expect(facts).toContain("gen_ai.request.model");
		expect(facts).toContain("coding_agent.policy.permission_mode");

		const [insertParams, kind] = collector.mock.calls[2];
		expect(kind).toBe("insert");
		expect(insertParams.table).toBe("shield360_ai_code_provenance");
		expect(insertParams.values).toHaveLength(2);
		expect(insertParams.values[0]).toMatchObject({
			database_config_id: "db-1",
			repo_key: "github.com/acme/app",
			file_path: "/work/app/src/a.ts",
			fingerprint: "dcf84a5cc591ed95",
			session_id: "sess-1",
			vendor: "claude-code",
			model: "claude-opus-5-5",
			permission_mode: "acceptEdits",
			written_at: "2026-09-20 10:00:00.500",
		});
		// The second span's algorithm is unknown, so only sess-1's two lines land.
		expect(insertParams.values.map((v: { session_id: string }) => v.session_id)).toEqual(["sess-1", "sess-1"]);
		expect(JSON.stringify(insertParams.values)).not.toContain("0000000000000001");
	});

	it("reads as nothing when the traces table does not exist yet", async () => {
		collector.mockResolvedValueOnce({ err: new Error("Unknown table expression identifier 'otel_traces'"), data: null });
		await expect(
			syncProvenance({ tenantId: "db-1", tracesTable: "otel_traces", repoKey: "github.com/acme/app", repoSlug: "acme/app", since: new Date() })
		).resolves.toEqual({ rows: 0, spans: 0, watermark: null });
	});
});

describe("lookupProvenance", () => {
	it("asks for these fingerprints in this repository, before the commit, and never rejected ones", async () => {
		await lookupProvenance({ tenantId: "db-1", repoKey: "github.com/acme/app", fingerprints: ["dcf84a5cc591ed95", "zzz"], before: new Date("2026-09-22T00:00:00Z") });
		const query = collector.mock.calls[0][0].query as string;
		expect(query).toContain("database_config_id = 'db-1'");
		expect(query).toContain("repo_key = 'github.com/acme/app'");
		expect(query).toContain("fingerprint IN ('dcf84a5cc591ed95')");
		expect(query).toContain("decision != 'reject'");
		expect(query).toContain("written_at <= parseDateTime64BestEffort('2026-09-22 00:00:00.000', 3)");
		// Named written_at, the text column replaced the DateTime64 one in WHERE and ClickHouse refused the comparison.
		expect(query).not.toMatch(/\)\s+AS written_at\b/);
	});

	it("hands back written_at as text under its own name", async () => {
		collector.mockResolvedValueOnce({ err: null, data: [{ repo_key: "r", fingerprint: "dcf84a5cc591ed95", written_at_text: "2026-09-21 10:00:00.000" }] });
		const rows = await lookupProvenance({ tenantId: "db-1", repoKey: "r", fingerprints: ["dcf84a5cc591ed95"], before: new Date("2026-09-22T00:00:00Z") });
		expect(rows[0]).toEqual(expect.objectContaining({ fingerprint: "dcf84a5cc591ed95", written_at: "2026-09-21 10:00:00.000" }));
		expect(rows[0]).not.toHaveProperty("written_at_text");
	});

	it("asks nothing when there is nothing to look up", async () => {
		await expect(lookupProvenance({ tenantId: "db-1", repoKey: "github.com/acme/app", fingerprints: ["nope"], before: new Date() })).resolves.toEqual([]);
		expect(collector).not.toHaveBeenCalled();
	});
});

describe("commitsSeenByHooks", () => {
	it("returns the SHAs a git.commit span carried", async () => {
		collector.mockResolvedValueOnce({ err: null, data: [{ sha: "abc1234" }] });
		const seen = await commitsSeenByHooks({ tenantId: "db-1", tracesTable: "otel_traces", shas: ["ABC1234", "not a sha"] });
		expect(seen.has("abc1234")).toBe(true);
		expect(collector.mock.calls[0][0].query).toContain("SpanName = 'coding_agent.git.commit'");
	});
});
