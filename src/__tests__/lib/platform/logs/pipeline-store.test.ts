// SHIELD: log pipelines — ingest reads a cached, compiled pipeline; a read
// failure keeps the last one known; counts are written in batches onto the
// version that produced them; the ingest step never throws.

const findUnique = jest.fn();
const updateMany = jest.fn();
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { logPipeline: { findUnique: (...a: unknown[]) => findUnique(...a), updateMany: (...a: unknown[]) => updateMany(...a) } } }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { flushLogPipelineCounts, logPipelineFor, recordLogPipelineCounts, resetLogPipelineCaches } from "@/lib/platform/logs/pipeline/store";
import { applyLogPipeline } from "@/lib/platform/logs/pipeline/ingest";

const row = { enabled: true, version: 4, processors: [{ id: "d", type: "drop", when: [{ field: "body", op: "contains", value: "healthz" }] }] };

beforeEach(() => {
	resetLogPipelineCaches();
	findUnique.mockReset();
	updateMany.mockReset();
});

it("compiles the stored pipeline once per cache period", async () => {
	findUnique.mockResolvedValue(row);
	const a = await logPipelineFor("db1", 1000);
	const b = await logPipelineFor("db1", 2000);
	expect(a?.version).toBe(4);
	expect(b).toBe(a);
	expect(findUnique).toHaveBeenCalledTimes(1);
	await logPipelineFor("db1", 40_000);
	expect(findUnique).toHaveBeenCalledTimes(2);
});

it("keeps the last pipeline known when the read fails, and none when there never was one", async () => {
	findUnique.mockResolvedValueOnce(row).mockRejectedValueOnce(new Error("down"));
	const first = await logPipelineFor("db1", 0);
	expect(await logPipelineFor("db1", 60_000)).toBe(first);
	findUnique.mockRejectedValueOnce(new Error("down"));
	expect(await logPipelineFor("db2", 0)).toBeNull();
});

it("writes counts in batches, only onto the version that made them", async () => {
	updateMany.mockResolvedValue({ count: 1 });
	recordLogPipelineCounts("db1", 4, { seen: 3, dropped: 1, failed: 1, skipped: 0, lastFailure: "x" }, 100_000);
	await Promise.resolve();
	expect(updateMany).toHaveBeenCalledTimes(1);
	expect(updateMany.mock.calls[0][0].where).toEqual({ databaseConfigId: "db1", version: 4 });
	expect(updateMany.mock.calls[0][0].data.lastFailure).toBe("x");
	recordLogPipelineCounts("db1", 4, { seen: 2, dropped: 0, failed: 0, skipped: 0 }, 101_000);
	expect(updateMany).toHaveBeenCalledTimes(1);
	await flushLogPipelineCounts("db1", 120_000);
	expect(updateMany.mock.calls[1][0].data.linesSeen).toEqual({ increment: 2 });
});

it("runs on a logs request and drops what the pipeline drops", async () => {
	findUnique.mockResolvedValue(row);
	updateMany.mockResolvedValue({ count: 1 });
	const request = { resourceLogs: [{ scopeLogs: [{ logRecords: [{ body: { stringValue: "GET /healthz" } }, { body: { stringValue: "GET /pay" } }] }] }] };
	await applyLogPipeline("db1", request);
	expect(request.resourceLogs[0].scopeLogs[0].logRecords).toHaveLength(1);
});

it("leaves the request as it came when no pipeline can be read", async () => {
	findUnique.mockRejectedValue(new Error("down"));
	const request = { resourceLogs: [{ scopeLogs: [{ logRecords: [{ body: { stringValue: "GET /healthz" } }] }] }] };
	await expect(applyLogPipeline("db9", request)).resolves.toBeUndefined();
	expect(request.resourceLogs[0].scopeLogs[0].logRecords).toHaveLength(1);
});
