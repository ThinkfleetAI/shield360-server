/**
 * @jest-environment node
 */
import { readdirSync, readFileSync, statSync } from "fs";
import path from "path";
import { COLLECTOR_SCHEMA } from "@/lib/platform/collector/schema";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { classifyTable, NOT_PERSON_DATA, PERSON_SOURCES } from "@/lib/offboarding/person-sources";

// Every table must say whether it holds data about a person, so an access or
// erasure request cannot silently miss a table somebody added later.

const SRC = path.resolve(__dirname, "../../..");

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((entry) => {
		const full = path.join(dir, entry);
		if (statSync(full).isDirectory()) return entry === "__tests__" ? [] : sourceFiles(full);
		return /\.tsx?$/.test(entry) ? [full] : [];
	});
}

/** Every ClickHouse table name the code declares as a *_TABLE / *_TABLE_NAME constant. */
function declaredTables(): string[] {
	const names = new Set<string>();
	const pattern = /[A-Z0-9_]*TABLE(?:_NAME)?[A-Z0-9_]*\s*=\s*\n?\s*"((?:shield360_|otel_)[a-z0-9_]+)"/g;
	for (const file of [...sourceFiles(path.join(SRC, "lib")), ...sourceFiles(path.join(SRC, "clickhouse"))]) {
		for (const match of Array.from(readFileSync(file, "utf8").matchAll(pattern))) names.add(match[1]);
	}
	return Array.from(names).sort();
}

describe("person data classification", () => {
	it("covers every collector table in schema.ts as person data", () => {
		for (const schema of COLLECTOR_SCHEMA) {
			expect([schema.table, classifyTable(schema.table).kind]).toEqual([schema.table, "person"]);
		}
	});

	it("classifies every OpenTelemetry table (views excepted)", () => {
		const tables = Object.values(OTEL_TABLES).filter((t) => !t.endsWith("_mv"));
		const unclassified = tables.filter((t) => classifyTable(t).kind === "unclassified");
		expect(unclassified).toEqual([]);
		expect(classifyTable(OTEL_TABLES.traces).kind).toBe("person");
		expect(classifyTable(OTEL_TABLES.logs).kind).toBe("person");
	});

	it("classifies every table the code declares, so a new one cannot be missed", () => {
		const tables = declaredTables();
		expect(tables.length).toBeGreaterThan(40);
		const unclassified = tables.filter((t) => classifyTable(t).kind === "unclassified");
		expect(unclassified).toEqual([]);
	});

	it("never classifies a table both ways", () => {
		const both = PERSON_SOURCES.map((s) => s.table).filter((t) => t in NOT_PERSON_DATA);
		expect(both).toEqual([]);
		expect(new Set(PERSON_SOURCES.map((s) => s.table)).size).toBe(PERSON_SOURCES.length);
	});

	it("matches a person by every identity, case-insensitively", () => {
		const who = { names: ["'ana'"], emails: ["'ana@acme.test'"] };
		const usage = classifyTable("shield360_collector_usage");
		if (usage.kind !== "person") throw new Error("expected person");
		expect(usage.source.predicate(who)).toBe("(lower(user_name) IN ('ana', 'ana@acme.test'))");
		const traces = classifyTable("otel_traces");
		if (traces.kind !== "person") throw new Error("expected person");
		expect(traces.source.predicate(who)).toContain("lower(ResourceAttributes['coding_agent.os_user']) IN ('ana', 'ana@acme.test')");
		expect(traces.source.predicate(who)).not.toContain("host.name");
		// Exact identities only: another person sharing an email's local part is not matched.
		expect(traces.source.predicate(who)).not.toContain("splitByChar");
	});

	it("reports an unknown table as unclassified rather than guessing", () => {
		expect(classifyTable("shield360_brand_new").kind).toBe("unclassified");
	});
});
