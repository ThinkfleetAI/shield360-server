jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(),
}));
jest.mock("@/clickhouse/migrations/migration-helper", () => ({
	__esModule: true,
	default: jest.fn(),
}));
jest.mock("@/lib/db-config", () => ({
	getDBConfigByIdInternal: jest.fn(),
	getDBConfigByUser: jest.fn(),
}));
jest.mock("@/utils/log", () => ({
	consoleLog: jest.fn(),
}));

import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import CreateCollectorTablesMigration from "@/clickhouse/migrations/create-collector-tables-migration";
import migrationHelper from "@/clickhouse/migrations/migration-helper";
import { getDBConfigByIdInternal } from "@/lib/db-config";
import { connectorDataCollector } from "@/lib/platform/common";
import {
	COLLECTOR_EVENTS,
	COLLECTOR_TABLES,
} from "@/lib/platform/collector/tables";
import {
	COLLECTOR_SCHEMA,
	COLLECTOR_TABLE_QUERIES,
	allColumns,
} from "@/lib/platform/collector/schema";
import { TENANT_COLUMN } from "@/lib/platform/collector/tenant";

const queriesFrom = (call: unknown) =>
	((call as { queries?: string[] })?.queries || []) as string[];

/** Column names a table reports itself as having. */
function columnsPresent(names: string[]) {
	(connectorDataCollector as jest.Mock).mockResolvedValue({
		data: names.map((name) => ({ name })),
		err: null,
	});
}

describe("CreateCollectorTablesMigration", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue({ id: "db-1" });
		(migrationHelper as jest.Mock).mockResolvedValue({ queriesRun: true });
		columnsPresent([]);
	});

	it("creates every table on a deployment that has none", async () => {
		await CreateCollectorTablesMigration("db-1");

		const queries = queriesFrom((migrationHelper as jest.Mock).mock.calls[0][0]);
		for (const table of Object.values(COLLECTOR_TABLES)) {
			expect(queries).toContainEqual(
				expect.stringContaining(`CREATE TABLE IF NOT EXISTS ${table} (`)
			);
		}
		expect(queries.some((q) => q.includes("RENAME TABLE"))).toBe(false);
	});

	// A machine's records used to reach these tables through materialized views
	// on otel_logs, which run inside ClickHouse and cannot know whose device a
	// record came from. Leaving one behind would keep filling a table with
	// untenanted rows.
	it("drops the views that used to fill the tables", async () => {
		await CreateCollectorTablesMigration("db-1");

		const queries = queriesFrom((migrationHelper as jest.Mock).mock.calls[0][0]);
		for (const table of Object.values(COLLECTOR_TABLES)) {
			expect(queries).toContain(`DROP VIEW IF EXISTS ${table}_mv`);
		}
		expect(queries.some((q) => q.includes("CREATE MATERIALIZED VIEW"))).toBe(false);
	});

	it("refuses to run without a tenant to scope the data to", async () => {
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue({ id: undefined });
		await expect(CreateCollectorTablesMigration("db-1")).rejects.toBeDefined();
		expect(migrationHelper).not.toHaveBeenCalled();
	});

	describe("upgrading a table that predates tenant scoping", () => {
		// A sort key's prefix cannot be changed in place, so the rows have to be
		// carried into a new table rather than altered where they are.
		const legacyColumns = ["record_id", "timestamp", "tool", "host_name", "ingested_at"];

		beforeEach(() => columnsPresent(legacyColumns));

		it("moves the table aside, carries its rows over stamped, and drops it", async () => {
			await CreateCollectorTablesMigration("db-1");

			const queries = queriesFrom((migrationHelper as jest.Mock).mock.calls[0][0]);
			const table = COLLECTOR_TABLES.usage;
			const insert = queries.find((q) => q.startsWith(`INSERT INTO ${table} `));

			expect(queries).toContain(`RENAME TABLE ${table} TO ${table}_pre_tenant`);
			expect(insert).toContain(`${TENANT_COLUMN}) SELECT`);
			expect(insert).toContain(`'db-1' FROM ${table}_pre_tenant`);
			expect(queries).toContain(`DROP TABLE ${table}_pre_tenant`);

			// Everything already collected belongs to the one tenant that was
			// writing into it, so nothing is dropped on the way across.
			for (const column of legacyColumns) {
				expect(insert).toContain(column);
			}
		});

		it("carries a column across only when the new table still has it", async () => {
			columnsPresent([...legacyColumns, "removed_long_ago"]);
			await CreateCollectorTablesMigration("db-1");

			const insert = queriesFrom((migrationHelper as jest.Mock).mock.calls[0][0]).find(
				(q) => q.startsWith(`INSERT INTO ${COLLECTOR_TABLES.usage} `)
			);
			expect(insert).not.toContain("removed_long_ago");
		});

		it("leaves a table that has already been upgraded alone", async () => {
			columnsPresent([...legacyColumns, TENANT_COLUMN]);
			await CreateCollectorTablesMigration("db-1");

			const queries = queriesFrom((migrationHelper as jest.Mock).mock.calls[0][0]);
			expect(queries.some((q) => q.includes("RENAME TABLE"))).toBe(false);
			expect(queries.some((q) => q.startsWith("INSERT INTO"))).toBe(false);
		});
	});
});

describe("collector table definitions", () => {
	const sql = COLLECTOR_TABLE_QUERIES.join("\n");

	// The whole point of the column: one customer's rows are a prefix of the
	// sort key rather than a filter applied after reading everyone's.
	it("leads every sort key with the tenant", () => {
		for (const schema of COLLECTOR_SCHEMA) {
			const create = COLLECTOR_TABLE_QUERIES.find((q) =>
				q.includes(`CREATE TABLE IF NOT EXISTS ${schema.table} (`)
			);
			expect(create).toContain(`ORDER BY (${TENANT_COLUMN},`);
		}
	});

	it("gives every table the tenant column", () => {
		for (const schema of COLLECTOR_SCHEMA) {
			expect(allColumns(schema).map((c) => c.name)).toContain(TENANT_COLUMN);
		}
	});

	it("covers every collector event exactly once", () => {
		expect(COLLECTOR_SCHEMA.map((s) => s.event).sort()).toEqual(
			Object.values(COLLECTOR_EVENTS).sort()
		);
		expect(COLLECTOR_SCHEMA.map((s) => s.table).sort()).toEqual(
			Object.values(COLLECTOR_TABLES).sort()
		);
	});

	it("sets a retention period on every table", () => {
		for (const query of COLLECTOR_TABLE_QUERIES) {
			// SHIELD: data retention — AI security findings carry their own expiry, with the default period as the fallback.
			if (query.includes(COLLECTOR_TABLES.aiSecurityEvents)) {
				expect(query).toMatch(/TTL if\(expires_at > occurred_at, toDateTime\(expires_at\), toDateTime\(occurred_at\) \+ INTERVAL \d+ DAY\) DELETE/);
				continue;
			}
			// SHIELD: runtime protection retention — the RASP tables expire each
			// row at its own stamped time, with the default period as the column default.
			if (/TTL expires_at DELETE/.test(query)) expect(query).toMatch(/expires_at DateTime DEFAULT .+ INTERVAL \d+ DAY/);
			else expect(query).toMatch(/TTL .+ INTERVAL \d+ DAY DELETE/);
		}
	});

	// The collector and this schema are built separately; a key renamed on one
	// side would leave a column silently empty. Checked against the Go source
	// when the repository is available.
	// Read across the collector's packages, not one directory: the guard
	// decision events moved to `coding/guardreport` and this stopped seeing
	// them, so it failed on a rename that had not happened.
	const cliDir = join(__dirname, "../../../../../../cli/internal");
	const maybe = existsSync(cliDir) ? it : it.skip;
	maybe("uses only event names and attribute keys the collector sends", () => {
		const goFiles = (dir: string): string[] =>
			readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
				const path = join(dir, entry.name);
				if (entry.isDirectory()) return goFiles(path);
				return entry.name.endsWith(".go") && !entry.name.endsWith("_test.go")
					? [path]
					: [];
			});
		const goSource = goFiles(cliDir)
			.map((path) => readFileSync(path, "utf8"))
			.join("\n");
		const goStrings = new Set(
			Array.from(goSource.matchAll(/"([a-z0-9_.]+)"/g), (m) => m[1])
		);
		// SHIELD: interaction records are reported only by the browser
		// extension (extension/src/shared/events.ts), not the Go collector.
		const extensionEvents = join(__dirname, "../../../../../../extension/src/shared/events.ts");
		const extensionStrings = existsSync(extensionEvents)
			? new Set(Array.from(readFileSync(extensionEvents, "utf8").matchAll(/"([a-z0-9_.]+)"/g), (m) => m[1]))
			: new Set<string>();
		const fromExtension = (value: string) => extensionStrings.has(value);
		// SHIELD: runtime protection — RASP records come from the SDKs only
		// (app/api/guard/events); their names and keys are the SDK contract's.
		const raspContract = readFileSync(join(__dirname, "../../../../../../sdk/rasp/README.md"), "utf8");
		const raspTables = new Set<string>([COLLECTOR_TABLES.raspEvents, COLLECTOR_TABLES.raspComponents, COLLECTOR_TABLES.raspVulnerabilities]);
		for (const schema of COLLECTOR_SCHEMA.filter((s) => raspTables.has(s.table))) {
			expect(raspContract).toContain(schema.event);
			for (const column of schema.columns) if (column.attr) expect(raspContract).toContain(column.attr);
		}
		// SHIELD: AI app security events are reported only by the SDKs
		// (sdk/typescript/src/ai-security/events.ts and its Python twin), which
		// build each key from its suffix.
		const sdkEvents = join(__dirname, "../../../../../../sdk/typescript/src/ai-security/events.ts");
		const sdkStrings = existsSync(sdkEvents)
			? new Set(Array.from(readFileSync(sdkEvents, "utf8").matchAll(/['"`]([a-z0-9_.]+)['"`]/g), (m) => m[1]))
			: new Set<string>();
		const AI_PREFIX = "shield360.ai_security.";
		const fromSdk = (value: string) => sdkStrings.has(value) || (value.startsWith(AI_PREFIX) && sdkStrings.has(value.slice(AI_PREFIX.length)));
		const aiSecurityKeys = new Set(
			allColumns(COLLECTOR_SCHEMA.find((s) => s.table === COLLECTOR_TABLES.aiSecurityEvents)!)
				.map((column) => column.attr)
				.filter((attr): attr is string => Boolean(attr))
		);
		for (const event of Object.values(COLLECTOR_EVENTS)) {
			if (event === COLLECTOR_EVENTS.raspEvent || event === COLLECTOR_EVENTS.raspComponent || event === COLLECTOR_EVENTS.raspVulnerability) continue;
			if (event === COLLECTOR_EVENTS.aiInteraction) {
				expect(fromExtension(event)).toBe(true);
				continue;
			}
			// SHIELD: guard heartbeats come from the app SDKs (sdk/), never the collector.
			if (event === COLLECTOR_EVENTS.guardHeartbeat) continue;
			// SHIELD: containment events come from the controller's poll (lib/security/os-layer/containment-store.ts), never the collector.
			if (event === COLLECTOR_EVENTS.containmentEvent) continue;
			if (event === COLLECTOR_EVENTS.aiSecurity) {
				expect(fromSdk(event)).toBe(true);
				continue;
			}
			expect(goStrings).toContain(event);
		}
		// SHIELD: containment events — their keys are the ones the poll writes (containment-store.ts).
		const containmentWriter = readFileSync(join(__dirname, "../../../lib/security/os-layer/containment-store.ts"), "utf8");
		for (const column of COLLECTOR_SCHEMA.find((s) => s.table === COLLECTOR_TABLES.containmentEvents)!.columns) if (column.attr) expect(containmentWriter).toContain(column.attr);
		const keys = COLLECTOR_SCHEMA.filter((schema) => !raspTables.has(schema.table) && schema.table !== COLLECTOR_TABLES.containmentEvents).flatMap((schema) =>
			allColumns(schema)
				.map((column) => column.attr)
				.filter((attr): attr is string => Boolean(attr))
		);
		expect(keys.length).toBeGreaterThan(20);
		// SHIELD: reported only by the browser extension (extension/), which
		// shares the guard decision event but not the Go source.
		const fromTheExtensionOnly = new Set([
			"shield360.guard.policy_version",
			"shield360.guard.override_reason",
			// SHIELD: file uploads checked by the extension.
			"shield360.guard.file_type",
			"shield360.guard.file_size",
			"shield360.guard.file_inspection",
			// SHIELD: security per app — the app is named by the platform (SDK
			// guard reports, the guard check API), never by a collector.
			"shield360.guard.app",
			"shield360.injection.app",
		]);
		// SHIELD: guard heartbeats — reported by the app SDKs only.
		const heartbeatKeys = new Set(
			allColumns(COLLECTOR_SCHEMA.find((s) => s.table === COLLECTOR_TABLES.guardHeartbeats)!)
				.map((column) => column.attr)
				.filter((attr): attr is string => Boolean(attr))
		);
		const interactionKeys = new Set(
			allColumns(COLLECTOR_SCHEMA.find((s) => s.table === COLLECTOR_TABLES.aiInteractions)!)
				.map((column) => column.attr)
				.filter((attr): attr is string => Boolean(attr))
		);
		for (const key of Array.from(new Set(keys))) {
			if (fromTheExtensionOnly.has(key)) continue;
			if (heartbeatKeys.has(key) && !goStrings.has(key)) continue;
			// SHIELD: data retention — stamped by the platform at ingest, never sent.
			if (key === "shield360.ai_security.expires_at") continue;
			if (aiSecurityKeys.has(key) && !goStrings.has(key)) {
				expect(fromSdk(key)).toBe(true);
				continue;
			}
			if (interactionKeys.has(key) && !goStrings.has(key)) {
				expect(fromExtension(key)).toBe(true);
				continue;
			}
			expect(goStrings).toContain(key);
		}
	});

	it("names the tables it writes to", () => {
		expect(sql).toContain(COLLECTOR_TABLES.usage);
	});
});
