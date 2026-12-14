/**
 * @jest-environment node
 */
const findUnique = jest.fn();
const findFirst = jest.fn();
const update = jest.fn();

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		legalHold: {
			findUnique: (...a: unknown[]) => findUnique(...a),
			findFirst: (...a: unknown[]) => findFirst(...a),
			update: (...a: unknown[]) => update(...a),
		},
	},
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(),
	intelligenceDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));

import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { COLLECTOR_SCHEMA } from "@/lib/platform/collector/schema";
import { HOLD_SOURCES } from "@/lib/platform/compliance/hold-sources";
import {
	exportHold,
	parseHoldInput,
	preserveHold,
	releaseHold,
} from "@/lib/platform/compliance/legal-holds";

const command = connectorDataCollector as jest.Mock;
const read = intelligenceDataCollector as jest.Mock;
const commands = () => command.mock.calls.map(([p]) => p.query as string);

const HOLD = {
	id: "cholda1b2c3d4e5f6g7h8i9",
	databaseConfigId: "tenant-a",
	organisationId: "org-1",
	name: "Acme v. Example",
	reference: "CASE-1",
	status: "active",
	custodians: [
		{ type: "person", name: "o'brien" },
		{ type: "computer", name: "mac-1" },
	],
	dataFrom: new Date("2026-01-01T00:00:00Z"),
	dataTo: null,
	lastPreservedAt: null,
	createdAt: new Date("2026-09-19T00:00:00Z"),
	createdByEmail: "legal@acme.test",
};

beforeEach(() => {
	jest.clearAllMocks();
	command.mockResolvedValue({ data: "ok" });
	read.mockResolvedValue({ data: [], err: null });
	update.mockImplementation(async ({ data }: { data: object }) => ({ ...HOLD, ...data }));
});

describe("parseHoldInput", () => {
	it("needs a name and at least one custodian, and drops anything malformed", () => {
		expect(parseHoldInput({ custodians: [{ type: "person", name: "a" }] })[0]).toMatch(/name/);
		expect(parseHoldInput({ name: "x", custodians: [{ type: "robot", name: "a" }] })[0]).toMatch(/person or computer/);
		const [, input] = parseHoldInput({
			name: " Matter ",
			custodians: [
				{ type: "person", name: "ana" },
				{ type: "person", name: "ana" },
				{ type: "computer", name: "mac" },
			],
			dataFrom: "2026-01-01",
		});
		expect(input).toMatchObject({ name: "Matter", custodians: [{ type: "person", name: "ana" }, { type: "computer", name: "mac" }] });
		expect(parseHoldInput({ name: "x", custodians: [{ type: "person", name: "a" }], dataFrom: "2026-02-01", dataTo: "2026-01-01" })[0]).toMatch(/starts after/);
	});
});

describe("preserveHold", () => {
	it("copies every source inside ClickHouse, scoped to the tenant and the custodians", async () => {
		findUnique.mockResolvedValue(HOLD);
		await preserveHold(HOLD.id);
		const inserts = commands().filter((q) => q.startsWith("INSERT INTO shield360_legal_hold_records"));
		expect(inserts).toHaveLength(HOLD_SOURCES.length);
		expect(HOLD_SOURCES.length).toBe(COLLECTOR_SCHEMA.length + 2);
		const collector = inserts.slice(0, COLLECTOR_SCHEMA.length);
		for (const q of collector) {
			expect(q).toContain("database_config_id = 'tenant-a'");
			expect(q).toContain("user_name IN ('o\\'brien')");
			expect(q).toContain("host_name IN ('mac-1')");
			expect(q).toContain(`'${HOLD.id}'`);
			expect(q).toContain(">= parseDateTimeBestEffort('2026-01-01 00:00:00')");
			expect(q).not.toContain("ingested_at >="); // first run: everything
		}
		for (const [, , tenant] of command.mock.calls) expect(tenant).toBe("tenant-a");
		expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ lastError: null }) }));
	});

	it("also copies the custodian's AI sessions and traces from the tenant's own database", async () => {
		findUnique.mockResolvedValue(HOLD);
		await preserveHold(HOLD.id);
		const traces = commands().find((q) => q.includes("FROM otel_traces"));
		expect(traces).toBeDefined();
		// The tenant is the connection, not a column: the copy is stamped with the hold's tenant.
		expect(traces).toContain("SELECT 'tenant-a', '" + HOLD.id + "', 'otel_traces'");
		expect(traces).not.toContain("database_config_id = 'tenant-a'");
		// Every identity a span may carry, case-insensitively, plus the machine.
		expect(traces).toContain("lower(ResourceAttributes['coding_agent.os_user']) IN (lower('o\\'brien'))");
		expect(traces).toContain("lower(ResourceAttributes['gen_ai.user.name']) IN (lower('o\\'brien'))");
		expect(traces).toContain("ResourceAttributes['host.name'] IN ('mac-1')");
		expect(traces).toContain("Timestamp >= parseDateTimeBestEffort('2026-01-01 00:00:00')");
		expect(traces).toContain("formatRowNoNewline('JSONEachRow', *)");
	});

	it("after the first run reads only what arrived since, with an overlap", async () => {
		findUnique.mockResolvedValue({ ...HOLD, lastPreservedAt: new Date("2026-09-19T10:00:00Z"), preservedSources: HOLD_SOURCES.map((s) => s.table) });
		await preserveHold(HOLD.id);
		expect(commands()[0]).toContain("ingested_at >= parseDateTimeBestEffort('2026-09-19 09:00:00')");
		// Spans can be flushed late, so the traces source looks a day back.
		const traces = commands().find((q) => q.includes("FROM otel_traces"));
		expect(traces).toContain("Timestamp >= parseDateTimeBestEffort('2026-09-18 10:00:00')");
	});

	it("copies a source the hold has never copied in full, then remembers it", async () => {
		const all = HOLD_SOURCES.map((s) => s.table);
		const older = all.filter((t) => t !== "shield360_activity_provenance");
		findUnique.mockResolvedValue({ ...HOLD, lastPreservedAt: new Date("2026-09-19T10:00:00Z"), preservedSources: older });
		await preserveHold(HOLD.id);
		const provenance = commands().find((q) => q.includes("FROM shield360_activity_provenance"))!;
		expect(provenance).toContain("database_config_id = 'tenant-a'");
		expect(provenance).not.toContain("ingested_at >="); // its first, full copy
		expect(commands()[0]).toContain("ingested_at >="); // the others stay incremental
		expect(update.mock.calls[0][0].data.preservedSources.sort()).toEqual([...all].sort());
	});

	it("keeps the watermark when a source fails, so nothing is skipped", async () => {
		const last = new Date("2026-09-19T10:00:00Z");
		findUnique.mockResolvedValue({ ...HOLD, lastPreservedAt: last });
		command.mockResolvedValueOnce({ err: "TIMEOUT_EXCEEDED" });
		await preserveHold(HOLD.id);
		expect(update.mock.calls[0][0].data.lastPreservedAt).toBe(last);
		expect(update.mock.calls[0][0].data.lastError).toMatch(/TIMEOUT/);
	});

	it("does nothing for a released hold", async () => {
		findUnique.mockResolvedValue({ ...HOLD, status: "released" });
		await preserveHold(HOLD.id);
		expect(command).not.toHaveBeenCalled();
	});
});

describe("releaseHold", () => {
	it("records who and why, and removes only this hold's copies in this tenant", async () => {
		findFirst.mockResolvedValue(HOLD);
		await releaseHold({ organisationId: "org-1", tenantId: "tenant-a", userId: "u1", email: "legal@acme.test" }, HOLD.id, "Matter settled");
		expect(update.mock.calls[0][0].data).toMatchObject({ status: "released", releasedByEmail: "legal@acme.test", releaseReason: "Matter settled" });
		expect(commands()).toEqual([
			`ALTER TABLE shield360_legal_hold_records DELETE WHERE database_config_id = 'tenant-a' AND hold_id = '${HOLD.id}'`,
		]);
		expect(findFirst).toHaveBeenCalledWith({ where: { id: HOLD.id, databaseConfigId: "tenant-a" } });
	});

	it("refuses a malformed id without looking it up", async () => {
		expect(await releaseHold({ organisationId: "o", tenantId: "tenant-a", userId: "u" }, "x' OR 1=1", "r")).toBeNull();
		expect(findFirst).not.toHaveBeenCalled();
	});
});

describe("exportHold", () => {
	it("starts with a manifest and gives each record whole, with its source", async () => {
		findFirst.mockResolvedValue(HOLD);
		read.mockImplementation(async ({ query }: { query: string }) =>
			query.includes("uniqExact")
				? { data: [{ source: "shield360_guard_events", records: 1 }], err: null }
				: { data: [{ source: "shield360_guard_events", occurred: "2026-09-18 10:00:00.000", record: '{"event_id":"e1","kinds":"ssn"}' }], err: null }
		);
		const out = await exportHold("tenant-a", HOLD.id, "legal@acme.test");
		const [manifest, first] = out!.body.trim().split("\n").map((l) => JSON.parse(l));
		expect(manifest.manifest).toMatchObject({ hold: { id: HOLD.id, reference: "CASE-1" }, recordsBySource: { shield360_guard_events: 1 }, exportedBy: "legal@acme.test", truncated: false });
		expect(first).toEqual({ source: "shield360_guard_events", occurredAt: "2026-09-18 10:00:00.000", record: { event_id: "e1", kinds: "ssn" } });
		for (const [params] of read.mock.calls) expect(params.query).toContain("database_config_id = 'tenant-a'");
	});
});
