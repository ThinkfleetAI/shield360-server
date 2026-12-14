/**
 * @jest-environment node
 */
jest.mock("server-only", () => ({}));

const mockMember = jest.fn();
const mockIsOwner = jest.fn();
jest.mock("@/lib/offboarding/ownership", () => ({
	currentOrganisationOwner: jest.fn(),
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
const mockUpdate = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return { dataExport: { findFirst: (...a: unknown[]) => mockFindFirst(...a), update: (...a: unknown[]) => mockUpdate(...a) } };
	},
}));
// The real signer, watched: the test checks when and for what it is called.
const mockSign = jest.fn();
jest.mock("@aws-sdk/s3-request-presigner", () => {
	const actual = jest.requireActual("@aws-sdk/s3-request-presigner");
	return {
		getSignedUrl: (...a: unknown[]) => {
			mockSign(...a);
			return actual.getSignedUrl(...a);
		},
	};
});

import { S3Client } from "@aws-sdk/client-s3";
import { GET as download } from "@/app/api/organisation/export/[id]/download/route";
import { resetS3Clients } from "@/lib/offboarding/storage-s3";

// The download route with S3 storage: the same checks as on disk (owner or
// permission, organisation, readiness, expiry, audit first), and then a
// redirect to a five-minute URL rather than bytes.

const ENV = { ...process.env };
const ID = "cexportdls3a1234567";
const row = (over: Record<string, unknown> = {}) => ({
	id: ID,
	organisationId: "org1",
	kind: "organisation",
	subject: null,
	status: "ready",
	storageKey: `${ID}.tar.gz`,
	sizeBytes: BigInt(5),
	createdAt: new Date("2026-09-27T00:00:00Z"),
	expiresAt: new Date(Date.now() + 86_400_000),
	...over,
});
const params = (id: string) => ({ params: Promise.resolve({ id }) });

// The shared test Response keeps no headers; this one does, for Location.
class HeaderResponse {
	status: number;
	headers: Map<string, string>;
	private body: unknown;
	constructor(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status || 200;
		this.headers = new Map(Object.entries(init?.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
	}
	static json(body: unknown, init?: { status?: number }) {
		return new HeaderResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
const OriginalResponse = globalThis.Response;
let send: jest.SpyInstance;

beforeAll(() => {
	(globalThis as unknown as { Response: unknown }).Response = HeaderResponse;
});
afterAll(() => {
	globalThis.Response = OriginalResponse;
});
beforeEach(() => {
	jest.clearAllMocks();
	process.env = {
		...ENV,
		EXPORT_STORAGE: "s3",
		EXPORT_S3_BUCKET: "shield360-exports-test",
		EXPORT_S3_PREFIX: "exports/",
		EXPORT_S3_REGION: "us-east-2",
		AWS_ACCESS_KEY_ID: "AKIDTESTONLY",
		AWS_SECRET_ACCESS_KEY: "test-only-not-a-secret",
	};
	resetS3Clients();
	send = jest.spyOn(S3Client.prototype, "send").mockResolvedValue({} as never);
	mockUpdate.mockResolvedValue({});
});
afterEach(() => {
	send.mockRestore();
	process.env = ENV;
});

describe("export download with S3 storage", () => {
	it("redirects the owner to a five-minute signed URL, after auditing the download", async () => {
		mockMember.mockResolvedValue({ organisationId: "org1", userId: "u1" });
		mockIsOwner.mockResolvedValue(true);
		mockFindFirst.mockResolvedValue(row());

		const response = (await download(new Request("http://x"), params(ID))) as unknown as HeaderResponse;
		expect(response.status).toBe(302);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(response.headers.get("referrer-policy")).toBe("no-referrer");
		const url = new URL(response.headers.get("location")!);
		expect(url.hostname).toBe("shield360-exports-test.s3.us-east-2.amazonaws.com");
		expect(url.pathname).toBe(`/exports/${ID}.tar.gz`);
		expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
		expect(url.searchParams.get("response-content-disposition")).toBe(
			`attachment; filename="shield360-organisation-export_2026-09-27_${ID}.tar.gz"`
		);

		expect(mockFindFirst.mock.calls[0][0].where).toEqual({ id: ID, organisationId: "org1" });
		expect(mockAudit).toHaveBeenCalledWith(
			expect.objectContaining({ action: "organisation.export.download", targetId: ID, metadata: { exportId: ID, kind: "organisation" } })
		);
		// Audited and counted before any link exists.
		expect(mockAudit.mock.invocationCallOrder[0]).toBeLessThan(mockSign.mock.invocationCallOrder[0]);
		expect(mockUpdate.mock.invocationCallOrder[0]).toBeLessThan(mockSign.mock.invocationCallOrder[0]);
		// The link itself is not in the audit record.
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain("X-Amz-Signature");
		// Signing does not touch S3.
		expect(send).not.toHaveBeenCalled();
	});

	it("signs nothing for a member who is not the owner, and audits the refusal", async () => {
		mockMember.mockResolvedValue({ organisationId: "org1", userId: "u2" });
		mockIsOwner.mockResolvedValue(false);
		mockFindFirst.mockResolvedValue(row());
		const response = await download(new Request("http://x"), params(ID));
		expect(response.status).toBe(403);
		expect(mockSign).not.toHaveBeenCalled();
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ outcome: "denied" }) }));
	});

	it("signs a person export only for someone allowed to export a person's data", async () => {
		mockMember.mockResolvedValue({ organisationId: "org1", userId: "u2" });
		mockFindFirst.mockResolvedValue(row({ kind: "person", subject: "ana" }));
		mockHasPermission.mockResolvedValue(false);
		expect((await download(new Request("http://x"), params(ID))).status).toBe(403);
		expect(mockSign).not.toHaveBeenCalled();
		mockHasPermission.mockResolvedValue(true);
		expect((await download(new Request("http://x"), params(ID))).status).toBe(302);
		expect(mockSign).toHaveBeenCalledTimes(1);
	});

	it("signs nothing for another organization's, an expired, an unfinished or a malformed export", async () => {
		mockMember.mockResolvedValue({ organisationId: "org2", userId: "u9" });
		mockIsOwner.mockResolvedValue(true);
		mockFindFirst.mockResolvedValue(null);
		expect((await download(new Request("http://x"), params(ID))).status).toBe(404);
		expect(mockFindFirst.mock.calls[0][0].where).toEqual({ id: ID, organisationId: "org2" });

		mockMember.mockResolvedValue({ organisationId: "org1", userId: "u1" });
		mockFindFirst.mockResolvedValue(row({ expiresAt: new Date(Date.now() - 1000) }));
		expect((await download(new Request("http://x"), params(ID))).status).toBe(404);
		mockFindFirst.mockResolvedValue(row({ status: "running" }));
		expect((await download(new Request("http://x"), params(ID))).status).toBe(404);
		mockFindFirst.mockResolvedValue(row({ storageKey: "../other.tar.gz" }));
		expect((await download(new Request("http://x"), params(ID))).status).toBe(404);
		expect((await download(new Request("http://x"), params("../../etc/passwd"))).status).toBe(404);

		expect(mockSign).not.toHaveBeenCalled();
		expect(mockAudit).not.toHaveBeenCalled();
	});

	it("answers 503 rather than a broken link when S3 is not configured", async () => {
		delete process.env.EXPORT_S3_BUCKET;
		mockMember.mockResolvedValue({ organisationId: "org1", userId: "u1" });
		mockIsOwner.mockResolvedValue(true);
		mockFindFirst.mockResolvedValue(row());
		const response = await download(new Request("http://x"), params(ID));
		expect(response.status).toBe(503);
		expect(mockSign).not.toHaveBeenCalled();
	});
});
