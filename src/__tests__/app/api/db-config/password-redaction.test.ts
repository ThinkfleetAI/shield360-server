/**
 * @jest-environment node
 *
 * The data-store list never hands out a stored password, encrypted or legacy
 * plaintext: only whether one is set.
 */
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
jest.mock("@/lib/rbac/current", () => ({
	requireCurrentOrganisationPermission: jest.fn(async () => null),
	withCurrentOrganisationPermission: (_p: string, handler: unknown) => handler,
}));
jest.mock("@/lib/db-config", () => ({
	getDBConfigByIdInternal: jest.fn(),
	getDBConfigByUser: jest.fn(),
	upsertDBConfig: jest.fn(),
}));
jest.mock("@/lib/project-environment", () => ({ createProjectEnvironment: jest.fn(async () => undefined) }));
jest.mock("@/lib/access/platform-admin", () => ({ refuseManagedDataStoreChange: jest.fn(async () => null) }));
// SHIELD: "key-a" is a live API key bound to config "a".
jest.mock("@/lib/platform/api-keys", () => ({
	getAPIKeyInfo: jest.fn(async ({ apiKey }: { apiKey: string }) =>
		apiKey === "key-a" ? [null, { id: "k1", databaseConfigId: "a" }] : [null, null]
	),
}));

import { GET, POST } from "@/app/api/db-config/route";
import { getDBConfigByIdInternal, getDBConfigByUser, upsertDBConfig } from "@/lib/db-config";
import { requireCurrentOrganisationPermission } from "@/lib/rbac/current";
import { sealDatabaseConfigPassword } from "@/lib/tenancy/db-config-password";

const ORIGINAL_ENV = process.env;
beforeEach(() => {
	process.env = { ...ORIGINAL_ENV, SHIELD360_VAULT_ENCRYPTION_KEY: "route-key" };
	jest.clearAllMocks();
});
afterAll(() => {
	process.env = ORIGINAL_ENV;
});

const request = (headers: Record<string, string> = {}) =>
	({ headers: { get: (name: string) => headers[name.toLowerCase()] ?? null } }) as unknown as Request;

describe("GET /api/db-config", () => {
	it("masks sealed and legacy plaintext passwords and keeps an empty one empty", async () => {
		const sealed = sealDatabaseConfigPassword("tenant-rw-secret");
		(getDBConfigByUser as jest.Mock).mockResolvedValue([
			{ id: "a", name: "sealed", password: sealed },
			{ id: "b", name: "legacy", password: "legacy-plain-secret" },
			{ id: "c", name: "none", password: null },
		]);
		const response = await GET(request());
		const text = JSON.stringify(await response.json());
		expect(text).not.toContain(sealed);
		expect(text).not.toContain("enc:v1:");
		expect(text).not.toContain("tenant-rw-secret");
		expect(text).not.toContain("legacy-plain-secret");
		const body = JSON.parse(text);
		expect(body.map((c: { password: string }) => c.password)).toEqual(["****", "****", ""]);
	});

	it("masks the password for an API-key caller too", async () => {
		const sealed = sealDatabaseConfigPassword("tenant-rw-secret");
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue({ id: "a", password: sealed });
		const response = await GET(request({ authorization: "Bearer key-a", "x-database-config-id": "a" }));
		const text = JSON.stringify(await response.json());
		expect(getDBConfigByIdInternal).toHaveBeenCalledWith({ id: "a" });
		expect(text).not.toContain("enc:v1:");
		expect(text).not.toContain("tenant-rw-secret");
		expect(JSON.parse(text)[0].password).toBe("****");
	});

	// SHIELD: the binding header is not proof on its own.
	it.each([
		["no key", { "x-database-config-id": "b" }],
		["a key bound to another config", { authorization: "Bearer key-a", "x-database-config-id": "b" }],
		["an unknown key", { authorization: "Bearer stolen", "x-database-config-id": "b" }],
	])("never returns the config a header names with %s", async (_label, headers) => {
		(getDBConfigByUser as jest.Mock).mockResolvedValue([]);
		await GET(request(headers as Record<string, string>));
		expect(getDBConfigByIdInternal).not.toHaveBeenCalled();
		expect(getDBConfigByUser).toHaveBeenCalled();
	});
});

describe("POST /api/db-config", () => {
	const post = (headers: Record<string, string>) =>
		new Request("http://x/api/db-config", {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: JSON.stringify({ id: "b", name: "n", username: "u", host: "h", port: "8123", database: "d" }),
		});

	// SHIELD: the binding header used to skip the manage permission.
	it.each([
		["a forged binding header", { "x-database-config-id": "b" }],
		["a live key and its own binding", { authorization: "Bearer key-a", "x-database-config-id": "a" }],
	])("always requires the manage permission, even with %s", async (_label, headers) => {
		const denied = new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
		(requireCurrentOrganisationPermission as jest.Mock).mockResolvedValueOnce(denied);
		const response = await POST(post(headers));
		expect(response.status).toBe(403);
		expect(requireCurrentOrganisationPermission).toHaveBeenCalledWith("db_config:manage");
		expect(upsertDBConfig).not.toHaveBeenCalled();
	});

	it("returns 400 for malformed JSON", async () => {
		const response = await POST(
			new Request("http://x/api/db-config", { method: "POST", headers: { "content-type": "application/json" }, body: "{" })
		);
		expect(response.status).toBe(400);
		expect(upsertDBConfig).not.toHaveBeenCalled();
	});
});
