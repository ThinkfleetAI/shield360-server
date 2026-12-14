/**
 * @jest-environment node
 *
 * SHIELD: problem investigation — the route's permissions (read with
 * observability.read, Rex with alerts.manage), 400s for a missing or
 * malformed event and malformed JSON, the caller's scope on every read
 * (another organization's problem is a 404), raw logs only with logs.read,
 * and Rex's refusal passed through.
 */
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (permission: string, handler: object) => Object.assign(handler, { permission }),
}));
jest.mock("@/lib/demo/read-only", () => ({ withDemoReadOnly: (handler: unknown) => handler }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/alerts/scope", () => {
	class AlertError extends Error {
		constructor(
			message: string,
			readonly status = 400
		) {
			super(message);
		}
	}
	return { AlertError, alertScope: jest.fn() };
});
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal: jest.fn(), allows: (grants: string[], wanted: string) => grants.includes(wanted) }));
jest.mock("@/lib/problems/investigation-rex", () => ({ explainInvestigation: jest.fn() }));
jest.mock("@/lib/apm/read", () => ({ query: jest.fn(async () => []) }));
jest.mock("@/lib/infrastructure/read", () => ({ read: jest.fn(async () => []) }));
jest.mock("@/lib/behavior/live", () => ({ changes: jest.fn(async () => []) }));
jest.mock("@/lib/behavior/clickhouse", () => ({ liveTenantIO: jest.fn(async () => ({ read: jest.fn(async () => []) })) }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		problem: { findFirst: jest.fn() },
		incident: { findFirst: jest.fn() },
		behaviorFinding: { findFirst: jest.fn() },
	},
}));

import prisma from "@/lib/prisma";
import { alertScope } from "@/lib/alerts/scope";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { liveTenantIO } from "@/lib/behavior/clickhouse";
import { query } from "@/lib/apm/read";
import { explainInvestigation } from "@/lib/problems/investigation-rex";
import { clearInvestigationCache } from "@/lib/problems/investigation";
import * as Route from "@/app/api/telemetry/problems/[id]/investigation/route";
import * as en from "@/constants/messages/en";
import { eitherModulesForApi, moduleForApiPath, sharedModulesForApi } from "@/lib/modules/routes";

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const SCOPE = { organisationId: "org", projectId: "proj", databaseConfigId: "cfg", userId: "u1", canManage: true };
const T0 = Date.now() - 10 * 60_000;

const row = () => ({
	id: "pb1",
	organisationId: "org",
	projectId: "proj",
	databaseConfigId: "cfg",
	status: "open",
	title: "orders degraded",
	severity: "critical",
	rootNode: "service:orders",
	rootLabel: "orders",
	rootCause: { node: "service:orders", label: "orders", kind: "service", rule: "only_node", startedAt: T0, metrics: {}, signalTypes: [], alternatives: [], topErrors: [], change: null },
	blastRadius: { nodes: [], requests: 0, failedRequests: 0 },
	signals: [{ type: "detection", sourceId: "bf9", node: "service:orders", severity: "warning", title: "Virtual patch seen", startedAt: T0, lastAt: T0 }],
	signalCount: 1,
	graph: { nodes: [], edges: [] },
	incidentId: null,
	startedAt: new Date(T0),
	lastSignalAt: new Date(T0),
	closedAt: null,
	acknowledgedAt: null,
	acknowledgedByEmail: null,
	summary: null,
	summaryModel: null,
	summaryAt: null,
	updatedAt: new Date(T0),
});

const ctx = (id = "pb1") => ({ params: { id } });
const get = (event?: string) => new Request(`http://x/api/telemetry/problems/pb1/investigation${event === undefined ? "" : `?event=${encodeURIComponent(event)}`}`);
const post = (event: string, body = "{}") => new Request(`http://x/api/telemetry/problems/pb1/investigation?event=${encodeURIComponent(event)}`, { method: "POST", headers: { "content-type": "application/json" }, body });

beforeEach(() => {
	jest.clearAllMocks();
	clearInvestigationCache();
	(alertScope as jest.Mock).mockResolvedValue(SCOPE);
	(currentPrincipal as jest.Mock).mockResolvedValue({ permissions: ["observability.read", "logs.read"] });
	db.problem.findFirst.mockResolvedValue(row());
	db.incident.findFirst.mockResolvedValue(null);
	db.behaviorFinding.findFirst.mockResolvedValue(null);
});

it("reads with observability.read and asks Rex with alerts.manage", () => {
	expect((Route.GET as any).permission).toBe("observability.read");
	expect((Route.POST as any).permission).toBe("alerts.manage");
});

it("belongs to Engineering's module only: Security's problem drawer does not reach it", () => {
	const path = "/api/telemetry/problems/pb1/investigation";
	expect(moduleForApiPath(path)).toBe("observability");
	for (const method of ["GET", "POST"]) {
		expect(sharedModulesForApi(path, method)).toEqual([]);
		expect(eitherModulesForApi(path, method)).toEqual([]);
	}
});

it("answers 400 for a missing or malformed event, before reading anything", async () => {
	for (const event of [undefined, "", "bogus", "alert:", "root\u0000"]) {
		const res = await (Route.GET as any)(get(event), ctx());
		expect(res.status).toBe(400);
		expect((await res.json()).err).toBe(en.PROBLEM_INV_INVALID_EVENT);
	}
	expect(db.problem.findFirst).not.toHaveBeenCalled();
});

it("finds the problem in the caller's scope only: another organization's is a 404, and so is an event it does not have", async () => {
	const ok = await (Route.GET as any)(get("detection:bf9"), ctx());
	expect(ok.status).toBe(200);
	expect((await ok.json()).data).toMatchObject({ kind: "elsewhere", service: "orders" });
	expect(db.problem.findFirst.mock.calls[0][0].where).toEqual({ id: "pb1", organisationId: "org", projectId: "proj", databaseConfigId: "cfg" });

	(alertScope as jest.Mock).mockResolvedValueOnce({ ...SCOPE, organisationId: "other", databaseConfigId: "cfg2" });
	db.problem.findFirst.mockResolvedValueOnce(null);
	const foreign = await (Route.GET as any)(get("root"), ctx());
	expect(foreign.status).toBe(404);
	expect(db.problem.findFirst.mock.calls.at(-1)[0].where).toMatchObject({ organisationId: "other", databaseConfigId: "cfg2" });
	expect(query).not.toHaveBeenCalled();

	expect((await (Route.GET as any)(get("alert:missing"), ctx())).status).toBe(404);
	expect((await (Route.GET as any)(get("root"), ctx("../../x"))).status).toBe(404);
});

it("reads raw log lines only for a caller who may read logs", async () => {
	(currentPrincipal as jest.Mock).mockResolvedValue({ permissions: ["observability.read"] });
	const res = await (Route.GET as any)(get("root"), ctx());
	expect(res.status).toBe(200);
	const body = await res.json();
	expect(body.data.kind).toBe("root");
	expect(body.data.partial).toContain("logs_denied");
	expect(liveTenantIO).not.toHaveBeenCalled();
	// Every trace read runs on the caller's environment.
	for (const call of (query as jest.Mock).mock.calls) expect(call[0]).toBe("cfg");
});

it("asks Rex only about the root, refuses malformed JSON, and passes a refusal through", async () => {
	expect((await (Route.POST as any)(post("root", "{nope"), ctx())).status).toBe(400);
	expect((await (Route.POST as any)(post("detection:bf9"), ctx())).status).toBe(400);
	(explainInvestigation as jest.Mock).mockResolvedValue({ status: "refused", reason: "disabled" });
	const res = await (Route.POST as any)(post("root"), ctx());
	expect(res.status).toBe(200);
	expect((await res.json()).data).toEqual({ status: "refused", reason: "disabled" });
	const [scope, problem, inv] = (explainInvestigation as jest.Mock).mock.calls[0];
	expect(scope).toMatchObject({ organisationId: "org", databaseConfigId: "cfg" });
	expect(problem.id).toBe("pb1");
	expect(inv.kind).toBe("root");
});
