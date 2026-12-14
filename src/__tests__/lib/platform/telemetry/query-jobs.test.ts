/**
 * @jest-environment node
 *
 * SHIELD: background telemetry queries — the records, the routes and the
 * stream reader. Who may see, cancel and download a job (only the person who
 * asked, in the organisation and project they asked in), what a request may
 * carry (the list's own filter, never SQL), and how a result is read. The
 * worker against a real ClickHouse is in query-jobs.integration.test.ts.
 */
jest.mock("server-only", () => ({}));

type Row = Record<string, any>;
function matches(row: Row, where: Row = {}): boolean {
	for (const [key, cond] of Object.entries(where)) {
		if (key === "OR") {
			if (!(cond as Row[]).some((c) => matches(row, c))) return false;
			continue;
		}
		if (cond && typeof cond === "object" && !(cond instanceof Date)) {
			if ("in" in cond && !(cond.in as unknown[]).includes(row[key])) return false;
			if ("lt" in cond && !(row[key] instanceof Date && row[key] < cond.lt)) return false;
			continue;
		}
		if (row[key] !== cond) return false;
	}
	return true;
}
const mockRows: Row[] = [];
let mockCounter = 0;
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		telemetryQueryJob: {
			count: async ({ where }: { where?: Row }) => mockRows.filter((r) => matches(r, where)).length,
			create: async ({ data }: { data: Row }) => {
				mockCounter += 1;
				const row = {
					id: `cqueryjob${String(mockCounter).padStart(12, "0")}`,
					status: "queued",
					cancelRequested: false,
					rowsRead: BigInt(0),
					totalRows: BigInt(0),
					resultRows: 0,
					truncated: false,
					storageKey: null,
					sizeBytes: null,
					error: null,
					lockedUntil: null,
					createdAt: new Date("2026-10-13T10:00:00Z"),
					completedAt: null,
					expiresAt: null,
					...data,
				};
				mockRows.push(row);
				return { ...row };
			},
			findMany: async ({ where, take }: { where?: Row; take?: number }) =>
				mockRows.filter((r) => matches(r, where)).slice(0, take ?? 100).map((r) => ({ ...r })),
			findFirst: async ({ where }: { where?: Row }) => {
				const row = mockRows.find((r) => matches(r, where));
				return row ? { ...row } : null;
			},
			findUnique: async ({ where }: { where: { id: string } }) => {
				const row = mockRows.find((r) => r.id === where.id);
				return row ? { ...row } : null;
			},
			update: async ({ where, data }: { where: { id: string }; data: Row }) => {
				const row = mockRows.find((r) => r.id === where.id);
				Object.assign(row!, data);
				return { ...row };
			},
			updateMany: async ({ where, data }: { where?: Row; data: Row }) => {
				const hit = mockRows.filter((r) => matches(r, where));
				hit.forEach((r) => Object.assign(r, data));
				return { count: hit.length };
			},
		},
	},
}));

const mockOwner = jest.fn();
const mockCanRead = jest.fn();
jest.mock("@/lib/platform/telemetry/query-jobs/owner", () => ({
	currentQueryJobOwner: () => mockOwner(),
	ownerCanReadConfig: (...a: unknown[]) => mockCanRead(...a),
}));
const mockTarget = jest.fn();
jest.mock("@/lib/platform/traces/read", () => ({ traceQueryJobTarget: (...a: unknown[]) => mockTarget(...a) }));
const mockRun = jest.fn();
jest.mock("@/lib/platform/telemetry/query-jobs/run", () => ({
	runQueryJob: (...a: unknown[]) => mockRun(...a),
	processQueryJobQueue: jest.fn(async () => ({ done: 0, failed: 0, cancelled: 0, expired: 0 })),
}));
const mockAudit = jest.fn();
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: (...a: unknown[]) => mockAudit(...a) }));
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (_access: unknown, handler: unknown) => handler }));
jest.mock("@/constants/shield360-context", () => ({ getRequestEnvironment: () => "production" }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdForBackground: jest.fn() }));
jest.mock("@/lib/platform/connectors/datasource/clickhouse/direct-read", () => ({ resolveTracesTableRef: jest.fn() }));
const mockArchive = jest.fn();
jest.mock("@/lib/offboarding/storage", () => ({ archiveDownload: (...a: unknown[]) => mockArchive(...a) }));

import { mkdtempSync, readFileSync } from "fs";
import os from "os";
import path from "path";
import getMessage from "@/constants/messages";
import * as listRoute from "@/app/api/telemetry/query-jobs/route";
import * as jobRoute from "@/app/api/telemetry/query-jobs/[id]/route";
import * as downloadRoute from "@/app/api/telemetry/query-jobs/[id]/download/route";
import { POST as processJobs } from "@/app/api/telemetry-query-jobs/process/route";
import { MAX_ACTIVE_JOBS_PER_PERSON, progressPercent } from "@/lib/platform/telemetry/query-jobs/store";
import { countSql, pageKeysSql, pageRowsSql } from "@/lib/platform/telemetry/query-jobs/sql";

// withRouteAccess is a pass-through here; call the handlers as Next does.
type Handler = (request: Request, context?: unknown) => Promise<Response>;
const createJob = listRoute.POST as unknown as Handler;
const listJobs = listRoute.GET as unknown as Handler;
const getJob = jobRoute.GET as unknown as Handler;
const cancelJob = jobRoute.DELETE as unknown as Handler;
const downloadJob = downloadRoute.GET as unknown as Handler;

const m = getMessage();
const ALICE = { organisationId: "org-a", projectId: "proj-a", userId: "alice" };
const BOB = { organisationId: "org-a", projectId: "proj-a", userId: "bob" };
const ALICE_OTHER_PROJECT = { ...ALICE, projectId: "proj-b" };
const timeLimit = { start: "2026-09-13T00:00:00.000Z", end: "2026-10-13T00:00:00.000Z", type: "1M" };

function request(body?: unknown, headers: Record<string, string> = {}) {
	return new Request("http://localhost/api/telemetry/query-jobs", {
		method: body === undefined ? "GET" : "POST",
		headers: { "content-type": "application/json", ...headers },
		body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
	});
}
const ctx = (id: string) => ({ params: { id } });

beforeEach(() => {
	mockRows.splice(0);
	mockOwner.mockReset().mockResolvedValue(ALICE);
	mockCanRead.mockReset().mockResolvedValue(true);
	mockTarget.mockReset().mockResolvedValue({ databaseConfigId: "cfg-a", params: { timeLimit, selectedConfig: {} } });
	mockRun.mockReset().mockResolvedValue("done");
	mockAudit.mockReset();
	mockArchive.mockReset();
});

describe("POST /api/telemetry/query-jobs", () => {
	it("queues a job for the list's own filter, resolved to the caller's data source, and starts it", async () => {
		const res = await createJob(request({ signal: "exceptions", timeLimit, selectedConfig: { models: ["m"] } }), {} as never);
		expect(res.status).toBe(202);
		const { data } = await res.json();
		expect(data.status).toBe("queued");
		expect(mockTarget).toHaveBeenCalledWith(
			expect.objectContaining({ statusCode: ["STATUS_CODE_ERROR", "Error", "ERROR"], selectedConfig: { models: ["m"] }, environment: "production" })
		);
		expect(mockRows[0]).toMatchObject({ organisationId: "org-a", projectId: "proj-a", requestedByUserId: "alice", databaseConfigId: "cfg-a", signal: "exceptions" });
		// Queued only: the scheduled worker runs it, never the web request.
		expect(mockRun).not.toHaveBeenCalled();
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "telemetry.query_job.create", targetId: data.id }));
	});

	it("is a 400 for a body that is not JSON, an unknown signal, or a missing window", async () => {
		expect((await createJob(request("{not json"), {} as never)).status).toBe(400);
		expect((await createJob(request({ signal: "logs", timeLimit }), {} as never)).status).toBe(400);
		expect((await createJob(request({ signal: "traces" }), {} as never)).status).toBe(400);
		expect(mockRows).toHaveLength(0);
	});

	it("never takes SQL: unknown body fields are not stored", async () => {
		await createJob(request({ signal: "traces", timeLimit, selectedConfig: {}, query: "DROP TABLE otel_traces" }), {} as never);
		expect(JSON.stringify(mockRows[0].params)).not.toContain("DROP TABLE");
	});

	it("needs a signed-in person (an API key cannot own one)", async () => {
		mockOwner.mockResolvedValue(null);
		expect((await createJob(request({ signal: "traces", timeLimit }), {} as never)).status).toBe(401);
	});

	it("refuses a source that is not ClickHouse, and a data source the caller cannot read", async () => {
		mockTarget.mockResolvedValueOnce(null);
		expect((await createJob(request({ signal: "traces", timeLimit }), {} as never)).status).toBe(400);
		mockCanRead.mockResolvedValueOnce(false);
		expect((await createJob(request({ signal: "traces", timeLimit }), {} as never)).status).toBe(403);
		expect(mockRows).toHaveLength(0);
	});

	it(`allows ${MAX_ACTIVE_JOBS_PER_PERSON} running at once per person`, async () => {
		for (let i = 0; i < MAX_ACTIVE_JOBS_PER_PERSON; i += 1) {
			expect((await createJob(request({ signal: "traces", timeLimit }), {} as never)).status).toBe(202);
		}
		const res = await createJob(request({ signal: "traces", timeLimit }), {} as never);
		expect(res.status).toBe(429);
		expect((await res.json()).err).toBe(m.QUERY_JOB_TOO_MANY);
		mockOwner.mockResolvedValue(BOB);
		expect((await createJob(request({ signal: "traces", timeLimit }), {} as never)).status).toBe(202);
	});
});

describe("a job is the asker's alone", () => {
	async function aliceJob() {
		const res = await createJob(request({ signal: "traces", timeLimit }), {} as never);
		return (await res.json()).data.id as string;
	}

	it("lists only the caller's jobs in the current organization and project", async () => {
		await aliceJob();
		mockOwner.mockResolvedValue(BOB);
		await createJob(request({ signal: "traces", timeLimit }), {} as never);
		mockOwner.mockResolvedValue(ALICE);
		expect((await (await listJobs(request(), {} as never)).json()).data).toHaveLength(1);
		mockOwner.mockResolvedValue(ALICE_OTHER_PROJECT);
		expect((await (await listJobs(request(), {} as never)).json()).data).toHaveLength(0);
	});

	it("is not found for anyone else, and for a malformed id", async () => {
		const id = await aliceJob();
		expect((await getJob(request(), ctx(id))).status).toBe(200);
		mockOwner.mockResolvedValue(BOB);
		expect((await getJob(request(), ctx(id))).status).toBe(404);
		expect((await cancelJob(request(), ctx(id))).status).toBe(404);
		expect((await downloadJob(request(), ctx(id))).status).toBe(404);
		mockOwner.mockResolvedValue(ALICE_OTHER_PROJECT);
		expect((await getJob(request(), ctx(id))).status).toBe(404);
		mockOwner.mockResolvedValue(ALICE);
		expect((await getJob(request(), ctx("../etc/passwd"))).status).toBe(404);
	});

	it("cancels a queued job at once and flags a running one", async () => {
		const queued = await aliceJob();
		const res = await cancelJob(request(), ctx(queued));
		expect((await res.json()).data.status).toBe("cancelled");
		const running = await aliceJob();
		mockRows.find((r) => r.id === running)!.status = "running";
		const flagged = await (await cancelJob(request(), ctx(running))).json();
		expect(flagged.data).toMatchObject({ status: "running", cancelRequested: true });
	});

	it("downloads only a ready, unexpired result, while the caller can still read its data source", async () => {
		const id = await aliceJob();
		expect((await downloadJob(request(), ctx(id))).status).toBe(404); // not ready
		Object.assign(mockRows[0], { status: "ready", storageKey: `${id}.tar.gz`, expiresAt: new Date(Date.now() + 60_000), sizeBytes: BigInt(4) });
		mockArchive.mockResolvedValue({ kind: "redirect", url: "https://s3.example/signed" });
		mockCanRead.mockResolvedValueOnce(false);
		expect((await downloadJob(request(), ctx(id))).status).toBe(403);
		const ok = await downloadJob(request(), ctx(id));
		expect(ok.status).toBe(302);
		expect(mockArchive).toHaveBeenCalledWith(`${id}.tar.gz`, expect.stringMatching(/^shield360-traces-query_\d{4}-\d{2}-\d{2}_/));
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "telemetry.query_job.download", targetId: id }));
		mockRows[0].expiresAt = new Date(Date.now() - 1);
		expect((await downloadJob(request(), ctx(id))).status).toBe(404);
	});
});

describe("the scheduled route", () => {
	it("needs the cron secret", async () => {
		const prev = process.env.CRON_JOB_SECRET;
		process.env.CRON_JOB_SECRET = "s3cret-value";
		expect((await processJobs(request({}, { "X-CRON-JOB": "wrong" }))).status).toBe(401);
		expect((await processJobs(request({}, { "X-CRON-JOB": "s3cret-value" }))).status).toBe(200);
		process.env.CRON_JOB_SECRET = prev;
	});
});

describe("the query", () => {
	const params = { timeLimit, selectedConfig: { models: ["x'y"] } } as never;

	it("reads a page of keys newest first from the narrow columns, then those rows", () => {
		const keys = pageKeysSql({ table: "`db`.`otel_traces`", where: "w = 1", params, limit: 2000, offset: 0, cursor: { ts: "2026-10-01 00:00:00.000000000", spanId: "s1" } });
		expect(keys).toContain("SELECT TraceId, SpanId, toString(Timestamp) AS ts");
		expect(keys).toContain("ORDER BY Timestamp DESC, SpanId DESC");
		expect(keys).toContain("LIMIT 2000");
		expect(keys).toContain("SpanId < 's1'");
		expect(keys).not.toMatch(/SpanAttributes|SELECT \*/);
		const rows = pageRowsSql({ tracesTable: "`db`.`otel_traces`", params, keys: [{ TraceId: "t1", SpanId: "s1", ts: "x", sec: 100 }, { TraceId: "t'2", SpanId: "s2", ts: "y", sec: 90 }] });
		expect(rows).toContain("Timestamp >= toDateTime(90) AND Timestamp < toDateTime(101)");
		expect(rows).toContain("(TraceId, SpanId) IN (('t1', 's1'), ('t\\'2', 's2'))");
		expect(rows).toContain("SpanAttributes['gen_ai.request.model'] IN ('x\\'y')");
		expect(rows).not.toMatch(/Events|Links/);
	});

	it("pages one row per trace by offset, as the list does", () => {
		const perTrace = { timeLimit, selectedConfig: { agentLoop: true } } as never;
		const keys = pageKeysSql({ table: "t", where: "1", params: perTrace, limit: 10, offset: 40, cursor: { ts: "2026-10-01 00:00:00", spanId: "s" } });
		expect(keys).toContain("LIMIT 1 BY TraceId");
		expect(keys).toContain("OFFSET 40");
		expect(countSql("t", perTrace)).toContain("uniqExact(TraceId)");
	});
});

describe("progress", () => {
	it("is rows written of rows matched while running", () => {
		expect(progressPercent("running", 50, 200)).toBe(25);
		expect(progressPercent("running", 500, 200)).toBe(99);
		expect(progressPercent("queued", 5, 10)).toBe(0);
		expect(progressPercent("ready", 0, 0)).toBe(100);
	});
});

describe("writePages", () => {
	const { writePages, publicQueryError, queryJobSettings, queryJobCaps } = jest.requireActual("@/lib/platform/telemetry/query-jobs/run");
	const { PassThrough } = jest.requireActual("stream");

	function reader(total: number) {
		const all = Array.from({ length: total }, (_, i) => ({ TraceId: `t${i}`, SpanId: `s${String(total - i).padStart(5, "0")}`, ts: `ts${i}`, sec: 1000 - i }));
		const keysCalls: unknown[][] = [];
		return {
			keysCalls,
			count: async () => total,
			keys: async (cursor: { spanId: string } | null, _offset: number, n: number) => {
				keysCalls.push([cursor, n]);
				const start = cursor ? all.findIndex((k) => k.SpanId === cursor.spanId) + 1 : 0;
				return all.slice(start, start + n);
			},
			rows: async (keys: { TraceId: string; SpanId: string }[]) => [...keys].reverse().map((k) => ({ TraceId: k.TraceId, SpanId: k.SpanId, n: 1 })),
		};
	}

	async function run(total: number, limit: number, pageRows: number, cancelAfter = Infinity) {
		const out = new PassThrough();
		let text = "";
		out.on("data", (c: Buffer) => (text += c.toString()));
		const progress: [number, number][] = [];
		let checks = 0;
		const r = reader(total);
		const result = await writePages({
			reader: r,
			limit,
			out,
			pageRows,
			checkCancel: async () => ++checks > cancelAfter,
			progress: async (w: number, t: number) => {
				progress.push([w, t]);
			},
		});
		return { result, lines: text.trim() ? text.trim().split("\n").map((l) => JSON.parse(l)) : [], progress, r };
	}

	it("writes every row a page at a time, in key order, continuing from a cursor", async () => {
		const { result, lines, progress, r } = await run(25, 100, 10);
		expect(result).toEqual({ rows: 25, truncated: false, total: 25 });
		expect(lines.map((l: { TraceId: string }) => l.TraceId)).toEqual(Array.from({ length: 25 }, (_, i) => `t${i}`));
		expect(r.keysCalls[1][0]).toEqual({ ts: "ts9", spanId: "s00016" });
		expect(progress[0]).toEqual([0, 25]);
		expect(progress[progress.length - 1]).toEqual([25, 25]);
	});

	it("stops at the cap and says whether anything was left out", async () => {
		const capped = await run(25, 20, 10);
		expect(capped.result).toEqual({ rows: 20, truncated: true, total: 25 });
		const exact = await run(20, 20, 10);
		expect(exact.result.truncated).toBe(false);
	});

	it("stops between pages when canceled", async () => {
		await expect(run(100, 100, 10, 2)).rejects.toThrow("CANCELLED");
	});

	it("explains engine errors in a person's words", () => {
		expect(publicQueryError("Code: 159. DB::Exception: Timeout exceeded: elapsed 301 seconds")).toBe("timeout");
		expect(publicQueryError("Code: 158. TOO_MANY_ROWS")).toBe("too-large");
		expect(publicQueryError("Code: 201. QUOTA_EXCEEDED")).toBe("too-large");
		expect(publicQueryError("socket hang up")).toBe("failed");
	});

	it("runs read-only on two threads, never longer than the login allows", () => {
		const settings = queryJobSettings(300, { SHIELD360_QUERY_JOB_MAX_SECONDS: "99999" });
		expect(settings).toMatchObject({ readonly: "1", max_threads: 2, cancel_http_readonly_queries_on_client_close: 1 });
		expect(settings).not.toHaveProperty("priority");
		expect(settings.max_execution_time).toBe(300);
		expect(queryJobSettings(1800, { SHIELD360_QUERY_JOB_MAX_SECONDS: "120" }).max_execution_time).toBe(120);
	});

	it("caps running jobs across the fleet and per organization", () => {
		expect(queryJobCaps({})).toEqual({ global: 4, perOrganisation: 2 });
		expect(queryJobCaps({ SHIELD360_QUERY_JOB_MAX_RUNNING: "10", SHIELD360_QUERY_JOB_MAX_RUNNING_PER_ORG: "1" })).toEqual({ global: 10, perOrganisation: 1 });
	});
});
