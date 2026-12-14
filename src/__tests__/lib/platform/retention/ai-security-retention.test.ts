/**
 * @jest-environment node
 *
 * SHIELD: data retention — AI security findings: the period rules (default,
 * options, an environment only shorter), each row's expiry, the purge
 * mutations (held to the tenant), the claimed purge jobs (one worker per job,
 * audited, retried), and the table's row TTL.
 */
type Row = Record<string, any>;
const jobs: Row[] = [];
const audits: Row[] = [];

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn(async () => ({ project: { organisationId: "org_a" } })) },
		dataRetentionPolicy: { findUnique: jest.fn(async () => ({ aiSecurityRetentionDays: 90 })) },
		dataRetentionOverride: { findUnique: jest.fn(async () => ({ aiSecurityRetentionDays: 30 })), findMany: jest.fn(async () => []) },
		retentionPurgeJob: {
			create: jest.fn(async ({ data }: Row) => {
				const row = { id: `job${jobs.length + 1}`, status: "pending", attempts: 0, claimedAt: null, createdAt: new Date(), ...data };
				jobs.push(row);
				return row;
			}),
			// Copies, as Prisma returns them.
			findMany: jest.fn(async () => jobs.filter((j) => j.status === "pending" || (j.status === "failed" && j.attempts < 3)).map((j) => ({ ...j }))),
			updateMany: jest.fn(async ({ where, data }: Row) => {
				const job = jobs.find((j) => j.id === where.id && j.status === where.status && j.claimedAt === where.claimedAt);
				if (!job) return { count: 0 };
				Object.assign(job, { status: data.status, claimedBy: data.claimedBy, claimedAt: data.claimedAt, attempts: job.attempts + 1 });
				return { count: 1 };
			}),
			findUnique: jest.fn(async ({ where }: Row) => jobs.find((j) => j.id === where.id) ?? null),
			update: jest.fn(async ({ where, data }: Row) => Object.assign(jobs.find((j) => j.id === where.id)!, data)),
		},
	},
}));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async (record: Row, actor: Row) => audits.push({ ...record, actor })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import {
	DEFAULT_AI_SECURITY_RETENTION_DAYS,
	effectiveAiSecurityRetentionDays,
	expiresAt,
	overrideAllowed,
	parseAiSecurityRetention,
	shortenQueries,
} from "@/lib/platform/retention/ai-security-retention";
import { aiSecurityRetentionDaysFor, queueAiSecurityPurges, resetAiSecurityRetentionCache, runAiSecurityPurges } from "@/lib/platform/retention/ai-security-retention-store";
import { COLLECTOR_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

beforeEach(() => {
	jobs.length = 0;
	audits.length = 0;
	resetAiSecurityRetentionCache();
});

describe("period rules", () => {
	it("defaults to 400 days and never lets an environment keep more than its organisation", () => {
		expect(DEFAULT_AI_SECURITY_RETENTION_DAYS).toBe(400);
		expect(effectiveAiSecurityRetentionDays(null, null)).toBe(400);
		expect(effectiveAiSecurityRetentionDays(90, null)).toBe(90);
		expect(effectiveAiSecurityRetentionDays(90, 2557)).toBe(90);
		expect(effectiveAiSecurityRetentionDays(2557, 30)).toBe(30);
		expect(effectiveAiSecurityRetentionDays(77, null)).toBe(400);
		expect(overrideAllowed(90, 180)).toBe(false);
		expect(overrideAllowed(90, 30)).toBe(true);
		expect(overrideAllowed(null, 180)).toBe(true);
	});

	it("accepts only the offered periods", () => {
		expect(parseAiSecurityRetention({ days: 180 })).toEqual({ ok: true, days: 180 });
		expect(parseAiSecurityRetention({ days: null })).toEqual({ ok: true, days: null });
		expect(parseAiSecurityRetention({ days: 45 })).toEqual({ ok: false });
		expect(parseAiSecurityRetention({})).toEqual({ ok: false });
		expect(parseAiSecurityRetention([])).toEqual({ ok: false });
	});

	it("stamps each row with its expiry", () => {
		expect(expiresAt("2026-10-29T00:00:00.000Z", 30)).toBe("2026-11-28T00:00:00.000Z");
		expect(expiresAt("not a date", 1, Date.UTC(2026, 0, 1))).toBe("2026-01-02T00:00:00.000Z");
	});

	it("purges with two mutations held to the tenant, and refuses without one", () => {
		const [del, upd] = shortenQueries("cfg_a", 30);
		expect(del).toBe(`ALTER TABLE ${COLLECTOR_TABLES.aiSecurityEvents} DELETE WHERE database_config_id = 'cfg_a' AND occurred_at < now() - INTERVAL 30 DAY`);
		expect(upd).toContain("UPDATE expires_at = occurred_at + INTERVAL 30 DAY WHERE database_config_id = 'cfg_a'");
		expect(() => shortenQueries("x'; DROP", 30)).toThrow();
		expect(() => shortenQueries("cfg_a", 0)).toThrow();
	});

	it("gives the table a row TTL on expires_at, with the default as the fallback", () => {
		const schema = COLLECTOR_SCHEMA.find((s) => s.table === COLLECTOR_TABLES.aiSecurityEvents)!;
		const query = createTableQuery(schema);
		expect(query).toContain("expires_at DateTime64(3)");
		expect(query).toContain("TTL if(expires_at > occurred_at, toDateTime(expires_at), toDateTime(occurred_at) + INTERVAL 400 DAY) DELETE");
	});
});

describe("ingest period", () => {
	it("is the organisation's clamped by the environment's, cached", async () => {
		expect(await aiSecurityRetentionDaysFor("cfg_a")).toBe(30);
	});
});

describe("purge jobs", () => {
	it("are queued only for environments whose period got shorter", async () => {
		const n = await queueAiSecurityPurges(
			[
				{ databaseConfigId: "cfg_a", beforeDays: 400, afterDays: 90 },
				{ databaseConfigId: "cfg_b", beforeDays: 90, afterDays: 400 },
			],
			"user_1"
		);
		expect(n).toBe(1);
		expect(jobs).toEqual([expect.objectContaining({ databaseConfigId: "cfg_a", days: 90, target: COLLECTOR_TABLES.aiSecurityEvents })]);
	});

	it("run once per job, audited; a failure is retried and audited as failed", async () => {
		await queueAiSecurityPurges([{ databaseConfigId: "cfg_a", beforeDays: 400, afterDays: 90 }], "user_1");
		const ran: string[] = [];
		let fail = true;
		const exec = async (q: string) => {
			if (fail) throw new Error("ClickHouse down");
			ran.push(q);
		};
		expect(await runAiSecurityPurges(10, exec, "w1")).toEqual({ claimed: 1, done: 0, failed: 1 });
		expect(audits[0]).toMatchObject({ action: "data_retention.ai_security.purge", outcome: "failed", actor: { actorType: "system", databaseConfigId: "cfg_a" } });
		fail = false;
		expect(await runAiSecurityPurges(10, exec, "w2")).toEqual({ claimed: 1, done: 1, failed: 0 });
		expect(ran).toHaveLength(2);
		expect(audits[1]).toMatchObject({ outcome: "success", metadata: { days: 90 } });
		expect(await runAiSecurityPurges(10, exec, "w3")).toEqual({ claimed: 0, done: 0, failed: 0 });
	});

	it("are never run by two workers at once", async () => {
		await queueAiSecurityPurges([{ databaseConfigId: "cfg_a", beforeDays: 400, afterDays: 90 }], null);
		const exec = jest.fn(async () => undefined);
		const [a, b] = await Promise.all([runAiSecurityPurges(10, exec, "w1"), runAiSecurityPurges(10, exec, "w2")]);
		expect(a.claimed + b.claimed).toBe(1);
		expect(exec).toHaveBeenCalledTimes(2);
	});
});
