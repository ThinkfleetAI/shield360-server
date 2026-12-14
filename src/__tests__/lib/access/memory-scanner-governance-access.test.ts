/**
 * @jest-environment node
 */

// SHIELD: memory, scanner and governance wrappers — each action names a
// catalog permission and the caller's role has to grant it; changes are
// audited without their content. These replace the community-edition no-ops
// that only went through the module gate.

jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ userId: "u1", organisationId: "org-1" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));

import {
	MEMORY_ACCESS_KEYS,
	recordMemoryMutationAudit,
	requireMemoryAccess,
	withMemoryAccess,
	withMemoryAudit,
	type MemoryAction,
} from "@/lib/access/memory-route";
import { SCANNER_ACCESS_KEYS, requireScannerAccess, withScannerAccess, withScannerAudit, type ScannerAction } from "@/lib/access/scanner-route";
import { GOVERNANCE_ACCESS_KEYS, withGovernanceAccess, withGovernanceAudit } from "@/lib/access/governance-route";
import { ActionAccessDenied } from "@/lib/access/action-access";
import { AUDITOR_PERMISSIONS, PROVIDER_PERMISSIONS, isDeclared, systemRole } from "@/lib/rbac/catalog";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";

type Route = (request: Request, context: unknown) => Promise<Response>;

const principal = currentPrincipal as jest.Mock;
const grantsOf = (roleKey: string) =>
	roleKey === "provider" ? PROVIDER_PERMISSIONS : roleKey === "auditor" ? AUDITOR_PERMISSIONS : systemRole(roleKey)!.permissions;
const as = (roleKey: string | null) =>
	principal.mockResolvedValue(
		roleKey ? { kind: "user", userId: "u1", organisationId: "org-1", roleKey, permissions: new Set(grantsOf(roleKey)) } : null
	);
const ok = () => jest.fn<Promise<Response>, [Request, unknown]>(async () => Response.json({ ok: true }));
const req = (path: string, method = "POST") => new Request(`http://x${path}`, { method, ...(method === "GET" ? {} : { body: "{}" }) });
const ROLES = ["owner", "admin", "analyst", "security", "finance", "compliance", "member", "viewer", "auditor", "provider"];

async function allowedRoles(route: (handler: Route) => Route, path: string, method = "POST") {
	const allowed: string[] = [];
	for (const role of ROLES) {
		as(role);
		const handler = ok();
		const response = await route(handler)(req(path, method), {});
		if (response.status === 200) allowed.push(role);
		else expect(handler).not.toHaveBeenCalled();
	}
	return allowed;
}

beforeEach(() => {
	principal.mockReset();
	(writeAuditEvent as jest.Mock).mockClear();
});

describe("every action names a declared permission", () => {
	it.each([
		...Object.values(MEMORY_ACCESS_KEYS),
		...Object.values(SCANNER_ACCESS_KEYS),
		...Object.values(GOVERNANCE_ACCESS_KEYS),
	])("%s is in the catalog", (key) => {
		expect(isDeclared(key)).toBe(true);
	});

	it("maps changes to manage keys", () => {
		expect(MEMORY_ACCESS_KEYS).toEqual({ read: "memory.read", feedback: "memory.feedback", create: "memory.manage", update: "memory.manage", delete: "memory.manage" });
		expect(SCANNER_ACCESS_KEYS).toEqual({ read: "scanner.read", create: "scanner.manage", scan: "scanner.manage", install: "scanner.manage" });
		expect(GOVERNANCE_ACCESS_KEYS).toEqual({ read: "traces.read", export: "traces.read" });
	});
});

describe("memory", () => {
	const route = (action: MemoryAction) => (handler: Route) => withMemoryAudit(withMemoryAccess(action, handler)) as Route;

	it("reading and rating: Owner, Administrator, Analyst and Member", async () => {
		expect(await allowedRoles(route("read"), "/api/memory", "GET")).toEqual(["owner", "admin", "analyst", "member"]);
		expect(await allowedRoles(route("feedback"), "/api/memory/m1/feedback")).toEqual(["owner", "admin", "analyst", "member"]);
	});

	it.each(["create", "update", "delete"] as const)("%s: Owner and Administrator only", async (action) => {
		expect(await allowedRoles(route(action), "/api/memory")).toEqual(["owner", "admin"]);
	});

	it("refuses an unauthenticated caller", async () => {
		as(null);
		const handler = ok();
		expect((await route("read")(handler)(req("/api/memory", "GET"), {})).status).toBe(401);
		expect(handler).not.toHaveBeenCalled();
	});

	it("audits a change, refused ones included, never the memory's text", async () => {
		as("admin");
		await route("create")(ok())(new Request("http://x/api/memory", { method: "POST", body: JSON.stringify({ content: "the secret plan" }) }), {});
		as("member");
		await route("delete")(ok())(req("/api/memory/m1", "DELETE"), { params: { id: "m1" } });
		const events = (writeAuditEvent as jest.Mock).mock.calls.map((call) => call[0]);
		expect(events.map((event) => [event.action, event.outcome])).toEqual([
			["memory.create", "success"],
			["memory.delete", "denied"],
		]);
		expect(JSON.stringify((writeAuditEvent as jest.Mock).mock.calls)).not.toContain("the secret plan");
	});

	it("library callers (Rex tools) are checked too", async () => {
		as("viewer");
		await expect(requireMemoryAccess("read")).rejects.toBeInstanceOf(ActionAccessDenied);
		as("member");
		await expect(requireMemoryAccess("read")).resolves.toBeUndefined();
		await expect(requireMemoryAccess("delete")).rejects.toMatchObject({ status: 403 });
		as("admin");
		await expect(requireMemoryAccess("delete")).resolves.toBeUndefined();
	});

	it("records a library caller's change with the length, never the text", async () => {
		await recordMemoryMutationAudit({ action: "update", targetId: "m1", connectorId: "memory:c1", contentLength: 15, rating: { nested: "x" }, source: "chat" });
		const [event] = (writeAuditEvent as jest.Mock).mock.calls[0];
		expect(event).toMatchObject({ action: "memory.update", category: "change", targetType: "memory", targetId: "m1" });
		expect(event.metadata).toMatchObject({ connectorId: "memory:c1", contentLength: 15, source: "chat" });
		expect(event.metadata.rating).toBeUndefined();
	});
});

describe("scanner", () => {
	const route = (action: ScannerAction) => (handler: Route) => withScannerAudit(withScannerAccess(action, handler)) as Route;

	it("reading: Owner, Administrator, Analyst and Security", async () => {
		expect(await allowedRoles(route("read"), "/api/scanners", "GET")).toEqual(["owner", "admin", "analyst", "security"]);
	});

	it.each(["scan", "install", "create"] as const)("%s: Owner and Administrator only", async (action) => {
		expect(await allowedRoles(route(action), "/api/scanners/scanner:s1/scan")).toEqual(["owner", "admin"]);
	});

	it("library callers (Rex tools) are checked too", async () => {
		as("member");
		await expect(requireScannerAccess("read")).rejects.toBeInstanceOf(ActionAccessDenied);
		as("security");
		await expect(requireScannerAccess("read")).resolves.toBeUndefined();
	});
});

describe("governance", () => {
	const route = (handler: Route) => withGovernanceAudit(withGovernanceAccess("export", handler)) as Route;

	it("needs the permission to view a request's contents", async () => {
		expect(await allowedRoles(route, "/api/metrics/request/span/s1/governance/export", "GET")).toEqual(["owner", "admin"]);
	});

	it("records who read a span's report", async () => {
		as("owner");
		await route(ok())(req("/api/metrics/request/span/s1/governance", "GET"), { params: { id: "s1" } });
		const [event] = (writeAuditEvent as jest.Mock).mock.calls[0];
		expect(event).toMatchObject({ category: "access", action: "governance.span.read", targetType: "span", targetId: "s1" });
	});
});
