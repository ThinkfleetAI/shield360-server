/**
 * @jest-environment node
 *
 * SHIELD: `prisma migrate deploy` applies migrations in folder-name order. A
 * migration that alters, indexes or references a table some later-sorting
 * migration creates works on a database that already ran the later one, and
 * fails on every fresh install ("relation ... does not exist").
 * 20261029120000_naic_data_elements did exactly that to ai_dataset. This scans
 * the migration SQL, with no database, so the next one fails CI instead.
 */
import { readdirSync, readFileSync } from "fs";
import { join } from "path";

const MIGRATIONS_DIR = join(__dirname, "../../../prisma/migrations");

type Migration = { name: string; sql: string };
type Violation = { migration: string; table: string; createdIn: string };

const IDENT = String.raw`(?:"?public"?\.)?"?([A-Za-z_][A-Za-z0-9_]*)"?`;
const CREATES = [
	new RegExp(String.raw`\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${IDENT}`, "gi"),
	new RegExp(String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${IDENT}\s+RENAME\s+TO\s+${IDENT}`, "gi"),
];
const USES = [
	new RegExp(String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${IDENT}`, "gi"),
	new RegExp(String.raw`\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?:"?[A-Za-z0-9_]+"?\s+)?ON\s+(?:ONLY\s+)?${IDENT}`, "gi"),
	new RegExp(String.raw`\bREFERENCES\s+${IDENT}`, "gi"),
];

function stripComments(sql: string): string {
	return sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Tables used by a migration before the first migration (in apply order) that creates them. */
function findOutOfOrderTables(migrations: Migration[]): Violation[] {
	const ordered = [...migrations].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	const firstCreated = new Map<string, number>();
	ordered.forEach((m, i) => {
		const sql = stripComments(m.sql);
		for (const re of CREATES) {
			for (const match of sql.matchAll(re)) {
				// A rename creates its target; a plain CREATE TABLE has one capture.
				const table = (match[2] ?? match[1]).toLowerCase();
				if (!firstCreated.has(table)) firstCreated.set(table, i);
			}
		}
	});
	const violations: Violation[] = [];
	ordered.forEach((m, i) => {
		const sql = stripComments(m.sql);
		const seen = new Set<string>();
		for (const re of USES) {
			for (const match of sql.matchAll(re)) {
				const table = match[1].toLowerCase();
				const created = firstCreated.get(table);
				if (created === undefined || created <= i || seen.has(table)) continue;
				seen.add(table);
				violations.push({ migration: m.name, table, createdIn: ordered[created].name });
			}
		}
	});
	return violations;
}

function loadMigrations(): Migration[] {
	return readdirSync(MIGRATIONS_DIR)
		.filter((name) => /^\d{14}_/.test(name))
		.map((name) => ({ name, sql: readFileSync(join(MIGRATIONS_DIR, name, "migration.sql"), "utf8") }));
}

describe("prisma migration order", () => {
	it("never alters, indexes or references a table before the migration that creates it", () => {
		const migrations = loadMigrations();
		expect(migrations.length).toBeGreaterThan(100);
		expect(findOutOfOrderTables(migrations)).toEqual([]);
	});

	it("flags the fresh-install failure it guards against", () => {
		const violations = findOutOfOrderTables([
			{ name: "20261030090000_dataset_registry", sql: 'CREATE TABLE "ai_dataset" ("id" TEXT NOT NULL);' },
			{
				name: "20261029120000_naic_data_elements",
				sql: [
					'ALTER TABLE "ai_dataset" ADD COLUMN "npi_present" BOOLEAN;',
					'CREATE TABLE "ai_dataset_field" ("id" TEXT NOT NULL, "dataset_id" TEXT NOT NULL);',
					'ALTER TABLE "ai_dataset_field" ADD CONSTRAINT "f" FOREIGN KEY ("dataset_id") REFERENCES "ai_dataset"("id");',
				].join("\n"),
			},
		]);
		expect(violations).toEqual([
			{ migration: "20261029120000_naic_data_elements", table: "ai_dataset", createdIn: "20261030090000_dataset_registry" },
		]);
	});

	it("accepts a migration that creates the table itself first", () => {
		expect(
			findOutOfOrderTables([
				{ name: "20261030090000_b", sql: 'CREATE TABLE IF NOT EXISTS "t" ("id" TEXT);\nCREATE INDEX IF NOT EXISTS "t_idx" ON "t"("id");' },
				{ name: "20261029120000_a", sql: '-- ALTER TABLE "t" in a comment\nCREATE TABLE IF NOT EXISTS "t" ("id" TEXT);\nALTER TABLE "t" ADD COLUMN "x" TEXT;' },
			]),
		).toEqual([]);
	});

	it("flags an index on a table created later", () => {
		expect(
			findOutOfOrderTables([
				{ name: "2_b", sql: 'CREATE TABLE "t" ("id" TEXT);' },
				{ name: "1_a", sql: 'CREATE UNIQUE INDEX "t_key" ON "t"("id");' },
			]),
		).toEqual([{ migration: "1_a", table: "t", createdIn: "2_b" }]);
	});
});
