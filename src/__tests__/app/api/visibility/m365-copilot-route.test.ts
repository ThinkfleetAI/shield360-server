/**
 * @jest-environment node
 *
 * SHIELD: GET /api/visibility/m365-copilot — one person's Microsoft 365
 * Copilot use. Needs "View computers and people" (metrics.read); reads only
 * the caller's own environment, whatever the request says; a bad name is a
 * 400; never returns an interaction's text.
 */
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/rbac/entitlements", () => ({ entitled: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn(async () => [null, "cfg_a"]) }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn(async () => ({ data: [], err: null })) }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import * as Route from "@/app/api/visibility/m365-copilot/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

class FullResponse {
	status: number;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new FullResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(globalThis as any).Response = FullResponse;

const GET = (Route as any).GET;
const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const as = (permissions: string[] | null) =>
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId: "u", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
const get = (query: string) => new Request(`http://localhost/api/visibility/m365-copilot${query}`, { method: "GET" });
const queries = () => mocked(intelligenceDataCollector).mock.calls.map(([q]) => q.query as string);

beforeEach(() => {
	jest.clearAllMocks();
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(intelligenceDataCollector).mockResolvedValue({ data: [], err: null });
});

describe("GET /api/visibility/m365-copilot", () => {
	it("reads one person in the caller's environment only", async () => {
		as(role("member"));
		mocked(intelligenceDataCollector).mockImplementation(async ({ query }: { query: string }) => ({
			data: query.includes("shield360_m365_copilot_activity") ? [{ app: "word", last: "2026-10-10" }] : [],
			err: null,
		}));
		const res = (await GET(get("?user=ada&tenant=cfg_b"), {})) as FullResponse;
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ data: { apps: [{ app: "word", lastActivity: "2026-10-10" }], interactions: [], licensed: true } });
		expect(queries().length).toBe(3);
		for (const q of queries()) {
			expect(q).toContain("database_config_id = 'cfg_a'");
			expect(q).not.toContain("cfg_b");
			expect(q).not.toMatch(/\bcontent\b/);
		}
	});

	it("escapes the name it is given", async () => {
		as(role("member"));
		await GET(get(`?user=${encodeURIComponent("o'brien")}`), {});
		for (const q of queries()) expect(q).toContain("o\\'brien");
	});

	it("refuses a missing or control-character name with 400", async () => {
		as(role("member"));
		expect(((await GET(get(""), {})) as FullResponse).status).toBe(400);
		expect(((await GET(get(`?user=${encodeURIComponent("a\u0000b")}`), {})) as FullResponse).status).toBe(400);
		expect(queries()).toEqual([]);
	});

	it("is refused without View computers and people", async () => {
		as(["organisation.read"]);
		expect(((await GET(get("?user=ada"), {})) as FullResponse).status).toBe(403);
		expect(queries()).toEqual([]);
	});

	it("is refused when no environment resolves", async () => {
		as(role("member"));
		mocked(resolveCollectorTenant).mockResolvedValue(["No database configuration is selected.", null]);
		expect(((await GET(get("?user=ada"), {})) as FullResponse).status).toBe(403);
		expect(queries()).toEqual([]);
	});
});
