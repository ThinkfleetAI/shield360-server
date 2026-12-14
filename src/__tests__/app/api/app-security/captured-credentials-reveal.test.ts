/**
 * @jest-environment node
 *
 * SHIELD: content capture — POST /api/app-security/captured-credentials/reveal.
 * A captured credential's value is shown only with "View captured
 * credentials" (not in the Administrator role), a reason, under the rate
 * limit, in the environment it was captured in, while that environment still
 * keeps credentials and the credential is within its period. Each reveal is
 * audited with the fingerprint and the reason, never the value. Malformed
 * JSON is 400.
 */
process.env.NEXTAUTH_SECRET = "test-only-encryption-secret";

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn() },
		dataRetentionPolicy: { findUnique: jest.fn() },
		dataRetentionOverride: { findUnique: jest.fn() },
		capturedCredential: { findFirst: jest.fn() },
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/demo/read-only", () => ({ isDemoRequest: jest.fn(async () => false), demoReadOnlyResponse: () => Response.json({ err: "demo" }, { status: 403 }) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
	organisationOfConfig: jest.fn(async () => "org_a"),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn(async () => [null, "cfg_a"]) }));
const consume = jest.fn(async () => ({ allowed: true }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume }) }));

import prisma from "@/lib/prisma";
import * as RevealRoute from "@/app/api/app-security/captured-credentials/reveal/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { encryptValue } from "@/utils/crypto";
import { fingerprintValue, tokenFor } from "@/lib/platform/retention/sensitive";

const Reveal = RevealRoute as any;

class FullResponse {
	status: number;
	headers: Headers;
	private body: unknown;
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
}
(globalThis as any).Response = FullResponse;

const db = prisma as unknown as {
	databaseConfig: { findUnique: jest.Mock };
	dataRetentionPolicy: { findUnique: jest.Mock };
	dataRetentionOverride: { findUnique: jest.Mock };
	capturedCredential: { findFirst: jest.Mock };
};
const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const audits = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);

function as(permissions: string[] | null) {
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
}

const SECRET = ["live", "bearer", "value", "9f8e7d6c5b4a"].join("-");
const FP = fingerprintValue("fingerprint-key-of-cfg_a", "token", SECRET);
const REF = "clcred0000000000000000001";
const ROW = { id: REF, databaseConfigId: "cfg_a", kind: "token", fingerprint: FP, value: encryptValue("c1:" + SECRET) };

const post = (body: unknown) =>
	new Request("http://localhost/api/app-security/captured-credentials/reveal", { method: "POST", headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
const reveal = async (body: unknown) => {
	const res = (await Reveal.POST(post(body), {})) as FullResponse;
	return { status: res.status, body: await res.json(), headers: res.headers };
};

beforeEach(() => {
	jest.clearAllMocks();
	consume.mockResolvedValue({ allowed: true });
	db.databaseConfig.findUnique.mockResolvedValue({ project: { organisationId: "org_a" } });
	db.dataRetentionPolicy.findUnique.mockResolvedValue({ captureMode: "security_events", storeCredentials: true, credentialRetentionDays: 7 });
	db.dataRetentionOverride.findUnique.mockResolvedValue(null);
	// The store resolves a reference only inside its own environment and period.
	db.capturedCredential.findFirst.mockImplementation(async ({ where }: { where: { id: string; databaseConfigId: string } }) => (where.id === ROW.id && where.databaseConfigId === ROW.databaseConfigId ? ROW : null));
});

describe("captured credential reveal", () => {
	it("refuses malformed JSON, a bad reference and a missing reason with 400", async () => {
		as(["*"]);
		expect((await reveal("{nope")).status).toBe(400);
		expect((await reveal({ ref: "../../etc", reason: "investigating" })).status).toBe(400);
		expect((await reveal({ ref: REF })).status).toBe(400);
		expect((await reveal({ ref: REF, reason: "   ok " })).status).toBe(400);
		expect(db.capturedCredential.findFirst).not.toHaveBeenCalled();
	});

	it("refuses anyone without View captured credentials, Administrators included", async () => {
		as(role("admin"));
		const res = await reveal({ ref: REF, reason: "confirming the replayed key" });
		expect(res.status).toBe(403);
		expect(db.capturedCredential.findFirst).not.toHaveBeenCalled();
		expect(JSON.stringify(res.body)).not.toContain(SECRET);
	});

	it("shows the value once to the owner, uncached, and audits the fingerprint and reason, never the value", async () => {
		as(["*"]);
		const res = await reveal({ ref: REF, reason: "confirming the replayed key" });
		expect(res.status).toBe(200);
		expect(res.body.data).toEqual({ kind: "token", token: tokenFor("token", FP), value: SECRET });
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		const event = audits().find((e: any) => e.action === "captured_credential.reveal");
		expect(event?.metadata).toMatchObject({ kind: "token", fingerprint: tokenFor("token", FP), reason: "confirming the replayed key" });
		expect(audits().some((e: any) => e.action === "captured_credential.reveal.request")).toBe(true);
		expect(JSON.stringify(audits())).not.toContain(SECRET);
	});

	it("is rate limited per person", async () => {
		as(["*"]);
		consume.mockResolvedValueOnce({ allowed: false });
		expect((await reveal({ ref: REF, reason: "confirming the replayed key" })).status).toBe(429);
		expect(consume).toHaveBeenCalledWith("captured-credential-reveal:user_a", 20, 3_600_000);
		expect(db.capturedCredential.findFirst).not.toHaveBeenCalled();
	});

	it("never resolves a reference from another environment", async () => {
		as(["*"]);
		const tenant = jest.requireMock("@/lib/platform/collector/tenant-request").resolveCollectorTenant as jest.Mock;
		tenant.mockResolvedValueOnce([null, "cfg_b"]);
		const res = await reveal({ ref: REF, reason: "confirming the replayed key" });
		expect(res.status).toBe(404);
		expect(db.capturedCredential.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: REF, databaseConfigId: "cfg_b" }) }));
		// Fingerprints are keyed per environment too.
		expect(fingerprintValue("fingerprint-key-of-cfg_b", "token", SECRET)).not.toBe(FP);
	});

	it("refuses once the environment no longer keeps credentials", async () => {
		as(["*"]);
		db.dataRetentionPolicy.findUnique.mockResolvedValue({ captureMode: "security_events", storeCredentials: false });
		expect((await reveal({ ref: REF, reason: "confirming the replayed key" })).status).toBe(409);
		db.dataRetentionPolicy.findUnique.mockResolvedValue({ captureMode: "security_events", storeCredentials: true });
		db.dataRetentionOverride.findUnique.mockResolvedValue({ storeCredentials: false });
		expect((await reveal({ ref: REF, reason: "confirming the replayed key" })).status).toBe(409);
		expect(db.capturedCredential.findFirst).not.toHaveBeenCalled();
	});

	it("asks the store only for rows seen within the period", async () => {
		as(["*"]);
		await reveal({ ref: REF, reason: "confirming the replayed key" });
		const where = db.capturedCredential.findFirst.mock.calls[0][0].where;
		expect(Date.now() - where.lastSeenAt.gte.getTime()).toBeGreaterThanOrEqual(7 * 86_400_000 - 1000);
	});
});
