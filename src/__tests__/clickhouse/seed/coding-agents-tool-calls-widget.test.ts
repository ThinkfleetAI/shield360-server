/**
 * @jest-environment node
 *
 * The seeded "Total tool calls" widget counted tool-call spans only, so an
 * agent that reports its calls on session snapshots (OpenCode in minimal
 * capture) showed 0. Executed against ClickHouse in
 * integration/coding-agents-tool-calls-widget.int.test.ts.
 */
import seed from "@/clickhouse/seed-data/shield360-dashboard-coding-agents-layout.json";

const query: string = (seed as any).widgets["9a1f1c20-3b27-4f88-9d51-1aaa11111114"].config.query;

it("takes the larger of the tool-call spans and the snapshot count, per session", () => {
	expect(query).toContain("'coding_agent.session.snapshot'");
	expect(query).toContain("SpanAttributes['coding_agent.session.tool_call_count']");
	expect(query).toMatch(/greatest\(\s*toInt64\(countIf\(SpanName IN \('coding_agent\.tool\.call', 'claude_code\.tool'\)\)\),\s*max\(/);
	expect(query).toContain("GROUP BY");
});

it("keeps the vendor and user filter sections", () => {
	expect(query).toContain("{{#filter.vendor}}");
	expect(query).toContain("{{#filter.user}}");
});
