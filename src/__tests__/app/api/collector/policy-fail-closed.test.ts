/**
 * @jest-environment node
 */
// The guard's fail-closed setting is written through the collection-policy
// route. These run the route as deployed — permission check and audit wrapper
// included — with only the signed-in principal, the session, storage and the
// audit store replaced.

let principal: unknown = null;
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(async () => principal),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ userId: "u1", organisationId: "org-1" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
// SHIELD: central policy — these suites cover an environment in no
// organisation, which keeps its enforcement in its own row; the organisation
// path has its own suite (central-policy-legacy-route.test.ts).
jest.mock("@/lib/platform/collector/enforcement-store", () => ({
	organisationIdOfConfig: jest.fn(async () => null),
	effectiveEnforcementPolicy: jest.fn(),
	getEnvironmentOverrides: jest.fn(),
	saveEnvironmentOverrides: jest.fn(),
}));
jest.mock("@/lib/platform/collector/session", () => ({
	requireCollectorSession: jest.fn(),
}));
jest.mock("@/lib/platform/collector/policy", () => ({
	...jest.requireActual("@/lib/platform/collector/policy"),
	// As stored when nothing has been saved yet. The route reads it before a
	// save, to keep a content capture level the client did not send and to
	// audit collection levels that moved.
	getCollectorPolicy: jest.fn(async () => jest.requireActual("@/lib/platform/collector/policy").DEFAULT_COLLECTOR_POLICY),
	updateCollectorPolicy: jest.fn(async (_db: string, policy: unknown) => policy),
}));

import { PUT } from "@/app/api/collector/policy/route";
import { writeAuditEvent } from "@/lib/audit/record";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { updateCollectorPolicy } from "@/lib/platform/collector/policy";

const SESSION = { userId: "u1", databaseConfigId: "db-current" };
const BLOCK_FAIL_CLOSED = { browsing: "off", netObserve: false, agentGuard: "block", guardFailClosed: true };

const member = (permissions: string[]) => ({
	kind: "user",
	userId: "u1",
	organisationId: "org-1",
	roleKey: "custom",
	permissions: new Set(permissions),
});

const put = (body: unknown, raw?: string) =>
	new Request("http://localhost/api/collector/policy", {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: raw ?? JSON.stringify(body),
	});

const audited = () => (writeAuditEvent as jest.Mock).mock.calls.map(([record]) => record);

beforeEach(() => {
	jest.clearAllMocks();
	(requireCollectorSession as jest.Mock).mockResolvedValue([null, SESSION]);
	principal = member(["collector.read", "collector.policy"]);
});

describe("PUT /api/collector/policy — guardFailClosed", () => {
	it("refuses someone who may only view the fleet, and records the refusal", async () => {
		principal = member(["collector.read"]);
		const res = await PUT(put(BLOCK_FAIL_CLOSED));
		expect(res.status).toBe(403);
		expect(updateCollectorPolicy).not.toHaveBeenCalled();
		expect(audited()).toEqual([expect.objectContaining({ action: "collector.policy.update", outcome: "denied", status: 403 })]);
	});

	it("refuses an anonymous caller", async () => {
		principal = null;
		const res = await PUT(put(BLOCK_FAIL_CLOSED));
		expect(res.status).toBe(401);
		expect(updateCollectorPolicy).not.toHaveBeenCalled();
	});

	it("returns 400 for malformed JSON", async () => {
		const res = await PUT(put(undefined, "{guardFailClosed: true"));
		expect(res.status).toBe(400);
		expect(updateCollectorPolicy).not.toHaveBeenCalled();
	});

	it.each([["a string", "true"], ["a number", 1], ["null", null], ["an object", {}]])(
		"returns 400 when guardFailClosed is %s",
		async (_label, value) => {
			const res = await PUT(put({ ...BLOCK_FAIL_CLOSED, guardFailClosed: value }));
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ err: "guardFailClosed must be true or false." });
			expect(updateCollectorPolicy).not.toHaveBeenCalled();
		}
	);

	it("saves it with the same permission that changes the guard mode, and audits the change", async () => {
		principal = member(["collector.policy"]);
		const res = await PUT(put(BLOCK_FAIL_CLOSED));
		expect(res.status).toBe(200);
		expect(updateCollectorPolicy).toHaveBeenCalledWith(
			"db-current",
			expect.objectContaining({ agentGuard: "block", guardFailClosed: true }),
			"u1"
		);
		expect(audited()).toEqual([
			expect.objectContaining({ category: "change", action: "collector.policy.update", outcome: "success", method: "PUT", status: 200 }),
		]);
	});

	it("drops it when the guard does not block", async () => {
		const res = await PUT(put({ ...BLOCK_FAIL_CLOSED, agentGuard: "warn" }));
		expect(res.status).toBe(200);
		expect(updateCollectorPolicy).toHaveBeenCalledWith("db-current", expect.objectContaining({ agentGuard: "warn", guardFailClosed: false }), "u1");
	});

	// SHIELD: the browser extension's prompt protection fails closed too.
	it("keeps it when only prompt protection blocks", async () => {
		const res = await PUT(put({ ...BLOCK_FAIL_CLOSED, agentGuard: "off", aiGuard: "block" }));
		expect(res.status).toBe(200);
		expect(updateCollectorPolicy).toHaveBeenCalledWith(
			"db-current",
			expect.objectContaining({ agentGuard: "off", aiGuard: "block", guardFailClosed: true }),
			"u1"
		);
	});

	it("drops it when neither guard blocks", async () => {
		const res = await PUT(put({ ...BLOCK_FAIL_CLOSED, agentGuard: "warn", aiGuard: "mask" }));
		expect(res.status).toBe(200);
		expect(updateCollectorPolicy).toHaveBeenCalledWith("db-current", expect.objectContaining({ guardFailClosed: false }), "u1");
	});

	it("defaults to off (fail open) when a client does not send it", async () => {
		const res = await PUT(put({ browsing: "off", netObserve: false, agentGuard: "block" }));
		expect(res.status).toBe(200);
		expect(updateCollectorPolicy).toHaveBeenCalledWith("db-current", expect.objectContaining({ guardFailClosed: false }), "u1");
	});
});
