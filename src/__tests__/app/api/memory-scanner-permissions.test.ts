/**
 * @jest-environment node
 */

// SHIELD: memory and scanner routes — every route checks the caller's role
// before anything is read or changed (lib/access/memory-route.ts,
// scanner-route.ts). Each route refuses an unauthenticated caller, a member
// without the permission and a managed-service provider session, and lets
// the right roles through.

let principal: Record<string, unknown> | null = null;

jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(async () => principal),
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => (principal ? { id: "u1" } : null)) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({})),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/platform/connectors/memory/read", () => ({
	queryProjectMemories: jest.fn(async () => ({ memories: [] })),
	getProjectMemory: jest.fn(async () => ({ id: "m1" })),
	submitProjectMemoryFeedback: jest.fn(async () => ({ ok: true })),
}));
jest.mock("@/lib/platform/connectors/memory/write", () => ({
	...jest.requireActual("@/lib/platform/connectors/memory/write"),
	addProjectMemories: jest.fn(async () => ({ memories: [] })),
	updateProjectMemory: jest.fn(async () => ({ id: "m1" })),
	deleteProjectMemory: jest.fn(async () => ({ id: "m1" })),
}));
jest.mock("@/lib/platform/connectors/memory/port", () => ({ copyProjectMemories: jest.fn(async () => ({ copied: 0 })) }));
jest.mock("@/lib/platform/connectors/scanner/crud", () => ({
	listScannerConnectors: jest.fn(async () => []),
	runScannerJob: jest.fn(async () => ({})),
	getScannerCliRuntime: jest.fn(async () => ({})),
	installScannerRuntime: jest.fn(async () => ({})),
	listScannerJobFindings: jest.fn(async () => ({})),
}));
jest.mock("@/lib/platform/connectors/scanner/lookup", () => ({ lookupLatestScannerFindingsForRepo: jest.fn(async () => ({})) }));

import { NextRequest } from "next/server";
import { PROVIDER_PERMISSIONS, systemRole } from "@/lib/rbac/catalog";
import { GET as MEMORIES, POST as ADD_MEMORY } from "@/app/api/memory/route";
import { POST as COPY_MEMORIES } from "@/app/api/memory/copy/route";
import { GET as MEMORY, PATCH as EDIT_MEMORY, DELETE as REMOVE_MEMORY } from "@/app/api/memory/[id]/route";
import { POST as RATE_MEMORY } from "@/app/api/memory/[id]/feedback/route";
import { GET as SCANNERS } from "@/app/api/scanners/route";
import { GET as SCANNER_FINDINGS } from "@/app/api/scanners/findings/route";
import { GET as JOB_FINDINGS } from "@/app/api/scanners/[id]/jobs/[jobId]/findings/route";
import { POST as SCAN } from "@/app/api/scanners/[id]/scan/route";
import { POST as INSTALL } from "@/app/api/scanners/[id]/install/route";
import { GET as RUNTIME, POST as INSTALL_RUNTIME } from "@/app/api/scanners/runtime/route";
import { runScannerJob, installScannerRuntime } from "@/lib/platform/connectors/scanner/crud";
import { copyProjectMemories } from "@/lib/platform/connectors/memory/port";

const as = (roleKey: string | null) => {
	principal = roleKey
		? {
				kind: "user",
				userId: "u1",
				organisationId: "org-1",
				roleKey,
				permissions: new Set(roleKey === "provider" ? PROVIDER_PERMISSIONS : systemRole(roleKey)!.permissions),
			}
		: null;
};
type Handler = (request: any, context?: any) => Promise<Response>;
const call = (handler: unknown, method: string, path: string, params: Record<string, string> = {}, body?: unknown) =>
	(handler as Handler)(
		new NextRequest(`http://x${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
		{ params: Promise.resolve(params) }
	);

const reads: Array<[string, () => Promise<Response>, string[]]> = [
	["GET /api/memory", () => call(MEMORIES, "GET", "/api/memory"), ["analyst", "member"]],
	["GET /api/memory/[id]", () => call(MEMORY, "GET", "/api/memory/m1", { id: "m1" }), ["analyst", "member"]],
	["GET /api/scanners", () => call(SCANNERS, "GET", "/api/scanners"), ["analyst", "security"]],
	["GET /api/scanners/findings", () => call(SCANNER_FINDINGS, "GET", "/api/scanners/findings?repoUrl=https://github.com/a/b"), ["analyst", "security"]],
	["GET /api/scanners/[id]/jobs/[jobId]/findings", () => call(JOB_FINDINGS, "GET", "/api/scanners/scanner:s1/jobs/j1/findings", { id: "scanner:s1", jobId: "j1" }), ["analyst", "security"]],
	["GET /api/scanners/runtime", () => call(RUNTIME, "GET", "/api/scanners/runtime"), ["analyst", "security"]],
];
const writes: Array<[string, () => Promise<Response>]> = [
	["POST /api/memory", () => call(ADD_MEMORY, "POST", "/api/memory", {}, { connectorId: "memory:c1", content: "x" })],
	["POST /api/memory/copy", () => call(COPY_MEMORIES, "POST", "/api/memory/copy", {}, { sourceConnectorId: "memory:a", destinationConnectorId: "memory:b", ids: ["m1"] })],
	["PATCH /api/memory/[id]", () => call(EDIT_MEMORY, "PATCH", "/api/memory/m1", { id: "m1" }, { content: "y" })],
	["DELETE /api/memory/[id]", () => call(REMOVE_MEMORY, "DELETE", "/api/memory/m1", { id: "m1" })],
	["POST /api/scanners/[id]/scan", () => call(SCAN, "POST", "/api/scanners/scanner:s1/scan", { id: "scanner:s1" }, {})],
	["POST /api/scanners/[id]/install", () => call(INSTALL, "POST", "/api/scanners/scanner:s1/install", { id: "scanner:s1" }, {})],
	["POST /api/scanners/runtime", () => call(INSTALL_RUNTIME, "POST", "/api/scanners/runtime", {}, {})],
];

beforeEach(() => jest.clearAllMocks());

describe("memory and scanner routes", () => {
	it.each([...reads.map(([name, run]) => [name, run] as const), ...writes])("%s refuses an unauthenticated caller", async (_name, run) => {
		as(null);
		expect((await run()).status).toBe(401);
	});

	it.each([...reads.map(([name, run]) => [name, run] as const), ...writes])("%s refuses a managed-service provider", async (_name, run) => {
		as("provider");
		expect((await run()).status).toBe(403);
	});

	it.each(reads)("%s lets the reading roles through and refuses a Viewer", async (_name, run, readers) => {
		for (const role of ["owner", "admin", ...readers]) {
			as(role);
			expect((await run()).status).not.toBe(403);
		}
		as("viewer");
		expect((await run()).status).toBe(403);
	});

	it.each(writes)("%s refuses every role but Owner and Administrator", async (_name, run) => {
		for (const role of ["analyst", "security", "member", "viewer", "finance", "compliance"]) {
			as(role);
			expect((await run()).status).toBe(403);
		}
		expect(runScannerJob).not.toHaveBeenCalled();
		expect(installScannerRuntime).not.toHaveBeenCalled();
		expect(copyProjectMemories).not.toHaveBeenCalled();
		for (const role of ["owner", "admin"]) {
			as(role);
			expect((await run()).status).not.toBe(403);
		}
	});

	it("rating a memory is open to the roles that read memories", async () => {
		as("member");
		expect((await call(RATE_MEMORY, "POST", "/api/memory/m1/feedback", { id: "m1" }, { connectorId: "memory:c1", rating: "useful" })).status).not.toBe(403);
		as("viewer");
		expect((await call(RATE_MEMORY, "POST", "/api/memory/m1/feedback", { id: "m1" }, { connectorId: "memory:c1", rating: "useful" })).status).toBe(403);
	});

	it("refuses a malformed scanner id or a non-object body", async () => {
		as("owner");
		expect((await call(SCAN, "POST", "/api/scanners/a%2Fb/scan", { id: "a/b" }, {})).status).toBe(400);
		expect((await call(INSTALL_RUNTIME, "POST", "/api/scanners/runtime", {}, null)).status).toBe(400);
		expect((await call(SCAN, "POST", "/api/scanners/scanner:s1/scan", { id: "scanner:s1" }, [1])).status).toBe(400);
		expect(runScannerJob).not.toHaveBeenCalled();
		expect(installScannerRuntime).not.toHaveBeenCalled();
	});
});
