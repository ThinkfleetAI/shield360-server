import migrationHelper from "./migration-helper";

const MIGRATION_ID = "fix-coding-agents-cost-widget";

// SHIELD: the seeded Coding Agents "Total cost (USD)" widget summed
// gen_ai.usage.cost over every span of a session, the session span included —
// and the session span stamps the session's total there too, so a finished
// session counted about twice. The seed file is fixed; this rewrites boards
// already seeded, which the seeder never touches again. Only the exact
// expression is replaced, so a widget someone edited keeps their query.

const WIDGET_TABLE = "shield360_widget";
const OLD = "sumOrNull(toFloat64OrZero(SpanAttributes['gen_ai.usage.cost']))";
const NEW =
	"sumOrNull(if(SpanName != 'coding_agent.session', toFloat64OrZero(SpanAttributes['gen_ai.usage.cost']), 0))";

const literal = (value: string) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

export default async function FixCodingAgentsCostWidgetMigration(databaseConfigId?: string) {
	const queries = [
		`ALTER TABLE ${WIDGET_TABLE} UPDATE config = replaceAll(config, ${literal(OLD)}, ${literal(NEW)}), updated_at = now() WHERE title = 'Total cost (USD)' AND position(config, ${literal(OLD)}) > 0`,
	];
	const { migrationExist, queriesRun } = await migrationHelper({
		clickhouseMigrationId: MIGRATION_ID,
		databaseConfigId,
		queries,
	});
	return { migrationExist, queriesRun };
}
