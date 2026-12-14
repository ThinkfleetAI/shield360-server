// Narrowing one person's collection: who may, what is refused, what is recorded.

const OWNER = { kind: "user", userId: "admin-1", organisationId: "org-1", roleKey: "owner", permissions: new Set(["*"]) };
const VIEWER = { kind: "user", userId: "viewer-1", organisationId: "org-1", roleKey: "viewer", permissions: new Set(["collector.read"]) };
const NOBODY = { kind: "user", userId: "u-2", organisationId: "org-1", roleKey: "member", permissions: new Set<string>() };

jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/audit/route", () => ({
	...jest.requireActual("@/lib/audit/route"),
	recordAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/platform/collector/policy", () => ({
	...jest.requireActual("@/lib/platform/collector/policy"),
	getCollectorPolicy: jest.fn(),
}));
jest.mock("@/lib/platform/collector/overrides", () => ({
	getPersonOverride: jest.fn(),
	savePersonOverride: jest.fn(),
	clearPersonOverride: jest.fn(),
}));

import { DELETE, GET, PUT } from "@/app/api/collector/people/collection/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { clearPersonOverride, getPersonOverride, savePersonOverride } from "@/lib/platform/collector/overrides";
import { getCollectorPolicy } from "@/lib/platform/collector/policy";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { currentPrincipal } from "@/lib/rbac/permissions";

class TestResponse {
	status: number;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new TestResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(global as any).Response = TestResponse;

const BASE = "https://shield360.test/api/collector/people/collection";

function req(method: string, { query = "", body, raw }: { query?: string; body?: unknown; raw?: string } = {}) {
	return {
		method,
		url: `${BASE}${query}`,
		headers: { get: () => null },
		json: async () => (raw !== undefined ? JSON.parse(raw) : body),
		clone() {
			return this;
		},
	} as unknown as Request;
}

const SESSION = { userId: "admin-1", databaseConfigId: "db-1" };
// The organisation collects domains, connections without key hints, and metadata.
const ORG_POLICY = { browsing: "domains", netObserve: true, fingerprintKeys: false, contentCapture: "metadata_only", agentGuard: "off", agentGuardFiles: true, editPolicy: { rules: [], costPatterns: "off" } };

beforeEach(() => {
	jest.clearAllMocks();
	(currentPrincipal as jest.Mock).mockResolvedValue(OWNER);
	(requireCollectorSession as jest.Mock).mockResolvedValue([null, SESSION]);
	(getCollectorPolicy as jest.Mock).mockResolvedValue(ORG_POLICY);
	(getPersonOverride as jest.Mock).mockResolvedValue(null);
	(savePersonOverride as jest.Mock).mockResolvedValue({ personName: "alice", override: {} });
	(clearPersonOverride as jest.Mock).mockResolvedValue(undefined);
});

describe("authorisation", () => {
	it("lets a role that can view people read a person's collection", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue(VIEWER);
		const res = (await GET(req("GET", { query: "?user=alice" }))) as unknown as TestResponse;
		expect(res.status).toBe(200);
	});

	it("refuses changes from a role without the permission to change the organization's collection", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue(VIEWER);
		const put = (await PUT(req("PUT", { body: { user: "alice", browsing: "off" } }))) as unknown as TestResponse;
		const del = (await DELETE(req("DELETE", { query: "?user=alice" }))) as unknown as TestResponse;
		expect(put.status).toBe(403);
		expect(del.status).toBe(403);
		expect(savePersonOverride).not.toHaveBeenCalled();
		expect(clearPersonOverride).not.toHaveBeenCalled();
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});

	it("refuses reads from a role with no collector access, and anyone signed out", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue(NOBODY);
		expect(((await GET(req("GET", { query: "?user=alice" }))) as unknown as TestResponse).status).toBe(403);
		(currentPrincipal as jest.Mock).mockResolvedValue(null);
		expect(((await GET(req("GET", { query: "?user=alice" }))) as unknown as TestResponse).status).toBe(401);
	});
});

describe("GET", () => {
	it("offers only the organization's level and below", async () => {
		const res = (await GET(req("GET", { query: "?user=alice" }))) as unknown as TestResponse;
		expect(await res.json()).toMatchObject({
			organisation: { browsing: "domains", network: "connections", contentCapture: "metadata_only" },
			allowed: { browsing: ["off", "domains"], network: ["off", "connections"], contentCapture: ["minimal", "metadata_only"] },
		});
	});

	it("shows a stored override clamped to the organization's current level", async () => {
		(getPersonOverride as jest.Mock).mockResolvedValue({ personName: "alice", override: { browsing: "full", contentCapture: "minimal" } });
		const res = (await GET(req("GET", { query: "?user=alice" }))) as unknown as TestResponse;
		expect((await res.json() as any).effective).toEqual({ browsing: "domains", network: "connections", contentCapture: "minimal", aiSoftware: "on" });
	});

	it("needs a person", async () => {
		expect(((await GET(req("GET"))) as unknown as TestResponse).status).toBe(400);
	});
});

describe("PUT", () => {
	it("returns 400 for malformed JSON", async () => {
		const res = (await PUT(req("PUT", { raw: "{nope" }))) as unknown as TestResponse;
		expect(res.status).toBe(400);
		expect(savePersonOverride).not.toHaveBeenCalled();
	});

	it.each([
		["no person", { browsing: "off" }],
		["an empty person", { user: "  ", browsing: "off" }],
		["an over-long person", { user: "a".repeat(300), browsing: "off" }],
		["an unknown level", { user: "alice", browsing: "everything" }],
		["an array", [{ user: "alice" }]],
	])("returns 400 for %s", async (_label, body) => {
		const res = (await PUT(req("PUT", { body }))) as unknown as TestResponse;
		expect(res.status).toBe(400);
		expect(savePersonOverride).not.toHaveBeenCalled();
	});

	it.each([
		["browsing", "full"],
		["network", "fingerprints"],
		["contentCapture", "full"],
	])("refuses to raise %s above the organization (%s)", async (dimension, level) => {
		const res = (await PUT(req("PUT", { body: { user: "alice", [dimension]: level } }))) as unknown as TestResponse;
		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({ dimension });
		expect(savePersonOverride).not.toHaveBeenCalled();
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});

	it("narrows a person, and records who narrowed whom from what to what", async () => {
		(getPersonOverride as jest.Mock).mockResolvedValueOnce({ personName: "alice", override: { browsing: "domains" } });
		const res = (await PUT(req("PUT", { body: { user: "alice", browsing: "off", contentCapture: "minimal" } }))) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(savePersonOverride).toHaveBeenCalledWith("db-1", "alice", { browsing: "off", contentCapture: "minimal" }, "admin-1");
		expect(recordAuditEvent).toHaveBeenCalledWith({
			action: "collector.person_collection.update",
			category: "change",
			targetType: "person",
			targetId: "alice",
			metadata: {
				tenantId: "db-1",
				person: "alice",
				organisation: { browsing: "domains", network: "connections", contentCapture: "metadata_only", aiSoftware: "on" },
				before: {
					override: { browsing: "domains" },
					effective: { browsing: "domains", network: "connections", contentCapture: "metadata_only", aiSoftware: "on" },
				},
				after: {
					override: { browsing: "off", contentCapture: "minimal" },
					effective: { browsing: "off", network: "connections", contentCapture: "minimal", aiSoftware: "on" },
				},
			},
		});
	});

	it("accepts the organization's own level", async () => {
		const res = (await PUT(req("PUT", { body: { user: "alice", browsing: "domains", network: "connections" } }))) as unknown as TestResponse;
		expect(res.status).toBe(200);
	});

	it("checks against the organization's level at the time: after a downgrade, the old level is refused", async () => {
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ ...ORG_POLICY, browsing: "off" });
		const res = (await PUT(req("PUT", { body: { user: "alice", browsing: "domains" } }))) as unknown as TestResponse;
		expect(res.status).toBe(400);
	});
});

describe("DELETE", () => {
	it("returns the person to the organization's levels and records it", async () => {
		(getPersonOverride as jest.Mock).mockResolvedValue({ personName: "alice", override: { browsing: "off" } });
		const res = (await DELETE(req("DELETE", { query: "?user=alice" }))) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(clearPersonOverride).toHaveBeenCalledWith("db-1", "alice");
		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "collector.person_collection.delete",
				targetId: "alice",
				metadata: expect.objectContaining({ before: expect.objectContaining({ override: { browsing: "off" } }) }),
			})
		);
	});
});
