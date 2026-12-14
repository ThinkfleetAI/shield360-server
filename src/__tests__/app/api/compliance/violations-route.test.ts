/**
 * @jest-environment node
 *
 * SHIELD: unified violations — POST /api/compliance/violations. Who may read
 * it, that each category needs its own page's permission, that the tenant is
 * the caller's current config (never the body's), and that malformed bodies
 * and filters are refused with 400 before anything is read.
 */

type Row = Record<string, any>;

const configs: Row[] = [
	{ id: "cfg_a", projectId: "proj_a", project: { organisationId: "org_a" } },
	{ id: "cfg_b", projectId: "proj_b", project: { organisationId: "org_b" } },
];

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { databaseConfig: { findUnique: jest.fn(async ({ where }: Row) => configs.find((c) => c.id === where.id) || null) } },
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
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

import * as Feed from "@/app/api/compliance/violations/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { readCollector } from "@/lib/platform/collector/queries";
import { encodeCursor } from "@/lib/platform/compliance/violations-feed";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

function as(permissions: string[], organisationId: string | null = "org_a") {
	mocked(currentPrincipal).mockResolvedValue({
		kind: "user",
		userId: "user_a",
		organisationId: organisationId ?? undefined,
		roleKey: "custom",
		permissions: new Set(permissions),
	});
}

function req(body?: unknown, raw?: string) {
	const text = raw ?? (body === undefined ? "" : JSON.stringify(body));
	const request = {
		method: "POST",
		url: "https://app.shield360.ai/api/compliance/violations",
		headers: { get: () => null },
		json: async () => JSON.parse(text),
		clone: () => request,
	};
	return request as unknown as Request;
}

async function call(request: Request) {
	const response = await (Feed.POST as any)(request, { params: {} });
	return { status: response.status as number, body: (await response.json()) as any };
}

const sql = () => mocked(readCollector).mock.calls.map(([q]) => String(q)).join("\n");

beforeEach(() => {
	jest.clearAllMocks();
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as(["*"]);
});

describe("access", () => {
	it("refuses callers without the Violations tab's permission", async () => {
		mocked(currentPrincipal).mockResolvedValue(null);
		expect((await call(req({}))).status).toBe(401);
		as(["compliance.dataprotection.view", "compliance.injection.view"]);
		expect((await call(req({}))).status).toBe(403);
		expect(readCollector).not.toHaveBeenCalled();
	});

	it("gives a caller without guard-event permission only sequence rows", async () => {
		as(["policies.read"]);
		const res = await call(req({}));
		expect(res.status).toBe(200);
		expect(res.body.data.categories).toEqual(["sequence"]);
		expect(res.body.data.hidden).toEqual(["sensitive_data", "ai_tool", "unapproved_model", "prompt_injection", "canary", "collector_rule"]);
		expect(sql()).toContain("shield360_policy_violations");
		expect(sql()).not.toMatch(/shield360_guard_events|shield360_injection_events/);
	});

	it("adds each category with its own permission", async () => {
		as(["policies.read", "compliance.dataprotection.view"]);
		const res = await call(req({}));
		expect(res.body.data.categories).toEqual(["sensitive_data", "ai_tool", "unapproved_model", "sequence", "canary", "collector_rule"]);
		expect(sql()).toContain("shield360_guard_events");
		expect(sql()).not.toContain("shield360_injection_events");

		mocked(readCollector).mockClear();
		as(["policies.read", "compliance.dataprotection.view", "compliance.injection.view"]);
		expect((await call(req({}))).body.data.hidden).toEqual([]);
		expect(sql()).toContain("shield360_injection_events");
	});

	it("reads the caller's current config, never the body's, and refuses another organization's", async () => {
		const res = await call(req({ databaseConfigId: "cfg_b" }));
		expect(res.status).toBe(200);
		for (const [query, tenant] of mocked(readCollector).mock.calls) {
			expect(tenant).toBe("cfg_a");
			expect(query).toContain("database_config_id = 'cfg_a'");
			expect(query).not.toContain("cfg_b");
		}
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		mocked(readCollector).mockClear();
		expect((await call(req({}))).status).toBe(403);
		expect(readCollector).not.toHaveBeenCalled();
	});
});

describe("input", () => {
	it("refuses malformed bodies and filters with 400", async () => {
		for (const request of [
			req(undefined, "{"),
			req(undefined, "[1]"),
			req({ category: "all" }),
			req({ outcome: "redacted" }),
			req({ channel: "ftp" }),
			req({ severity: "high" }),
			req({ policyId: "x' OR '1'='1" }),
			req({ kind: "a;b" }),
			req({ limit: 1000 }),
			req({ cursor: "not-a-cursor" }),
			req({ timeLimit: { start: "2026-09-30", end: "2026-09-01" } }),
		]) {
			expect((await call(request)).status).toBe(400);
		}
		expect(readCollector).not.toHaveBeenCalled();
	});

	it("answers a cursor with just the next page", async () => {
		const res = await call(req({ cursor: encodeCursor({ t: "2026-09-28 12:00:00.000", id: "s1" }) }));
		expect(res.status).toBe(200);
		expect(res.body.data.summary).toBeUndefined();
		expect(res.body.data.rows).toEqual([]);
		expect(sql()).not.toContain("UNION ALL");
		expect(sql()).toContain("(occurred_at, event_id) < (toDateTime64('2026-09-28 12:00:00.000', 3), 's1')");
	});
});
