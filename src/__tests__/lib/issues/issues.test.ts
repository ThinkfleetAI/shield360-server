/**
 * @jest-environment node
 *
 * SHIELD: error tracking — fingerprints group the same failure across values
 * and line moves (and keep no values), the scanner counts groups on issues
 * per data source, raises issue.new and issue.regression alerts, leaves
 * ignored issues quiet, claims each data source, and nothing crosses
 * projects or organizations.
 */
const { createAlertsDb } = require("../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal: jest.fn(), allows: jest.fn(() => true) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: async () => undefined }));

import { fingerprintOf, issueTitle, normaliseMessage, topFrames } from "@/lib/issues/fingerprint";
import { applyGroups, cleanText, groupRows, resetIssueScan, runIssueScan, type ScanRow } from "@/lib/issues/scan";
import { issueDetail, listIssues, setIssueStatus } from "@/lib/issues/store";
import { buildErrorLogScanQuery, buildExceptionScanQuery } from "@/lib/issues/sql";
import { resetAlertEmitMemo } from "@/lib/alerts/emit";
import type { AlertScope } from "@/lib/alerts/scope";

const NOW = new Date("2026-10-29T12:00:00Z");
const at = (s: number) => new Date(NOW.getTime() + s * 1000);
let db: any;

const JS_STACK = (line: number) => `TypeError: Cannot read properties of undefined (reading 'id')\n    at pay (/app/src/pay.js:${line}:5)\n    at async handler (/app/src/routes.js:44:12)\n    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)\n    at next (/app/node_modules/x.js:1:1)`;
const PY_STACK = 'Traceback (most recent call last):\n  File "/app/main.py", line 10, in handle\n    pay(order)\n  File "/app/pay.py", line 22, in pay\n    raise ValueError("bad amount 12.5")\nValueError: bad amount 12.5';

const row = (over: Partial<ScanRow> = {}): ScanRow => ({
	service: "checkout",
	release: "1.4.1",
	type: "TypeError",
	message: "Cannot read id of order 123",
	stack: JS_STACK(10),
	scope: "",
	n: 3,
	firstAt: at(-50),
	lastAt: at(-40),
	traceId: "t1",
	spanId: "s1",
	source: "span",
	...over,
});

const scope = (organisationId = "org_a", projectId = "proj_a", databaseConfigId = "cfg_a"): AlertScope => ({ organisationId, projectId, databaseConfigId, userId: "u1", email: "dev@example.test", canManage: true });

beforeEach(() => {
	db = mockHolder.db = createAlertsDb();
	db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "Shop" }, { id: "proj_b", organisationId: "org_b", name: "Other" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	db.databaseConfig.findMany = async () =>
		db.databaseConfig.rows.map((c: any) => ({ id: c.id, projectId: c.projectId, project: { organisationId: db.project.rows.find((p: any) => p.id === c.projectId)?.organisationId } }));
	resetIssueScan();
	resetAlertEmitMemo();
});

describe("fingerprints", () => {
	it("replaces values in messages, so nothing identifying is kept", () => {
		expect(normaliseMessage("user jane@example.com order 123 id 3f2b1c9e-1a2b-4c3d-8e9f-0a1b2c3d4e5f failed 'secret-value' at 0xdeadbeef")).toBe(
			"user <email> order <n> id <uuid> failed '<str>' at <hex>"
		);
		expect(normaliseMessage("GET https://api.example.com/v1/x?token=abc&u=1 failed")).toBe("GET https://api.example.com/v1/x?<query> failed");
	});

	it("takes the top frames without line numbers, innermost first for Python", () => {
		expect(topFrames(JS_STACK(10))).toEqual(["pay (/app/src/pay.js)", "handler (/app/src/routes.js)", "process.processTicksAndRejections (node:internal/process/task_queues)"]);
		expect(topFrames(PY_STACK)).toEqual(["pay (/app/pay.py)", "handle (/app/main.py)"]);
		expect(topFrames("java.lang.IllegalStateException: x\n\tat com.shop.Pay.charge(Pay.java:42)\n\tat com.shop.Api.post(Api.java:7)")).toEqual(["com.shop.Pay.charge (Pay.java)", "com.shop.Api.post (Api.java)"]);
	});

	it("groups the same failure across values and line moves, and splits different ones", () => {
		const a = fingerprintOf({ type: "TypeError", message: "Cannot read id of order 123", stack: JS_STACK(10) });
		const b = fingerprintOf({ type: "TypeError", message: "Cannot read id of order 456", stack: JS_STACK(11) });
		const c = fingerprintOf({ type: "RangeError", message: "Cannot read id of order 123", stack: JS_STACK(10) });
		expect(a.fingerprint).toBe(b.fingerprint);
		expect(a.fingerprint).not.toBe(c.fingerprint);
		expect(a).toMatchObject({ culprit: "pay (/app/src/pay.js)", message: "Cannot read id of order <n>" });
		expect(issueTitle(a)).toBe("TypeError: Cannot read id of order <n>");
		// A typeless error log groups by its logger too.
		expect(fingerprintOf({ type: "", message: "timeout", stack: "", scope: "a" }).fingerprint).not.toBe(fingerprintOf({ type: "", message: "timeout", stack: "", scope: "b" }).fingerprint);
	});

	it("reads at most 15 minutes, every value bound", () => {
		const ex = buildExceptionScanQuery("otel_traces", new Date(0), NOW);
		expect(ex.params).toEqual({ p_since: NOW.getTime() - 15 * 60_000, p_until: NOW.getTime() });
		expect(ex.sql).toContain("ev_name = 'exception'");
		expect(buildErrorLogScanQuery(at(-60), NOW).sql).toContain("SeverityNumber >= 17");
	});
});

describe("the scanner", () => {
	it("opens an issue with an alert, counts repeats, and adds releases", async () => {
		const source = { databaseConfigId: "cfg_a", organisationId: "org_a", projectId: "proj_a" };
		await applyGroups(source, groupRows([row(), row({ message: "Cannot read id of order 9", stack: JS_STACK(12), n: 2, release: "1.4.2", lastAt: at(-30), traceId: "t2" })]), NOW);
		expect(db.errorIssue.rows).toHaveLength(1);
		expect(db.errorIssue.rows[0]).toMatchObject({ count: BigInt(5), releases: ["1.4.1", "1.4.2"], lastTraceId: "t2", status: "open", message: "Cannot read id of order <n>" });
		expect(db.alertEvent.rows.map((a: any) => a.kind)).toEqual(["issue.new"]);
		expect(db.alertEvent.rows[0].attributes).toMatchObject({ service: "checkout", exception: "TypeError" });
		await applyGroups(source, groupRows([row({ n: 4, lastAt: at(10) })]), NOW);
		expect(db.errorIssue.rows[0].count).toBe(BigInt(9));
		expect(db.alertEvent.rows).toHaveLength(1);
	});

	it("reopens a resolved issue seen again with a regression alert, and leaves an ignored one quiet", async () => {
		const source = { databaseConfigId: "cfg_a", organisationId: "org_a", projectId: "proj_a" };
		await applyGroups(source, groupRows([row(), row({ type: "RangeError" })]), NOW);
		const [first, second] = db.errorIssue.rows;
		Object.assign(first, { status: "resolved", resolvedAt: at(0) });
		Object.assign(second, { status: "ignored", ignoredAt: at(0) });
		resetAlertEmitMemo();
		await applyGroups(source, groupRows([row({ lastAt: at(30) }), row({ type: "RangeError", lastAt: at(30) })]), at(60));
		expect(first).toMatchObject({ status: "open", regressedAt: at(60), resolvedAt: null });
		expect(second.status).toBe("ignored");
		expect(db.alertEvent.rows.map((a: any) => a.kind).sort()).toEqual(["issue.new", "issue.new", "issue.regression"]);
	});

	it("scans each data source once, from where it left off, and keeps them apart", async () => {
		const reader = jest.fn(async (cfg: string, _since: Date, _until: Date) => (cfg === "cfg_a" ? [row()] : [row({ service: "theirs" })]));
		const first = await runIssueScan({ now: NOW, reader });
		expect(first).toMatchObject({ sources: 2, scanned: 2, created: 2 });
		expect(db.errorIssue.rows.map((r: any) => [r.databaseConfigId, r.organisationId, r.service]).sort()).toEqual([
			["cfg_a", "org_a", "checkout"],
			["cfg_b", "org_b", "theirs"],
		]);
		const scanA = db.errorIssueScan.rows.find((s: any) => s.databaseConfigId === "cfg_a");
		expect(scanA.scannedUntil).toEqual(at(-30));
		// Nothing new is due until time passes.
		expect((await runIssueScan({ now: NOW, reader })).scanned).toBe(0);
		await runIssueScan({ now: at(60), reader });
		expect(reader.mock.calls[2][1]).toEqual(at(-30));
	});

	it("records a failed read on the source and tries again", async () => {
		const reader = jest.fn(async () => {
			throw new Error("boom");
		});
		expect(await runIssueScan({ now: NOW, reader })).toMatchObject({ failed: 2 });
		expect(db.errorIssueScan.rows[0].lastError).toBeTruthy();
		expect(db.errorIssueScan.rows[0].lockedUntil).toBeNull();
	});
});

describe("issues per project", () => {
	it("lists, opens and triages only the caller's own", async () => {
		await applyGroups({ databaseConfigId: "cfg_a", organisationId: "org_a", projectId: "proj_a" }, groupRows([row()]), NOW);
		const id = db.errorIssue.rows[0].id;
		expect((await listIssues(scope(), {})).items).toHaveLength(1);
		expect((await listIssues(scope("org_b", "proj_b", "cfg_b"), {})).items).toHaveLength(0);
		await expect(issueDetail(scope("org_b", "proj_b", "cfg_b"), id)).rejects.toMatchObject({ status: 404 });
		await expect(setIssueStatus(scope("org_b", "proj_b", "cfg_b"), id, { status: "resolved" })).rejects.toMatchObject({ status: 404 });
		await expect(setIssueStatus(scope(), id, { status: "deleted" })).rejects.toMatchObject({ status: 400 });
		expect(await setIssueStatus(scope(), id, { status: "resolved" }, NOW)).toMatchObject({ status: "resolved", resolvedByEmail: "dev@example.test" });
		expect((await listIssues(scope(), { status: "resolved" })).counts).toEqual({ open: 0, resolved: 1, ignored: 0 });
	});
});

describe("issue scan resilience", () => {
	const source = { databaseConfigId: "cfg_a", organisationId: "org_a", projectId: "proj_a" };

	it("cleans text the database would refuse", () => {
		expect(cleanText(null)).toBe("");
		expect(cleanText(undefined)).toBe("");
		expect(cleanText("a\u0000b")).toBe("ab");
		expect(cleanText("x\uD800y")).toBe("x\uFFFDy");
		expect(cleanText("abcdef", 3)).toBe("abc");
	});

	it("stores issues whose text has NUL bytes", async () => {
		await applyGroups(source, groupRows([row({ message: "bad\u0000value" })]), NOW);
		expect(db.errorIssue.rows).toHaveLength(1);
		expect(db.errorIssue.rows[0].message).not.toContain("\u0000");
	});

	it("skips a group the database refuses and keeps scanning the rest", async () => {
		const create = db.errorIssue.create.bind(db.errorIssue);
		let calls = 0;
		db.errorIssue.create = async (args: any) => {
			calls += 1;
			if (calls === 1) throw Object.assign(new Error("refused"), { code: "P2000" });
			return create(args);
		};
		const summary = await applyGroups(source, groupRows([row(), row({ type: "RangeError" })]), NOW);
		expect(summary.skipped).toBe(1);
		expect(summary.created).toBe(1);
		expect(db.errorIssue.rows).toHaveLength(1);
	});
});
