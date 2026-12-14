/**
 * @jest-environment node
 *
 * SHIELD: service level objectives — the routes. Who may read and change SLOs
 * (401 signed out, 403 without telemetry or alert management), malformed and
 * invalid bodies refused (400: JSON, target, window, threshold, OpenSLO),
 * nothing reachable from another environment, project or organization (404),
 * the burn-rate rules it adds, and changes reaching the audit log.
 */
const { createAlertsDb, model } = require("../../../fixtures/alerts-db");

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
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// No ClickHouse here: every read is empty.
jest.mock("@/lib/slo/read", () => ({ ...jest.requireActual("@/lib/slo/read"), traceReader: () => async () => [] }));

import * as Slos from "@/app/api/telemetry/slos/route";
import * as SloItem from "@/app/api/telemetry/slos/[id]/route";
import * as SloRules from "@/app/api/telemetry/slos/[id]/alert-rules/route";
import * as SloExport from "@/app/api/telemetry/slos/[id]/openslo/route";
import * as SloImport from "@/app/api/telemetry/slos/openslo/route";
import * as Suggest from "@/app/api/telemetry/slos/suggest/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import { createRule } from "@/lib/alerts/service";
import { toOpenSlo } from "@/lib/slo/openslo";
import getMessage from "@/constants/messages";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
let db: any;

function as(permissions: string[] | null, organisationId = "org_a") {
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId: "user_admin", organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);
}

function req(method: string, path: string, body?: unknown, raw?: string) {
	const text = raw ?? (body === undefined ? "" : JSON.stringify(body));
	const request = {
		method,
		url: `https://app.shield360.ai${path}`,
		headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? "application/json" : null) },
		json: async () => JSON.parse(text),
		text: async () => text,
		clone: () => request,
	};
	return request as unknown as Request;
}

async function call(handler: any, request: Request, params?: Record<string, string>) {
	const response = await handler(request, { params: params || {} });
	const type = response.headers.get("Content-Type") || "";
	return { status: response.status as number, body: type.includes("yaml") ? await response.text() : ((await response.json()) as any), type };
}

const sloBody = (over: Record<string, unknown> = {}) => ({ name: "Checkout availability", service: "checkout", indicator: "availability", target: 99.9, ...over });

function seedSlo(over: Record<string, unknown> = {}) {
	const row = {
		id: `slo_${db.serviceLevelObjective.rows.length + 1}`,
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		name: "Seeded",
		description: "",
		service: "checkout",
		indicator: "availability",
		latencyThresholdMs: null,
		uptimeMonitorId: null,
		target: 99.9,
		windowDays: 28,
		filledFrom: null,
		filledThrough: null,
		snapshot: null,
		refreshedAt: null,
		lastError: null,
		createdAt: new Date(),
		...over,
	};
	db.serviceLevelObjective.rows.push(row);
	return row;
}

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = createAlertsDb();
	db.serviceLevelObjective = model("serviceLevelObjective", { prefix: "slo", defaults: () => ({ description: "", filledFrom: null, filledThrough: null, snapshot: null, refreshedAt: null, lastError: null, createdAt: new Date() }) });
	db.sloHour = model("sloHour", { prefix: "h" });
	db.$transaction = async (ops: Promise<unknown>[]) => Promise.all(ops);
	db.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "A" }, { id: "proj_a2", organisationId: "org_a", name: "A2" }, { id: "proj_b", organisationId: "org_b", name: "B" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_a_staging", projectId: "proj_a" }, { id: "cfg_a2", projectId: "proj_a2" }, { id: "cfg_b", projectId: "proj_b" });
	db.user.rows.push({ id: "user_admin", email: "admin@a.example" });
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as(["*"]);
});

describe("permissions", () => {
	const changes = () =>
		[
			[Slos.POST, req("POST", "/api/telemetry/slos", sloBody()), {}],
			[SloItem.PATCH, req("PATCH", "/api/telemetry/slos/slo_1", { target: 99 }), { id: "slo_1" }],
			[SloItem.DELETE, req("DELETE", "/api/telemetry/slos/slo_1"), { id: "slo_1" }],
			[SloRules.POST, req("POST", "/api/telemetry/slos/slo_1/alert-rules", {}), { id: "slo_1" }],
			[SloImport.POST, req("POST", "/api/telemetry/slos/openslo", undefined, "kind: SLO"), {}],
		] as const;
	const reads = () =>
		[
			[Slos.GET, req("GET", "/api/telemetry/slos"), {}],
			[SloItem.GET, req("GET", "/api/telemetry/slos/slo_1"), { id: "slo_1" }],
			[SloExport.GET, req("GET", "/api/telemetry/slos/slo_1/openslo"), { id: "slo_1" }],
			[Suggest.GET, req("GET", "/api/telemetry/slos/suggest?service=checkout"), {}],
		] as const;

	it("refuses everyone signed out", async () => {
		as(null);
		for (const [handler, request, params] of [...changes(), ...reads()]) expect((await call(handler, request, params)).status).toBe(401);
	});

	it("needs alert management to change SLOs, and telemetry to read them", async () => {
		seedSlo();
		as(["observability.read"]);
		for (const [handler, request, params] of changes()) expect((await call(handler, request, params)).status).toBe(403);
		for (const [handler, request, params] of reads()) expect((await call(handler, request, params)).status).toBe(200);
		as(["alerts.read"]);
		for (const [handler, request, params] of reads()) expect((await call(handler, request, params)).status).toBe(403);
		expect(db.serviceLevelObjective.rows).toHaveLength(1);
	});
});

describe("validation", () => {
	it("refuses malformed JSON and bad targets, windows and thresholds", async () => {
		const m = getMessage();
		expect((await call(Slos.POST, req("POST", "/api/telemetry/slos", undefined, "{not json"))).status).toBe(400);
		const bad: [Record<string, unknown>, string][] = [
			[sloBody({ target: 100 }), m.SLO_INVALID_TARGET(50, 99.999)],
			[sloBody({ target: "lots" }), m.SLO_INVALID_TARGET(50, 99.999)],
			[sloBody({ windowDays: 90 }), m.SLO_INVALID_WINDOW("7, 28, 30")],
			[sloBody({ indicator: "latency", latencyThresholdMs: -5 }), m.SLO_INVALID_THRESHOLD(1, 600_000)],
			[sloBody({ indicator: "uptime", uptimeMonitorId: "mon_elsewhere" }), m.SLO_INVALID_MONITOR],
		];
		db.uptimeMonitor.rows.push({ id: "mon_elsewhere", organisationId: "org_b", projectId: "proj_b", name: "Theirs", service: "" });
		for (const [body, err] of bad) expect(await call(Slos.POST, req("POST", "/api/telemetry/slos", body))).toMatchObject({ status: 400, body: { err } });
		seedSlo();
		expect((await call(SloItem.PATCH, req("PATCH", "/api/telemetry/slos/slo_1", undefined, "]"), { id: "slo_1" })).status).toBe(400);
		expect((await call(SloItem.PATCH, req("PATCH", "/api/telemetry/slos/slo_1", { windowDays: 3 }), { id: "slo_1" })).status).toBe(400);
		expect((await call(SloItem.GET, req("GET", "/api/telemetry/slos/..%2f"), { id: "../x" })).status).toBe(404);
		expect(db.serviceLevelObjective.rows).toHaveLength(1);
	});

	it("creates, changes and deletes an SLO, defaulting to 28 days, and audits it", async () => {
		const created = await call(Slos.POST, req("POST", "/api/telemetry/slos", sloBody()));
		expect(created).toMatchObject({ status: 201, body: { data: { windowDays: 28, target: 99.9, service: "checkout" } } });
		const id = created.body.data.id;
		expect(db.serviceLevelObjective.rows[0]).toMatchObject({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", createdByUserId: "user_admin" });
		expect(await call(SloItem.PATCH, req("PATCH", `/api/telemetry/slos/${id}`, { target: 99.5, windowDays: 7 }), { id })).toMatchObject({ status: 200, body: { data: { target: 99.5, windowDays: 7 } } });
		expect((await call(SloItem.DELETE, req("DELETE", `/api/telemetry/slos/${id}`), { id })).status).toBe(200);
		expect(db.serviceLevelObjective.rows).toHaveLength(0);
		expect(mocked(writeAuditEvent).mock.calls.length).toBe(3);
	});
});

describe("isolation", () => {
	it("never shows or changes another environment's, project's or organization's SLO", async () => {
		seedSlo({ id: "slo_staging", databaseConfigId: "cfg_a_staging" });
		seedSlo({ id: "slo_other_project", projectId: "proj_a2", databaseConfigId: "cfg_a2" });
		seedSlo({ id: "slo_other_org", organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b" });
		seedSlo({ id: "slo_mine" });
		const list = await call(Slos.GET, req("GET", "/api/telemetry/slos"));
		expect(list.body.data.items.map((s: any) => s.id)).toEqual(["slo_mine"]);
		for (const id of ["slo_staging", "slo_other_project", "slo_other_org"]) {
			expect((await call(SloItem.GET, req("GET", `/api/telemetry/slos/${id}`), { id })).status).toBe(404);
			expect((await call(SloItem.PATCH, req("PATCH", `/api/telemetry/slos/${id}`, { target: 90 }), { id })).status).toBe(404);
			expect((await call(SloItem.DELETE, req("DELETE", `/api/telemetry/slos/${id}`), { id })).status).toBe(404);
			expect((await call(SloRules.POST, req("POST", `/api/telemetry/slos/${id}/alert-rules`, {}), { id })).status).toBe(404);
			expect((await call(SloExport.GET, req("GET", `/api/telemetry/slos/${id}/openslo`), { id })).status).toBe(404);
		}
		expect(db.serviceLevelObjective.rows.map((r: any) => r.target)).toEqual([99.9, 99.9, 99.9, 99.9]);
		// A config of another organization's project is refused outright.
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await call(Slos.GET, req("GET", "/api/telemetry/slos"))).status).toBe(403);
	});

	it("filters to one app for the app's page", async () => {
		seedSlo({ id: "slo_web", service: "web" });
		seedSlo({ id: "slo_pay", service: "pay" });
		const list = await call(Slos.GET, req("GET", "/api/telemetry/slos?service=pay"));
		expect(list.body.data.items.map((s: any) => s.id)).toEqual(["slo_pay"]);
	});
});

describe("burn-rate rules and OpenSLO", () => {
	it("adds a page and a ticket rule, and deleting the SLO removes them", async () => {
		seedSlo({ id: "slo_1" });
		const added = await call(SloRules.POST, req("POST", "/api/telemetry/slos/slo_1/alert-rules", {}), { id: "slo_1" });
		expect(added.status).toBe(201);
		expect(db.alertRule.rows.map((r: any) => [r.type, r.severity, r.params.alertOn, r.databaseConfigId])).toEqual([
			["slo_burn_rate", "critical", ["page"], "cfg_a"],
			["slo_burn_rate", "warning", ["ticket"], "cfg_a"],
		]);
		const detail = await call(SloItem.GET, req("GET", "/api/telemetry/slos/slo_1"), { id: "slo_1" });
		expect(detail.body.data.rules).toHaveLength(2);
		expect(detail.body.data.snapshot.status).toBe("no_data");
		await call(SloItem.DELETE, req("DELETE", "/api/telemetry/slos/slo_1"), { id: "slo_1" });
		expect(db.alertRule.rows).toHaveLength(0);
	});

	it("refuses a burn-rate rule for an SLO outside the caller's environment", async () => {
		seedSlo({ id: "slo_staging", databaseConfigId: "cfg_a_staging" });
		const scope = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", userId: "user_admin", canManage: true };
		await expect(createRule(scope, { name: "x", type: "slo_burn_rate", params: { sloId: "slo_staging" } })).rejects.toMatchObject({ status: 400 });
	});

	it("imports an OpenSLO document and exports it back, refusing a bad one", async () => {
		const yaml = toOpenSlo({ id: "x", name: "Pay latency", description: "", service: "pay", indicator: "latency", latencyThresholdMs: 250, uptimeMonitorId: null, target: 99, windowDays: 30 });
		const imported = await call(SloImport.POST, req("POST", "/api/telemetry/slos/openslo", undefined, yaml));
		expect(imported).toMatchObject({ status: 201, body: { data: { name: "Pay latency", indicator: "latency", latencyThresholdMs: 250, target: 99, windowDays: 30 } } });
		const id = imported.body.data.id;
		const exported = await call(SloExport.GET, req("GET", `/api/telemetry/slos/${id}/openslo`), { id });
		expect(exported.status).toBe(200);
		expect(exported.type).toContain("application/yaml");
		expect(exported.body).toContain("thresholdMs: 250");
		for (const doc of ["", "kind: [", yaml.replace("duration: 30d", "duration: 1y")]) {
			expect((await call(SloImport.POST, req("POST", "/api/telemetry/slos/openslo", undefined, doc))).status).toBe(400);
		}
		expect(db.serviceLevelObjective.rows).toHaveLength(1);
	});
});
