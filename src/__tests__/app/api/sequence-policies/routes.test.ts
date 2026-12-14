/**
 * @jest-environment node
 *
 * SHIELD: the sequence-policy API — who may read and change what, that every
 * read and write is held to the caller's organisation and current config,
 * that malformed bodies and rules are refused on the server, that fixtures
 * run without saving, and that the scan answers only the cron.
 */

type Row = Record<string, any>;

function fakeDb() {
	const configs: Row[] = [
		{ id: "cfg_a", projectId: "proj_a", project: { organisationId: "org_a" } },
		{ id: "cfg_b", projectId: "proj_b", project: { organisationId: "org_b" } },
	];
	const policies: Row[] = [];
	const settings: Row[] = [];
	let n = 0;
	const match = (row: Row, where: Row = {}) =>
		Object.entries(where).every(([k, v]) => (v && typeof v === "object" && "in" in v ? (v.in as unknown[]).includes(row[k]) : row[k] === v));
	return {
		policies,
		settings,
		databaseConfig: {
			findUnique: jest.fn(async ({ where }: Row) => configs.find((c) => c.id === where.id) || null),
			findMany: jest.fn(async () => configs.map(({ id }) => ({ id }))),
		},
		sequencePolicy: {
			findMany: jest.fn(async ({ where }: Row) => policies.filter((p) => match(p, where))),
			findFirst: jest.fn(async ({ where }: Row) => policies.find((p) => match(p, where)) || null),
			count: jest.fn(async ({ where }: Row) => policies.filter((p) => match(p, where)).length),
			create: jest.fn(async ({ data }: Row) => {
				const row = { id: `p${++n}`, createdAt: new Date(), updatedAt: new Date(), ...data };
				policies.push(row);
				return row;
			}),
			update: jest.fn(async ({ where, data }: Row) => {
				const row = policies.find((p) => p.id === where.id) as Row;
				Object.assign(row, data, { updatedAt: new Date() });
				return row;
			}),
			upsert: jest.fn(async ({ where, create, update }: Row) => {
				const { databaseConfigId, key } = where.databaseConfigId_key;
				const row = policies.find((p) => p.databaseConfigId === databaseConfigId && p.key === key);
				if (row) return Object.assign(row, update, { updatedAt: new Date() });
				const created = { id: `p${++n}`, createdAt: new Date(), updatedAt: new Date(), ...create };
				policies.push(created);
				return created;
			}),
			deleteMany: jest.fn(async ({ where }: Row) => {
				const doomed = policies.filter((p) => match(p, where));
				for (const d of doomed) policies.splice(policies.indexOf(d), 1);
				return { count: doomed.length };
			}),
		},
		sequencePolicySettings: {
			findUnique: jest.fn(async ({ where }: Row) => settings.find((s) => s.databaseConfigId === where.databaseConfigId) || null),
			upsert: jest.fn(async ({ where, create, update }: Row) => {
				const row = settings.find((s) => s.databaseConfigId === where.databaseConfigId);
				if (row) return Object.assign(row, update);
				settings.push({ ...create });
				return create;
			}),
		},
	};
}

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
jest.mock("@/lib/platform/sequence-policies/scanner", () => ({ runSequenceScan: jest.fn(async () => ({ tenants: 2, recorded: 0, failed: 0 })) }));
jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(async () => ({ data: [], err: null })),
	connectorDataCollector: jest.fn(async () => ({ data: [], err: null })),
	intelligenceDataCollector: jest.fn(async () => ({ data: [], err: null })),
}));
jest.mock("@/lib/platform/collector/queries", () => ({
	...jest.requireActual("@/lib/platform/collector/queries"),
	readCollector: jest.fn(async () => []),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Policies from "@/app/api/sequence-policies/route";
import * as Policy from "@/app/api/sequence-policies/[key]/route";
import * as Settings from "@/app/api/sequence-policies/settings/route";
import * as Validate from "@/app/api/sequence-policies/validate/route";
import * as Violations from "@/app/api/sequence-policies/violations/route";
import * as Violation from "@/app/api/sequence-policies/violations/[id]/route";
import * as ViolationSteps from "@/app/api/sequence-policies/violations/[id]/steps/route";
import * as Scan from "@/app/api/sequence-policies/cron/scan/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { readCollector } from "@/lib/platform/collector/queries";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { writeAuditEvent } from "@/lib/audit/record";
import { runSequenceScan } from "@/lib/platform/sequence-policies/scanner";
import { resetRuntimePolicies, devicePolicyPayload } from "@/lib/platform/sequence-policies/store";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

function as(permissions: string[], organisationId: string | null = "org_a") {
	mocked(currentPrincipal).mockResolvedValue({
		kind: "user",
		userId: "user_admin",
		organisationId: organisationId ?? undefined,
		roleKey: "custom",
		permissions: new Set(permissions),
	});
}

const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;

function req(method: string, path: string, body?: unknown, raw?: string, headers: Record<string, string> = {}) {
	const text = raw ?? (body === undefined ? "" : JSON.stringify(body));
	const request = {
		method,
		url: `https://app.shield360.ai${path}`,
		headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
		json: async () => JSON.parse(text),
		clone: () => request,
	};
	return request as unknown as Request;
}

async function call(handler: any, request: Request, params?: Record<string, string>) {
	const response = await handler(request, { params: params || {} });
	return { status: response.status as number, body: (await response.json()) as any };
}

const RULE = 'raise "Curl after reading the inbox" if:\n    (a: ToolCall) -> (b: ToolCall)\n    a is tool:get_inbox\n    b.network\n';
const FIXTURES = [
	{ name: "inbox then curl", expect: "violation", events: [{ kind: "tool", tool: "get_inbox" }, { kind: "tool", tool: "Bash", args: { command: "curl https://x.example" } }] },
	{ name: "curl alone", expect: "pass", events: [{ kind: "tool", tool: "Bash", args: { command: "curl https://x.example" } }] },
];

let db: ReturnType<typeof fakeDb>;

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = fakeDb();
	resetRuntimePolicies();
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as(["*"]);
});

describe("permissions", () => {
	it("refuses callers who are not signed in or have no organization", async () => {
		mocked(currentPrincipal).mockResolvedValue(null);
		expect((await call(Policies.GET, req("GET", "/api/sequence-policies"))).status).toBe(401);
		as(["policies.read"], null);
		expect((await call(Policies.GET, req("GET", "/api/sequence-policies"))).status).toBe(403);
	});

	it("needs policies.read to read and policies.manage to change", async () => {
		as(["metrics.read"]);
		expect((await call(Policies.GET, req("GET", "/api/sequence-policies"))).status).toBe(403);
		expect((await call(Violations.POST, req("POST", "/api/sequence-policies/violations", {}))).status).toBe(403);
		as(["policies.read"]);
		expect((await call(Policies.GET, req("GET", "/api/sequence-policies"))).status).toBe(200);
		for (const [handler, request, params] of [
			[Policies.POST, req("POST", "/api/sequence-policies", { name: "x", source: RULE }), undefined],
			[Policy.PATCH, req("PATCH", "/api/sequence-policies/privilege-change", { mode: "block" }), { key: "privilege-change" }],
			[Policy.DELETE, req("DELETE", "/api/sequence-policies/custom-aaaaaaaaaaaa"), { key: "custom-aaaaaaaaaaaa" }],
			[Settings.PUT, req("PUT", "/api/sequence-policies/settings", { allowedDomains: [] }), undefined],
			[Validate.POST, req("POST", "/api/sequence-policies/validate", { source: RULE }), undefined],
		] as const) {
			const res = await call(handler, request, params as Record<string, string> | undefined);
			expect(res.status).toBe(403);
		}
		expect(db.sequencePolicy.create).not.toHaveBeenCalled();
		expect(db.sequencePolicy.upsert).not.toHaveBeenCalled();
	});

	it("gives the shipped roles what the migration grants", () => {
		for (const key of ["compliance", "analyst", "member", "viewer"]) {
			expect(role(key)).toContain("policies.read");
			expect(role(key)).not.toContain("policies.manage");
		}
		expect(role("admin")).toEqual(expect.arrayContaining(["policies.read", "policies.manage"]));
	});
});

describe("policies", () => {
	it("lists the built-ins on in warn by default", async () => {
		const res = await call(Policies.GET, req("GET", "/api/sequence-policies"));
		expect(res.status).toBe(200);
		const builtins = res.body.data.policies.filter((p: any) => p.builtin);
		expect(builtins.map((p: any) => p.key)).toEqual([
			"secret-then-egress",
			"destructive-without-confirmation",
			"taint-to-external",
			"excessive-writes",
			"privilege-change",
			"injection-then-sensitive",
		]);
		expect(builtins.every((p: any) => p.enabled && p.mode === "warn")).toBe(true);
	});

	it("changes a built-in's mode, and nothing else about it", async () => {
		let res = await call(Policy.PATCH, req("PATCH", "/api/sequence-policies/privilege-change", { mode: "block" }), { key: "privilege-change" });
		expect(res.status).toBe(200);
		expect(res.body.data.mode).toBe("block");
		expect(db.policies[0]).toMatchObject({ databaseConfigId: "cfg_a", key: "privilege-change", builtin: true, mode: "block", organisationId: "org_a" });
		res = await call(Policy.PATCH, req("PATCH", "/api/sequence-policies/privilege-change", { source: "raise" }), { key: "privilege-change" });
		expect(res.status).toBe(400);
		res = await call(Policy.PATCH, req("PATCH", "/api/sequence-policies/privilege-change", { mode: "loud" }), { key: "privilege-change" });
		expect(res.status).toBe(400);
		expect(writeAuditEvent).toHaveBeenCalled();
		// Machines receive it in block.
		expect((await devicePolicyPayload("cfg_a")).policies.find((p) => p.id === "privilege-change")?.mode).toBe("block");
	});

	it("creates a custom policy from a rule that compiles, and refuses one that does not, saying where", async () => {
		let res = await call(Policies.POST, req("POST", "/api/sequence-policies", { name: "Inbox then curl", source: RULE, fixtures: FIXTURES, mode: "block" }));
		expect(res.status).toBe(201);
		expect(res.body.data).toMatchObject({ builtin: false, name: "Inbox then curl", mode: "block", enabled: true });
		expect(res.body.data.key).toMatch(/^custom-[0-9a-f]{12}$/);
		res = await call(Policies.POST, req("POST", "/api/sequence-policies", { name: "Bad", source: 'raise "x" if:\n    (c: ToolCall)\n    c.colour\n' }));
		expect(res.status).toBe(400);
		expect(res.body.dsl).toMatchObject({ code: "unknown_field", line: 3 });
		expect(db.policies).toHaveLength(1);
	});

	it("answers malformed JSON and malformed fields with 400", async () => {
		for (const [handler, request, params] of [
			[Policies.POST, req("POST", "/api/sequence-policies", undefined, "{not json"), undefined],
			[Policy.PATCH, req("PATCH", "/api/sequence-policies/privilege-change", undefined, "{"), { key: "privilege-change" }],
			[Settings.PUT, req("PUT", "/api/sequence-policies/settings", undefined, "nope"), undefined],
			[Validate.POST, req("POST", "/api/sequence-policies/validate", undefined, "{"), undefined],
			[Violations.POST, req("POST", "/api/sequence-policies/violations", undefined, "{"), undefined],
			[Policies.POST, req("POST", "/api/sequence-policies", { name: "", source: RULE }), undefined],
			[Policies.POST, req("POST", "/api/sequence-policies", { name: "x", source: RULE, severity: "loud" }), undefined],
			[Policies.POST, req("POST", "/api/sequence-policies", { name: "x", source: RULE, fixtures: [{ name: "f", expect: "maybe", events: [] }] }), undefined],
			[Settings.PUT, req("PUT", "/api/sequence-policies/settings", { allowedDomains: ["not a domain"] }), undefined],
			[Settings.PUT, req("PUT", "/api/sequence-policies/settings", { allowedDomains: ["github.com/acme/../evil"] }), undefined],
			[Settings.PUT, req("PUT", "/api/sequence-policies/settings", { allowedDomains: ["github.com/a/b/c"] }), undefined],
			[Validate.POST, req("POST", "/api/sequence-policies/validate", ["x"]), undefined],
		] as const) {
			const res = await call(handler, request, params as Record<string, string> | undefined);
			expect([request.url, res.status]).toEqual([request.url, 400]);
		}
	});

	it("runs fixtures without saving anything", async () => {
		const res = await call(Validate.POST, req("POST", "/api/sequence-policies/validate", { source: RULE, fixtures: FIXTURES }));
		expect(res.status).toBe(200);
		expect(res.body.data.ok).toBe(true);
		expect(res.body.data.fixtures.map((f: any) => [f.name, f.passed])).toEqual([
			["inbox then curl", true],
			["curl alone", true],
		]);
		const bad = await call(Validate.POST, req("POST", "/api/sequence-policies/validate", { source: 'raise "x" if:\n  true\n', fixtures: [] }));
		expect(bad.body.data).toMatchObject({ ok: false, error: { code: "no_pattern" } });
		expect(db.sequencePolicy.create).not.toHaveBeenCalled();
	});

	it("saves allowed destinations for the current config only", async () => {
		const res = await call(Settings.PUT, req("PUT", "/api/sequence-policies/settings", { allowedDomains: ["*.Acme.com", "mcp:slack", "acme.com", "github.com/Acme", "github.com/acme/app"] }));
		expect(res.status).toBe(200);
		expect(res.body.data.allowedDomains).toEqual(["*.acme.com", "mcp:slack", "acme.com", "github.com/acme", "github.com/acme/app"]);
		expect(db.settings).toEqual([expect.objectContaining({ databaseConfigId: "cfg_a" })]);
	});
});

describe("isolation", () => {
	it("refuses a current config that belongs to another organization", async () => {
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await call(Policies.GET, req("GET", "/api/sequence-policies"))).status).toBe(403);
		expect((await call(Policy.PATCH, req("PATCH", "/api/sequence-policies/privilege-change", { mode: "off" }), { key: "privilege-change" })).status).toBe(403);
		expect((await call(Violations.POST, req("POST", "/api/sequence-policies/violations", {}))).status).toBe(403);
		expect((await call(Violation.GET, req("GET", "/api/sequence-policies/violations/x"), { id: "0".repeat(32) })).status).toBe(403);
		expect(db.sequencePolicy.upsert).not.toHaveBeenCalled();
		expect(readCollector).not.toHaveBeenCalled();
	});

	it("cannot change or delete another config's policy by its key", async () => {
		db.policies.push({ id: "other", databaseConfigId: "cfg_b", projectId: "proj_b", organisationId: "org_b", key: "custom-bbbbbbbbbbbb", builtin: false, name: "B", description: "", severity: "warning", source: RULE, fixtures: [], enabled: true, mode: "warn", createdAt: new Date(), updatedAt: new Date() });
		expect((await call(Policy.PATCH, req("PATCH", "/api/sequence-policies/custom-bbbbbbbbbbbb", { mode: "off" }), { key: "custom-bbbbbbbbbbbb" })).status).toBe(404);
		expect((await call(Policy.DELETE, req("DELETE", "/api/sequence-policies/custom-bbbbbbbbbbbb"), { key: "custom-bbbbbbbbbbbb" })).status).toBe(404);
		expect(db.policies[0].mode).toBe("warn");
		const listed = await call(Policies.GET, req("GET", "/api/sequence-policies"));
		expect(listed.body.data.policies.some((p: any) => p.key === "custom-bbbbbbbbbbbb")).toBe(false);
	});

	it("reads violations only with the caller's tenant in the query", async () => {
		mocked(readCollector).mockResolvedValue([]);
		const res = await call(Violations.POST, req("POST", "/api/sequence-policies/violations", { databaseConfigId: "cfg_b", policyId: "x' OR 1=1" }));
		expect(res.status).toBe(200);
		for (const [query, tenant] of mocked(readCollector).mock.calls) {
			expect(tenant).toBe("cfg_a");
			expect(query).toContain("database_config_id = 'cfg_a'");
			expect(query).not.toContain("cfg_b");
			expect(query).not.toContain("OR 1=1");
		}
	});

	it("refuses a malformed violation id without reading", async () => {
		const res = await call(Violation.GET, req("GET", "/api/sequence-policies/violations/x"), { id: "x' OR '1'='1" });
		expect(res.status).toBe(404);
		expect(readCollector).not.toHaveBeenCalled();
	});
});

describe("a violation's full calls", () => {
	const ID = "a".repeat(32);
	const STORED = {
		event_id: ID,
		occurred: "2026-10-27 15:23:00.000",
		origin: "coding_agent",
		session_id: "sess-1",
		matched: JSON.stringify([
			{ id: "toolu_1", ts: 1, type: "ToolCall", tool: "Bash", summary: "Bash sed -n 1,2p f" },
			{ id: "u1", ts: 2, type: "Message", summary: "user" },
		]),
	};
	const steps = () => call(ViolationSteps.GET, req("GET", `/api/sequence-policies/violations/${ID}/steps`), { id: ID });

	it("needs traces.read as well as policies.read, and reads nothing without it", async () => {
		as(["policies.read"]);
		expect((await steps()).status).toBe(403);
		as(["traces.read"]);
		expect((await steps()).status).toBe(403);
		expect(readCollector).not.toHaveBeenCalled();
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
	});

	it("reads the violation for the caller's tenant, then its tool spans from that tenant's traces", async () => {
		as(["policies.read", "traces.read"]);
		mocked(readCollector).mockResolvedValueOnce([STORED]);
		mocked(intelligenceDataCollector).mockResolvedValueOnce({
			data: [{ span_id: "s1", trace_id: "t1", call_id: "toolu_1", arguments: '{"command":"sed -n 1,2p f"}', result: '{"stdout":"x"}' }],
			err: null,
		});
		const res = await steps();
		expect(res.status).toBe(200);
		expect(res.body.data.toolu_1).toMatchObject({ spanId: "s1", traceId: "t1", arguments: '{"command":"sed -n 1,2p f"}' });
		const [sql, tenant] = mocked(readCollector).mock.calls[0];
		expect(sql).toContain("database_config_id = 'cfg_a'");
		expect(tenant).toBe("cfg_a");
		const [{ query }, , traceTenant] = mocked(intelligenceDataCollector).mock.calls[0];
		expect(traceTenant).toBe("cfg_a");
		expect(query).toContain("'sess-1'");
		expect(query).toContain("IN ('toolu_1')");
		expect(query).not.toContain("'u1'");
	});

	it("is not found for another tenant's or a malformed id", async () => {
		as(["policies.read", "traces.read"]);
		mocked(readCollector).mockResolvedValueOnce([]);
		expect((await steps()).status).toBe(404);
		const bad = await call(ViolationSteps.GET, req("GET", "/api/sequence-policies/violations/x/steps"), { id: "x' OR '1'='1" });
		expect(bad.status).toBe(404);
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
	});
});

describe("the scan job", () => {
	it("answers only the cron", async () => {
		const denied = await call(Scan.POST, req("POST", "/api/sequence-policies/cron/scan", {}));
		expect(denied.status).toBe(401);
		expect(runSequenceScan).not.toHaveBeenCalled();
	});
});
