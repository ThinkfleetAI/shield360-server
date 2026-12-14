/**
 * Copy an existing SQLite installation into PostgreSQL, once.
 *
 *   SQLITE_DATABASE_URL=file:/app/client/data/data.db \
 *   DATABASE_URL=postgresql://... \
 *   node scripts/migrate-sqlite-to-postgres.mjs [--dry-run]
 *
 * Shield360 runs on PostgreSQL; this exists so an installation that predates
 * that keeps its users, projects, database configs, enrolled collectors and
 * subscriptions instead of starting again. An enrolled machine's token is a row
 * in this database — losing it means re-enrolling every collector in the fleet.
 *
 * Both sides are read and written through Prisma, so SQLite's integers-for-
 * booleans and text-for-dates are converted by the same code that wrote them,
 * rather than by a hand-rolled coercion table.
 *
 * Foreign keys are switched off for the copy rather than the models being
 * ordered by hand: an ordering has to be re-derived every time the schema
 * gains a relation, and getting it wrong fails late and partially.
 */

import { createRequire } from "module";

const require = createRequire(import.meta.url);
const dryRun = process.argv.includes("--dry-run");

function fail(message) {
	console.error(`\n${message}\n`);
	process.exit(1);
}

if (!process.env.SQLITE_DATABASE_URL) {
	fail("SQLITE_DATABASE_URL is not set: point it at the old data.db.");
}
if (!process.env.DATABASE_URL) {
	fail("DATABASE_URL is not set: point it at the PostgreSQL to fill.");
}

const { PrismaClient: PostgresClient, Prisma } = require("@prisma/client");
let SqliteClient;
try {
	({ PrismaClient: SqliteClient } = require("../node_modules/.prisma/sqlite-client"));
} catch {
	fail(
		"The SQLite client has not been generated. Run:\n" +
			"  npx prisma generate --schema prisma/sqlite-export.prisma"
	);
}

/** Model names as Prisma knows them, and the delegate each maps to. */
function models() {
	return Prisma.dmmf.datamodel.models.map((model) => ({
		name: model.name,
		delegate: model.name.charAt(0).toLowerCase() + model.name.slice(1),
	}));
}

async function main() {
	const sqlite = new SqliteClient();
	const postgres = new PostgresClient();

	const copied = [];
	const skipped = [];
	let total = 0;

	try {
		if (!dryRun) {
			// Postgres checks foreign keys per statement, so a copy in the wrong
			// order fails halfway. Replica mode suspends that for this session
			// only; the constraints are still there and still enforced afterwards.
			await postgres.$executeRawUnsafe("SET session_replication_role = replica");
		}

		for (const { name, delegate } of models()) {
			const source = sqlite[delegate];
			const target = postgres[delegate];
			if (!source || !target) {
				skipped.push(`${name} (no delegate)`);
				continue;
			}

			let rows;
			try {
				rows = await source.findMany();
			} catch (err) {
				// A table the old database never had is not an error: the schema
				// grew, and there is nothing of it to carry across.
				skipped.push(`${name} (${err.message.split("\n")[0].slice(0, 60)})`);
				continue;
			}

			if (rows.length === 0) {
				copied.push(`${name}: 0`);
				continue;
			}

			if (!dryRun) {
				// skipDuplicates so a re-run after a partial copy resumes rather
				// than failing on what already arrived.
				await target.createMany({ data: rows, skipDuplicates: true });
			}
			copied.push(`${name}: ${rows.length}`);
			total += rows.length;
		}
	} finally {
		if (!dryRun) {
			await postgres
				.$executeRawUnsafe("SET session_replication_role = origin")
				.catch(() => undefined);
		}
		await sqlite.$disconnect().catch(() => undefined);
		await postgres.$disconnect().catch(() => undefined);
	}

	console.log(`\n${dryRun ? "Would copy" : "Copied"} ${total} rows\n`);
	for (const line of copied) console.log(`  ${line}`);
	if (skipped.length) {
		console.log("\nSkipped:");
		for (const line of skipped) console.log(`  ${line}`);
	}
	console.log(
		dryRun
			? "\nDry run: nothing was written.\n"
			: "\nDone. Check the dashboard before removing the old data.db.\n"
	);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
