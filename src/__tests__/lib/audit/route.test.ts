/**
 * @jest-environment node
 */
const create = jest.fn();
const findFirst = jest.fn();
const findUnique = jest.fn();

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		auditEvent: { create: (...a: unknown[]) => create(...a) },
		organisationUser: { findFirst: (...a: unknown[]) => findFirst(...a) },
		databaseConfig: { findUnique: (...a: unknown[]) => findUnique(...a) },
	},
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/platform/api-keys", () => ({ getAPIKeyInfo: jest.fn() }));

import { getCurrentUser } from "@/lib/session";
import { getAPIKeyInfo } from "@/lib/platform/api-keys";
import { describeRoute, recordAuditEvent, withAccessLog, withAudit } from "@/lib/audit/route";
import { safeMetadata } from "@/lib/audit/record";

const user = getCurrentUser as jest.Mock;
const apiKey = getAPIKeyInfo as jest.Mock;
const written = () => create.mock.calls.map(([arg]) => arg.data);

beforeEach(() => {
	jest.clearAllMocks();
	create.mockResolvedValue({});
	user.mockResolvedValue({ id: "u1", email: "ana@acme.test" });
	findFirst.mockResolvedValue({ organisationId: "org-1" });
	findUnique.mockResolvedValue({ project: { organisationId: "org-2" } });
});

describe("describeRoute", () => {
	it("takes ids only from the route's params", () => {
		expect(describeRoute("/api/api-key/abc", { params: { id: "abc" } })).toEqual({
			resource: "api-key",
			targetType: "api-key",
			targetId: "abc",
		});
		expect(describeRoute("/api/db-config/current/x1", { params: { id: "x1" } }).resource).toBe("db-config.current");
		expect(describeRoute("/api/context", {}).targetId).toBeUndefined();
	});
});

describe("withAudit", () => {
	it("records a change with who, what and the outcome — and no body", async () => {
		const handler = jest.fn().mockResolvedValue(new Response("{}", { status: 200 }));
		const req = new Request("http://x/api/api-key/k1", {
			method: "DELETE",
			headers: { "x-forwarded-for": "10.0.0.5, 1.1.1.1" },
			body: JSON.stringify({ password: "hunter2" }),
		});
		const res = await withAudit(handler)(req, { params: { id: "k1" } });
		expect(res.status).toBe(200);
		expect(written()).toEqual([
			expect.objectContaining({
				category: "change",
				action: "api-key.delete",
				outcome: "success",
				actorType: "user",
				actorEmail: "ana@acme.test",
				organisationId: "org-1",
				targetId: "k1",
				// The entry the load balancer appended, not the client-written leftmost one.
				ip: "1.1.1.1",
				status: 200,
			}),
		]);
		expect(JSON.stringify(written())).not.toContain("hunter2");
	});

	it("records denials and failures, and rethrows errors", async () => {
		await withAudit(jest.fn().mockResolvedValue(new Response("", { status: 403 })))(
			new Request("http://x/api/context", { method: "POST" }),
			{}
		);
		expect(written()[0].outcome).toBe("denied");
		await expect(
			withAudit(jest.fn().mockRejectedValue(new Error("boom")))(new Request("http://x/api/context", { method: "POST" }), {})
		).rejects.toThrow("boom");
		expect(written()[1]).toMatchObject({ outcome: "failed", status: 500 });
	});

	it("does not record reads", async () => {
		await withAudit(jest.fn().mockResolvedValue(new Response("")))(new Request("http://x/api/context"), {});
		expect(create).not.toHaveBeenCalled();
	});

	it("places an API key's actions in its config's organization", async () => {
		apiKey.mockResolvedValue([null, { id: "key-9", name: "CI", databaseConfigId: "db-7" }]);
		await withAudit(jest.fn().mockResolvedValue(new Response("")))(
			new Request("http://x/api/prompt", {
				method: "POST",
				headers: { Authorization: "Bearer s3cr3t", "x-database-config-id": "db-7" },
			}),
			{}
		);
		expect(written()[0]).toMatchObject({ actorType: "api_key", actorId: "key-9", organisationId: "org-2", databaseConfigId: "db-7" });
		expect(JSON.stringify(written())).not.toContain("s3cr3t");
	});

	// SHIELD: a key bound to one config with a header naming another is not
	// attributed to that other config.
	it("does not attribute a key to a config it is not bound to", async () => {
		apiKey.mockResolvedValue([null, { id: "key-9", name: "CI", databaseConfigId: "db-7" }]);
		await withAudit(jest.fn().mockResolvedValue(new Response("")))(
			new Request("http://x/api/prompt", {
				method: "POST",
				headers: { Authorization: "Bearer s3cr3t", "x-database-config-id": "db-8" },
			}),
			{}
		);
		for (const row of written()) {
			expect(row).not.toMatchObject({ actorType: "api_key" });
			expect(row.databaseConfigId).not.toBe("db-8");
		}
	});

	it("never fails the request when the record cannot be written", async () => {
		create.mockRejectedValue(new Error("db down"));
		const res = await withAudit(jest.fn().mockResolvedValue(new Response("ok", { status: 201 })))(
			new Request("http://x/api/context", { method: "POST" }),
			{}
		);
		expect(res.status).toBe(201);
	});
});

describe("withAccessLog", () => {
	it("records what was looked at and still gives the handler its body", async () => {
		let seen: unknown;
		const handler = jest.fn(async (req: Request, _context: unknown) => {
			seen = await req.json();
			return new Response("", { status: 200 });
		});
		const res = await withAccessLog("visibility.spend-report.export", handler, (body) => ({
			targetType: "person",
			targetId: body.userName as string,
		}))(
			new Request("http://x/api/visibility/spend-report/export", {
				method: "POST",
				body: JSON.stringify({ userName: "bob" }),
			}),
			{}
		);
		expect(res.status).toBe(200);
		expect(seen).toEqual({ userName: "bob" });
		expect(written()[0]).toMatchObject({ category: "access", action: "visibility.spend-report.export", targetType: "person", targetId: "bob" });
	});
});

describe("recordAuditEvent", () => {
	it("files reads as access and uses the tenant's organization", async () => {
		user.mockResolvedValue(null);
		await recordAuditEvent({ action: "vault.external.read", metadata: { tenantId: "db-7", outcome: "error", secretName: "stripe" } });
		expect(written()[0]).toMatchObject({ category: "access", outcome: "failed", organisationId: "org-2" });
		expect(written()[0].metadata).toMatchObject({ secretName: "stripe" });
	});
});

describe("safeMetadata", () => {
	it("drops secret-valued keys and keeps names", () => {
		expect(safeMetadata({ password: "x", token: "y", apiKey: "z", value: "v", secretName: "db", nested: { authorization: "a", ok: 1 } })).toEqual({
			secretName: "db",
			nested: { ok: 1 },
		});
	});
});
