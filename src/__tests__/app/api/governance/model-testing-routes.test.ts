import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * SHIELD: the model testing and oversight API (NAIC Exhibit C 10–14, Exhibit
 * B 3j): who may read (compliance.read) and change (compliance.impact.manage)
 * records; that every read and write is the caller's own database config,
 * whatever the request says; malformed JSON, bad ids, unknown registers and
 * invalid fields refused; the validation sign-off with its separation of
 * duties; material changes resolved by a signed-off revalidation; drift and
 * discrimination measures computed on the server from aggregates; complaint
 * import; exports; the cadence; and audit events without the text recorded.
 */
type Row = Record<string, any>;

const TABLES = ["modelValidation", "modelMonitoringEntry", "modelMaterialChange", "modelComplianceReview", "aiRegulatoryAction", "aiConsumerComplaint"] as const;
const mockStore: Record<string, Row[]> = {};
let mockSeq = 0;
const same = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);
function mockMatches(row: Row, where: Row = {}): boolean {
	return Object.entries(where).every(([k, v]) => {
		if (v && typeof v === "object" && !(v instanceof Date) && "in" in v) return (v.in as unknown[]).includes(row[k]);
		if (v === null) return row[k] === null || row[k] === undefined;
		return same(row[k], v);
	});
}
const mockSort = (rows: Row[], orderBy: Row | Row[] | undefined) => {
	const keys = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []).flatMap((o) => Object.entries(o));
	return [...rows].sort((a, b) => {
		for (const [k, dir] of keys) {
			const x = a[k] instanceof Date ? a[k].getTime() : a[k];
			const y = b[k] instanceof Date ? b[k].getTime() : b[k];
			if (x === y) continue;
			return (x < y ? -1 : 1) * (dir === "desc" ? -1 : 1);
		}
		return 0;
	});
};
const mockDefaults: Record<string, Row> = {
	modelValidation: { status: "draft", scope: [], findingIds: [], attachments: [], discrimination: null, proxy: null, performedBy: "", independent: false, scopeOther: "", methodology: "", results: "", materialDifferences: false, materialDifferencesNotes: "", decision: null, decisionNotes: "", submittedByUserId: null, submittedAt: null, signedOffByUserId: null, signedOffAt: null, signOffNotes: "" },
	modelMaterialChange: { resolvedByValidationId: null, resolvedAt: null, description: "" },
	aiRegulatoryAction: { status: "open", closedOn: null },
	aiConsumerComplaint: { outcome: "pending", remediation: "", resolvedOn: null },
};
const unique = (table: string, data: Row) => table === "aiConsumerComplaint" && mockStore[table].some((r) => r.databaseConfigId === data.databaseConfigId && r.assetKey === data.assetKey && r.externalRef === data.externalRef);
function mockDelegate(table: string) {
	return {
		findMany: jest.fn(async ({ where, orderBy, take }: Row = {}) => mockSort(mockStore[table].filter((r) => mockMatches(r, where)), orderBy).slice(0, take ?? 10_000)),
		findFirst: jest.fn(async ({ where }: Row) => mockStore[table].find((r) => mockMatches(r, where)) ?? null),
		create: jest.fn(async ({ data }: Row) => {
			if (unique(table, data)) throw Object.assign(new Error("unique"), { code: "P2002" });
			const now = new Date();
			const row = { id: `c${table.slice(0, 6).toLowerCase()}${String(++mockSeq).padStart(16, "0")}`, createdAt: now, updatedAt: now, ...mockDefaults[table], ...data };
			mockStore[table].push(row);
			return row;
		}),
		createMany: jest.fn(async ({ data }: Row) => {
			let count = 0;
			for (const d of data as Row[]) {
				if (unique(table, d)) continue;
				mockStore[table].push({ id: `c${table.slice(0, 6).toLowerCase()}${String(++mockSeq).padStart(16, "0")}`, createdAt: new Date(), updatedAt: new Date(), ...mockDefaults[table], ...d });
				count += 1;
			}
			return { count };
		}),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const rows = mockStore[table].filter((r) => mockMatches(r, where));
			for (const r of rows) Object.assign(r, data, { updatedAt: new Date() });
			return { count: rows.length };
		}),
		deleteMany: jest.fn(async ({ where }: Row) => {
			const before = mockStore[table].length;
			mockStore[table] = mockStore[table].filter((r) => !mockMatches(r, where));
			return { count: before - mockStore[table].length };
		}),
	};
}
const mockDb: Row = {
	modelValidationCadence: {
		findMany: jest.fn(async ({ where }: Row) => mockStore.cadence.filter((r) => mockMatches(r, where))),
		upsert: jest.fn(async ({ where, create, update }: Row) => {
			const key = where.databaseConfigId_assetKey;
			const found = mockStore.cadence.find((r) => r.databaseConfigId === key.databaseConfigId && r.assetKey === key.assetKey);
			if (found) Object.assign(found, Object.fromEntries(Object.entries(update).filter(([, v]) => v !== undefined)));
			else mockStore.cadence.push({ ...create });
			return found ?? create;
		}),
		deleteMany: jest.fn(async ({ where }: Row) => {
			mockStore.cadence = mockStore.cadence.filter((r) => !mockMatches(r, where));
			return { count: 1 };
		}),
	},
	complianceFinding: { findMany: jest.fn(async ({ where }: Row) => mockStore.findings.filter((r) => mockMatches(r, where))) },
	user: { findMany: jest.fn(async () => [{ id: "user_a", name: "Ana", email: null }, { id: "user_c", name: "Cleo", email: null }]) },
};
for (const t of TABLES) mockDb[t] = mockDelegate(t);
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockGetInventory = jest.fn();
jest.mock("@/lib/platform/governance/inventory", () => ({ getInventory: (...a: unknown[]) => mockGetInventory(...a) }));

import * as Summary from "@/app/api/governance/model-testing/route";
import * as Cadence from "@/app/api/governance/model-testing/cadence/route";
import * as List from "@/app/api/governance/model-testing/[register]/route";
import * as One from "@/app/api/governance/model-testing/[register]/[id]/route";
import * as Export from "@/app/api/governance/model-testing/[register]/export/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";
import { AUDITOR_PERMISSIONS, SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { getSystemTestingRecord, listSystemTestingRecords } from "@/lib/platform/governance/model-testing";
import { Prisma } from "@prisma/client";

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
const as = (userId: string, permissions: string[] | null, extra: Record<string, unknown> = {}) => {
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId, organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions), ...extra } : null);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId, databaseConfigId: "cfg_a" }]);
};
const KEY = "model:pricing-glm-v3";
const BASE = "/api/governance/model-testing";
const get = (path: string) => new Request(`http://localhost${path}`, { method: "GET" });
const send = (method: string, path: string, body: unknown) => new Request(`http://localhost${path}`, { method, body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const reg = (register: string) => ({ params: { register } });
const one = (register: string, id: string) => ({ params: { register, id } });
const audit = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);

async function create(register: string, body: Record<string, unknown>) {
	const res = await List.POST(send("POST", `${BASE}/${register}`, { assetKey: KEY, ...body }), routeContext(reg(register)));
	return { status: res.status, json: await res.json() };
}
async function patch(register: string, id: string, body: unknown) {
	const res = await One.PATCH(send("PATCH", `${BASE}/${register}/${id}`, body), routeContext(one(register, id)));
	return { status: res.status, json: await res.json() };
}
const VALIDATION = { validatedOn: "2026-10-01", kind: "material_change", method: "internal", performedBy: "Model risk team", independent: true, scope: ["accuracy", "unfair_discrimination"], results: "Ana Lima found AIR 0.67 for group B", decision: "change_data" };

beforeEach(() => {
	jest.clearAllMocks();
	mockSeq = 0;
	for (const t of TABLES) mockStore[t] = [];
	mockStore.cadence = [];
	mockStore.findings = [
		{ id: "cfindingmine0000000001", databaseConfigId: "cfg_a", title: "Retrain", status: "open" },
		{ id: "cfindingother000000001", databaseConfigId: "cfg_b", title: "Other env", status: "open" },
	];
	mockStore.modelValidation.push({ ...mockDefaults.modelValidation, id: "cotherenvvalidation0001", databaseConfigId: "cfg_b", assetKey: KEY, assetName: "", validatedOn: new Date("2026-01-01"), kind: "periodic", method: "internal", results: "Org B's text", createdAt: new Date(), updatedAt: new Date() });
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mockGetInventory.mockResolvedValue({ assets: [{ key: KEY, type: "model", name: "pricing-glm-v3", active: true, status: "approved", record: { riskRating: "high" }, attributes: {} }] });
	as("user_a", role("compliance"));
});

describe("access", () => {
	it("needs a signed-in member with compliance.read to read, and compliance.impact.manage to change", async () => {
		as("user_a", null);
		expect((await Summary.GET(get(BASE))).status).toBe(401);
		as("user_a", ["dashboard.read"]);
		expect((await Summary.GET(get(BASE))).status).toBe(403);
		as("user_a", ["compliance.read"]);
		expect((await Summary.GET(get(BASE))).status).toBe(200);
		expect((await create("validations", VALIDATION)).status).toBe(403);
		expect((await Cadence.PUT(send("PUT", `${BASE}/cadence`, { months: 6 }))).status).toBe(403);
		expect(mockStore.modelValidation.filter((r) => r.databaseConfigId === "cfg_a")).toHaveLength(0);
	});

	it("lets an Auditor read but not change", async () => {
		as("user_aud", AUDITOR_PERMISSIONS, { roleKey: "auditor", auditor: { databaseConfigId: "cfg_a", ended: false } });
		expect((await List.GET(get(`${BASE}/validations`), routeContext(reg("validations")))).status).toBe(200);
		expect((await create("complaints", { externalRef: "C-1", receivedOn: "2026-10-01", category: "claims" })).status).toBe(403);
	});
});

describe("input", () => {
	it("refuses malformed JSON, unknown registers, bad ids, bad keys and invalid fields", async () => {
		expect((await List.POST(send("POST", `${BASE}/validations`, "{not json"), routeContext(reg("validations")))).status).toBe(400);
		expect((await List.GET(get(`${BASE}/nope`), routeContext(reg("nope")))).status).toBe(404);
		expect((await One.GET(get(`${BASE}/validations/x`), routeContext(one("validations", "x")))).status).toBe(400);
		expect((await Summary.GET(get(`${BASE}?asset=nokey`))).status).toBe(400);
		expect((await create("validations", { ...VALIDATION, method: "vibes" })).status).toBe(400);
		expect((await create("complaints", { externalRef: "ana@example.com", receivedOn: "2026-10-01", category: "claims" })).status).toBe(400);
		expect((await Export.GET(get(`${BASE}/validations/export?format=xml`), routeContext(reg("validations")))).status).toBe(400);
		expect((await Cadence.PUT(send("PUT", `${BASE}/cadence`, "nope"))).status).toBe(400);
	});

	it("only links the environment's own findings", async () => {
		expect((await create("compliance-reviews", { reviewedOn: "2026-10-01", reviewer: "Legal", laws: ["unfair_trade_practices"], conclusion: "issues_open", findingIds: ["cfindingother000000001"] })).status).toBe(400);
		const ok = await create("compliance-reviews", { reviewedOn: "2026-10-01", reviewer: "Legal", laws: ["unfair_trade_practices"], conclusion: "issues_open", findingIds: ["cfindingmine0000000001"] });
		expect(ok.status).toBe(201);
		expect(ok.json.data.record.findingIds).toEqual(["cfindingmine0000000001"]);
	});
});

describe("scoping", () => {
	it("never reads or changes another environment's records, whatever the body says", async () => {
		const res = await create("validations", { ...VALIDATION, databaseConfigId: "cfg_b" });
		expect(res.status).toBe(201);
		expect(mockStore.modelValidation.find((r) => r.id === res.json.data.record.id)!.databaseConfigId).toBe("cfg_a");
		const list = await (await List.GET(get(`${BASE}/validations`), routeContext(reg("validations")))).json();
		expect(list.data.records.map((r: Row) => r.id)).toEqual([res.json.data.record.id]);
		expect((await One.GET(get(`${BASE}/validations/cotherenvvalidation0001`), routeContext(one("validations", "cotherenvvalidation0001")))).status).toBe(404);
		expect((await patch("validations", "cotherenvvalidation0001", { results: "x" })).status).toBe(404);
		expect((await One.DELETE(send("DELETE", `${BASE}/validations/cotherenvvalidation0001`, ""), routeContext(one("validations", "cotherenvvalidation0001")))).status).toBe(404);
		expect(mockStore.modelValidation.find((r) => r.id === "cotherenvvalidation0001")!.results).toBe("Org B's text");
		const csv = await (await Export.GET(get(`${BASE}/validations/export?format=csv`), routeContext(reg("validations")))).text();
		expect(csv).not.toContain("Org B's text");
	});
});

describe("validation sign-off", () => {
	it("is signed off by somebody other than whoever recorded or submitted it, resolving the material change it covers", async () => {
		const change = await create("material-changes", { changedOn: "2026-09-20", kinds: ["data"], description: "New credit vendor" });
		expect(change.status).toBe(201);
		expect(change.json.data.record.revalidateBy).toBe("2026-10-20");

		const created = await create("validations", VALIDATION);
		const id = created.json.data.record.id;
		expect(created.json.data.record.status).toBe("draft");
		expect((await patch("validations", id, { action: "submit" })).status).toBe(200);
		// Only a draft changes.
		expect((await patch("validations", id, { results: "edited" })).status).toBe(409);
		// The author cannot sign off; the refusal is audited.
		const self = await patch("validations", id, { action: "sign_off" });
		expect(self.status).toBe(403);
		expect(audit().some((e) => e.action === "model_testing.validation.sign_off" && e.metadata?.reason === "self_sign_off")).toBe(true);

		as("user_c", role("compliance"));
		const detail = await (await One.GET(get(`${BASE}/validations/${id}`), routeContext(one("validations", id)))).json();
		expect(detail.data.canSignOff).toBe(true);
		expect(detail.data.nextActions).toEqual(["return", "sign_off"]);
		const signed = await patch("validations", id, { action: "sign_off", notes: "Agreed" });
		expect(signed.status).toBe(200);
		expect(signed.json.data.record).toEqual(expect.objectContaining({ status: "signed_off", signedOffByUserId: "user_c", signOffNotes: "Agreed" }));
		expect(signed.json.data.resolvedChanges).toEqual([change.json.data.record.id]);
		expect((await patch("validations", id, { action: "return" })).status).toBe(409);
		expect((await One.DELETE(send("DELETE", `${BASE}/validations/${id}`, ""), routeContext(one("validations", id)))).status).toBe(409);

		// The audit event says what step, never the text recorded.
		const step = audit().find((e) => e.action === "model_testing.validation.sign_off" && e.metadata?.status === "signed_off")!;
		expect(step.metadata).toEqual(expect.objectContaining({ tenantId: "cfg_a", assetKey: KEY, previousStatus: "in_review", decision: "change_data", resolvedChanges: change.json.data.record.id }));
		expect(JSON.stringify(audit())).not.toContain("Ana Lima");

		const summary = await (await Summary.GET(get(BASE))).json();
		const row = summary.data.systems.find((s: Row) => s.assetKey === KEY);
		expect(row.schedule).toEqual(expect.objectContaining({ lastValidated: "2026-10-01", nextDue: "2027-10-01", openChanges: 0, state: "current" }));
		expect(row.assetName).toBe("pricing-glm-v3");
	});

	it("will not submit an incomplete test, and deletes a draft", async () => {
		const created = await create("validations", { validatedOn: "2026-10-01", kind: "periodic", method: "external" });
		const id = created.json.data.record.id;
		const refused = await patch("validations", id, { action: "submit" });
		expect(refused.status).toBe(400);
		expect(refused.json.err).toMatch(/Performed by/);
		// Clearing a JSON column sends Prisma's DbNull, which Prisma needs in place of null.
		expect((await patch("validations", id, { proxy: { variables: ["zip"], method: "correlation" } })).status).toBe(200);
		expect((await patch("validations", id, { proxy: null })).status).toBe(200);
		expect(mockStore.modelValidation.find((r) => r.id === id)!.proxy).toBe(Prisma.DbNull);
		expect((await One.DELETE(send("DELETE", `${BASE}/validations/${id}`, ""), routeContext(one("validations", id)))).status).toBe(200);
	});

	it("stores the discrimination measures computed from the aggregates, not those sent", async () => {
		const created = await create("validations", {
			...VALIDATION,
			discrimination: { groupColumn: "region", outcomeColumn: "approved", groups: [{ group: "A", n: 100, favourable: 60 }, { group: "B", n: 100, favourable: 40 }], result: { flagged: [], reference: "B" } },
		});
		expect(created.status).toBe(201);
		const stored = mockStore.modelValidation.find((r) => r.id === created.json.data.record.id)!;
		expect(stored.discrimination.result.reference).toBe("A");
		expect(stored.discrimination.result.flagged).toEqual(["B"]);
	});
});

describe("registers", () => {
	it("computes a drift measurement's index on the server, and relevels it when thresholds change", async () => {
		const res = await create("monitoring", { measuredOn: "2026-10-01", variable: "model score", expected: [50, 50, 0], actual: [40, 40, 20], value: 0, level: "stable" });
		expect(res.status).toBe(201);
		expect(res.json.data.record.level).toBe("act");
		expect(res.json.data.record.value).toBeGreaterThan(0.25);
		const id = res.json.data.record.id;
		const changed = await patch("monitoring", id, { warnAt: 5, actAt: 9 });
		expect(changed.json.data.record.level).toBe("stable");
	});

	it("imports complaints, skipping references already recorded", async () => {
		expect((await create("complaints", { externalRef: "C-1", receivedOn: "2026-10-01", category: "claims" })).status).toBe(201);
		expect((await create("complaints", { externalRef: "C-1", receivedOn: "2026-10-02", category: "claims" })).status).toBe(409);
		const res = await List.POST(
			send("POST", `${BASE}/complaints`, { assetKey: KEY, rows: [{ externalRef: "C-1", receivedOn: "2026-10-01", category: "claims" }, { externalRef: "C-2", receivedOn: "2026-10-03", category: "pricing", outcome: "upheld" }] }),
			routeContext(reg("complaints"))
		);
		expect(res.status).toBe(201);
		expect((await res.json()).data).toEqual({ created: 1, skipped: 1 });
		expect(audit().some((e) => e.action === "model_testing.complaints.import" && e.metadata?.created === 1)).toBe(true);
	});

	it("records regulatory actions, closing one with a closed date", async () => {
		const res = await create("regulatory-actions", { actionType: "consent_order", jurisdiction: "Colorado", openedOn: "2026-03-01", closedOn: "2026-06-01", summary: "Rating factor review" });
		expect(res.json.data.record.status).toBe("closed");
		expect((await patch("regulatory-actions", res.json.data.record.id, { closedOn: "2026-01-01" })).status).toBe(400);
	});

	it("exports a register as CSV and JSON for one system", async () => {
		await create("compliance-reviews", { reviewedOn: "2026-10-01", reviewer: "Legal", laws: ["unfair_claims_settlement"], conclusion: "no_issues" });
		const csv = await Export.GET(get(`${BASE}/compliance-reviews/export?format=csv&asset=${encodeURIComponent(KEY)}`), routeContext(reg("compliance-reviews")));
		expect(csv.headers.get("Content-Type")).toMatch(/text\/csv/);
		expect(await csv.text()).toContain("unfair_claims_settlement");
		const json = await Export.GET(get(`${BASE}/compliance-reviews/export?format=json`), routeContext(reg("compliance-reviews")));
		expect(JSON.parse(await json.text()).records).toHaveLength(1);
		expect(audit().some((e) => e.action === "model_testing.export")).toBe(true);
	});

	it("sets the cadence, which moves the next due date", async () => {
		const created = await create("validations", { ...VALIDATION, kind: "periodic" });
		const id = created.json.data.record.id;
		await patch("validations", id, { action: "submit" });
		as("user_c", role("compliance"));
		await patch("validations", id, { action: "sign_off" });
		expect((await Cadence.PUT(send("PUT", `${BASE}/cadence`, { assetKey: KEY, months: 3 }))).status).toBe(200);
		const record = await getSystemTestingRecord("cfg_a", KEY);
		expect(record.schedule).toEqual(expect.objectContaining({ nextDue: "2027-01-01", cadence: expect.objectContaining({ months: 3, custom: true }) }));
		expect(record.lastValidation?.id).toBe(id);
		const all = await listSystemTestingRecords("cfg_a");
		expect(all.map((r) => r.assetKey)).toEqual([KEY]);
	});
});
