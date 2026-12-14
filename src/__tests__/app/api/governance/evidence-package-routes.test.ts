/**
 * @jest-environment node
 *
 * SHIELD: the evidence package API: only callers with the evidence permission
 * (administrators, compliance officers, auditors) may generate a package;
 * the period is validated; the package is the caller's own environment's,
 * whatever the request names; every package is recorded and its generation
 * written to the audit log with the environment; an unsigned package says so;
 * a package too large fails with a message; and the public verify and keys
 * endpoints check a manifest and publish the keys without a session.
 * SHIELD: format=pdf returns the package's report.pdf alone, under the same
 * permission and Auditor rules, recorded and audited as a report download.
 */
const mockPackages: Record<string, any>[] = [];
const mockDb = {
	databaseConfig: {
		findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
			where.id === "cfg_a"
				? { environment: "production", projectId: "proj_a", project: { name: "Payments", organisationId: "org_a", organisation: { name: "Acme Ltd" } } }
				: where.id === "cfg_demo"
					? { environment: "production", projectId: "proj_demo", project: { name: "Demo", organisationId: "org_demo_0001", organisation: { name: "Demo Co" } } }
					: null
		),
	},
	evidencePackage: {
		create: jest.fn(async ({ data }: { data: Record<string, any> }) => {
			mockPackages.push({ ...data, createdAt: data.createdAt ?? new Date() });
			return data;
		}),
		findMany: jest.fn(async () => mockPackages.map((p) => ({ ...p }))),
		findFirst: jest.fn(async ({ where }: { where: Record<string, any> }) => {
			const same = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);
			const found = mockPackages
				.filter((p) =>
					["databaseConfigId", "organisationId", "framework", "periodFrom", "periodTo", "generatedByUserId"].every((k) => same(p[k], where[k])) &&
					p.createdAt >= where.createdAt.gte &&
					p.createdAt <= where.createdAt.lte
				)
				.sort((a, b) => b.createdAt - a.createdAt)[0];
			return found ? { id: found.id, createdAt: found.createdAt, manifestSha256: found.manifestSha256 } : null;
		}),
		findUnique: jest.fn(async ({ where }: { where: { id: string } }) => mockPackages.find((p) => p.id === where.id) ?? null),
	},
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/governance/evidence-package/build", () => ({
	...jest.requireActual("@/lib/platform/governance/evidence-package/build"),
	gatherEvidence: jest.fn(),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// SHIELD: compliance per app — the app is looked up in the environment's inventory (tested in apps-routes.test.ts).
jest.mock("@/lib/platform/governance/app-compliance", () => ({ findApp: jest.fn(async () => null) }));

import * as Package from "@/app/api/governance/evidence-package/route";
import * as History from "@/app/api/governance/evidence-package/history/route";
import * as Verify from "@/app/api/evidence/verify/route";
import * as Keys from "@/app/api/evidence/keys/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import { EvidenceLimitError, gatherEvidence } from "@/lib/platform/governance/evidence-package/build";
import { AUDITOR_PERMISSIONS, SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN } from "@/constants/route";
import getMessage from "@/constants/messages";
import { sha256Hex } from "@/lib/platform/governance/evidence-package/manifest";
import { fakeEvidence, readPdf, squash, testEvidenceKey, unzip } from "../../../../../test-support/evidence-package";

class FullResponse {
	status: number;
	headers: Headers;
	readonly body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new FullResponse(body, init);
	}
	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
	async bytes(): Promise<Buffer> {
		if (this.body instanceof Uint8Array) return Buffer.from(this.body);
		const reader = (this.body as ReadableStream<Uint8Array>).getReader();
		const chunks: Buffer[] = [];
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			chunks.push(Buffer.from(value));
		}
		return Buffer.concat(chunks);
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const as = (permissions: string[] | null) =>
	mocked(currentPrincipal).mockResolvedValue(
		permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null
	);
const get = (path: string) => new Request(`http://localhost${path}`, { method: "GET" });
const post = (body: string) => new Request("http://localhost/api/evidence/verify", { method: "POST", body, headers: { "Content-Type": "application/json" } });
const generate = () => Package.GET(get("/api/governance/evidence-package?framework=iso_42001&from=2026-07-01&to=2026-09-29")) as unknown as Promise<FullResponse>;
const auditEvents = () => mocked(writeAuditEvent).mock.calls.map(([event, actor]) => ({ ...event, actor }));

const savedEnv = { ...process.env };
beforeEach(() => {
	jest.clearAllMocks();
	mockPackages.length = 0;
	process.env = { ...savedEnv };
	delete process.env.SHIELD360_EVIDENCE_SIGNING_KEY;
	delete process.env.SHIELD360_EVIDENCE_SIGNING_KEY_ID;
	delete process.env.SHIELD360_EVIDENCE_PUBLIC_KEYS;
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(gatherEvidence).mockResolvedValue(fakeEvidence());
	as(role("compliance"));
});
afterAll(() => {
	process.env = savedEnv;
});

describe("who may generate a package", () => {
	it("administrators, compliance officers and auditors hold the permission; members and viewers do not", () => {
		const holders = SYSTEM_ROLES.filter((r) => r.permissions.includes("*") || r.permissions.includes("compliance.evidence.export")).map((r) => r.key).sort();
		expect(holders).toEqual(["admin", "auditor", "compliance", "owner"]);
		expect(AUDITOR_PERMISSIONS).toContain("compliance.evidence.export");
	});

	it("refuses a caller without the permission, and a caller who is not signed in", async () => {
		as(role("viewer"));
		expect((await generate()).status).toBe(403);
		as(null);
		expect((await generate()).status).toBe(401);
		expect(gatherEvidence).not.toHaveBeenCalled();
		expect(mockDb.evidencePackage.create).not.toHaveBeenCalled();
	});

	it("gathers only the environment's audit counts when an Auditor generates one", async () => {
		mocked(currentPrincipal).mockResolvedValue({
			kind: "user",
			userId: "user_aud",
			organisationId: "org_a",
			roleKey: "auditor",
			permissions: new Set(AUDITOR_PERMISSIONS),
			auditor: { databaseConfigId: "cfg_a", expiresAt: null, ended: false },
		});
		expect((await generate()).status).toBe(200);
		expect(mocked(gatherEvidence).mock.calls[0][0]).toEqual(expect.objectContaining({ auditor: true }));
		as(role("compliance"));
		await generate();
		expect(mocked(gatherEvidence).mock.calls[1][0]).toEqual(expect.objectContaining({ auditor: false }));
	});

	it("lets a compliance officer and an auditor download one", async () => {
		for (const permissions of [role("compliance"), AUDITOR_PERMISSIONS]) {
			as(permissions);
			const response = await generate();
			expect(response.status).toBe(200);
			expect(response.headers.get("Content-Type")).toBe("application/zip");
		}
	});
});

describe("the package", () => {
	it("is the caller's own environment's, whatever the request names", async () => {
		const response = (await Package.GET(get("/api/governance/evidence-package?framework=iso_42001&databaseConfigId=cfg_b&tenantId=cfg_b"))) as unknown as FullResponse;
		expect(response.status).toBe(200);
		expect(mocked(gatherEvidence).mock.calls[0][0]).toEqual(expect.objectContaining({ tenantId: "cfg_a", organisationId: "org_a", userId: "user_a" }));
		const manifest = JSON.parse(unzip(await response.bytes()).get("manifest.json")!.toString());
		expect(manifest.environment.databaseConfigId).toBe("cfg_a");
	});

	it("is recorded, and its generation audited with the environment, unsigned when no key is set", async () => {
		const response = await generate();
		expect(response.headers.get("X-Shield360-Evidence-Signed")).toBe("false");
		const files = unzip(await response.bytes());
		expect(files.has("manifest.sig")).toBe(false);
		expect(mockPackages).toEqual([
			expect.objectContaining({ databaseConfigId: "cfg_a", organisationId: "org_a", framework: "iso_42001", signed: false, signerKeyId: null, generatedByUserId: "user_a" }),
		]);
		expect(mockPackages[0].manifestSha256).toBe(response.headers.get("X-Shield360-Evidence-Manifest-Sha256"));
		const [event] = auditEvents();
		expect(event).toEqual(
			expect.objectContaining({
				action: "evidence.package.generate",
				outcome: "success",
				targetType: "evidence_package",
				targetId: mockPackages[0].id,
				metadata: expect.objectContaining({ tenantId: "cfg_a", framework: "iso_42001", from: "2026-07-01", to: "2026-09-29", signed: false }),
			})
		);
		expect(event.actor).toEqual(expect.objectContaining({ databaseConfigId: "cfg_a", organisationId: "org_a" }));
	});

	it("is signed when an evidence signing key is configured, and verifies at the public endpoint", async () => {
		const key = testEvidenceKey();
		process.env.SHIELD360_EVIDENCE_SIGNING_KEY = key.privatePem;
		process.env.SHIELD360_EVIDENCE_SIGNING_KEY_ID = "2026-10";
		const response = await generate();
		expect(response.headers.get("X-Shield360-Evidence-Signed")).toBe("true");
		expect(response.headers.get("X-Shield360-Evidence-Key-Id")).toBe("2026-10");
		const files = unzip(await response.bytes());

		const keys = (await (Keys.GET() as unknown as Promise<FullResponse>).then((r) => r.json())).data;
		expect(keys.keys).toEqual([expect.objectContaining({ kid: "2026-10", publicKey: key.publicPem })]);
		expect(JSON.stringify(keys)).not.toContain("PRIVATE");

		const body = JSON.stringify({ manifest: files.get("manifest.json")!.toString("utf8"), signature: files.get("manifest.sig")!.toString("base64") });
		const verified = (await (Verify.POST(post(body)) as unknown as Promise<FullResponse>).then((r) => r.json())).data;
		expect(verified).toEqual(expect.objectContaining({ valid: true, signature: "valid", record: "known", keyId: "2026-10" }));

		const changed = files.get("manifest.json")!.toString("utf8").replace("production", "staging");
		const tampered = (await (Verify.POST(post(JSON.stringify({ manifest: changed, signature: files.get("manifest.sig")!.toString("base64") }))) as unknown as Promise<FullResponse>).then((r) => r.json())).data;
		expect(tampered).toEqual(expect.objectContaining({ valid: false, signature: "invalid", record: "mismatch" }));
	});

	it("refuses a period it cannot honor", async () => {
		for (const query of ["from=2025-01-01&to=2026-09-29", "from=2026-09-29&to=2026-09-01", "from=2026-09-01", "framework=nope", "from=2099-01-01&to=2099-01-02"]) {
			const response = (await Package.GET(get(`/api/governance/evidence-package?${query}`))) as unknown as FullResponse;
			expect(response.status).toBe(400);
		}
		expect(gatherEvidence).not.toHaveBeenCalled();
	});

	it("fails with a message, and audits the failure, when the package would be too large or too slow", async () => {
		mocked(gatherEvidence).mockRejectedValueOnce(new EvidenceLimitError(getMessage().EVIDENCE_TOO_LARGE, 413));
		const response = await generate();
		expect(response.status).toBe(413);
		expect((await response.json()).err).toBe(getMessage().EVIDENCE_TOO_LARGE);
		expect(auditEvents()[0]).toEqual(expect.objectContaining({ outcome: "failed", metadata: expect.objectContaining({ reason: "limit_413" }) }));
		expect(mockPackages).toHaveLength(0);
	});

	it("lists the environment's packages and whether signing is on", async () => {
		await generate();
		const body = await (History.GET(get("/api/governance/evidence-package/history")) as unknown as Promise<FullResponse>).then((r) => r.json());
		expect(body.data.signing).toEqual({ enabled: false, keyId: null });
		expect(body.data.canGenerate).toBe(true);
		expect(body.data.packages).toEqual([expect.objectContaining({ framework: "iso_42001", from: "2026-07-01", to: "2026-09-29", signed: false })]);
	});
});

describe("the PDF report", () => {
	const pdf = () => Package.GET(get("/api/governance/evidence-package?framework=iso_42001&from=2026-07-01&to=2026-09-29&format=pdf")) as unknown as Promise<FullResponse>;

	it("is refused to a caller without the evidence permission, and to one not signed in", async () => {
		as(role("viewer"));
		expect((await pdf()).status).toBe(403);
		as(role("member"));
		expect((await pdf()).status).toBe(403);
		as(null);
		expect((await pdf()).status).toBe(401);
		expect(gatherEvidence).not.toHaveBeenCalled();
		expect(mockDb.evidencePackage.create).not.toHaveBeenCalled();
		expect(writeAuditEvent).not.toHaveBeenCalled();
	});

	it("refuses a format it does not know, before reading anything", async () => {
		const response = (await Package.GET(get("/api/governance/evidence-package?format=docx"))) as unknown as FullResponse;
		expect(response.status).toBe(400);
		expect(gatherEvidence).not.toHaveBeenCalled();
	});

	it("is the package's report.pdf alone, for the caller's own environment, recorded and audited", async () => {
		const key = testEvidenceKey();
		process.env.SHIELD360_EVIDENCE_SIGNING_KEY = key.privatePem;
		process.env.SHIELD360_EVIDENCE_SIGNING_KEY_ID = "2026-10";
		const response = (await Package.GET(
			get("/api/governance/evidence-package?framework=iso_42001&from=2026-07-01&to=2026-09-29&format=pdf&databaseConfigId=cfg_b")
		)) as unknown as FullResponse;
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("application/pdf");
		expect(response.headers.get("Content-Disposition")).toMatch(/^attachment; filename="shield360-evidence_iso_42001_2026-07-01_2026-09-29_\d{4}-\d{2}-\d{2}\.pdf"$/);
		const body = await response.bytes();
		expect(body.subarray(0, 5).toString("latin1")).toBe("%PDF-");
		expect(response.headers.get("X-Shield360-Evidence-Report-Sha256")).toBe(sha256Hex(body));
		expect(mocked(gatherEvidence).mock.calls[0][0]).toEqual(expect.objectContaining({ tenantId: "cfg_a" }));

		const packageId = response.headers.get("X-Shield360-Evidence-Package")!;
		expect(mockPackages).toEqual([expect.objectContaining({ id: packageId, databaseConfigId: "cfg_a", signed: true, signerKeyId: "2026-10" })]);
		const text = squash(readPdf(body).pages.join("\n"));
		expect(text).toContain(packageId);
		expect(text).toContain("Acme Ltd");
		expect(text).toContain(getMessage().EVIDENCE_REPORT_SIGNED("2026-10"));

		const [event] = auditEvents();
		expect(event).toEqual(
			expect.objectContaining({
				action: "evidence.report.download",
				outcome: "success",
				targetId: packageId,
				metadata: expect.objectContaining({ tenantId: "cfg_a", format: "pdf", reportSha256: sha256Hex(body), signed: true }),
			})
		);
		expect(JSON.stringify(event.metadata)).not.toContain("PRIVATE");
	});

	it("is an Auditor's with their environment's audit counts only", async () => {
		mocked(currentPrincipal).mockResolvedValue({
			kind: "user",
			userId: "user_aud",
			organisationId: "org_a",
			roleKey: "auditor",
			permissions: new Set(AUDITOR_PERMISSIONS),
			auditor: { databaseConfigId: "cfg_a", expiresAt: null, ended: false },
		});
		const response = await pdf();
		expect(response.status).toBe(200);
		expect(mocked(gatherEvidence).mock.calls[0][0]).toEqual(expect.objectContaining({ auditor: true }));
	});

	it("fails with the package's message, audited, when the package would be too large", async () => {
		mocked(gatherEvidence).mockRejectedValueOnce(new EvidenceLimitError(getMessage().EVIDENCE_TOO_LARGE, 413));
		const response = await pdf();
		expect(response.status).toBe(413);
		expect(auditEvents()[0]).toEqual(expect.objectContaining({ action: "evidence.report.download", outcome: "failed" }));
	});
});

describe("public endpoints", () => {
	it("need no session", () => {
		expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN).toEqual(expect.arrayContaining(["/api/evidence/keys", "/api/evidence/verify"]));
	});

	it("refuse malformed JSON and bodies that are not a manifest with 400", async () => {
		expect(((await Verify.POST(post("{not json"))) as unknown as FullResponse).status).toBe(400);
		expect(((await Verify.POST(post(JSON.stringify({ manifest: 5 })))) as unknown as FullResponse).status).toBe(400);
		expect(((await Verify.POST(post(JSON.stringify({ manifest: '{"type":"other"}' })))) as unknown as FullResponse).status).toBe(400);
	});

	it("refuse a body over 2 MB with 413, even one sent without a length", async () => {
		const big = new Request("http://localhost/api/evidence/verify", {
			method: "POST",
			body: new ReadableStream({
				start(controller) {
					for (let i = 0; i < 40; i++) controller.enqueue(new Uint8Array(64 * 1024).fill(32));
					controller.close();
				},
			}),
			duplex: "half",
		} as RequestInit);
		expect(big.headers.get("content-length")).toBeNull();
		expect(((await Verify.POST(big)) as unknown as FullResponse).status).toBe(413);
	});

	it("publish no keys when none is configured", async () => {
		const body = await (Keys.GET() as unknown as Promise<FullResponse>).then((r) => r.json());
		expect(body.data.keys).toEqual([]);
	});
});

// SHIELD: the demo organisation's history does not grow with every click.
describe("repeat requests in the demo organization", () => {
	const generatePdf = () => Package.GET(get("/api/governance/evidence-package?framework=iso_42001&from=2026-07-01&to=2026-09-29&format=pdf")) as unknown as Promise<FullResponse>;
	const manifestOf = async (response: FullResponse) => unzip(await response.bytes()).get("manifest.json")!.toString("utf8");
	const verify = async (manifest: string, signature?: string) =>
		(await (Verify.POST(post(JSON.stringify({ manifest, signature }))) as unknown as Promise<FullResponse>).then((r) => r.json())).data;
	const demo = () => {
		process.env.SHIELD360_EDITION = "cloud";
		process.env.SHIELD360_DEMO_ORGANISATION_ID = "org_demo_0001";
		process.env.SHIELD360_DEMO_USER_ID = "user_demo_0001";
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_demo"]);
	};

	it("reuses the record for the same request the same day, and what is downloaded still verifies", async () => {
		demo();
		const key = testEvidenceKey();
		process.env.SHIELD360_EVIDENCE_SIGNING_KEY = key.privatePem;
		process.env.SHIELD360_EVIDENCE_SIGNING_KEY_ID = "2026-10";
		const first = await generate();
		const firstFiles = unzip(await first.bytes());
		const second = await generate();
		const secondFiles = unzip(await second.bytes());
		const pdf = await generatePdf();

		expect(mockPackages).toHaveLength(1);
		expect(second.headers.get("X-Shield360-Evidence-Package")).toBe(mockPackages[0].id);
		expect(pdf.headers.get("X-Shield360-Evidence-Package")).toBe(mockPackages[0].id);
		expect(secondFiles.get("manifest.json")!.equals(firstFiles.get("manifest.json")!)).toBe(true);
		expect(pdf.headers.get("X-Shield360-Evidence-Manifest-Sha256")).toBe(mockPackages[0].manifestSha256);
		const manifest = JSON.parse(secondFiles.get("manifest.json")!.toString("utf8"));
		expect(manifest.generatedAt).toBe(mockPackages[0].createdAt.toISOString());

		for (const files of [firstFiles, secondFiles]) {
			const result = await verify(files.get("manifest.json")!.toString("utf8"), files.get("manifest.sig")!.toString("base64"));
			expect(result).toEqual(expect.objectContaining({ valid: true, signature: "valid", record: "known", packageId: mockPackages[0].id }));
		}
		// Each download is still audited.
		expect(auditEvents().map((e) => [e.action, e.targetId, e.metadata.reused ?? false])).toEqual([
			["evidence.package.generate", mockPackages[0].id, false],
			["evidence.package.generate", mockPackages[0].id, true],
			["evidence.report.download", mockPackages[0].id, true],
		]);
	});

	it("makes a new record when the content would differ, and both packages verify", async () => {
		demo();
		const first = await manifestOf(await generate());
		const changed = fakeEvidence();
		changed.audit = { ...changed.audit, environmentEvents: changed.audit.environmentEvents + 1 };
		mocked(gatherEvidence).mockResolvedValue(changed);
		const second = await manifestOf(await generate());

		expect(mockPackages).toHaveLength(2);
		expect(JSON.parse(second).packageId).not.toBe(JSON.parse(first).packageId);
		for (const manifest of [first, second]) {
			expect(await verify(manifest)).toEqual(expect.objectContaining({ valid: true, signature: "unsigned", record: "known" }));
		}
	});

	it("makes a new record for a different period", async () => {
		demo();
		await generate();
		await Package.GET(get("/api/governance/evidence-package?framework=iso_42001&from=2026-08-01&to=2026-09-29"));
		expect(mockPackages).toHaveLength(2);
	});

	it("makes a new record when the earlier one was on another day", async () => {
		demo();
		await generate();
		mockPackages[0].createdAt = new Date(mockPackages[0].createdAt.getTime() - 86_400_000);
		await generate();
		expect(mockPackages).toHaveLength(2);
	});

	it("records every package outside the demo organization", async () => {
		await generate();
		await generate();
		expect(mockPackages).toHaveLength(2);
		expect(mockPackages[0].id).not.toBe(mockPackages[1].id);
	});
});

// SHIELD: compliance per app — a package for one app.
describe("a package for one app", () => {
	const { findApp } = jest.requireMock("@/lib/platform/governance/app-compliance");
	const APP_ASSET = { key: "otel:abc", name: "Checkout API", type: "application", evidence: [{ source: "traces", name: "checkout-api" }] };
	const appPackage = (asset = "otel:abc") =>
		Package.GET(get(`/api/governance/evidence-package?framework=iso_42001&from=2026-07-01&to=2026-09-29&asset=${encodeURIComponent(asset)}`)) as unknown as Promise<FullResponse>;

	it("refuses a malformed app key, and an app the environment's inventory does not list", async () => {
		expect((await appPackage("tool:cursor")).status).toBe(400);
		expect(findApp).not.toHaveBeenCalled();
		const response = await appPackage("otel:elsewhere");
		expect(response.status).toBe(404);
		expect(findApp).toHaveBeenCalledWith("cfg_a", "otel:elsewhere");
		expect(gatherEvidence).not.toHaveBeenCalled();
		expect(mockDb.evidencePackage.create).not.toHaveBeenCalled();
	});

	it("names the app and its scope in the signed manifest, lists the environment's files as organization-wide, and is recorded and audited with the app", async () => {
		findApp.mockResolvedValueOnce(APP_ASSET);
		const key = testEvidenceKey();
		process.env.SHIELD360_EVIDENCE_SIGNING_KEY = key.privatePem;
		process.env.SHIELD360_EVIDENCE_SIGNING_KEY_ID = "2026-10";
		const response = await appPackage();
		expect(response.status).toBe(200);
		expect(mocked(gatherEvidence).mock.calls[0][0]).toEqual(expect.objectContaining({ tenantId: "cfg_a", app: { kind: "app", assetKey: "otel:abc", serviceName: "checkout-api", name: "Checkout API" } }));
		expect(response.headers.get("Content-Disposition")).toContain("_app-checkout-api_");
		const files = unzip(await response.bytes());
		const manifest = JSON.parse(files.get("manifest.json")!.toString());
		expect(manifest.scope).toEqual(expect.objectContaining({ kind: "app", assetKey: "otel:abc", serviceName: "checkout-api" }));
		expect(manifest.scope.appScopedFiles).toEqual(expect.arrayContaining(["control-status.json", "ai-inventory-summary.json", "findings.json", "impact-assessments.json", "risk-register.json"]));
		expect(manifest.scope.organizationWideFiles).toEqual(expect.arrayContaining(["audit-log-summary.json", "policy-settings.json", "control-history.json", "scope.json", "report.html"]));
		const listed = [...manifest.scope.appScopedFiles, ...manifest.scope.organizationWideFiles].sort();
		expect(listed).toEqual(manifest.files.map((f: { path: string }) => f.path).filter((p: string) => p !== "SHA256SUMS").sort());
		expect(JSON.parse(files.get("scope.json")!.toString())).toEqual(expect.objectContaining({ assetKey: "otel:abc", note: expect.any(String) }));
		expect(manifest.files.map((f: { path: string }) => f.path)).toContain("scope.json");
		// The scope is under the signature: the public endpoint verifies the package.
		const verified = (await Verify.POST(post(JSON.stringify({ manifest: files.get("manifest.json")!.toString(), signature: files.get("manifest.sig")!.toString("base64") })))) as unknown as FullResponse;
		expect((await verified.json()).data).toEqual(expect.objectContaining({ valid: true }));
		expect(mockPackages[0]).toEqual(expect.objectContaining({ scopeAssetKey: "otel:abc" }));
		const [event] = auditEvents();
		expect(event).toEqual(expect.objectContaining({ category: "access", action: "evidence.package.generate", metadata: expect.objectContaining({ asset: "otel:abc", tenantId: "cfg_a" }) }));
	});

	it("leaves an environment's package without a scope", async () => {
		const files = unzip(await (await generate()).bytes());
		expect(JSON.parse(files.get("manifest.json")!.toString()).scope).toBeUndefined();
		expect(files.has("scope.json")).toBe(false);
		expect(mockPackages[0].scopeAssetKey).toBeNull();
	});
});
