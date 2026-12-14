import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * SHIELD: the EU AI Act API: who may read and change each record; that every
 * read and write is the caller's own database config, whatever the request
 * says; that malformed JSON, bad ids and assets the environment does not
 * know are refused; that a serious incident's deadline follows Art. 73; that
 * literacy records name only members of the environment's organisation; that
 * changes reach the audit log without their free text; and that the
 * statement, its export and the technical documentation pack are built.
 */
type Row = Record<string, any>;

const mockStore: { profiles: Row[]; systems: Row[]; incidents: Row[]; literacy: Row[] } = { profiles: [], systems: [], incidents: [], literacy: [] };
const matches = (row: Row, where: Row = {}) =>
	Object.entries(where).every(([k, v]) => {
		if (v && typeof v === "object" && !(v instanceof Date) && "in" in v) return (v.in as unknown[]).includes(row[k]);
		if (v && typeof v === "object" && !(v instanceof Date)) return true;
		if (v instanceof Date) return row[k] instanceof Date && row[k].getTime() === v.getTime();
		return row[k] === v;
	});
let seq = 0;
const nextId = (prefix: string) => `${prefix}${String(++seq).padStart(24, "0")}`;
const mockDb = {
	euAiActProfile: {
		findUnique: jest.fn(async ({ where }: { where: Row }) => mockStore.profiles.find((r) => r.databaseConfigId === where.databaseConfigId) ?? null),
		upsert: jest.fn(async ({ where, create, update }: Row) => {
			const existing = mockStore.profiles.find((r) => r.databaseConfigId === where.databaseConfigId);
			if (existing) return Object.assign(existing, update, { updatedAt: new Date() });
			const row = { ...create, updatedAt: new Date() };
			mockStore.profiles.push(row);
			return row;
		}),
	},
	euAiActSystem: {
		findMany: jest.fn(async ({ where }: { where: Row }) => mockStore.systems.filter((r) => matches(r, where))),
		findUnique: jest.fn(async ({ where }: { where: Row }) => mockStore.systems.find((r) => matches(r, where.databaseConfigId_assetKey)) ?? null),
		upsert: jest.fn(async ({ where, create, update }: Row) => {
			const existing = mockStore.systems.find((r) => matches(r, where.databaseConfigId_assetKey));
			if (existing) return Object.assign(existing, update, { updatedAt: new Date() });
			const row = { id: nextId("sys"), transparency: {}, docRefs: {}, annexIiiArea: null, reviewedAt: null, ...create, updatedAt: new Date() };
			mockStore.systems.push(row);
			return row;
		}),
	},
	aiSeriousIncident: {
		findMany: jest.fn(async ({ where }: { where: Row }) => mockStore.incidents.filter((r) => matches(r, where))),
		findFirst: jest.fn(async ({ where }: { where: Row }) => mockStore.incidents.find((r) => matches(r, where)) ?? null),
		create: jest.fn(async ({ data }: Row) => {
			const row = { id: nextId("inc"), providerInformedAt: null, initialReportAt: null, reportSentAt: null, authority: "", reference: "", correctiveAction: "", createdAt: new Date(), updatedAt: new Date(), ...data };
			mockStore.incidents.push(row);
			return row;
		}),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const row = mockStore.incidents.find((r) => matches(r, where));
			if (!row) return { count: 0 };
			Object.assign(row, data, { updatedAt: new Date(Date.now() + 1) });
			return { count: 1 };
		}),
	},
	aiLiteracyRecord: {
		findMany: jest.fn(async ({ where }: { where: Row }) => mockStore.literacy.filter((r) => matches(r, where))),
		create: jest.fn(async ({ data }: Row) => {
			const row = { id: nextId("lit"), createdAt: new Date(), ...data };
			mockStore.literacy.push(row);
			return row;
		}),
		createMany: jest.fn(async ({ data }: Row) => {
			for (const d of data) mockStore.literacy.push({ id: nextId("lit"), createdAt: new Date(), ...d });
			return { count: data.length };
		}),
		deleteMany: jest.fn(async ({ where }: { where: Row }) => {
			const before = mockStore.literacy.length;
			mockStore.literacy = mockStore.literacy.filter((r) => !matches(r, where));
			return { count: before - mockStore.literacy.length };
		}),
	},
	databaseConfig: {
		findUnique: jest.fn(async ({ where }: { where: Row }) => ({ projectId: `proj_${where.id}`, project: { organisationId: where.id === "cfg_a" ? "org_a" : "org_b" } })),
	},
	organisationUser: {
		findMany: jest.fn(async ({ where }: { where: Row }) =>
			where.organisationId === "org_a"
				? [
						{ userId: "user_ana", user: { name: "Ana Lima", email: "ana@acme.test" } },
						{ userId: "user_bo", user: { name: "Bo Chen", email: "bo@acme.test" } },
					]
				: [{ userId: "user_zed", user: { name: "Zed", email: "zed@other.test" } }]
		),
	},
	impactAssessment: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
	aiRisk: { findMany: jest.fn(async () => []) },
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
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/collector/tenant", () => ({ ...jest.requireActual("@/lib/platform/collector/tenant"), isValidTenantId: () => true }));
jest.mock("@/lib/platform/governance/controls/sources", () => ({ readControlEvidence: jest.fn() }));
jest.mock("@/lib/platform/governance/inventory", () => ({ getInventory: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Overview from "@/app/api/governance/eu-ai-act/route";
import * as Profile from "@/app/api/governance/eu-ai-act/profile/route";
import * as Systems from "@/app/api/governance/eu-ai-act/systems/route";
import * as Incidents from "@/app/api/governance/eu-ai-act/incidents/route";
import * as Incident from "@/app/api/governance/eu-ai-act/incidents/[id]/route";
import * as Literacy from "@/app/api/governance/eu-ai-act/literacy/route";
import * as LiteracyOne from "@/app/api/governance/eu-ai-act/literacy/[id]/route";
import * as TechDoc from "@/app/api/governance/eu-ai-act/technical-documentation/route";
import * as Export from "@/app/api/governance/eu-ai-act/export/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { readControlEvidence } from "@/lib/platform/governance/controls/sources";
import { getInventory } from "@/lib/platform/governance/inventory";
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
const asTenant = (tenantId: string) => {
	mocked(resolveCollectorTenant).mockResolvedValue([null, tenantId]);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: tenantId }]);
};

const get = (path: string) => new Request(`http://localhost${path}`, { method: "GET" });
const send = (method: string, path: string, body: unknown) =>
	new Request(`http://localhost${path}`, { method, body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const ctx = (id: string) => ({ params: { id } });
const auditEvents = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);
const json = async (r: Response) => ({ status: r.status, body: await (r as unknown as FullResponse).json() });

const ASSET = { key: "otel:support", type: "application", name: "support-bot", active: true, status: "approved", record: { purpose: "Answers customers", riskRating: "medium" }, attributes: {} };

beforeEach(() => {
	jest.clearAllMocks();
	seq = 0;
	mockStore.profiles = [{ databaseConfigId: "cfg_b", roles: ["provider"], publicBody: true, outsideEu: false, gpaiSystemicRisk: false, updatedAt: new Date() }];
	mockStore.systems = [{ id: "sysb", databaseConfigId: "cfg_b", assetKey: "otel:other", assetName: "Org B system", riskClass: "high_risk", systemRole: "provider", annexIiiArea: null, annexI: false, creditOrInsurance: false, rationale: "Org B rationale", transparency: {}, euDatabaseId: "", docRefs: {}, reviewedAt: null, updatedAt: new Date() }];
	mockStore.incidents = [
		{
			id: "incotherenv0000000000001",
			databaseConfigId: "cfg_b",
			assetKey: "otel:other",
			assetName: "Org B system",
			title: "Org B incident",
			summary: "",
			category: "health",
			widespread: false,
			reporterRole: "provider",
			awareAt: new Date("2026-10-01T00:00:00Z"),
			deadlineAt: new Date("2026-10-16T00:00:00Z"),
			status: "open",
			providerInformedAt: null,
			initialReportAt: null,
			reportSentAt: null,
			authority: "",
			reference: "",
			correctiveAction: "",
			createdByUserId: "user_b",
			createdAt: new Date(),
			updatedAt: new Date("2026-10-01T00:00:00Z"),
		},
	];
	mockStore.literacy = [{ id: "litotherenv0000000000001", databaseConfigId: "cfg_b", userId: "user_zed", kind: "training", course: "Org B course", completedAt: new Date(), expiresAt: null, evidenceRef: "", createdAt: new Date() }];
	asPermissions(role("compliance"));
	asTenant("cfg_a");
	mocked(getInventory).mockImplementation(async (tenantId: string) => ({ assets: tenantId === "cfg_a" ? [ASSET] : [], lookbackDays: 90, summary: {}, unavailable: [] }));
	mocked(readControlEvidence).mockImplementation(async () => ({ evidence: goodEvidence(), unavailable: [] }));
});

describe("permissions", () => {
	it("lets a role with compliance.read read, and refuses every change without compliance.soa.manage or compliance.findings.manage", async () => {
		asPermissions([]);
		expect((await Overview.GET(get("/api/governance/eu-ai-act"))).status).toBe(403);
		expect((await Incidents.GET(get("/api/governance/eu-ai-act/incidents"))).status).toBe(403);
		expect((await Literacy.GET(get("/api/governance/eu-ai-act/literacy"))).status).toBe(403);
		asPermissions(["compliance.read"]);
		const overview = await json(await Overview.GET(get("/api/governance/eu-ai-act")));
		expect(overview.status).toBe(200);
		expect(overview.body.data.canManage).toBe(false);
		expect(overview.body.data.canManageIncidents).toBe(false);
		expect((await Profile.PUT(send("PUT", "/api/governance/eu-ai-act/profile", { roles: ["deployer"] }))).status).toBe(403);
		expect((await Systems.PATCH(send("PATCH", "/api/governance/eu-ai-act/systems", { assetKey: "otel:support", riskClass: "minimal" }))).status).toBe(403);
		expect((await Incidents.POST(send("POST", "/api/governance/eu-ai-act/incidents", { assetKey: "otel:support", title: "x", category: "health", awareAt: "2026-10-10" }))).status).toBe(403);
		expect((await Incident.PATCH(send("PATCH", "/api/governance/eu-ai-act/incidents/incotherenv0000000000001", { reference: "x" }), routeContext(ctx("incotherenv0000000000001")))).status).toBe(403);
		expect((await Literacy.POST(send("POST", "/api/governance/eu-ai-act/literacy", { userId: "user_ana", course: "x", completedAt: "2026-10-01" }))).status).toBe(403);
		expect((await LiteracyOne.DELETE(send("DELETE", "/api/governance/eu-ai-act/literacy/litotherenv0000000000001", {}), routeContext(ctx("litotherenv0000000000001")))).status).toBe(403);
		expect(mockStore.profiles).toHaveLength(1);
		expect(mockStore.incidents).toHaveLength(1);
		expect(mockStore.literacy).toHaveLength(1);
	});

	it("refuses malformed JSON with 400 on every change, before anything is read", async () => {
		expect((await Profile.PUT(send("PUT", "/api/governance/eu-ai-act/profile", "{"))).status).toBe(400);
		expect((await Systems.PATCH(send("PATCH", "/api/governance/eu-ai-act/systems", "{"))).status).toBe(400);
		expect((await Incidents.POST(send("POST", "/api/governance/eu-ai-act/incidents", "{"))).status).toBe(400);
		expect((await Incident.PATCH(send("PATCH", "/api/governance/eu-ai-act/incidents/incotherenv0000000000001", "{"), routeContext(ctx("incotherenv0000000000001")))).status).toBe(400);
		expect((await Literacy.POST(send("POST", "/api/governance/eu-ai-act/literacy", "{"))).status).toBe(400);
		expect(mocked(writeAuditEvent)).not.toHaveBeenCalled();
	});

	it("refuses ids that are not record ids, and bad query values", async () => {
		expect((await Incident.PATCH(send("PATCH", "/api/governance/eu-ai-act/incidents/../x", { reference: "x" }), routeContext(ctx("../x")))).status).toBe(404);
		expect((await LiteracyOne.DELETE(send("DELETE", "/api/governance/eu-ai-act/literacy/x", {}), routeContext(ctx("x")))).status).toBe(404);
		expect((await Overview.GET(get("/api/governance/eu-ai-act?period=1y"))).status).toBe(400);
		expect((await TechDoc.GET(get("/api/governance/eu-ai-act/technical-documentation?asset=nope"))).status).toBe(400);
	});
});

describe("profile and systems", () => {
	it("saves the roles in the caller's own config only, audited without free text", async () => {
		const saved = await json(await Profile.PUT(send("PUT", "/api/governance/eu-ai-act/profile", { roles: ["deployer", "provider"], publicBody: true, databaseConfigId: "cfg_b" })));
		expect(saved.status).toBe(200);
		expect(saved.body.data.profile.roles).toEqual(["provider", "deployer"]);
		expect(mockStore.profiles.find((p) => p.databaseConfigId === "cfg_a")?.publicBody).toBe(true);
		expect(mockStore.profiles.find((p) => p.databaseConfigId === "cfg_b")?.roles).toEqual(["provider"]);
		expect(auditEvents()[0]).toEqual(expect.objectContaining({ action: "eu_ai_act.profile.update" }));
		expect((await Profile.PUT(send("PUT", "/api/governance/eu-ai-act/profile", { roles: ["owner"] }))).status).toBe(400);
		expect((await Profile.PUT(send("PUT", "/api/governance/eu-ai-act/profile", { roles: ["deployer"], gpaiSystemicRisk: true }))).status).toBe(400);
	});

	it("classifies an asset of this environment only, needs a rationale for an Annex III system not treated as high-risk, and audits no free text", async () => {
		const other = await Systems.PATCH(send("PATCH", "/api/governance/eu-ai-act/systems", { assetKey: "otel:other", riskClass: "minimal" }));
		expect(other.status).toBe(404);
		expect(mockStore.systems.find((s) => s.assetKey === "otel:other")?.riskClass).toBe("high_risk");
		const noRationale = await Systems.PATCH(send("PATCH", "/api/governance/eu-ai-act/systems", { assetKey: "otel:support", riskClass: "minimal", annexIiiArea: "employment" }));
		expect(noRationale.status).toBe(400);
		const ok = await json(
			await Systems.PATCH(
				send("PATCH", "/api/governance/eu-ai-act/systems", {
					assetKey: "otel:support",
					riskClass: "limited",
					annexIiiArea: "employment",
					rationale: "Narrow procedural task under Art. 6(3)(a), named by Ana Lima",
					transparency: { interacts: true, informed: true },
					databaseConfigId: "cfg_b",
				})
			)
		);
		expect(ok.status).toBe(200);
		expect(ok.body.data.system).toEqual(expect.objectContaining({ assetKey: "otel:support", riskClass: "limited", annexIiiArea: "employment" }));
		expect(mockStore.systems.find((s) => s.assetKey === "otel:support")?.databaseConfigId).toBe("cfg_a");
		const audit = auditEvents().find((e) => e.action === "eu_ai_act.system.update")!;
		expect(JSON.stringify(audit)).not.toContain("Ana Lima");
		expect((await Systems.PATCH(send("PATCH", "/api/governance/eu-ai-act/systems", { assetKey: "otel:support", docRefs: { "1a": "javascript:alert(1)" } }))).status).toBe(400);
		expect((await Systems.PATCH(send("PATCH", "/api/governance/eu-ai-act/systems", { assetKey: "otel:support", transparency: { made_up: true } }))).status).toBe(400);
	});
});

describe("serious incidents (Art. 73)", () => {
	it("records an incident against this environment's system with the Article's deadline, alerts at once, and audits no free text", async () => {
		const created = await json(
			await Incidents.POST(
				send("POST", "/api/governance/eu-ai-act/incidents", {
					assetKey: "otel:support",
					title: "Case 2026-114: Ana Lima harmed",
					category: "death",
					awareAt: "2026-10-10T08:00:00.000Z",
					databaseConfigId: "cfg_b",
				})
			)
		);
		expect(created.status).toBe(201);
		const incident = created.body.data.incident;
		expect(incident.deadlineAt).toBe("2026-10-20T08:00:00.000Z");
		expect(incident.deadlineBasis).toBe("73(4)");
		expect(mockStore.incidents.at(-1)!.databaseConfigId).toBe("cfg_a");
		const audit = auditEvents().find((e) => e.action === "eu_ai_act.incident.create")!;
		expect(JSON.stringify(audit)).not.toContain("Ana Lima");
		const alert = mocked(emitAlertEvent).mock.calls[0][0];
		expect(alert).toEqual(expect.objectContaining({ kind: "ai_incident.recorded", severity: "critical", databaseConfigId: "cfg_a" }));
		expect(JSON.stringify(alert)).not.toContain("Ana Lima");
	});

	it("refuses an asset of another environment, a future awareness time and a missing title", async () => {
		expect((await Incidents.POST(send("POST", "/api/governance/eu-ai-act/incidents", { assetKey: "otel:other", title: "x", category: "health", awareAt: "2026-10-10" }))).status).toBe(404);
		expect((await Incidents.POST(send("POST", "/api/governance/eu-ai-act/incidents", { assetKey: "otel:support", title: "x", category: "health", awareAt: "2099-01-01" }))).status).toBe(400);
		expect((await Incidents.POST(send("POST", "/api/governance/eu-ai-act/incidents", { assetKey: "otel:support", title: " ", category: "health", awareAt: "2026-10-10" }))).status).toBe(400);
		expect((await Incidents.POST(send("POST", "/api/governance/eu-ai-act/incidents", { assetKey: "otel:support", title: "x", category: "bad", awareAt: "2026-10-10" }))).status).toBe(400);
	});

	it("lists and changes only this environment's incidents; a report date moves an open incident to reported", async () => {
		const list = await json(await Incidents.GET(get("/api/governance/eu-ai-act/incidents?databaseConfigId=cfg_b")));
		expect(list.body.data.incidents).toEqual([]);
		expect((await Incident.PATCH(send("PATCH", "/api/governance/eu-ai-act/incidents/incotherenv0000000000001", { reference: "x" }), routeContext(ctx("incotherenv0000000000001")))).status).toBe(404);
		expect(mockStore.incidents[0].reference).toBe("");

		const created = await json(await Incidents.POST(send("POST", "/api/governance/eu-ai-act/incidents", { assetKey: "otel:support", title: "Case 7", category: "health", awareAt: "2026-10-01T00:00:00.000Z" })));
		const id = created.body.data.incident.id;
		const before = await json(await Incident.PATCH(send("PATCH", `/api/governance/eu-ai-act/incidents/${id}`, { initialReportAt: "2026-09-01T00:00:00.000Z" }), routeContext(ctx(id))));
		expect(before.status).toBe(400);
		const reported = await json(await Incident.PATCH(send("PATCH", `/api/governance/eu-ai-act/incidents/${id}`, { initialReportAt: "2026-10-05T00:00:00.000Z", reference: "MSA-1" }), routeContext(ctx(id))));
		expect(reported.status).toBe(200);
		expect(reported.body.data.incident).toEqual(expect.objectContaining({ status: "reported_initial", late: false, overdue: false }));
		expect(auditEvents().find((e) => e.action === "eu_ai_act.incident.update")).toBeTruthy();
	});
});

describe("AI literacy (Art. 4)", () => {
	it("records only members of this environment's organization, imports a CSV by email, lists coverage, and deletes only here", async () => {
		expect((await Literacy.POST(send("POST", "/api/governance/eu-ai-act/literacy", { userId: "user_zed", course: "AI basics", completedAt: "2026-10-01" }))).status).toBe(400);
		const one = await json(await Literacy.POST(send("POST", "/api/governance/eu-ai-act/literacy", { userId: "user_ana", course: "AI basics", completedAt: "2026-10-01", databaseConfigId: "cfg_b" })));
		expect(one.status).toBe(201);
		expect(mockStore.literacy.at(-1)).toEqual(expect.objectContaining({ databaseConfigId: "cfg_a", userId: "user_ana" }));

		const csv = "email,course,completed_at\nbo@acme.test,AI policy,2026-09-30\nzed@other.test,AI policy,2026-09-30\nnot-an-email,AI policy,2026-09-30\n";
		const imported = await json(await Literacy.POST(send("POST", "/api/governance/eu-ai-act/literacy", { csv })));
		expect(imported.status).toBe(201);
		expect(imported.body.data).toEqual({ created: 1, unmatched: [3], rejected: [{ line: 4, reason: expect.any(String) }] });
		expect(JSON.stringify(imported.body)).not.toContain("zed@other.test");
		expect((await Literacy.POST(send("POST", "/api/governance/eu-ai-act/literacy", { csv: "name,when\nx,y" }))).status).toBe(400);

		const list = await json(await Literacy.GET(get("/api/governance/eu-ai-act/literacy")));
		expect(list.body.data.coverage).toEqual(expect.objectContaining({ members: 2, covered: 2, percent: 100 }));
		expect(JSON.stringify(list.body)).not.toContain("Org B course");

		expect((await LiteracyOne.DELETE(send("DELETE", "/api/governance/eu-ai-act/literacy/litotherenv0000000000001", {}), routeContext(ctx("litotherenv0000000000001")))).status).toBe(404);
		expect(mockStore.literacy.some((r) => r.id === "litotherenv0000000000001")).toBe(true);
	});

	it("gives a role that cannot record no member list", async () => {
		asPermissions(["compliance.read"]);
		const list = await json(await Literacy.GET(get("/api/governance/eu-ai-act/literacy")));
		expect(list.body.data.members).toEqual([]);
		expect(list.body.data.canManage).toBe(false);
	});
});

describe("statement, export and technical documentation", () => {
	it("evaluates every Article, grouped with its chapter, for the caller's own config", async () => {
		const overview = await json(await Overview.GET(get("/api/governance/eu-ai-act?databaseConfigId=cfg_b")));
		expect(overview.status).toBe(200);
		expect(mocked(readControlEvidence).mock.calls[0][0]).toBe("cfg_a");
		const { statement } = overview.body.data;
		expect(statement.obligations).toHaveLength(33);
		expect(statement.summary.total).toBe(33);
		expect(statement.source.url).toBe("https://eur-lex.europa.eu/eli/reg/2024/1689/oj");
		expect(statement.obligations.every((o: { chapter: string | null }) => !!o.chapter)).toBe(true);
	});

	it("exports the statement as an attachment, recorded as data access", async () => {
		const response = (await Export.GET(get("/api/governance/eu-ai-act/export?period=30d"))) as unknown as FullResponse;
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Disposition")).toMatch(/shield360-eu-ai-act_30d_/);
		const body = await response.json();
		expect(body.environment).toEqual({ databaseConfigId: "cfg_a" });
		expect(body.disclaimer).toMatch(/not legal advice/);
	});

	it("builds the Annex IV pack for a system of this environment, and 404s for any other", async () => {
		const response = (await TechDoc.GET(get("/api/governance/eu-ai-act/technical-documentation?asset=otel%3Ahiring"))) as unknown as FullResponse;
		expect(response.status).toBe(200);
		const pack = await response.json();
		expect(pack.annexIv).toHaveLength(23);
		expect(pack.complete).toBe(true);
		expect(pack.system.assetKey).toBe("otel:hiring");
		expect((await TechDoc.GET(get("/api/governance/eu-ai-act/technical-documentation?asset=otel%3Aother"))).status).toBe(404);
	});
});
