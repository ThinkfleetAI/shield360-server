/**
 * @jest-environment node
 *
 * SHIELD: the control status history API: who may read it (the same
 * permission as the control status), that it always reads the caller's own
 * environment whatever the query names, that the range is validated and
 * bounded, that the export carries the history for its range, and that the
 * daily job's route refuses anything without the cron secret.
 */
type Row = Record<string, any>;

const mockStore: { snapshots: Row[] } = { snapshots: [] };
const matches = (row: Row, where: Row = {}) =>
	Object.entries(where).every(([k, v]) => {
		if (v && typeof v === "object" && !(v instanceof Date)) {
			if ("in" in v && !(v.in as unknown[]).includes(row[k])) return false;
			if ("gte" in v && !(row[k] >= v.gte)) return false;
			if ("lte" in v && !(row[k] <= v.lte)) return false;
			return true;
		}
		return row[k] === v;
	});
const mockDb = {
	controlStatusSnapshot: {
		findMany: jest.fn(async ({ where }: { where: Row }) => mockStore.snapshots.filter((r) => matches(r, where))),
		findFirst: jest.fn(async ({ where }: { where: Row }) => mockStore.snapshots.filter((r) => matches(r, where)).sort((a, b) => a.day - b.day)[0] ?? null),
	},
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/governance/controls/sources", () => ({ readControlEvidence: jest.fn() }));
jest.mock("@/lib/platform/governance/controls/history", () => ({
	...jest.requireActual("@/lib/platform/governance/controls/history"),
	runControlSnapshots: jest.fn(async () => ({ day: "2026-10-09", environments: 2, written: 2, failed: 0, controls: 10, pruned: 0, results: [{ databaseConfigId: "cfg_a" }] })),
}));
// SHIELD: findings — the overdue alert runs after the snapshot.
jest.mock("@/lib/platform/governance/findings/overdue", () => ({ runFindingOverdueAlerts: jest.fn(async () => ({ overdue: 1, alerts: 1, failed: 0 })) }));
// SHIELD: internal audits and management reviews — their reminders run after the findings.
jest.mock("@/lib/platform/governance/management-system/reminders", () => ({ runManagementSystemReminders: jest.fn(async () => ({ audits: { overdue: 0, alerts: 0, failed: 0 }, reviews: { overdue: 1, alerts: 1, failed: 0 } })) }));
// SHIELD: NAIC AIS Program — the program document review reminder.
jest.mock("@/lib/platform/governance/ais-program/reminders", () => ({ runAisProgramReminders: jest.fn(async () => ({ overdue: 1, alerts: 1, failed: 0 })) }));
// SHIELD: AI intake — approvals lapsing soon raise their alert after the reminders.
jest.mock("@/lib/platform/governance/intake/alerts", () => ({ runIntakeExpiringAlerts: jest.fn(async () => ({ expiring: 2, alerts: 1, failed: 0 })) }));
// SHIELD: AI system impact assessments — the overdue reassessment alert runs last.
jest.mock("@/lib/platform/governance/impact/overdue", () => ({ runImpactAssessmentOverdueAlerts: jest.fn(async () => ({ overdue: 1, alerts: 1, failed: 0 })) }));
// SHIELD: agent authorization — overdue reviews and the decision log's retention.
jest.mock("@/lib/platform/agent-authorization/alerts", () => ({ runAgentReviewOverdueAlerts: jest.fn(async () => ({ overdue: 1, alerts: 1, failed: 0 })) }));
// SHIELD: verified MCP — pinned services are read again by the daily job.
jest.mock("@/lib/platform/agent-gateway/verified", () => ({ recheckPinned: jest.fn(async () => ({ checked: 2, failed: 0 })) }));
// SHIELD: agent Blueprints — permission and spend drift, raised by the daily job.
jest.mock("@/lib/platform/agent-blueprints/alerts", () => ({ runBlueprintDriftAlerts: jest.fn(async () => ({ checked: 2, drifting: 1, alerts: 1, failed: 0 })) }));
// SHIELD: agent identity coverage — the orphaned-owner pass.
jest.mock("@/lib/platform/agent-authorization/ownership", () => ({ runAgentOrphanedOwnerAlerts: jest.fn(async () => ({ orphaned: 1, alerts: 1, failed: 0 })) }));
jest.mock("@/lib/platform/agent-authorization/log", () => ({ pruneDecisions: jest.fn(async () => 3) }));
// SHIELD: inbound agents — the inbound decision log ages out in the same job.
jest.mock("@/lib/platform/inbound-agents/log", () => ({ pruneInboundDecisions: jest.fn(async () => 2) }));
jest.mock("@/lib/platform/bot-check/store", () => ({ pruneBotCheckEvents: jest.fn(async () => 4) }));
jest.mock("@/lib/platform/agent-authorization/passports/verify", () => ({ pruneIssuedPassports: jest.fn(async () => 2) }));
// SHIELD: EU AI Act Art. 73 — serious incidents past their deadline.
jest.mock("@/lib/platform/governance/eu-ai-act/alerts", () => ({ runIncidentOverdueAlerts: jest.fn(async () => ({ overdue: 1, alerts: 1, failed: 0 })) }));
// SHIELD: third-party vendor oversight — overdue reviews and lapsing due diligence.
jest.mock("@/lib/platform/governance/vendors/reminders", () => ({ runVendorReminders: jest.fn(async () => ({ reviews: { overdue: 1, alerts: 1 }, expiring: { due: 2, alerts: 1 }, failed: 0 })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as History from "@/app/api/governance/controls/history/route";
import * as Cron from "@/app/api/governance/controls/history/cron/route";
import * as Export from "@/app/api/governance/controls/export/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { readControlEvidence } from "@/lib/platform/governance/controls/sources";
import { runControlSnapshots } from "@/lib/platform/governance/controls/history";
import { CONTROL_HISTORY_MAX_RANGE_DAYS, historyRangeForPeriod } from "@/lib/platform/governance/controls/history-model";
import { CRON_JOB_ROUTES } from "@/constants/route";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { goodEvidence } from "../../../../../test-support/controls-evidence";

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
	async text() {
		return typeof this.body === "string" ? this.body : JSON.stringify(this.body);
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const asPermissions = (permissions: string[] | null) =>
	mocked(currentPrincipal).mockResolvedValue(
		permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null
	);
const get = (path: string) => new Request(`http://localhost${path}`, { method: "GET" });

const { from: FROM, to: TO } = historyRangeForPeriod("7d");
const dayOf = (key: string) => new Date(`${key}T00:00:00.000Z`);
const snapshot = (databaseConfigId: string, controlId: string, day: string, status: string) => ({
	databaseConfigId,
	framework: "eu_ai_act",
	controlId,
	day: dayOf(day),
	status,
	checksMet: status === "met" ? 1 : 0,
	checksGap: status === "gap" ? 1 : 0,
	checksNoEvidence: 0,
	checksNotApplicable: 0,
	reasons: status === "gap" ? ["audit.active"] : [],
});
const url = (q: string) => `/api/governance/controls/history?${q}`;

let CONTROL = "";
beforeEach(async () => {
	jest.clearAllMocks();
	asPermissions(["*"]);
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(readControlEvidence).mockResolvedValue({ evidence: goodEvidence(), unavailable: [] });
	const { POLICY_PACKS } = await import("@/lib/platform/governance/policy-packs");
	CONTROL = POLICY_PACKS.find((p) => p.framework === "eu_ai_act")!.controls[0].control_id;
	mockStore.snapshots = [snapshot("cfg_a", CONTROL, TO, "met"), snapshot("cfg_a", CONTROL, FROM, "gap"), snapshot("cfg_b", CONTROL, TO, "gap"), snapshot("cfg_b", CONTROL, FROM, "gap")];
});

describe("GET /api/governance/controls/history", () => {
	it("answers 401 to a caller who is not signed in and 403 to a role without compliance.read", async () => {
		asPermissions(null);
		expect((await History.GET(get(url(`framework=eu_ai_act&from=${FROM}&to=${TO}`)))).status).toBe(401);
		asPermissions(role("member"));
		expect(role("member")).not.toContain("compliance.read");
		expect((await History.GET(get(url(`framework=eu_ai_act&from=${FROM}&to=${TO}`)))).status).toBe(403);
		expect(mockDb.controlStatusSnapshot.findMany).not.toHaveBeenCalled();
	});

	it("lets the roles that read the controls read their history", async () => {
		for (const key of ["compliance", "viewer"]) {
			asPermissions(role(key));
			expect((await History.GET(get(url(`framework=eu_ai_act&from=${FROM}&to=${TO}`)))).status).toBe(200);
		}
	});

	it("returns each control's recorded days and summary for the caller's own environment, whatever the query names", async () => {
		const response = await History.GET(get(url(`framework=eu_ai_act&from=${FROM}&to=${TO}&databaseConfigId=cfg_b&tenantId=cfg_b`)));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data).toMatchObject({ framework: "eu_ai_act", from: FROM, to: TO, firstRecordedDay: FROM, presenceWindowDays: 7, breachWindowDays: 1 });
		const control = data.controls.find((c: { controlId: string }) => c.controlId === CONTROL);
		expect(control.days.map((d: { day: string; status: string }) => `${d.day}=${d.status}`)).toEqual([`${FROM}=gap`, `${TO}=met`]);
		expect(control.summary).toMatchObject({ days: 7, recorded: 2, notRecorded: 5, met: 1, gap: 1, metPercent: 14, firstGap: FROM, lastGap: FROM });
		for (const [args] of mocked(mockDb.controlStatusSnapshot.findMany).mock.calls) expect(args.where.databaseConfigId).toBe("cfg_a");
		for (const [args] of mocked(mockDb.controlStatusSnapshot.findFirst).mock.calls) expect(args.where.databaseConfigId).toBe("cfg_a");
	});

	it.each([
		["no framework", `from=${FROM}&to=${TO}`],
		["an unknown framework", `framework=sox&from=${FROM}&to=${TO}`],
		["no range", "framework=eu_ai_act"],
		["a malformed day", `framework=eu_ai_act&from=2026-13-01&to=${TO}`],
		["from after to", `framework=eu_ai_act&from=${TO}&to=${FROM}`],
		["a day not yet ended", `framework=eu_ai_act&from=${FROM}&to=2999-01-01`],
		["a range too long", `framework=eu_ai_act&from=2025-01-01&to=${TO}`],
	])("refuses %s with 400 before reading anything", async (_name, q) => {
		const response = await History.GET(get(url(q)));
		expect(response.status).toBe(400);
		expect((await response.json()).err).toBeTruthy();
		expect(mockDb.controlStatusSnapshot.findMany).not.toHaveBeenCalled();
		expect(CONTROL_HISTORY_MAX_RANGE_DAYS).toBeLessThan(700);
	});

	it("refuses a caller who resolves to no database config", async () => {
		mocked(resolveCollectorTenant).mockResolvedValue(["No database config present!", null]);
		expect((await History.GET(get(url(`framework=eu_ai_act&from=${FROM}&to=${TO}`)))).status).toBe(403);
	});

	it("answers 500 without detail when the history cannot be read", async () => {
		mocked(mockDb.controlStatusSnapshot.findMany).mockRejectedValueOnce(new Error("connection refused to 10.0.0.1"));
		const response = await History.GET(get(url(`framework=eu_ai_act&from=${FROM}&to=${TO}`)));
		expect(response.status).toBe(500);
		expect(JSON.stringify(await response.json())).not.toContain("10.0.0.1");
	});
});

describe("GET /api/governance/controls/export with history", () => {
	it("carries the period's history in the JSON, for the caller's own environment", async () => {
		const response = await Export.GET(get("/api/governance/controls/export?format=json&framework=eu_ai_act&period=7d&databaseConfigId=cfg_b"));
		expect(response.status).toBe(200);
		const body = JSON.parse(await response.text());
		expect(body.history).toMatchObject({ from: FROM, to: TO, firstRecordedDay: FROM });
		const control = body.history.frameworks[0].controls.find((c: { controlId: string }) => c.controlId === CONTROL);
		expect(control.summary).toMatchObject({ met: 1, gap: 1 });
	});

	it("takes an explicit range, and refuses a bad one", async () => {
		const ok = await Export.GET(get(`/api/governance/controls/export?format=csv&framework=eu_ai_act&from=${FROM}&to=${TO}`));
		expect(ok.status).toBe(200);
		const csv = await ok.text();
		expect(csv).toContain(`${FROM}=gap`);
		expect((await Export.GET(get(`/api/governance/controls/export?format=csv&from=${FROM}`))).status).toBe(400);
		expect((await Export.GET(get(`/api/governance/controls/export?format=json&from=${TO}&to=${FROM}`))).status).toBe(400);
	});
});

describe("POST /api/governance/controls/history/cron", () => {
	it("refuses a request without the cron secret, and runs with it", async () => {
		const route = "/api/governance/controls/history/cron";
		expect(CRON_JOB_ROUTES).toContain(route);
		const denied = await Cron.POST(new Request(`http://localhost${route}`, { method: "POST" }));
		expect(denied.status).toBe(401);
		const wrong = await Cron.POST(new Request(`http://localhost${route}`, { method: "POST", headers: { "X-CRON-JOB": "not-the-secret" } }));
		expect(wrong.status).toBe(401);
		expect(runControlSnapshots).not.toHaveBeenCalled();
		const ok = await Cron.POST(new Request(`http://localhost${route}`, { method: "POST", headers: { "X-CRON-JOB": process.env.CRON_JOB_SECRET || "true" } }));
		expect(ok.status).toBe(200);
		expect(await ok.json()).toEqual({ day: "2026-10-09", environments: 2, written: 2, failed: 0, controls: 10, pruned: 0, findings: { overdue: 1, alerts: 1, failed: 0 }, reviews: { audits: { overdue: 0, alerts: 0, failed: 0 }, reviews: { overdue: 1, alerts: 1, failed: 0 } }, intake: { expiring: 2, alerts: 1, failed: 0 }, impactAssessments: { overdue: 1, alerts: 1, failed: 0 }, agentReviews: { overdue: 1, alerts: 1, failed: 0 }, mcpPinned: { checked: 2, failed: 0 }, blueprintDrift: { checked: 2, drifting: 1, alerts: 1, failed: 0 }, agentDecisionsPruned: 3, inboundDecisionsPruned: 2, botCheckEventsPruned: 4, agentPassportsPruned: 2, agentOrphans: { orphaned: 1, alerts: 1, failed: 0 }, seriousIncidents: { overdue: 1, alerts: 1, failed: 0 }, vendors: { reviews: { overdue: 1, alerts: 1 }, expiring: { due: 2, alerts: 1 }, failed: 0 }, aisProgram: { overdue: 1, alerts: 1, failed: 0 } });
	});
});
