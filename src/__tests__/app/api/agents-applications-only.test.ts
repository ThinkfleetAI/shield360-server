/**
 * @jest-environment node
 *
 * SHIELD: app limits (SaaS) — GET /api/agents serves the applications-only
 * view when the organisation reaches it without Security (Free): SDK and
 * OpenTelemetry services only, capped at the plan's production apps, counted
 * first. With Security the list is the full one, unchanged.
 */
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (_access: unknown, handler: unknown) => handler }));
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal: jest.fn(async () => ({ organisationId: "org-1" })) }));
const mockNarrowed = jest.fn();
jest.mock("@/lib/modules/enforcement", () => ({ narrowedModuleFor: (...a: unknown[]) => mockNarrowed(...a) }));
const mockView = jest.fn();
jest.mock("@/lib/billing/app-limits", () => ({ appLimitsView: (...a: unknown[]) => mockView(...a) }));
const mockList = jest.fn();
jest.mock("@/lib/platform/agents", () => ({ listAgents: (...a: unknown[]) => mockList(...a) }));
// SHIELD: inventory — the caller's tenant and the guard heartbeats it reads.
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn(async () => [null, "cfg_1"]) }));
const mockCollector = jest.fn();
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: (...a: unknown[]) => mockCollector(...a) }));

import { GET } from "@/app/api/agents/route";

const rows = [
	{ service_name: "checkout", source: "sdk", environment: "production", cluster_id: "", models: ["gpt-4o"], providers: [], request_count_24h: 3, last_seen: "2026-10-20T00:00:00Z", first_seen: "2026-10-01T00:00:00Z", tool_names: ["t"] },
	{ service_name: "search", source: "both", environment: "production", cluster_id: "", models: [], providers: [], request_count_24h: 1, last_seen: "2026-10-29T00:00:00Z", first_seen: "2026-10-01T00:00:00Z", tool_names: [] },
];

beforeEach(() => {
	jest.clearAllMocks();
	mockList.mockResolvedValue({ data: rows, nextCursor: null });
	mockView.mockResolvedValue({ limit: 1, apps: [{ name: "checkout" }] });
	mockCollector.mockResolvedValue({ data: [] });
});

it("serves Free its applications only, capped at the plan's apps", async () => {
	mockNarrowed.mockResolvedValue("security");
	const response = await GET(new Request("http://x/api/agents?source=coding"));
	const body = (await response.json()) as { data: { name: string; counted: boolean }[]; nextCursor: null; applicationsOnly: { limit: number; hidden: number } };
	expect(body.data.map((a) => [a.name, a.counted])).toEqual([["checkout", true]]);
	expect(body.applicationsOnly).toEqual({ limit: 1, hidden: 1 });
	expect(body.nextCursor).toBeNull();
	// Coding agents are never asked for in this view, whatever the query says.
	expect(mockList.mock.calls[0][0].filters.source).toEqual(["sdk", "both"]);
	expect(mockView).toHaveBeenCalledWith("org-1");
});

it("serves the full list, unchanged, with Security", async () => {
	mockNarrowed.mockResolvedValue(null);
	const response = await GET(new Request("http://x/api/agents"));
	const body = (await response.json()) as { data: unknown[]; applicationsOnly?: unknown };
	expect(body.data).toEqual(rows.map((row) => expect.objectContaining(row)));
	expect(body.applicationsOnly).toBeUndefined();
	expect(mockView).not.toHaveBeenCalled();
});

describe("SHIELD: inventory", () => {
	beforeEach(() => mockNarrowed.mockResolvedValue(null));

	it("view=inventory asks for every retained agent, ignoring the time window", async () => {
		await GET(new Request("http://x/api/agents?view=inventory&start=2026-10-30T00:00:00Z&end=2026-10-31T00:00:00Z"));
		expect(mockList.mock.calls[0][0]).toMatchObject({ inventory: true, timeStart: undefined, timeEnd: undefined });
	});

	it("keeps the time window without view=inventory", async () => {
		await GET(new Request("http://x/api/agents?start=2026-10-30T00:00:00Z"));
		expect(mockList.mock.calls[0][0]).toMatchObject({ inventory: false, timeStart: "2026-10-30T00:00:00Z" });
	});

	it("marks an app connected by its recent guard heartbeat, the rest by last_seen, from the caller's tenant", async () => {
		const recent = new Date(Date.now() - 60_000).toISOString().replace("T", " ").replace("Z", "");
		mockCollector.mockResolvedValue({ data: [{ app: "search", last: recent }] });
		const response = await GET(new Request("http://x/api/agents?view=inventory"));
		const body = (await response.json()) as { data: { service_name: string; connection: string; last_activity: string | null }[] };
		const by = Object.fromEntries(body.data.map((a) => [a.service_name, a]));
		expect(by.search.connection).toBe("connected");
		expect(by.checkout.connection).toBe("disconnected");
		const [params, , tenant] = mockCollector.mock.calls[0];
		expect(tenant).toBe("cfg_1");
		expect((params as { query: string }).query).toContain("database_config_id = 'cfg_1'");
	});

	it("still lists when the heartbeat read fails", async () => {
		mockCollector.mockResolvedValue({ err: "no such table" });
		const response = await GET(new Request("http://x/api/agents?view=inventory"));
		const body = (await response.json()) as { data: { connection: string }[] };
		expect(body.data).toHaveLength(2);
	});
});
