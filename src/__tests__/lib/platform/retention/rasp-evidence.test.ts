/**
 * @jest-environment node
 *
 * SHIELD: attack evidence — what a runtime protection event keeps of the
 * attacker's input and the operation it reached. Content: nothing unless the
 * environment stores content; then credentials as their kind and the
 * tenant's keyed fingerprint (never any character of the value), personal
 * data masked as the tenant chose, control characters shown, bounded with a
 * marker. Whatever the SDK already did.
 */
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: jest.fn() }) }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/clickhouse/migrations/migration-helper", () => ({ __esModule: true, default: jest.fn(async () => ({ queriesRun: true })) }));
import { cleanEvidenceText, MAX_RASP_OPERATION_LENGTH, MAX_RASP_PAYLOAD_LENGTH, retainEventAttrs, TRUNCATED_MARKER } from "@/lib/platform/retention/events";
import { DEFAULT_DATA_RETENTION, type DataRetentionSettings } from "@/lib/platform/retention/model";
import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";
import { raspEvidenceColumnQueries } from "@/clickhouse/migrations/add-rasp-evidence-columns-migration";
import { RASP_EVENTS_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";
import { raspPurgeStatements } from "@/lib/platform/retention/rasp-retention-apply";

const NOTHING: DataRetentionSettings = { ...DEFAULT_DATA_RETENTION, storeContent: false };
const CONTENT: DataRetentionSettings = { ...DEFAULT_DATA_RETENTION, storeContent: true, maskPii: true };
// Built at run time: a credential-shaped value the server must recognise.
const RAW_KEY = "sk-ant-" + "q".repeat(40);

const rasp = (attrs: Record<string, unknown>, settings: DataRetentionSettings, key?: string) =>
	retainEventAttrs(COLLECTOR_EVENTS.raspEvent, { "shield360.rasp.attack": "sql_injection", ...attrs }, settings, key ? { fingerprintKey: key } : undefined);

describe("retention gating", () => {
	it("keeps no input or operation when the environment does not store content", () => {
		const out = rasp({ "shield360.rasp.payload": "1 OR 1=1", "shield360.rasp.operation": "SELECT * FROM t WHERE id = 1 OR 1=1", "shield360.rasp.snippet": "1 OR 1=1" }, NOTHING);
		expect(out).not.toHaveProperty("shield360.rasp.payload");
		expect(out).not.toHaveProperty("shield360.rasp.operation");
		expect(out).not.toHaveProperty("shield360.rasp.snippet");
		expect(out["shield360.rasp.attack"]).toBe("sql_injection");
	});

	it("keeps them when it does, and drops empty values", () => {
		const out = rasp({ "shield360.rasp.payload": "1 OR 1=1", "shield360.rasp.operation": "SELECT * FROM t WHERE id = 1 OR 1=1", "shield360.rasp.snippet": "  " }, CONTENT);
		expect(out["shield360.rasp.payload"]).toBe("1 OR 1=1");
		expect(out["shield360.rasp.operation"]).toBe("SELECT * FROM t WHERE id = 1 OR 1=1");
		expect(rasp({ "shield360.rasp.payload": "   " }, CONTENT)).not.toHaveProperty("shield360.rasp.payload");
	});
});

describe("credentials", () => {
	it("are replaced with their kind and the tenant's fingerprint, never any part of the value", () => {
		const out = rasp({ "shield360.rasp.payload": `x' UNION SELECT '${RAW_KEY}'`, "shield360.rasp.operation": `SELECT name FROM t WHERE k = 'x' UNION SELECT '${RAW_KEY}'` }, CONTENT, "tenant-key");
		const payload = String(out["shield360.rasp.payload"]);
		const operation = String(out["shield360.rasp.operation"]);
		expect(payload).toMatch(/\[api_key:fp_[0-9a-f]{8}\]/);
		expect(operation).toMatch(/\[api_key:fp_[0-9a-f]{8}\]/);
		for (const text of [payload, operation]) {
			expect(text).not.toContain("sk-ant");
			expect(text).not.toContain("qqqq");
		}
		// The same value fingerprints the same in both, so the operation still shows where the input went.
		expect(payload.match(/fp_[0-9a-f]{8}/)?.[0]).toBe(operation.match(/fp_[0-9a-f]{8}/)?.[0]);
	});

	it("without the tenant's key, are their kind alone", () => {
		expect(String(rasp({ "shield360.rasp.payload": RAW_KEY }, CONTENT)["shield360.rasp.payload"])).toBe("[api_key]");
	});
});

describe("personal data", () => {
	it("is masked in the input and the operation", () => {
		const out = rasp({ "shield360.rasp.payload": "' OR email = 'ana@acme.test' --", "shield360.rasp.operation": "SELECT * FROM users WHERE name = '' OR email = 'ana@acme.test' --'" }, CONTENT);
		expect(out["shield360.rasp.payload"]).toBe("' OR email = '[email]' --");
		expect(String(out["shield360.rasp.operation"])).not.toContain("ana@acme.test");
	});
});

describe("bounds", () => {
	it("cuts the input to 2 KB and the operation to 4 KB, marking the cut", () => {
		const out = rasp({ "shield360.rasp.payload": "union select ".repeat(500), "shield360.rasp.operation": "select name from t where ".repeat(500) }, CONTENT);
		const payload = String(out["shield360.rasp.payload"]);
		const operation = String(out["shield360.rasp.operation"]);
		expect(payload.length).toBe(MAX_RASP_PAYLOAD_LENGTH);
		expect(operation.length).toBe(MAX_RASP_OPERATION_LENGTH);
		expect(payload.endsWith(TRUNCATED_MARKER)).toBe(true);
		expect(operation.endsWith(TRUNCATED_MARKER)).toBe(true);
	});

	it("leaves a value that fits as it is", () => {
		expect(cleanEvidenceText("../../etc/passwd", { maskPii: true }, 2048)).toBe("../../etc/passwd");
	});

	it("shows control characters instead of keeping them, and keeps line breaks", () => {
		expect(cleanEvidenceText("../../etc/passwd\u0000.png", { maskPii: true }, 2048)).toBe("../../etc/passwd\\x00.png");
		expect(cleanEvidenceText("SELECT 1;\nDROP TABLE t", { maskPii: true }, 2048)).toBe("SELECT 1;\nDROP TABLE t");
	});
});

describe("storage", () => {
	it("adds the columns idempotently, the content emptied with the snippet", () => {
		const queries = raspEvidenceColumnQueries();
		expect(queries.every((q) => q.includes("ADD COLUMN IF NOT EXISTS"))).toBe(true);
		expect(queries).toContain("ALTER TABLE shield360_rasp_events ADD COLUMN IF NOT EXISTS payload String DEFAULT '' TTL snippet_expires_at");
		expect(queries).toContain("ALTER TABLE shield360_rasp_events ADD COLUMN IF NOT EXISTS operation String DEFAULT '' TTL snippet_expires_at");
		expect(createTableQuery(RASP_EVENTS_SCHEMA)).toMatch(/payload String TTL snippet_expires_at/);
		expect(createTableQuery(RASP_EVENTS_SCHEMA)).toMatch(/operation String TTL snippet_expires_at/);
	});

	it("empties old evidence for this tenant only when the snippet period is shortened", () => {
		const [stmt] = raspPurgeStatements("cfg_a", { snippets: 2 });
		expect(stmt.query).toContain("payload = if(occurred_at < now() - INTERVAL 2 DAY, '', payload)");
		expect(stmt.query).toContain("operation = if(occurred_at < now() - INTERVAL 2 DAY, '', operation)");
		expect(stmt.query).toContain("database_config_id = 'cfg_a'");
	});
});
