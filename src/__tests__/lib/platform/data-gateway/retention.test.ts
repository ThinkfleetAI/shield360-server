/**
 * @jest-environment node
 *
 * SHIELD: agent data gateway — access records age out. Records older than
 * DATA_ACCESS_RECORD_RETENTION_DAYS are deleted environment by environment;
 * a record an active legal hold in the same environment covers (the agent or
 * the Try it person named as a custodian, inside the hold's period) is kept;
 * a released hold, or another environment's hold, keeps nothing. Each
 * environment's purge is one system audit event with counts only.
 */
const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/audit/record", () => ({
	writeAuditEvent: jest.fn(async () => undefined),
	organisationOfConfig: jest.fn(async (id: string) => (id === "cfg_b" ? "org_b" : "org_a")),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

const { createDataGatewayDb, accessRecord } = require("../../../fixtures/data-gateway-db");

import { writeAuditEvent } from "@/lib/audit/record";
import { DATA_ACCESS_PURGE_AUDIT_ACTION, purgeDataAccessRecords } from "@/lib/platform/data-gateway/retention";
import { DATA_ACCESS_RECORD_RETENTION_DAYS } from "@/lib/platform/retention/periods";

const NOW = new Date("2026-10-14T12:00:00Z");
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
const OLD = daysAgo(DATA_ACCESS_RECORD_RETENTION_DAYS + 10);
const FRESH = daysAgo(DATA_ACCESS_RECORD_RETENTION_DAYS - 10);

const ids = () => (mockHolder.db.dataAccessRecord.rows as { id: string }[]).map((r) => r.id).sort();

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = createDataGatewayDb();
});

function seed(...records: Record<string, unknown>[]) {
	const rows = records.map((r) => accessRecord(r));
	mockHolder.db.dataAccessRecord.rows.push(...rows);
	return rows.map((r: { id: string }) => r.id);
}

function hold(overrides: Record<string, unknown>) {
	mockHolder.db.legalHold.rows.push({ id: `hold${mockHolder.db.legalHold.rows.length}`, databaseConfigId: "cfg_a", status: "active", custodians: [], dataFrom: null, dataTo: null, ...overrides });
}

describe("the retention horizon", () => {
	it("is a year", () => {
		expect(DATA_ACCESS_RECORD_RETENTION_DAYS).toBe(365);
	});

	it("deletes records past the horizon and keeps newer ones", async () => {
		const [old, fresh] = seed({ createdAt: OLD }, { createdAt: FRESH });
		const result = await purgeDataAccessRecords({ now: NOW });
		expect(ids()).toEqual([fresh]);
		expect(ids()).not.toContain(old);
		expect(result).toMatchObject({ dataAccessRecordsDeleted: 1, dataAccessRecordsHeld: 0, dataAccessPurgeFailed: 0 });
		expect(result.dataAccessCutoff).toBe(daysAgo(DATA_ACCESS_RECORD_RETENTION_DAYS).toISOString());
	});

	it("does nothing, and audits nothing, when no record is past the horizon", async () => {
		seed({ createdAt: FRESH });
		const result = await purgeDataAccessRecords({ now: NOW });
		expect(result.dataAccessRecordsDeleted).toBe(0);
		expect(ids()).toHaveLength(1);
		expect(writeAuditEvent).not.toHaveBeenCalled();
	});
});

describe("legal holds outrank deletion", () => {
	it("keeps an expired record whose agent an active hold names", async () => {
		const [held, notHeld] = seed({ createdAt: OLD, principalName: "Support bot" }, { createdAt: OLD, principalId: "agent_2", principalName: "Billing bot" });
		hold({ custodians: [{ type: "person", name: "support BOT" }] });
		const result = await purgeDataAccessRecords({ now: NOW });
		expect(ids()).toEqual([held]);
		expect(ids()).not.toContain(notHeld);
		expect(result).toMatchObject({ dataAccessRecordsDeleted: 1, dataAccessRecordsHeld: 1 });
	});

	it("keeps an expired Try it record of a person a hold names, by email, its local part or name", async () => {
		mockHolder.db.user.rows.push(
			{ id: "u_alice", email: "Alice@acme.example", name: "Alice A" },
			{ id: "u_bob", email: "bob@acme.example", name: "Bob B" },
			{ id: "u_carol", email: "carol@acme.example", name: "Carol C" },
			{ id: "u_dan", email: "dan@acme.example", name: "Dan D" }
		);
		const [alice, bob, carol, dan] = seed(
			{ createdAt: OLD, channel: "try_it", userId: "u_alice" },
			{ createdAt: OLD, channel: "try_it", userId: "u_bob" },
			{ createdAt: OLD, channel: "try_it", userId: "u_carol" },
			{ createdAt: OLD, channel: "try_it", userId: "u_dan" }
		);
		hold({ custodians: [{ type: "person", name: "alice@acme.example" }, { type: "person", name: "bob" }, { type: "person", name: "Carol C" }, { type: "computer", name: "dan" }] });
		await purgeDataAccessRecords({ now: NOW });
		expect(ids()).toEqual([alice, bob, carol].sort());
		expect(ids()).not.toContain(dan);
	});

	it("keeps only records inside the hold's period", async () => {
		const inside = daysAgo(DATA_ACCESS_RECORD_RETENTION_DAYS + 20);
		const before = daysAgo(DATA_ACCESS_RECORD_RETENTION_DAYS + 60);
		const [kept, gone] = seed({ createdAt: inside }, { createdAt: before });
		hold({ custodians: [{ type: "person", name: "Support bot" }], dataFrom: daysAgo(DATA_ACCESS_RECORD_RETENTION_DAYS + 30), dataTo: daysAgo(DATA_ACCESS_RECORD_RETENTION_DAYS + 15) });
		await purgeDataAccessRecords({ now: NOW });
		expect(ids()).toEqual([kept]);
		expect(ids()).not.toContain(gone);
	});

	it("ignores released holds", async () => {
		seed({ createdAt: OLD });
		hold({ status: "released", custodians: [{ type: "person", name: "Support bot" }] });
		await purgeDataAccessRecords({ now: NOW });
		expect(ids()).toEqual([]);
	});
});

describe("scoping per environment", () => {
	it("applies a hold only to its own environment's records, and audits each environment in its organization", async () => {
		const [heldA, , freshB] = seed(
			{ createdAt: OLD, databaseConfigId: "cfg_a" },
			{ createdAt: OLD, databaseConfigId: "cfg_b" },
			{ createdAt: FRESH, databaseConfigId: "cfg_b" }
		);
		// The hold is cfg_a's: the same agent name in cfg_b is not held.
		hold({ databaseConfigId: "cfg_a", custodians: [{ type: "person", name: "Support bot" }] });
		const result = await purgeDataAccessRecords({ now: NOW });
		expect(ids()).toEqual([heldA, freshB].sort());
		expect(result).toMatchObject({ dataAccessRecordsDeleted: 1, dataAccessRecordsHeld: 1 });

		const events = (writeAuditEvent as jest.Mock).mock.calls.map(([record, actor]) => ({ record, actor }));
		expect(events).toHaveLength(2);
		const a = events.find((e) => e.record.targetId === "cfg_a")!;
		const b = events.find((e) => e.record.targetId === "cfg_b")!;
		expect(a.record).toMatchObject({ action: DATA_ACCESS_PURGE_AUDIT_ACTION, category: "change", outcome: "success", metadata: { deleted: 0, heldByLegalHold: 1 } });
		expect(a.actor).toEqual({ actorType: "system", databaseConfigId: "cfg_a", organisationId: "org_a" });
		expect(b.record.metadata).toMatchObject({ deleted: 1, heldByLegalHold: 0, retentionDays: DATA_ACCESS_RECORD_RETENTION_DAYS });
		expect(b.actor).toEqual({ actorType: "system", databaseConfigId: "cfg_b", organisationId: "org_b" });
		// Counts only: no agent, person, purpose or table in the audit record.
		expect(JSON.stringify(events)).not.toMatch(/Support bot|customer support|customers/);
	});

	it("keeps going when one environment fails", async () => {
		seed({ createdAt: OLD, databaseConfigId: "cfg_a" }, { createdAt: OLD, databaseConfigId: "cfg_b" });
		const real = mockHolder.db.legalHold.findMany.getMockImplementation();
		mockHolder.db.legalHold.findMany.mockImplementation(async (args: { where: { databaseConfigId: string } }) => {
			if (args.where.databaseConfigId === "cfg_a") throw new Error("boom");
			return real(args);
		});
		const result = await purgeDataAccessRecords({ now: NOW });
		expect(result).toMatchObject({ dataAccessRecordsDeleted: 1, dataAccessPurgeFailed: 1 });
		// A failure to read holds deletes nothing in that environment.
		expect((mockHolder.db.dataAccessRecord.rows as { databaseConfigId: string }[]).map((r) => r.databaseConfigId)).toEqual(["cfg_a"]);
	});
});
