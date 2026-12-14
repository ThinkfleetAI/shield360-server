/**
 * @jest-environment node
 */
jest.mock("server-only", () => ({}));

const mockOwner = jest.fn();
const mockMember = jest.fn();
const mockIsOwner = jest.fn();
jest.mock("@/lib/offboarding/ownership", () => ({
	currentOrganisationOwner: () => mockOwner(),
	currentOrganisationMember: () => mockMember(),
	isOrganisationOwner: (...a: unknown[]) => mockIsOwner(...a),
}));
const mockHasPermission = jest.fn();
jest.mock("@/lib/rbac/permissions", () => ({
	hasPermission: (...a: unknown[]) => mockHasPermission(...a),
	// SHIELD: project roles — a person export spans the organisation.
	hasOrganisationWidePermission: (...a: unknown[]) => mockHasPermission(...a),
}));
const mockAudit = jest.fn();
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: (...a: unknown[]) => mockAudit(...a) }));

const mockFindFirst = jest.fn();
const mockCreate = jest.fn();
const mockFindMany = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return {
			dataExport: {
				findFirst: (...a: unknown[]) => mockFindFirst(...a),
				create: (...a: unknown[]) => mockCreate(...a),
				findMany: (...a: unknown[]) => mockFindMany(...a),
				update: jest.fn().mockResolvedValue({}),
				updateMany: jest.fn().mockResolvedValue({ count: 0 }),
			},
		};
	},
}));

import { mkdirSync, writeFileSync } from "fs";
import os from "os";
import path from "path";
import { GET as listExports, POST as startExport } from "@/app/api/organisation/export/route";
import { GET as download } from "@/app/api/organisation/export/[id]/download/route";
import { POST as processQueue } from "@/app/api/organisation/export/process/route";

const DIR = path.join(os.tmpdir(), `shield360-export-test-${process.pid}`);
const ID = "cexportabc1234567890";

const row = (over: Record<string, unknown> = {}) => ({
	id: ID,
	organisationId: "org1",
	kind: "organisation",
	subject: null,
	status: "ready",
	progress: 100,
	stage: null,
	storageKey: `${ID}.tar.gz`,
	sizeBytes: BigInt(5),
	error: null,
	createdAt: new Date("2026-09-27T00:00:00Z"),
	completedAt: new Date("2026-09-27T00:01:00Z"),
	expiresAt: new Date(Date.now() + 86_400_000),
	downloadCount: 0,
	...over,
});

beforeAll(() => {
	process.env.EXPORT_STORAGE_DIR = DIR;
	mkdirSync(DIR, { recursive: true });
	writeFileSync(path.join(DIR, `${ID}.tar.gz`), "hello");
});
beforeEach(() => {
	jest.clearAllMocks();
	mockFindMany.mockResolvedValue([]);
});

const params = (id: string) => ({ params: Promise.resolve({ id }) });

describe("organization export routes", () => {
	it("refuses anyone but the owner", async () => {
		mockOwner.mockResolvedValue(null);
		expect((await listExports()).status).toBe(403);
		expect((await startExport()).status).toBe(403);
		expect(mockCreate).not.toHaveBeenCalled();
	});

	it("queues an export for the owner's own organization and records the request", async () => {
		mockOwner.mockResolvedValue({ organisationId: "org1", userId: "u1" });
		mockFindFirst.mockResolvedValue(null);
		mockCreate.mockResolvedValue(row({ status: "queued", storageKey: null, sizeBytes: null }));
		const response = await startExport();
		expect(response.status).toBe(202);
		expect(mockCreate.mock.calls[0][0].data).toMatchObject({ organisationId: "org1", requestedByUserId: "u1", kind: "organisation" });
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "organisation.export.request", targetId: "org1" }));
	});

	it("hands back the export already in progress instead of starting another", async () => {
		mockOwner.mockResolvedValue({ organisationId: "org1", userId: "u1" });
		mockFindFirst.mockResolvedValue(row({ status: "running" }));
		const response = await startExport();
		expect(response.status).toBe(200);
		expect(mockCreate).not.toHaveBeenCalled();
	});

	it("lets the owner download a ready export, and records the download", async () => {
		mockMember.mockResolvedValue({ organisationId: "org1", userId: "u1" });
		mockIsOwner.mockResolvedValue(true);
		mockFindFirst.mockResolvedValue(row());
		const response = await download(new Request("http://x"), params(ID));
		expect(response.status).toBe(200);
		// (The test Response polyfill keeps no headers; the route sets
		// Content-Disposition: attachment and Cache-Control: no-store.)
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "organisation.export.download" }));
	});

	it("never serves another organization's export", async () => {
		mockMember.mockResolvedValue({ organisationId: "org2", userId: "u9" });
		mockIsOwner.mockResolvedValue(true);
		mockFindFirst.mockResolvedValue(null);
		const response = await download(new Request("http://x"), params(ID));
		expect(response.status).toBe(404);
		expect(mockFindFirst.mock.calls[0][0].where).toEqual({ id: ID, organisationId: "org2" });
	});

	it("refuses a member who is not the owner", async () => {
		mockMember.mockResolvedValue({ organisationId: "org1", userId: "u2" });
		mockIsOwner.mockResolvedValue(false);
		mockFindFirst.mockResolvedValue(row());
		const response = await download(new Request("http://x"), params(ID));
		expect(response.status).toBe(403);
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ outcome: "denied" }) }));
	});

	it("serves a person export only to someone allowed to export a person's data", async () => {
		mockMember.mockResolvedValue({ organisationId: "org1", userId: "u2" });
		mockFindFirst.mockResolvedValue(row({ kind: "person", subject: "ana" }));
		mockHasPermission.mockResolvedValue(false);
		expect((await download(new Request("http://x"), params(ID))).status).toBe(403);
		mockHasPermission.mockResolvedValue(true);
		expect((await download(new Request("http://x"), params(ID))).status).toBe(200);
		expect(mockHasPermission).toHaveBeenCalledWith("collector.policy");
	});

	it("does not serve an expired or unfinished export, or a malformed id", async () => {
		mockMember.mockResolvedValue({ organisationId: "org1", userId: "u1" });
		mockIsOwner.mockResolvedValue(true);
		mockFindFirst.mockResolvedValue(row({ expiresAt: new Date(Date.now() - 1000) }));
		expect((await download(new Request("http://x"), params(ID))).status).toBe(404);
		mockFindFirst.mockResolvedValue(row({ status: "running" }));
		expect((await download(new Request("http://x"), params(ID))).status).toBe(404);
		expect((await download(new Request("http://x"), params("../../etc/passwd"))).status).toBe(404);
	});

	it("runs the queue only for the scheduler", async () => {
		const denied = await processQueue(new Request("http://x", { method: "POST", headers: { "X-CRON-JOB": "wrong" } }));
		expect(denied.status).toBe(401);
	});
});
