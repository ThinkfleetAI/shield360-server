/**
 * @jest-environment node
 *
 * SHIELD: behavior profiles — the routes over an in-memory store:
 *  - observation ingest: API key only, the key's environment is the tenant,
 *    64 KB / 500 observations, 400 on malformed JSON or any bad shape, an app
 *    whose profile is off keeps nothing, a new version starts a relearn;
 *  - the profile read: Data protection, the caller's own environment only;
 *  - the changes (start, settings, approve, deny, remove, manual, reset):
 *    policies.manage on the server, a queue decision per change, audited,
 *    undone by the queue's undo route;
 *  - the learning job: after the window, known-bad shapes to review; a
 *    version relearn adds the new version's shapes;
 *  - the signed config carries the profile and pins attacks.novel_behavior.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/modules/jobs", () => ({ moduleJobGate: () => ({ allows: async () => true, skipped: () => 0 }) }));
jest.mock("@/lib/scheduler/lease", () => ({ withLease: async (_n: string, _t: number, task: () => Promise<unknown>) => ({ ran: true, result: await task() }) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/billing/app-protection", () => ({ refuseUnprotectedApp: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined), withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/platform/api-keys/refusal", () => ({ explainKeyRefusal: jest.fn(async () => "missing"), keyRefusalResponse: () => Response.json({ err: "key" }, { status: 401 }) }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: async () => ({ allowed: true, resetMs: 0 }) }) }));
jest.mock("@/helpers/server/cron-auth", () => ({ isValidCronJobRequest: (r: Request) => r.headers.get("X-CRON-JOB") === "ok" }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

type Row = Record<string, any>;
const mockDb = { tables: {} as Record<string, Row[]>, seq: 0, raw: [] as unknown[][] };

jest.mock("@/lib/prisma", () => {
	const matches = (row: Row, where: Row = {}): boolean =>
		Object.entries(where).every(([k, cond]) => {
			if (k === "OR") return (cond as Row[]).some((c) => matches(row, c));
			if (k === "databaseConfigId_app") return row.databaseConfigId === cond.databaseConfigId && row.app === cond.app;
			if (k === "databaseConfigId_app_route_category_shape") return ["databaseConfigId", "app", "route", "category", "shape"].every((f) => row[f] === cond[f]);
			const v = row[k];
			if (cond === null) return v === null || v === undefined;
			if (cond instanceof Date) return v?.getTime?.() === cond.getTime();
			if (cond && typeof cond === "object") {
				if ("in" in cond) return (cond.in as unknown[]).includes(v);
				if ("not" in cond) return cond.not === null ? v !== null && v !== undefined : v !== cond.not;
				if ("lte" in cond) return v !== null && v !== undefined && v.getTime() <= cond.lte.getTime();
				if ("lt" in cond) return v !== null && v !== undefined && v.getTime() < cond.lt.getTime();
				if ("gte" in cond) return v !== null && v !== undefined && v.getTime() >= cond.gte.getTime();
			}
			return v === cond;
		});
	const apply = (row: Row, data: Row) => {
		for (const [k, v] of Object.entries(data)) row[k] = v && typeof v === "object" && "increment" in v ? (row[k] ?? 0) + v.increment : v;
		row.updatedAt = new Date();
		return row;
	};
	const table = (name: string, defaults: () => Row = () => ({})) => {
		const rows = () => (mockDb.tables[name] ||= []);
		const create = ({ data }: { data: Row }) => {
			const row = { id: `ck${name.toLowerCase()}${String(++mockDb.seq).padStart(16, "0")}`, createdAt: new Date(), updatedAt: new Date(), ...defaults(), ...data };
			rows().push(row);
			return { ...row };
		};
		return {
			findUnique: jest.fn(async ({ where }: { where: Row }) => {
				const r = rows().find((x) => matches(x, where));
				return r ? { ...r } : null;
			}),
			findFirst: jest.fn(async ({ where }: { where: Row }) => {
				const r = rows().find((x) => matches(x, where));
				return r ? { ...r } : null;
			}),
			findMany: jest.fn(async ({ where, take, distinct, orderBy }: { where?: Row; take?: number; distinct?: string[]; orderBy?: Row } = {}) => {
				let out = rows().filter((x) => matches(x, where));
				// Newest first by insertion when asked for createdAt desc (timestamps tie within a test).
				if (orderBy && !Array.isArray(orderBy) && orderBy.createdAt === "desc") out = [...out].reverse();
				if (distinct) out = out.filter((r, i) => out.findIndex((o) => distinct.every((d) => o[d] === r[d])) === i);
				return out.slice(0, take ?? out.length).map((r) => ({ ...r }));
			}),
			count: jest.fn(async ({ where }: { where?: Row } = {}) => rows().filter((x) => matches(x, where)).length),
			create: jest.fn(async (args: { data: Row }) => create(args)),
			createMany: jest.fn(async ({ data }: { data: Row[] }) => {
				for (const d of data) create({ data: d });
				return { count: data.length };
			}),
			update: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
				const r = rows().find((x) => matches(x, where));
				if (!r) throw new Error("not found");
				return { ...apply(r, data) };
			}),
			updateMany: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
				const hit = rows().filter((x) => matches(x, where));
				hit.forEach((r) => apply(r, data));
				return { count: hit.length };
			}),
			upsert: jest.fn(async ({ where, create: c, update }: { where: Row; create: Row; update: Row }) => {
				const r = rows().find((x) => matches(x, where));
				if (r) return { ...apply(r, update) };
				// Like Prisma: update operators are refused in a create (a first start used to send { increment }).
				for (const [k, v] of Object.entries(c)) if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) && "increment" in v) throw new Error(`PrismaClientValidationError: ${k} uses increment in create`);
				const data = c;
				return create({ data });
			}),
			delete: jest.fn(async ({ where }: { where: Row }) => {
				const i = rows().findIndex((x) => matches(x, where));
				return rows().splice(i, 1)[0];
			}),
			deleteMany: jest.fn(async ({ where }: { where?: Row } = {}) => {
				const keep = rows().filter((x) => !matches(x, where));
				const count = rows().length - keep.length;
				mockDb.tables[name] = keep;
				return { count };
			}),
		};
	};
	const profileDefaults = () => ({ mode: "off", learningDays: 14, relearnDays: 3, blockCategories: [], learningStartedAt: null, learningUntil: null, profileBuiltAt: null, profileVersion: 0, appVersion: "", relearnVersion: "", relearnStartedAt: null, relearnUntil: null, droppedShapes: 0, lastReportAt: null });
	const client: Row = {
		databaseConfig: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => (where.id === "cfg_a" ? { projectId: "proj_a", project: { organisationId: "org_a" } } : { projectId: "proj_b", project: { organisationId: "org_b" } })) },
		raspBehaviorProfile: table("profile", profileDefaults),
		raspBehaviorObservation: table("observation"),
		raspBehaviorEntry: table("entry", () => ({ sourceVersion: "", decisionId: null, removedAt: null, removedByDecisionId: null, createdByUserId: null })),
		raspQueueDecision: table("decision", () => ({ undoneAt: null, undoneByUserId: null, note: null, snoozeUntil: null })),
		user: { findMany: jest.fn(async () => [{ id: "u1", name: "Ada", email: "ada@example.com" }]) },
		$executeRaw: jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
			mockDb.raw.push(values);
			// The VALUES list: rows of (id, tenant, app, route, category, shape, count, first, last, version, created, updated).
			const flat = ((values[0] as { values?: unknown[] })?.values ?? []) as unknown[];
			const tuples: unknown[][] = [];
			for (let i = 0; i < flat.length; i += 12) tuples.push(flat.slice(i, i + 12));
			for (const [, databaseConfigId, app, route, category, shape, count, firstSeen, lastSeen, firstVersion] of tuples) {
				const rows = (mockDb.tables.observation ||= []);
				const hit = rows.find((r) => r.databaseConfigId === databaseConfigId && r.app === app && r.route === route && r.category === category && r.shape === shape);
				if (hit) {
					hit.count += count as number;
					hit.lastSeen = lastSeen;
				} else rows.push({ id: `obs${++mockDb.seq}`, databaseConfigId, app, route, category, shape, count, firstSeen, lastSeen, firstVersion });
			}
			return tuples.length;
		}),
		$transaction: jest.fn(),
	};
	client.$transaction.mockImplementation(async (work: unknown) => (typeof work === "function" ? (work as (c: Row) => unknown)(client) : Promise.all(work as Promise<unknown>[])));
	return { __esModule: true, default: client };
});

import { POST as INGEST } from "@/app/api/app-security/rasp/behavior/route";
import { GET as PROFILE } from "@/app/api/app-security/rasp/behavior-profile/route";
import { POST as DECIDE } from "@/app/api/app-security/rasp/behavior-profile/decisions/route";
import { POST as CRON } from "@/app/api/app-security/rasp/behavior-profile/cron/route";
import { POST as UNDO } from "@/app/api/app-security/rasp/queue/decisions/[id]/undo/route";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { recordAuditEvent } from "@/lib/audit/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { signedBehaviorFor } from "@/lib/security/rasp/behavior-store";

const READ = ["compliance.dataprotection.view"];
const MANAGE = ["compliance.dataprotection.view", "policies.manage"];
const as = (permissions: string[] | null, organisationId = "org_a") =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);
const DAY = 86_400_000;

const json = (b: unknown) => ({ method: "POST", body: typeof b === "string" ? b : JSON.stringify(b), headers: { "Content-Type": "application/json", Authorization: "Bearer key" } });
const ingest = (b: unknown) => INGEST(new Request("http://localhost/api/app-security/rasp/behavior", json(b)));
const profile = (app = "orders-api") => PROFILE(new Request(`http://localhost/api/app-security/rasp/behavior-profile?app=${app}`));
const decide = (b: unknown) => DECIDE(new Request("http://localhost/api/app-security/rasp/behavior-profile/decisions", json(b)));
const undo = (id: string) => UNDO(new Request(`http://localhost/api/app-security/rasp/queue/decisions/${id}/undo`, { method: "POST" }), { params: Promise.resolve({ id }) });
const cron = () => CRON(new Request("http://localhost/api/app-security/rasp/behavior-profile/cron", { method: "POST", headers: { "X-CRON-JOB": "ok" } }));
const report = (observations: unknown[], over: Record<string, unknown> = {}) => ({ app: "orders-api", version: "1.5.0", app_version: "2026.11.1", environment: "production", observations, dropped: 0, ...over });
const o = (category: string, shape: string, route = "/orders/:id", count = 3) => ({ route, category, shape, count, first_seen: new Date().toISOString() });
const tables = () => mockDb.tables;
const entries = () => (tables().entry || []).filter((e) => !e.removedAt);
const byShape = (shape: string) => entries().find((e) => e.shape === shape);

beforeEach(() => {
	jest.clearAllMocks();
	mockDb.tables = {};
	mockDb.raw = [];
	(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "apiKey", databaseConfigId: "cfg_a" }]);
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	as(MANAGE);
});

describe("POST /api/app-security/rasp/behavior (observation ingest)", () => {
	it("needs an API key: a session or no key is refused", async () => {
		(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "session", databaseConfigId: "cfg_a" }]);
		expect((await ingest(report([o("process", "git")]))).status).toBe(401);
		(resolveRequestAuth as jest.Mock).mockResolvedValue(["Unauthorized", null]);
		expect((await ingest(report([o("process", "git")]))).status).toBe(401);
	});

	it("answers 400 to malformed JSON and to any malformed observation, keeping nothing", async () => {
		await decide({ app: "orders-api", op: "start" });
		expect((await ingest("{not json")).status).toBe(400);
		const bad = await ingest(report([o("process", "git"), o("sql", "SELECT * FROM users WHERE id = 1")]));
		expect(bad.status).toBe(400);
		expect((await bad.json()).index).toBe(1);
		expect((await ingest(report([o("magic", "x")]))).status).toBe(400);
		expect(mockDb.raw).toHaveLength(0);
	});

	it("refuses a body over 64 KB", async () => {
		const big = JSON.stringify(report([o("module", "x".repeat(150))])).padEnd(70 * 1024, " ");
		expect((await ingest(big)).status).toBe(413);
	});

	it("keeps nothing for an app whose behavior profile is off", async () => {
		const res = await ingest(report([o("process", "git")]));
		expect(await res.json()).toEqual({ accepted: 0, ignored: 1, dropped: 0 });
		expect(mockDb.raw).toHaveLength(0);
	});

	it("stores aggregated shapes under the key's environment, whatever the body says", async () => {
		await decide({ app: "orders-api", op: "start" });
		const res = await ingest({ ...report([o("process", "git"), o("process", "git"), o("outbound", "ip:10.1.2.0/24:5432", "-")]), databaseConfigId: "cfg_b" });
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ accepted: 2, dropped: 0 });
		const rows = tables().observation;
		expect(rows.every((r) => r.databaseConfigId === "cfg_a")).toBe(true);
		expect(rows.find((r) => r.shape === "git")?.count).toBe(6);
	});

	it("answers 400 to an app_version that is not text of up to 64 characters", async () => {
		await decide({ app: "orders-api", op: "start" });
		for (const app_version of [42, ["1"], { v: 1 }, "v".repeat(65), "1.0\n2"]) {
			const res = await ingest(report([o("process", "git")], { app_version }));
			expect(res.status).toBe(400);
			expect((await res.json()).err).toMatch(/app_version/);
		}
		expect(mockDb.raw).toHaveLength(0);
	});

	it("starts a short relearn when a new app version reports on an app with a profile", async () => {
		await decide({ app: "orders-api", op: "start" });
		await ingest(report([o("process", "git")]));
		// The learning window ends; the job builds the profile.
		tables().profile[0].learningUntil = new Date(Date.now() - 1000);
		await cron();
		// An SDK upgrade alone is not a release: no relearn.
		const sdk = await ingest(report([o("process", "git")], { version: "1.6.0" }));
		expect((await sdk.json()).relearn).toBeUndefined();
		// A report without an app version never starts one.
		const none = await ingest(report([o("process", "git")], { app_version: undefined, version: "1.7.0" }));
		expect((await none.json()).relearn).toBeUndefined();
		expect(tables().profile[0]).toMatchObject({ appVersion: "2026.11.1", relearnUntil: null });
		const res = await ingest(report([o("module", "new-lib")], { app_version: "2026.12.0" }));
		expect((await res.json()).relearn).toBe(true);
		expect(tables().profile[0]).toMatchObject({ appVersion: "2026.12.0", relearnVersion: "2026.12.0" });
		expect(tables().profile[0].relearnUntil.getTime()).toBeGreaterThan(Date.now() + 2 * DAY);
	});
});

describe("GET /api/app-security/rasp/behavior-profile", () => {
	it("needs Data protection and an app", async () => {
		as(null);
		expect((await profile()).status).toBe(401);
		as(["metrics.read"]);
		expect((await profile()).status).toBe(403);
		as(READ);
		expect((await profile("Bad App!")).status).toBe(400);
	});

	it("is the caller's own environment: another organisation's is refused", async () => {
		as(READ, "org_b");
		expect((await profile()).status).toBe(403);
	});

	it("shows an app with nothing saved as off, read-only for a reader", async () => {
		as(READ);
		const { data } = await (await profile()).json();
		expect(data).toMatchObject({ app: "orders-api", saved: false, phase: { phase: "off" }, signedMode: "off", canManage: false, entries: [], novel: [] });
	});
});

describe("POST /api/app-security/rasp/behavior-profile/decisions", () => {
	it("needs policies.manage on the server, and 400s malformed input", async () => {
		as(READ);
		expect((await decide({ app: "orders-api", op: "start" })).status).toBe(403);
		as(MANAGE);
		expect((await decide("{nope")).status).toBe(400);
		expect((await decide({ app: "orders-api", op: "approve", category: "process", shape: "a\nb" })).status).toBe(400);
		expect((await decide({ app: "orders-api", op: "deny", category: "sql", shape: "select:3f2a9c1b4d5e6f70" })).status).toBe(400);
		expect(tables().decision).toBeUndefined();
	});

	it("starts learning, and the profile reads Learning (day 1 of 14)", async () => {
		const res = await decide({ app: "orders-api", op: "start" });
		expect(res.status).toBe(201);
		const { data } = await (await profile()).json();
		expect(data.phase).toEqual({ phase: "learning", day: 1, days: 14 });
		expect(data.signedMode).toBe("learn");
		expect(data.state.mode).toBe("monitor");
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "rasp.behavior.decide", targetId: "orders-api" }));
		expect((await decide({ app: "orders-api", op: "start" })).status).toBe(409);
	});

	it("approves, denies, removes and adds by hand, each a queue decision that undo takes back", async () => {
		await decide({ app: "orders-api", op: "start" });
		const approved = await (await decide({ app: "orders-api", op: "approve", route: "/orders/:id", category: "process", shape: "git" })).json();
		expect(byShape("git")).toMatchObject({ status: "allowed", source: "approved", route: "/orders/:id" });
		expect(approved.data.decision).toMatchObject({ action: "behavior", attack: "novel_behavior", rule: "behavior.process" });
		expect((await decide({ app: "orders-api", op: "approve", route: "/orders/:id", category: "process", shape: "git" })).status).toBe(409);

		await decide({ app: "orders-api", op: "deny", route: "/orders/:id", category: "process", shape: "nc" });
		expect(byShape("nc")).toMatchObject({ status: "denied", source: "denied", route: "*" });

		await decide({ app: "orders-api", op: "manual", route: "/files", category: "file", shape: "read:/app/templates/*", list: "profile" });
		expect(byShape("read:/app/templates/*")).toMatchObject({ status: "allowed", source: "manual" });

		const removed = await (await decide({ app: "orders-api", op: "remove", entryId: byShape("git")!.id })).json();
		expect(byShape("git")).toBeUndefined();
		expect((await undo(removed.data.decision.id)).status).toBe(200);
		expect(byShape("git")).toMatchObject({ status: "allowed" });

		// A denial that later became an approval cannot be undone as a denial.
		const denied = tables().decision.find((d) => d.change.op === "deny");
		await decide({ app: "orders-api", op: "approve", route: "*", category: "process", shape: "nc" });
		expect((await undo(denied!.id)).status).toBe(409);
		expect(byShape("nc")).toMatchObject({ status: "allowed" });
		// Undo the approval: the entry it created goes.
		expect((await undo(approved.data.decision.id)).status).toBe(200);
		expect(byShape("git")).toBeUndefined();
	});

	it("undoes an approval that nothing changed since", async () => {
		await decide({ app: "orders-api", op: "start" });
		const approved = await (await decide({ app: "orders-api", op: "approve", category: "module", shape: "lodash" })).json();
		expect(byShape("lodash")).toBeDefined();
		const res = await undo(approved.data.decision.id);
		expect(res.status).toBe(200);
		expect(byShape("lodash")).toBeUndefined();
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "rasp.queue.undo" }));
	});

	it("changes settings, and undo puts them back", async () => {
		await decide({ app: "orders-api", op: "start" });
		const changed = await (await decide({ app: "orders-api", op: "settings", settings: { mode: "block", learningDays: 7, relearnDays: 2, blockCategories: ["process", "file"] } })).json();
		expect(tables().profile[0]).toMatchObject({ mode: "block", learningDays: 7, relearnDays: 2, blockCategories: ["process", "file"] });
		await undo(changed.data.decision.id);
		expect(tables().profile[0]).toMatchObject({ mode: "monitor", learningDays: 14, blockCategories: [] });
	});

	it("resets learning: learned shapes and observations go, admin decisions stay; undo brings the shapes back", async () => {
		await decide({ app: "orders-api", op: "start" });
		await ingest(report([o("process", "git"), o("process", "curl")]));
		tables().profile[0].learningUntil = new Date(Date.now() - 1000);
		await cron();
		await decide({ app: "orders-api", op: "deny", category: "process", shape: "nc" });
		expect(byShape("git")).toMatchObject({ source: "learned" });
		const reset = await (await decide({ app: "orders-api", op: "reset" })).json();
		expect(byShape("git")).toBeUndefined();
		expect(byShape("curl")).toBeUndefined();
		expect(byShape("nc")).toBeDefined();
		expect(tables().observation).toHaveLength(0);
		expect(tables().profile[0].profileBuiltAt).toBeNull();
		await undo(reset.data.decision.id);
		expect(byShape("git")).toBeDefined();
		expect(tables().profile[0].profileBuiltAt).not.toBeNull();
	});
});

describe("the learning job and the signed config", () => {
	it("learns after the window, never learning known-bad shapes, and signs the profile", async () => {
		await decide({ app: "orders-api", op: "start", settings: { mode: "block", learningDays: 14, relearnDays: 3, blockCategories: ["process"] } });
		await ingest(report([o("process", "git"), o("process", "sh"), o("process", "curl"), o("outbound", "ip:169.254.169.0/24:80", "-"), o("outbound", "api.stripe.com:443", "-")]));
		expect(await signedBehaviorFor("cfg_a", "orders-api")).toMatchObject({ mode: "learn", profile: {} });
		// Before the window ends nothing is learned.
		await cron();
		expect(entries()).toHaveLength(0);
		tables().profile[0].learningUntil = new Date(Date.now() - 1000);
		expect((await cron()).status).toBe(200);
		expect(byShape("git")).toMatchObject({ status: "allowed", source: "learned" });
		for (const s of ["sh", "curl", "ip:169.254.169.0/24:80"]) expect(byShape(s)).toMatchObject({ status: "review", source: "known_bad" });
		const signed = await signedBehaviorFor("cfg_a", "orders-api");
		expect(signed).toMatchObject({ mode: "block", block_categories: ["process"], profile: { "/orders/:id": { process: ["git"] }, "-": { outbound: ["api.stripe.com:443"] } }, deny: {} });
		// The learning is recorded as a decision of the job (no person), and the page shows the review items.
		expect(tables().decision.find((d) => d.change.op === "learn")).toMatchObject({ decidedByUserId: null, change: { count: 2, review: 3 } });
		const { data } = await (await profile()).json();
		expect(data.phase).toEqual({ phase: "enforcing", mode: "block" });
		expect(data.entries.filter((e: { status: string }) => e.status === "review")).toHaveLength(3);
		expect(data.history[0]).toMatchObject({ op: "learn", decidedBy: null });
	});

	it("after a version relearn adds the new version's shapes without alerts, recorded with the version", async () => {
		await decide({ app: "orders-api", op: "start" });
		await ingest(report([o("process", "git")]));
		tables().profile[0].learningUntil = new Date(Date.now() - 1000);
		await cron();
		await ingest(report([o("module", "new-lib")], { app_version: "2026.12.0" }));
		expect(await signedBehaviorFor("cfg_a", "orders-api")).toMatchObject({ mode: "monitor" });
		tables().profile[0].relearnUntil = new Date(Date.now() - 1000);
		await cron();
		expect(byShape("new-lib")).toMatchObject({ status: "allowed", source: "relearned", sourceVersion: "2026.12.0" });
		expect(tables().decision.find((d) => d.change.op === "relearn")).toMatchObject({ change: { version: "2026.12.0", count: 1 } });
		expect(tables().profile[0].relearnUntil).toBeNull();
	});

	it("refuses the cron route without the cron secret", async () => {
		expect((await CRON(new Request("http://localhost/x", { method: "POST" }))).status).toBe(401);
	});
});
