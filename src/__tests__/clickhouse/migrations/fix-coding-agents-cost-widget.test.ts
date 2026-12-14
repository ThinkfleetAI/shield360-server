/**
 * @jest-environment node
 *
 * The seeded coding-agents cost widget counted a finished session twice; the
 * migration rewrites only that exact expression on boards already seeded.
 */
const mockHelper = jest.fn(async (_args: { queries: string[] }) => ({ migrationExist: false, queriesRun: true }));
jest.mock("@/clickhouse/migrations/migration-helper", () => ({ __esModule: true, default: (args: { queries: string[] }) => mockHelper(args) }));

import FixCodingAgentsCostWidgetMigration from "@/clickhouse/migrations/fix-coding-agents-cost-widget-migration";
import seed from "@/clickhouse/seed-data/shield360-dashboard-coding-agents-layout.json";

it("replaces the session-inclusive sum with one that leaves the session span out", async () => {
	await FixCodingAgentsCostWidgetMigration("db-1");
	const [query] = mockHelper.mock.calls[0][0].queries;
	expect(query).toContain("ALTER TABLE shield360_widget UPDATE config = replaceAll(config,");
	// Single quotes inside the expressions are escaped for the SQL literal.
	expect(query).toContain("sumOrNull(toFloat64OrZero(SpanAttributes[\\'gen_ai.usage.cost\\']))");
	expect(query).toContain("SpanName != \\'coding_agent.session\\'");
	expect(query).toContain("WHERE title = 'Total cost (USD)' AND position(config,");
});

it("matches what the seed file now ships", () => {
	const text = JSON.stringify(seed);
	expect(text).not.toContain("sumOrNull(toFloat64OrZero(SpanAttributes['gen_ai.usage.cost']))");
	expect(text).toContain("sumOrNull(if(SpanName != 'coding_agent.session', toFloat64OrZero(SpanAttributes['gen_ai.usage.cost']), 0))");
});
