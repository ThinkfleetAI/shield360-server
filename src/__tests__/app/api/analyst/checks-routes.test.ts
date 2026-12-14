/**
 * @jest-environment node
 *
 * The analyst's checks API: who may read the checks' status and the savings
 * total, and who may run the checks now; that the environment is the
 * caller's own whatever the request says; that malformed JSON, unknown
 * fields and unknown kinds are refused; that "Run checks now" is limited to
 * once every ten minutes and never overlaps a running scan; and that the
 * scheduled job answers only the cron.
 */
const { createAnalystDb } = require("../../../fixtures/analyst-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({
	refuseChangeForAccess: jest.fn(async () => null),
	refuseWhenLicenseReadOnly: jest.fn(async () => null),
	withLicensedChange: (handler: unknown) => handler,
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/chat/config", () => ({ getChatConfig: jest.fn(async () => ({ data: null })), getChatConfigWithApiKey: jest.fn(async () => ({ data: null })) }));
jest.mock("@/lib/platform/chat/litellm", () => ({ platformChatConfig: jest.fn(() => null) }));
jest.mock("@/lib/platform/chat/stream", () => ({ getModelInstance: jest.fn() }));
jest.mock("@/lib/platform/chat/metering", () => ({ meterChatUsage: jest.fn(async () => true) }));
jest.mock("ai", () => ({ generateText: jest.fn(), stepCountIs: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(async () => ({ data: [] })),
	dataCollector: jest.fn(async () => ({ data: [] })),
	connectorDataCollector: jest.fn(async () => ({ data: [] })),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Checks from "@/app/api/analyst/checks/route";
import * as ChecksCron from "@/app/api/analyst/checks/cron/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { writeAuditEvent } from "@/lib/audit/record";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

class FullResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new FullResponse(body, init);
	}
	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const url = (path: string) => `http://localhost${path}`;
const get = (path: string) => new Request(url(path), { method: "GET" });
const post = (body: string, path = "/api/analyst/checks") => new Request(url(path), { method: "POST", headers: { "Content-Type": "application/json" }, body });

function as(permissions: string[] | null) {
	mocked(currentPrincipal).mockResolvedValue(
		permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null
	);
}

function costFinding(id: string, configId: string, high: number) {
	mockHolder.db.analystFinding.rows.push({
		id,
		organisationId: configId === "cfg_b" ? "org_b" : "org_a",
		databaseConfigId: configId,
		kind: "cost",
		sourceType: "check",
		sourceId: "idle_seats",
		status: "new",
		evidence: { estimate: { monthlyLow: high / 2, monthlyHigh: high, currency: "USD" } },
	});
}

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = createAnalystDb();
	mockHolder.db.databaseConfig.rows.push(
		{ id: "cfg_a", projectId: "proj_a", environment: "production", createdAt: new Date(), project: { organisationId: "org_a", isDefault: true } },
		{ id: "cfg_b", projectId: "proj_b", environment: "production", createdAt: new Date(), project: { organisationId: "org_b", isDefault: true } }
	);
	mockHolder.db.user.rows.push({ id: "user_a", email: "admin@acme.test" });
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(intelligenceDataCollector).mockResolvedValue({ data: [] });
	costFinding("cost_a", "cfg_a", 120);
	costFinding("cost_b", "cfg_b", 9_999);
});

describe("reading the checks", () => {
	it("gives a reader the caller's own environment's status and savings, whatever the request says", async () => {
		as(role("viewer"));
		const response = await Checks.GET(get("/api/analyst/checks?databaseConfigId=cfg_b"));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data.savings).toEqual({ monthlyLow: 60, monthlyHigh: 120, currency: "USD", findings: 1 });
		expect(data.canManage).toBe(false);
		expect(data.lastScan).toBeNull();
		expect(data.checks.length).toBeGreaterThan(10);
	});

	it("refuses a role without the findings, nobody, and an environment of another organization", async () => {
		as(["alerts.read"]);
		expect((await Checks.GET(get("/api/analyst/checks"))).status).toBe(403);
		as(null);
		expect((await Checks.GET(get("/api/analyst/checks"))).status).toBe(401);
		as(role("viewer"));
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await Checks.GET(get("/api/analyst/checks"))).status).toBe(403);
	});
});

describe("running the checks now", () => {
	it("runs every check for a role that may triage, audited, and returns what changed", async () => {
		as(role("analyst"));
		const response = await Checks.POST(post("{}"));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data.summary).toMatchObject({ failedChecks: [], raised: 0 });
		expect(data.status.lastScan).toMatchObject({ trigger: "manual", outcome: "ok", running: false });
		expect(data.status.nextManualRunAt).not.toBeNull();
		expect(mockHolder.db.analystCheckScan.rows[0]).toMatchObject({ databaseConfigId: "cfg_a", lastRequestedByUserId: "user_a" });
		const [event] = mocked(writeAuditEvent).mock.calls.map(([e]) => e);
		expect(event).toMatchObject({ action: "analyst.checks.run", targetId: "cfg_a" });
		// Every query the checks sent was this environment's.
		for (const [arg, , tenant] of mocked(intelligenceDataCollector).mock.calls) {
			expect((arg as { query: string }).query).toContain("database_config_id = 'cfg_a'");
			expect(tenant).toBe("cfg_a");
		}
	});

	it("runs one kind when asked", async () => {
		as(role("admin"));
		const { data } = await (await Checks.POST(post(JSON.stringify({ kind: "cost" })))).json();
		expect(mockHolder.db.analystCheckScan.rows[0].summary.kinds).toEqual(["cost"]);
		expect(data.summary.checks).toBe(6);
	});

	it("runs the story pass or drift alone when asked, drift whatever its weekly cadence", async () => {
		as(role("analyst"));
		const story = await (await Checks.POST(post(JSON.stringify({ kind: "story" })))).json();
		expect(story.data.summary).toMatchObject({ checks: 1, failedChecks: [] });
		expect(mockHolder.db.analystCheckScan.rows[0].summary.kinds).toEqual(["story"]);
		mockHolder.db.analystCheckScan.rows[0].lastStartedAt = new Date(Date.now() - 11 * 60_000);
		mockHolder.db.analystCheckScan.rows[0].summary.lastRuns = { behaviour_drift: new Date().toISOString() };
		const drift = await (await Checks.POST(post(JSON.stringify({ kind: "drift" })))).json();
		expect(drift.data.summary).toMatchObject({ checks: 1, skipped: [] });
		expect(drift.data.status.checks.map((c: { id: string }) => c.id)).toEqual(expect.arrayContaining(["story_pass", "behaviour_drift"]));
	});

	it("refuses a reader who may not triage", async () => {
		as(role("viewer"));
		expect((await Checks.POST(post("{}"))).status).toBe(403);
		expect(mockHolder.db.analystCheckScan.rows).toHaveLength(0);
	});

	it("refuses malformed JSON, unknown fields and unknown kinds with 400", async () => {
		as(role("analyst"));
		expect((await Checks.POST(post("{not json"))).status).toBe(400);
		expect((await Checks.POST(post(JSON.stringify({ kind: "narrative" })))).status).toBe(400);
		expect((await Checks.POST(post(JSON.stringify({ kind: "cost", databaseConfigId: "cfg_b" })))).status).toBe(400);
		expect((await Checks.POST(post(JSON.stringify([])))).status).toBe(400);
		expect(mockHolder.db.analystCheckScan.rows).toHaveLength(0);
	});

	it("allows one run every ten minutes, and none while a scan is running", async () => {
		as(role("analyst"));
		expect((await Checks.POST(post("{}"))).status).toBe(200);
		const again = await Checks.POST(post("{}"));
		expect(again.status).toBe(429);
		const scan = mockHolder.db.analystCheckScan.rows[0];
		scan.lastStartedAt = new Date(Date.now() - 11 * 60_000);
		scan.lockedUntil = new Date(Date.now() + 60_000);
		expect((await Checks.POST(post("{}"))).status).toBe(409);
		scan.lockedUntil = null;
		expect((await Checks.POST(post("{}"))).status).toBe(200);
	});
});

describe("the scheduled job", () => {
	it("answers only the cron", async () => {
		const prior = process.env.CRON_JOB_SECRET;
		process.env.CRON_JOB_SECRET = "s3cret-value";
		try {
			const refused = await ChecksCron.POST(new Request(url("/api/analyst/checks/cron"), { method: "POST", headers: { "X-CRON-JOB": "true" } }));
			expect(refused.status).toBe(401);
			expect(mockHolder.db.analystCheckScan.rows).toHaveLength(0);
			const ran = await ChecksCron.POST(new Request(url("/api/analyst/checks/cron"), { method: "POST", headers: { "X-CRON-JOB": "s3cret-value" } }));
			expect(ran.status).toBe(200);
			expect(await ran.json()).toEqual({ due: 2, scanned: 2, busy: 0, failed: 0, narratives: expect.any(Object) });
		} finally {
			process.env.CRON_JOB_SECRET = prior;
		}
	});
});
