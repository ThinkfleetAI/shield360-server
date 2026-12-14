/**
 * @jest-environment node
 *
 * SHIELD: content capture — retention of the credential store and of captured
 * contents, and the proof that contents and credentials never reach exports,
 * the SIEM, Rex, search or telemetry: they live in their own table that no
 * export, SIEM stream or Rex query reads, OTLP ingest drops their attributes,
 * and an organisation export leaves their content columns out.
 */
const prismaMock = {
	capturedCredential: { groupBy: jest.fn(), deleteMany: jest.fn() },
	retentionPurgeJob: { findMany: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
	databaseConfig: { findUnique: jest.fn(async () => ({ project: { organisationId: "org_a" } })) },
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return prismaMock; } }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined) }));
const readCapturePolicy = jest.fn();
jest.mock("@/lib/platform/capture/store", () => ({ readCapturePolicy: (...a: unknown[]) => readCapturePolicy(...a) }));

import { purgeCapturedCredentials } from "@/lib/platform/capture/credentials";
import { capturePurgeQuery, runCapturePurges } from "@/lib/platform/capture/purge";
import { DEFAULT_CONTENT_CAPTURE } from "@/lib/platform/capture/model";
import { EDGE_CAPTURE_CONTENT_COLUMNS, EDGE_CAPTURES_TABLE } from "@/lib/platform/capture/table";
import { CAPTURE_ATTRIBUTE_PREFIX } from "@/lib/platform/capture/ingest";
import { isSecretColumn } from "@/lib/offboarding/tables";
import { validateSQL } from "@/lib/platform/chat/sql-validator";
import { guardQuery, networkQuery, gatewayQuery, provenanceQuery, interactionQuery, openShellQuery } from "@/lib/platform/siem/sources";
import { retainOtlpRequest } from "@/lib/platform/retention/content";
import { DEFAULT_DATA_RETENTION } from "@/lib/platform/retention/model";
import { CONTENT_TABLES } from "@/lib/platform/retention/content-fields";

const NOW = new Date("2026-11-08T12:00:00Z");
const DAY = 86_400_000;

beforeEach(() => jest.clearAllMocks());

describe("credential store retention", () => {
	it("deletes rows not seen within each environment's period, and every row where credentials are no longer kept", async () => {
		prismaMock.capturedCredential.groupBy.mockResolvedValue([{ databaseConfigId: "cfg_a" }, { databaseConfigId: "cfg_off" }, { databaseConfigId: "cfg_err" }]);
		prismaMock.capturedCredential.deleteMany.mockResolvedValue({ count: 2 });
		const policyOf = async (id: string) => {
			if (id === "cfg_err") throw new Error("unreadable");
			return { settings: { ...DEFAULT_CONTENT_CAPTURE, mode: "all" as const, storeCredentials: id === "cfg_a", credentialDays: 7 } };
		};
		const out = await purgeCapturedCredentials(policyOf, NOW);
		expect(prismaMock.capturedCredential.deleteMany.mock.calls.map(([a]) => a.where)).toEqual([
			{ databaseConfigId: "cfg_a", lastSeenAt: { lt: new Date(NOW.getTime() - 7 * DAY) } },
			{ databaseConfigId: "cfg_off" },
		]);
		expect(out).toEqual({ environments: 3, deleted: 4 });
	});

	it("runs on the data retention purge cron with the capture purges, claiming each job once", async () => {
		prismaMock.retentionPurgeJob.findMany.mockResolvedValue([{ id: "job1", status: "pending", claimedAt: null, databaseConfigId: "cfg_a" }]);
		prismaMock.retentionPurgeJob.updateMany.mockResolvedValue({ count: 1 });
		prismaMock.capturedCredential.groupBy.mockResolvedValue([]);
		const exec = jest.fn(async () => undefined);
		const run = await runCapturePurges(20, exec, "w1");
		expect(exec).toHaveBeenCalledWith(`ALTER TABLE ${EDGE_CAPTURES_TABLE} DELETE WHERE database_config_id = 'cfg_a'`, "cfg_a");
		expect(run).toMatchObject({ claimed: 1, done: 1, failed: 0 });
		expect(prismaMock.retentionPurgeJob.findMany.mock.calls[0][0].where.target).toBe(EDGE_CAPTURES_TABLE);
		expect(() => capturePurgeQuery("x' OR 1=1 --")).toThrow();
	});
});

describe("contents and credentials stay out of every other path", () => {
	it("are in a table no SIEM stream reads", () => {
		const cursor = { t: "2026-11-08 00:00:00", id: "" };
		const queries = [guardQuery("cfg_a", cursor, 10), networkQuery("cfg_a", cursor, 10), gatewayQuery("cfg_a", cursor, 10), provenanceQuery("cfg_a", cursor, 10), interactionQuery("cfg_a", cursor, 10), openShellQuery("otel_traces", cursor, 10)];
		for (const q of queries) {
			expect(q).not.toContain(EDGE_CAPTURES_TABLE);
			expect(q).not.toContain(CAPTURE_ATTRIBUTE_PREFIX);
		}
	});

	it("are refused to Rex's SQL and not among the tables search reads", () => {
		expect(validateSQL(`SELECT request_body FROM ${EDGE_CAPTURES_TABLE}`).valid).toBe(false);
		expect((CONTENT_TABLES as readonly string[]).includes(EDGE_CAPTURES_TABLE)).toBe(false);
	});

	it("leave their content columns out of an organisation export", () => {
		for (const column of EDGE_CAPTURE_CONTENT_COLUMNS) expect(isSecretColumn(EDGE_CAPTURES_TABLE, column)).toBe(true);
		expect(isSecretColumn(EDGE_CAPTURES_TABLE, "request_id")).toBe(false);
	});

	it("never reach telemetry: OTLP ingest drops every capture attribute, whatever the setting", () => {
		const secret = ["live", "bearer", "value"].join("-");
		const request = {
			resourceSpans: [
				{
					resource: { attributes: [{ key: "shield360.capture.request.headers", value: { stringValue: `[["authorization","Bearer ${secret}"]]` } }] },
					scopeSpans: [
						{
							spans: [
								{
									name: "edge request",
									attributes: [
										{ key: "shield360.capture.request.body", value: { stringValue: `{"password":"${secret}"}` } },
										{ key: "shield360.edge.path", value: { stringValue: "/api" } },
									],
									events: [{ name: "shield360.edge.event", attributes: [{ key: "shield360.capture.response.body", value: { stringValue: secret } }] }],
								},
							],
						},
					],
				},
			],
		};
		const everything = { ...DEFAULT_DATA_RETENTION, storeContent: true, storeToolContent: true, storeSensitiveValues: true, storeFreeText: true, maskPii: false };
		retainOtlpRequest("traces", request, everything);
		const text = JSON.stringify(request);
		expect(text).not.toContain(secret);
		expect(text).not.toContain(CAPTURE_ATTRIBUTE_PREFIX);
		expect(text).toContain("shield360.edge.path");
	});
});
