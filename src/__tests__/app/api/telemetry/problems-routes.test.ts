/**
 * @jest-environment node
 *
 * SHIELD: problems — the routes' permissions, malformed JSON, and the store's
 * tenant scoping: every read and write names the caller's organization,
 * project and environment, so another one's problem is a 404.
 */
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (permission: string, handler: object) => Object.assign(handler, { permission }),
}));
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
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
jest.mock("@/lib/incidents/store", () => ({ acknowledgeIncident: jest.fn(async () => ({})) }));
jest.mock("@/lib/problems/rex", () => ({ summarizeProblem: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		problem: { findMany: jest.fn(), findFirst: jest.fn(), count: jest.fn(), updateMany: jest.fn() },
		incident: { findFirst: jest.fn() },
	},
}));

import prisma from "@/lib/prisma";
import { alertScope } from "@/lib/alerts/scope";
import { acknowledgeIncident } from "@/lib/incidents/store";
import { summarizeProblem } from "@/lib/problems/rex";
import * as List from "@/app/api/telemetry/problems/route";
import * as Detail from "@/app/api/telemetry/problems/[id]/route";
import * as Ack from "@/app/api/telemetry/problems/[id]/acknowledge/route";
import * as Summary from "@/app/api/telemetry/problems/[id]/summary/route";
import * as en from "@/constants/messages/en";

const db = prisma as unknown as { problem: Record<string, jest.Mock>; incident: Record<string, jest.Mock> };
const SCOPE = { organisationId: "org", projectId: "proj", databaseConfigId: "cfg", userId: "u1", email: "a@b.c", canManage: true };
const WHERE = { organisationId: "org", projectId: "proj", databaseConfigId: "cfg" };

const row = (over: Record<string, unknown> = {}) => ({
	id: "pb1",
	organisationId: "org",
	projectId: "proj",
	databaseConfigId: "cfg",
	status: "open",
	openKey: "service:api",
	title: "api degraded",
	severity: "critical",
	rootNode: "service:api",
	rootLabel: "api",
	rootCause: { node: "service:api", label: "api", kind: "service", rule: "only_node", startedAt: 1, metrics: { requests: 1, errorRate: 0.5, p95: 3 }, signalTypes: ["alert"], alternatives: [], topErrors: [], change: null },
	blastRadius: { nodes: [{ node: "service:web", label: "web", kind: "service", affected: true, requests: 1, errorRate: 0.1, depth: 1 }], requests: 10, failedRequests: 4 },
	signals: [{ type: "alert", sourceId: "al1", node: "service:api", severity: "critical", title: "x", startedAt: 1, lastAt: 2 }],
	signalCount: 1,
	graph: { nodes: [], edges: [] },
	incidentId: "inc1",
	startedAt: new Date(1),
	lastSignalAt: new Date(2),
	closedAt: null,
	acknowledgedAt: null,
	acknowledgedByUserId: null,
	acknowledgedByEmail: null,
	summary: null,
	summaryModel: null,
	summaryAt: null,
	createdAt: new Date(1),
	updatedAt: new Date(2),
	...over,
});

const ctx = (id = "pb1") => ({ params: { id } });
const post = (body = "{}") => new Request("http://x/api/telemetry/problems/pb1/x", { method: "POST", headers: { "content-type": "application/json" }, body });

beforeEach(() => {
	jest.clearAllMocks();
	(alertScope as jest.Mock).mockResolvedValue(SCOPE);
	db.problem.findMany.mockResolvedValue([row()]);
	db.problem.findFirst.mockResolvedValue(row());
	db.problem.count.mockResolvedValue(1);
	db.problem.updateMany.mockResolvedValue({ count: 1 });
	db.incident.findFirst.mockResolvedValue({ id: "inc1", title: "inc", status: "triggered" });
});

it("reads with observability.read and changes with alerts.manage", () => {
	expect((List.GET as any).permission).toBe("observability.read");
	expect((Detail.GET as any).permission).toBe("observability.read");
	expect((Ack.POST as any).permission).toBe("alerts.manage");
	expect((Summary.POST as any).permission).toBe("alerts.manage");
});

it("lists the caller's environment only, open first, and refuses an unknown status", async () => {
	const res = await (List.GET as any)(new Request("http://x/api/telemetry/problems?status=open"));
	expect(res.status).toBe(200);
	const body = await res.json();
	expect(body.data.items[0]).toMatchObject({ id: "pb1", affectedNodes: ["service:api"], affectedServices: 2, failedRequests: 4 });
	expect(db.problem.findMany.mock.calls[0][0].where).toEqual({ ...WHERE, status: "open" });
	expect(db.problem.findMany.mock.calls[0][0].take).toBeLessThanOrEqual(200);
	const bad = await (List.GET as any)(new Request("http://x/api/telemetry/problems?status=bogus"));
	expect(bad.status).toBe(400);
});

it("finds a problem only in the caller's scope, and 404s an invalid or foreign id", async () => {
	const ok = await (Detail.GET as any)(new Request("http://x"), ctx());
	expect(ok.status).toBe(200);
	expect(db.problem.findFirst.mock.calls[0][0].where).toEqual({ id: "pb1", ...WHERE });
	expect((await ok.json()).data.incident).toEqual({ id: "inc1", title: "inc", status: "triggered" });
	db.problem.findFirst.mockResolvedValueOnce(null);
	expect((await (Detail.GET as any)(new Request("http://x"), ctx("other"))).status).toBe(404);
	expect((await (Detail.GET as any)(new Request("http://x"), ctx("../../etc"))).status).toBe(404);
});

it("acknowledges once, conditionally, and acknowledges the linked incident", async () => {
	const res = await (Ack.POST as any)(post(), ctx());
	expect(res.status).toBe(200);
	expect(db.problem.updateMany.mock.calls[0][0].where).toEqual({ id: "pb1", ...WHERE, acknowledgedAt: null });
	expect(acknowledgeIncident).toHaveBeenCalledWith(SCOPE, "inc1", expect.any(Date));
	db.problem.updateMany.mockResolvedValueOnce({ count: 0 });
	(acknowledgeIncident as jest.Mock).mockClear();
	await (Ack.POST as any)(post(), ctx());
	expect(acknowledgeIncident).not.toHaveBeenCalled();
});

it("refuses malformed JSON with a 400 before reading anything", async () => {
	expect((await (Ack.POST as any)(post("{nope"), ctx())).status).toBe(400);
	expect((await (Summary.POST as any)(post("{nope"), ctx())).status).toBe(400);
	expect(db.problem.findFirst).not.toHaveBeenCalled();
});

it("saves Rex's summary only when it was written, and passes refusals through", async () => {
	(summarizeProblem as jest.Mock).mockResolvedValueOnce({ status: "refused", reason: "disabled" });
	const refused = await (Summary.POST as any)(post(), ctx());
	expect((await refused.json()).data).toEqual({ status: "refused", reason: "disabled" });
	expect(db.problem.updateMany).not.toHaveBeenCalled();
	(summarizeProblem as jest.Mock).mockResolvedValueOnce({ status: "ok", text: "**What happened**", model: "m1" });
	await (Summary.POST as any)(post(), ctx());
	expect(db.problem.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: "pb1", ...WHERE }, data: { summary: "**What happened**", summaryModel: "m1" } });
});

it("says why when a problem is not found", () => {
	expect(en.PROBLEM_NOT_FOUND).toBeTruthy();
});
