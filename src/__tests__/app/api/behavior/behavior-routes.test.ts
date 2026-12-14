import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * The behavior engine's API: who may read findings, triage them and change
 * the organisation's settings; that findings are the caller's own
 * environment's whatever the request says; that security findings exist only
 * with the Security module and the permission to view runtime protection;
 * that malformed JSON, invalid ids, statuses and settings are refused; that
 * a project role cannot reach the organisation-wide settings; that the
 * command view's panel keeps to the projects and roles the caller has; and
 * that the job answers only the cron.
 */
const { model } = require("../../../fixtures/analyst-db");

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
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/modules/entitlements", () => ({ holdsModule: jest.fn(async () => true), modulesEnforced: () => false }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/traffic/organisation", () => ({ organisationTrafficSources: jest.fn(async () => []), withTimeout: (p: Promise<unknown>) => p }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/command/projects", () => ({
	...jest.requireActual("@/lib/command/projects"),
	commandProjects: jest.fn(),
}));
jest.mock("@/lib/behavior/run", () => ({ runBehaviorForAll: jest.fn(async () => ({ tenants: 0 })) }));
jest.mock("@/lib/behavior/live", () => ({ liveBehaviorDeps: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Findings from "@/app/api/telemetry/behavior/findings/route";
import * as Finding from "@/app/api/telemetry/behavior/findings/[id]/route";
import * as Settings from "@/app/api/telemetry/behavior/settings/route";
import * as Command from "@/app/api/command/behavior/route";
import * as Cron from "@/app/api/behavior/cron/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { holdsModule } from "@/lib/modules/entitlements";
import { writeAuditEvent } from "@/lib/audit/record";
import { commandProjects } from "@/lib/command/projects";
import { runBehaviorForAll } from "@/lib/behavior/run";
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

const mocked = <T,>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const NOW = new Date();

function as(permissions: string[] | null, organisationPermissions?: string[]) {
	mocked(currentPrincipal).mockResolvedValue(
		permissions
			? {
					kind: "user",
					userId: "user_a",
					organisationId: "org_a",
					roleKey: "custom",
					permissions: new Set(permissions),
					...(organisationPermissions ? { organisationPermissions: new Set(organisationPermissions) } : {}),
				}
			: null
	);
}

const url = (path: string) => `http://localhost${path}`;
const get = (path: string) => new Request(url(path), { method: "GET" });
const send = (method: string, path: string, body: string) => new Request(url(path), { method, headers: { "Content-Type": "application/json" }, body });
const ctx = (id: string) => ({ params: { id } });

function finding(id: string, configId: string, patch: Record<string, unknown> = {}) {
	const row = {
		id,
		organisationId: configId === "cfg_b" ? "org_b" : "org_a",
		projectId: configId === "cfg_b" ? "proj_b" : "proj_a",
		databaseConfigId: configId,
		dedupeKey: `spike:error_rate:${id}`,
		kind: "spike",
		category: "observability",
		signal: "error_rate",
		entity: "checkout",
		dimension: "",
		severity: "critical",
		status: "open",
		value: 0.4,
		evidence: { expected: 0.01, score: 12 },
		occurrences: 1,
		firstSeenAt: NOW,
		lastSeenAt: NOW,
		alertedAt: null,
		alertedSeverity: null,
		statusChangedAt: null,
		statusByUserId: null,
		createdAt: NOW,
		updatedAt: NOW,
		...patch,
	};
	mockHolder.db.behaviorFinding.rows.push(row);
	return row;
}

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = {
		behaviorFinding: model("finding", { unique: [["databaseConfigId", "dedupeKey"]] }),
		behaviorSettings: model("settings", { unique: [["organisationId"]], defaults: () => ({ updatedAt: NOW }) }),
		databaseConfig: model("config"),
	};
	mockHolder.db.databaseConfig.rows.push(
		{ id: "cfg_a", projectId: "proj_a", project: { organisationId: "org_a" } },
		{ id: "cfg_a2", projectId: "proj_a", project: { organisationId: "org_a" } },
		{ id: "cfg_b", projectId: "proj_b", project: { organisationId: "org_b" } }
	);
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(holdsModule).mockResolvedValue(true);
	finding("find_a_0001", "cfg_a");
	finding("find_a_sec01", "cfg_a", { category: "security", signal: "rasp_events", dimension: "sqli", dedupeKey: "spike:rasp" });
	finding("find_a2_001", "cfg_a2");
	finding("find_b_0001", "cfg_b");
});

describe("findings", () => {
	it("lists only the caller's own environment's findings, whatever the request says", async () => {
		as(["observability.read"]);
		const response = await Findings.GET(get("/api/telemetry/behavior/findings?databaseConfigId=cfg_b"));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data.findings.map((f: any) => f.id)).toEqual(["find_a_0001"]);
		expect(data).toMatchObject({ enabled: true, canManage: false, securityVisible: false });
	});

	it("shows security findings only with the Security module and the runtime protection permission", async () => {
		as(["observability.read", "compliance.dataprotection.view"]);
		let { data } = await (await Findings.GET(get("/api/telemetry/behavior/findings"))).json();
		expect(data.findings.map((f: any) => f.id).sort()).toEqual(["find_a_0001", "find_a_sec01"]);
		mocked(holdsModule).mockResolvedValue(false);
		({ data } = await (await Findings.GET(get("/api/telemetry/behavior/findings"))).json());
		expect(data.findings.map((f: any) => f.id)).toEqual(["find_a_0001"]);
	});

	it("refuses a caller without the Telemetry permission, nobody, and a bad status", async () => {
		as(["alerts.read"]);
		expect((await Findings.GET(get("/api/telemetry/behavior/findings"))).status).toBe(403);
		as(null);
		expect((await Findings.GET(get("/api/telemetry/behavior/findings"))).status).toBe(401);
		as(role("viewer"));
		expect((await Findings.GET(get("/api/telemetry/behavior/findings?status=bogus"))).status).toBe(400);
	});

	it("refuses an environment of another organisation", async () => {
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		as(role("admin"));
		expect((await Findings.GET(get("/api/telemetry/behavior/findings"))).status).toBe(403);
	});

	it("lets alert managers triage, audited without the evidence", async () => {
		as(["observability.read", "alerts.manage"]);
		const response = await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ status: "acknowledged" })), routeContext(ctx("find_a_0001")));
		expect(response.status).toBe(200);
		expect(mockHolder.db.behaviorFinding.rows.find((r: any) => r.id === "find_a_0001")).toMatchObject({ status: "acknowledged", statusByUserId: "user_a" });
		const [[event]] = mocked(writeAuditEvent).mock.calls;
		expect(event).toMatchObject({ action: "behavior.finding.update", targetId: "find_a_0001" });
		expect(JSON.stringify(event)).not.toContain("0.4");
	});

	it("refuses triage to a reader, and finds nothing in another environment", async () => {
		as(role("viewer"));
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ status: "resolved" })), routeContext(ctx("find_a_0001")))).status).toBe(403);
		as(role("admin"));
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ status: "resolved" })), routeContext(ctx("find_a2_001")))).status).toBe(404);
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ status: "resolved" })), routeContext(ctx("find_b_0001")))).status).toBe(404);
		expect(mockHolder.db.behaviorFinding.rows.filter((r: any) => r.status === "resolved")).toEqual([]);
	});

	it("does not let a caller who may not see a security finding triage it, and changes nothing", async () => {
		as(["observability.read", "alerts.manage"]);
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ status: "resolved" })), routeContext(ctx("find_a_sec01")))).status).toBe(404);
		expect(mockHolder.db.behaviorFinding.rows.find((r: any) => r.id === "find_a_sec01")).toMatchObject({ status: "open", statusByUserId: null });
		expect(writeAuditEvent).not.toHaveBeenCalled();
		// With the permission and the module, it may.
		as(["observability.read", "alerts.manage", "compliance.dataprotection.view"]);
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ status: "resolved" })), routeContext(ctx("find_a_sec01")))).status).toBe(200);
	});

	it("refuses malformed JSON, an unknown status or field, and an invalid id", async () => {
		as(role("admin"));
		expect((await Finding.PATCH(send("PATCH", "/x", "{nope"), routeContext(ctx("find_a_0001")))).status).toBe(400);
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ status: "deleted" })), routeContext(ctx("find_a_0001")))).status).toBe(400);
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ status: "resolved", severity: "info" })), routeContext(ctx("find_a_0001")))).status).toBe(400);
		expect((await Finding.PATCH(send("PATCH", "/x", JSON.stringify({ status: "resolved" })), routeContext(ctx("../etc")))).status).toBe(400);
	});
});

describe("settings", () => {
	it("reads the defaults for an organisation without a row", async () => {
		as(role("viewer"));
		const { data } = await (await Settings.GET(get("/api/telemetry/behavior/settings"))).json();
		expect(data).toEqual({ settings: { enabled: true, alertMinSeverity: "critical", cooldownMinutes: 60, sensitivity: "normal", predictionHorizonMinutes: 60 }, canManage: false });
	});

	it("saves a valid change for the organisation and audits before and after", async () => {
		as(role("admin"));
		const response = await Settings.PUT(send("PUT", "/x", JSON.stringify({ enabled: false, alertMinSeverity: "warning", cooldownMinutes: 30 })));
		expect(response.status).toBe(200);
		expect(mockHolder.db.behaviorSettings.rows[0]).toMatchObject({ organisationId: "org_a", enabled: false, alertMinSeverity: "warning", cooldownMinutes: 30, updatedByUserId: "user_a" });
		const [[event]] = mocked(writeAuditEvent).mock.calls;
		expect(event).toMatchObject({ action: "behavior.settings.update" });
	});

	it("refuses invalid settings and malformed JSON", async () => {
		as(role("admin"));
		for (const body of [{ enabled: "yes" }, { cooldownMinutes: 5 }, { sensitivity: "max" }, { alertMinSeverity: "loud" }, { predictionHorizonMinutes: 10_000 }, { extra: 1 }, []]) {
			expect((await Settings.PUT(send("PUT", "/x", JSON.stringify(body)))).status).toBe(400);
		}
		expect((await Settings.PUT(send("PUT", "/x", "{"))).status).toBe(400);
		expect(mockHolder.db.behaviorSettings.rows).toEqual([]);
	});

	it("keeps the organisation's settings out of reach of a project role and a reader", async () => {
		// A project role grants alert management in this project only: the organisation role decides.
		as(["observability.read", "alerts.manage"], ["observability.read"]);
		expect((await Settings.PUT(send("PUT", "/x", JSON.stringify({ enabled: false })))).status).toBe(403);
		as(role("viewer"));
		expect((await Settings.PUT(send("PUT", "/x", JSON.stringify({ enabled: false })))).status).toBe(403);
		expect(mockHolder.db.behaviorSettings.rows).toEqual([]);
	});
});

describe("the command view panel", () => {
	const source = (id: string, environment: string) => ({ id, environment, projectId: "", projectName: "", isCurrentProject: false, config: {} });
	const project = (projectId: string, sources: string[], grants: string[]) => ({
		projectId,
		projectName: projectId.toUpperCase(),
		sources: sources.map((s) => source(s, s === "cfg_a2" ? "staging" : "production")),
		grants: new Set(grants),
	});

	it("lists active findings of the projects and environments the caller may read, with security per project role", async () => {
		as(["command.read"], ["command.read"]);
		mocked(commandProjects).mockResolvedValue([project("proj_a", ["cfg_a", "cfg_a2"], ["observability.read", "compliance.dataprotection.view"])]);
		const { data } = await (await Command.GET(get("/api/command/behavior"))).json();
		expect(data.visible).toBe(true);
		expect(data.items.map((i: any) => i.id).sort()).toEqual(["find_a2_001", "find_a_0001", "find_a_sec01"]);
		expect(data.items.find((i: any) => i.id === "find_a2_001")).toMatchObject({ projectId: "proj_a", environment: "staging" });
		expect(data.items.some((i: any) => i.databaseConfigId === "cfg_b")).toBe(false);
	});

	it("hides a project whose role does not allow the Telemetry hub, and security without the module", async () => {
		as(["command.read"], ["command.read"]);
		mocked(holdsModule).mockResolvedValue(false);
		mocked(commandProjects).mockResolvedValue([project("proj_a", ["cfg_a"], ["observability.read", "compliance.dataprotection.view"]), project("proj_c", ["cfg_a2"], ["alerts.read"])]);
		const { data } = await (await Command.GET(get("/api/command/behavior"))).json();
		expect(data.items.map((i: any) => i.id)).toEqual(["find_a_0001"]);
		expect(data.projects.find((p: any) => p.projectId === "proj_c").restricted).toEqual(["behavior"]);
	});

	it("refuses a project filter naming a project the caller may not read", async () => {
		as(["command.read"], ["command.read"]);
		mocked(commandProjects).mockResolvedValue([project("proj_a", ["cfg_a"], ["observability.read"])]);
		expect((await Command.GET(get("/api/command/behavior?project=proj_b"))).status).toBe(403);
	});
});

describe("the job", () => {
	it("is on the middleware's cron route list, so its secret reaches the handler", () => {
		const { CRON_JOB_ROUTES } = jest.requireActual("@/constants/route");
		const { BEHAVIOR_CRON_ROUTE } = jest.requireActual("@/lib/behavior/cron");
		expect(CRON_JOB_ROUTES).toContain(BEHAVIOR_CRON_ROUTE);
	});

	it("answers only the cron", async () => {
		const response = await Cron.POST(new Request(url("/api/behavior/cron"), { method: "POST" }));
		expect(response.status).toBe(401);
		expect(runBehaviorForAll).not.toHaveBeenCalled();
	});
});
