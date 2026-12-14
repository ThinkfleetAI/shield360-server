import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 */
// The SIEM routes: the server decides who may read and change destinations,
// an organisation never sees or touches another's, a project destination is
// only reachable from its project, malformed input is a 400, secrets are
// never returned, and changes land in the audit log.

type Row = Record<string, any>;
const rows: Row[] = [];
let seq = 0;

/** Just enough of Prisma's where-matching for the shapes the store uses. */
function matches(row: Row, where: Row = {}): boolean {
	return Object.entries(where).every(([key, want]) => {
		if (key === "OR") return (want as Row[]).some((w) => matches(row, w));
		return row[key] === want;
	});
}

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		siemDestination: {
			findMany: async ({ where }: Row) => rows.filter((r) => matches(r, where)),
			findFirst: async ({ where }: Row) => rows.find((r) => matches(r, where)) || null,
			create: async ({ data }: Row) => {
				const now = new Date();
				const row = {
					id: `cdest${String(++seq).padStart(15, "0")}`,
					paused: false,
					cursors: {},
					sentByHour: {},
					consecutiveFailures: 0,
					lastAttemptAt: null,
					lastSuccessAt: null,
					lastError: null,
					lastErrorAt: null,
					lagSeconds: null,
					nextAttemptAt: null,
					createdAt: now,
					updatedAt: now,
					startFrom: now,
					...data,
				};
				rows.push(row);
				return row;
			},
			update: async ({ where, data }: Row) => {
				const row = rows.find((r) => r.id === where.id)!;
				Object.assign(row, data, { updatedAt: new Date() });
				return row;
			},
			delete: async ({ where }: Row) => {
				const i = rows.findIndex((r) => r.id === where.id);
				return rows.splice(i, 1)[0];
			},
		},
	},
}));

type Principal = { kind: "user"; userId: string; organisationId?: string; roleKey: string; permissions: Set<string> } | null;
let principal: Principal = null;
jest.mock("@/lib/rbac/permissions", () => {
	const actual = jest.requireActual("@/lib/rbac/permissions");
	return {
		...actual,
		currentPrincipal: async () => principal,
		hasPermission: async (wanted: string) => !!principal && actual.allows(principal.permissions, wanted),
	};
});
let currentProject: { id: string } | null = { id: "proj_a1" };
jest.mock("@/lib/organisation", () => ({ getCurrentProjectForOrganisation: async () => currentProject }));
const audit = jest.fn();
jest.mock("@/lib/audit/record", () => ({
	writeAuditEvent: (...a: unknown[]) => audit(...a),
	resolveActor: async () => ({ actorType: "user", actorId: principal?.userId, organisationId: principal?.organisationId }),
	organisationOfConfig: async () => undefined,
	outcomeOf: (s: number) => (s === 401 || s === 403 ? "denied" : s < 400 ? "success" : "failed"),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: async () => null }));
const sendTest = jest.fn();
const runDue = jest.fn();
jest.mock("@/lib/platform/siem/exporter", () => ({
	sendTestEvent: (...a: unknown[]) => sendTest(...a),
	runDueExports: (...a: unknown[]) => runDue(...a),
}));

import { GET as listGET, POST as createPOST } from "@/app/api/integrations/siem/route";
import { DELETE as oneDELETE, GET as oneGET, PATCH as onePATCH } from "@/app/api/integrations/siem/[id]/route";
import { POST as testPOST } from "@/app/api/integrations/siem/[id]/test/route";
import { POST as backfillPOST } from "@/app/api/integrations/siem/[id]/backfill/route";
import { POST as runPOST } from "@/app/api/integrations/siem/run/route";
import { CRON_JOB_ROUTES } from "@/constants/route";

// A made-up HEC token.
const TOKEN = ["route", "test", "token", "9876"].join("-");

const env = { ...process.env };
beforeAll(() => {
	process.env.SHIELD360_VAULT_ENCRYPTION_KEY = "unit-test-encryption-key";
	process.env.CRON_JOB_SECRET = "cron-test-value";
});
afterAll(() => {
	process.env = env;
});

const admin = (organisationId = "org_a"): Principal => ({
	kind: "user",
	userId: `user_${organisationId}`,
	organisationId,
	roleKey: "admin",
	permissions: new Set(["integrations.siem.read", "integrations.siem.manage"]),
});
const reader = (): Principal => ({ kind: "user", userId: "user_r", organisationId: "org_a", roleKey: "compliance", permissions: new Set(["integrations.siem.read"]) });

const req = (method: string, body?: unknown, raw?: string, path = "/api/integrations/siem") =>
	new Request(`http://localhost${path}`, {
		method,
		headers: { "content-type": "application/json" },
		body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
	});
const at = (id: string) => ({ params: { id } });
const jsonOf = async (res: Response) => res.json();

const SPLUNK = {
	name: "SOC Splunk",
	type: "splunk_hec",
	categories: ["data_protection", "authentication"],
	settings: { url: "https://splunk.example.com:8088" },
	secrets: { token: TOKEN },
};

async function create(body: Record<string, unknown> = SPLUNK) {
	const res = await createPOST(req("POST", body));
	return { res, data: (await jsonOf(res)).data };
}

beforeEach(() => {
	rows.length = 0;
	principal = admin();
	currentProject = { id: "proj_a1" };
	jest.clearAllMocks();
	sendTest.mockResolvedValue({ ok: true });
});

describe("authorization", () => {
	it("declares dot-form permissions, read for compliance officers and manage marked sensitive", async () => {
		const { isDeclared, permission, systemRole } = await import("@/lib/rbac/catalog");
		expect(isDeclared("integrations.siem.read")).toBe(true);
		expect(isDeclared("integrations.siem.manage")).toBe(true);
		expect(permission("integrations.siem.manage")?.sensitive).toBe(true);
		expect(systemRole("compliance")?.permissions).toContain("integrations.siem.read");
		expect(systemRole("compliance")?.permissions).not.toContain("integrations.siem.manage");
		expect(systemRole("viewer")?.permissions).not.toContain("integrations.siem.read");
	});

	it("refuses a caller who is not signed in", async () => {
		principal = null;
		expect((await listGET(req("GET"))).status).toBe(401);
		expect((await createPOST(req("POST", SPLUNK))).status).toBe(401);
	});

	it("lets a role with read see destinations, but not change them", async () => {
		const { data } = await create();
		principal = reader();
		const list = await listGET(req("GET"));
		expect(list.status).toBe(200);
		expect((await jsonOf(list)).data).toMatchObject({ canManage: false, destinations: [{ id: data.id }] });
		expect((await createPOST(req("POST", SPLUNK))).status).toBe(403);
		expect((await onePATCH(req("PATCH", { paused: true }), routeContext(at(data.id)))).status).toBe(403);
		expect((await oneDELETE(req("DELETE"), routeContext(at(data.id)))).status).toBe(403);
		expect((await testPOST(req("POST", {}), routeContext(at(data.id)))).status).toBe(403);
		expect((await backfillPOST(req("POST", { from: new Date().toISOString() }), routeContext(at(data.id)))).status).toBe(403);
		expect(sendTest).not.toHaveBeenCalled();
		expect(rows[0].paused).toBe(false);
	});

	it("refuses a role without either permission", async () => {
		principal = { ...admin(), permissions: new Set(["metrics.read"]) } as Principal;
		expect((await listGET(req("GET"))).status).toBe(403);
	});

	it("records refused changes in the audit log too", async () => {
		principal = reader();
		await createPOST(req("POST", SPLUNK));
		expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "integrations.siem.create", outcome: "denied" }), expect.anything(), expect.anything());
	});
});

describe("organization and project isolation", () => {
	it("never shows or touches another organization's destination", async () => {
		const { data } = await create();
		principal = admin("org_b");
		currentProject = { id: "proj_b1" };
		expect((await jsonOf(await listGET(req("GET")))).data.destinations).toEqual([]);
		expect((await oneGET(req("GET"), routeContext(at(data.id)))).status).toBe(404);
		expect((await onePATCH(req("PATCH", { paused: true }), routeContext(at(data.id)))).status).toBe(404);
		expect((await oneDELETE(req("DELETE"), routeContext(at(data.id)))).status).toBe(404);
		expect((await testPOST(req("POST", {}), routeContext(at(data.id)))).status).toBe(404);
		expect((await backfillPOST(req("POST", { from: new Date(Date.now() - 86400000).toISOString() }), routeContext(at(data.id)))).status).toBe(404);
		expect(rows).toHaveLength(1);
		expect(rows[0].paused).toBe(false);
		expect(sendTest).not.toHaveBeenCalled();
	});

	it("scopes a project destination to its project, and an organization one to every project", async () => {
		const project = await create({ ...SPLUNK, name: "Project", scope: "project" });
		const org = await create({ ...SPLUNK, name: "Org", scope: "organisation" });
		expect(project.data).toMatchObject({ scope: "project", projectId: "proj_a1" });
		expect(org.data).toMatchObject({ scope: "organisation", projectId: null });
		currentProject = { id: "proj_a2" };
		const names = (await jsonOf(await listGET(req("GET")))).data.destinations.map((d: { name: string }) => d.name);
		expect(names).toEqual(["Org"]);
		expect((await oneGET(req("GET"), routeContext(at(project.data.id)))).status).toBe(404);
	});

	it("refuses a project destination when there is no current project", async () => {
		currentProject = null;
		const { res } = await create({ ...SPLUNK, scope: "project" });
		expect(res.status).toBe(400);
	});
});

describe("input", () => {
	it("answers malformed JSON with 400 on every mutation", async () => {
		const { data } = await create();
		expect((await createPOST(req("POST", undefined, "{not json"))).status).toBe(400);
		expect((await onePATCH(req("PATCH", undefined, "{not json"), routeContext(at(data.id)))).status).toBe(400);
		expect((await backfillPOST(req("POST", undefined, "{not json"), routeContext(at(data.id)))).status).toBe(400);
		expect((await createPOST(req("POST", ["array"]))).status).toBe(400);
	});

	it("answers invalid settings with 400 and a message", async () => {
		const res = await createPOST(req("POST", { ...SPLUNK, settings: { url: "http://insecure.example" } }));
		expect(res.status).toBe(400);
		expect((await jsonOf(res)).err).toMatch(/not valid/);
	});

	it("treats a malformed id as not found", async () => {
		expect((await oneGET(req("GET"), routeContext(at("../../etc")))).status).toBe(404);
	});

	it("refuses to send stored credentials to a new endpoint", async () => {
		const { data } = await create();
		const res = await onePATCH(req("PATCH", { settings: { url: "https://attacker.example" } }), routeContext(at(data.id)));
		expect(res.status).toBe(400);
		expect(rows[0].settings.url).toBe("https://splunk.example.com:8088");
	});

	it("rejects a backfill in the future", async () => {
		const { data } = await create();
		expect((await backfillPOST(req("POST", { from: new Date(Date.now() + 86400000).toISOString() }), routeContext(at(data.id)))).status).toBe(400);
	});
});

describe("secrets", () => {
	it("stores credentials encrypted and never returns them", async () => {
		const { res, data } = await create();
		expect(res.status).toBe(201);
		expect(rows[0].credentials.startsWith("enc:v1:")).toBe(true);
		expect(rows[0].credentials).not.toContain(TOKEN);
		expect(data.credentials).toEqual({ token: "••••••••" });
		const everything = JSON.stringify([
			data,
			await jsonOf(await listGET(req("GET"))),
			await jsonOf(await oneGET(req("GET"), routeContext(at(data.id)))),
			await jsonOf(await onePATCH(req("PATCH", { name: "Renamed" }), routeContext(at(data.id)))),
		]);
		expect(everything).not.toContain(TOKEN);
		expect(everything).not.toContain("enc:v1");
	});

	it("keeps stored credentials when a change leaves them blank", async () => {
		const { data } = await create();
		const before = rows[0].credentials;
		await onePATCH(req("PATCH", { settings: { url: "https://splunk.example.com:8088", index: "sec" }, secrets: {} }), routeContext(at(data.id)));
		expect(rows[0].settings.index).toBe("sec");
		const { decryptSecrets } = await import("@/lib/platform/siem/config");
		expect(decryptSecrets(rows[0].credentials)).toEqual(decryptSecrets(before));
	});

	it("never writes a secret into the audit log", async () => {
		await create();
		expect(JSON.stringify(audit.mock.calls)).not.toContain(TOKEN);
	});
});

describe("operations", () => {
	it("pauses, resumes, backfills, tests and deletes, each recorded in the audit log", async () => {
		const { data } = await create();
		const path = `/api/integrations/siem/${data.id}`;
		expect((await jsonOf(await onePATCH(req("PATCH", { paused: true }, undefined, path), routeContext(at(data.id))))).data.paused).toBe(true);
		expect((await jsonOf(await onePATCH(req("PATCH", { paused: false }, undefined, path), routeContext(at(data.id))))).data.paused).toBe(false);
		const from = new Date(Date.now() - 3 * 86400000).toISOString();
		expect((await jsonOf(await backfillPOST(req("POST", { from }, undefined, `${path}/backfill`), routeContext(at(data.id))))).data.startFrom).toBe(from);
		expect(rows[0].cursors).toEqual({});
		expect((await testPOST(req("POST", {}, undefined, `${path}/test`), routeContext(at(data.id)))).status).toBe(200);
		sendTest.mockResolvedValueOnce({ ok: false, error: "401 Unauthorized" });
		expect((await testPOST(req("POST", {}, undefined, `${path}/test`), routeContext(at(data.id)))).status).toBe(502);
		expect((await oneDELETE(req("DELETE", undefined, undefined, path), routeContext(at(data.id)))).status).toBe(200);
		expect(rows).toHaveLength(0);
		const actions = audit.mock.calls.map(([record]) => `${record.action}:${record.outcome}`);
		expect(actions).toEqual([
			"integrations.siem.create:success",
			"integrations.siem.update:success",
			"integrations.siem.update:success",
			"integrations.siem.backfill.create:success",
			"integrations.siem.test.create:success",
			"integrations.siem.test.create:failed",
			"integrations.siem.delete:success",
		]);
	});
});

describe("the exporter job", () => {
	it("runs only for the cron, which middleware lets through", async () => {
		runDue.mockResolvedValue({ destinations: 0, sent: 0, failed: 0 });
		expect(CRON_JOB_ROUTES).toContain("/api/integrations/siem/run");
		expect((await runPOST(new Request("http://localhost/api/integrations/siem/run", { method: "POST" }))).status).toBe(401);
		const wrong = new Request("http://localhost/api/integrations/siem/run", { method: "POST", headers: { "X-CRON-JOB": "nope" } });
		expect((await runPOST(wrong)).status).toBe(401);
		expect(runDue).not.toHaveBeenCalled();
		const cron = new Request("http://localhost/api/integrations/siem/run", { method: "POST", headers: { "X-CRON-JOB": "cron-test-value" } });
		expect((await runPOST(cron)).status).toBe(200);
		expect(runDue).toHaveBeenCalledTimes(1);
	});
});
