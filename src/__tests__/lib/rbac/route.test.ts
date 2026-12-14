// SHIELD: "live-key" is bound to "api-key-db"; any other token is unknown.
jest.mock("@/lib/platform/api-keys", () => ({
	getAPIKeyInfo: jest.fn(async ({ apiKey }: { apiKey: string }) =>
		apiKey === "live-key" ? [null, { id: "k1", databaseConfigId: "api-key-db" }] : [null, null]
	),
}));
jest.mock("@/lib/session", () => ({
	getCurrentUser: jest.fn(),
}));

jest.mock("@/lib/db-config", () => ({
	getDBConfigByIdForUser: jest.fn(),
}));

jest.mock("@/lib/organisation", () => ({
	getCurrentOrganisation: jest.fn(),
	getCurrentProjectForOrganisation: jest.fn(),
}));

jest.mock("@/constants/messages", () => ({
	__esModule: true,
	default: jest.fn(() => ({
		UNAUTHORIZED_USER: "Unauthorized",
		PROJECT_ACCESS_REQUIRED: "Project access required",
	})),
}));

import { getCurrentUser } from "@/lib/session";
import { getDBConfigByIdForUser } from "@/lib/db-config";
import {
	getCurrentOrganisation,
	getCurrentProjectForOrganisation,
} from "@/lib/organisation";
import {
	withPermission,
	withEntitledPermission,
	withDbConfigAccess,
} from "@/lib/rbac/route";
import { SHIELD360_CONTEXT_HEADERS } from "@/constants/shield360-context";

beforeAll(() => {
	Object.defineProperty(global, "Response", {
		value: {
			json: (body: unknown, init?: ResponseInit) => ({
				status: init?.status ?? 200,
				json: jest.fn().mockResolvedValue(body),
			}),
		},
		configurable: true,
	});
});

function jsonRequest(
	body: unknown,
	headers: Record<string, string> = {}
): Request {
	return {
		clone: () => ({
			json: jest.fn().mockResolvedValue(body),
		}),
		headers: {
			get: (key: string) => headers[key] ?? null,
		},
	} as unknown as Request;
}

describe("rbac route wrappers", () => {
	it("withPermission refuses before the handler runs", async () => {
		const handler = jest.fn();
		const wrapped = withPermission("vault:read", handler);
		expect(wrapped).not.toBe(handler);
		// Nobody is signed in in this suite's mocks, so it refuses.
		const response = (await wrapped({ headers: { get: () => null } } as any, {})) as any;
		expect(response.status).toBe(401);
		expect(handler).not.toHaveBeenCalled();
	});

	it("withEntitledPermission refuses before the handler runs", async () => {
		const handler = jest.fn();
		const response = (await withEntitledPermission("feature.x", "vault:read", handler)(
			{ headers: { get: () => null } } as any,
			{}
		)) as any;
		expect(response.status).toBe(401);
		expect(handler).not.toHaveBeenCalled();
	});
});

describe("withDbConfigAccess", () => {
	const handler = jest.fn();

	beforeEach(() => {
		jest.clearAllMocks();
		handler.mockReset();
		handler.mockResolvedValue(Response.json({ ok: true }));
	});

	it("returns 401 when there is no current user", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue(null);
		const wrapped = withDbConfigAccess(handler);

		const res = await wrapped(jsonRequest({}), {});

		expect(res.status).toBe(401);
		await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
		expect(handler).not.toHaveBeenCalled();
	});

	it("allows API key requests whose Bearer key is bound to the middleware database config", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue(null);
		const wrapped = withDbConfigAccess(handler);

		await wrapped(
			jsonRequest({}, { "x-database-config-id": "api-key-db", Authorization: "Bearer live-key" }),
			{}
		);

		expect(handler).toHaveBeenCalledTimes(1);
		expect(getCurrentUser).not.toHaveBeenCalled();
		expect(getDBConfigByIdForUser).not.toHaveBeenCalled();
	});

	// SHIELD: the header alone is not proof (CVE-2025-29927, or the middleware
	// forwarding the client's headers).
	it.each([
		["no Bearer key", { "x-database-config-id": "api-key-db" }],
		["an unknown Bearer key", { "x-database-config-id": "api-key-db", Authorization: "Bearer stolen" }],
		["a key bound to another config", { "x-database-config-id": "victim-db", Authorization: "Bearer live-key" }],
	])("does not trust x-database-config-id with %s", async (_label, headers) => {
		(getCurrentUser as jest.Mock).mockResolvedValue(null);
		const wrapped = withDbConfigAccess(handler);

		const res = await wrapped(jsonRequest({}, headers as Record<string, string>), {});

		expect(res.status).toBe(401);
		expect(handler).not.toHaveBeenCalled();
	});

	it("checks a signed-in member's own access when the forged header names another config", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u1" });
		(getDBConfigByIdForUser as jest.Mock).mockResolvedValue(null);
		const wrapped = withDbConfigAccess(handler);

		const res = await wrapped(
			jsonRequest({ databaseConfigId: "victim-db" }, { "x-database-config-id": "victim-db" }),
			{}
		);

		expect(res.status).toBe(403);
		expect(handler).not.toHaveBeenCalled();
	});

	it("returns 403 when no db config id and org has no current project", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u1" });
		(getCurrentOrganisation as jest.Mock).mockResolvedValue({ id: "org1" });
		(getCurrentProjectForOrganisation as jest.Mock).mockResolvedValue(null);
		const wrapped = withDbConfigAccess(handler);

		const res = await wrapped(jsonRequest({}), {});

		expect(res.status).toBe(403);
		await expect(res.json()).resolves.toEqual({
			error: "Project access required",
		});
		expect(handler).not.toHaveBeenCalled();
	});

	it("calls handler when no db config id and no current organization", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u1" });
		(getCurrentOrganisation as jest.Mock).mockResolvedValue(null);
		const wrapped = withDbConfigAccess(handler);

		await wrapped(jsonRequest({}), {});

		expect(handler).toHaveBeenCalledTimes(1);
		expect(getCurrentProjectForOrganisation).not.toHaveBeenCalled();
	});

	it("calls handler when no db config id and org has a current project", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u1" });
		(getCurrentOrganisation as jest.Mock).mockResolvedValue({ id: "org1" });
		(getCurrentProjectForOrganisation as jest.Mock).mockResolvedValue({
			id: "p1",
		});
		const wrapped = withDbConfigAccess(handler);

		await wrapped(jsonRequest({}), {});

		expect(handler).toHaveBeenCalledTimes(1);
	});

	it("returns 403 when db config is not accessible to the user", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u1" });
		(getDBConfigByIdForUser as jest.Mock).mockResolvedValue(null);
		const wrapped = withDbConfigAccess(handler);

		const res = await wrapped(jsonRequest({ databaseConfigId: "db-1" }), {});

		expect(getDBConfigByIdForUser).toHaveBeenCalledWith({
			id: "db-1",
			userId: "u1",
		});
		expect(res.status).toBe(403);
		await expect(res.json()).resolves.toEqual({
			error: "Project access required",
		});
		expect(handler).not.toHaveBeenCalled();
	});

	it("calls handler when db config is accessible", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u1" });
		(getDBConfigByIdForUser as jest.Mock).mockResolvedValue({ id: "db-1" });
		const wrapped = withDbConfigAccess(handler);

		await wrapped(jsonRequest({ databaseConfigId: "db-1" }), {});

		expect(handler).toHaveBeenCalledTimes(1);
	});

	it.each([
		[{ dbConfigId: "from-dbConfigId" }, "from-dbConfigId"],
		[{ selectedConfig: "from-selected-string" }, "from-selected-string"],
		[
			{ selectedConfig: { databaseConfigId: "from-selected-databaseConfigId" } },
			"from-selected-databaseConfigId",
		],
		[
			{ selectedConfig: { dbConfigId: "from-selected-dbConfigId" } },
			"from-selected-dbConfigId",
		],
	])("extracts database config id from body %#", async (body, expectedId) => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u1" });
		(getDBConfigByIdForUser as jest.Mock).mockResolvedValue({ id: expectedId });
		const wrapped = withDbConfigAccess(handler);

		await wrapped(jsonRequest(body), {});

		expect(getDBConfigByIdForUser).toHaveBeenCalledWith({
			id: expectedId,
			userId: "u1",
		});
		expect(handler).toHaveBeenCalledTimes(1);
	});

	it("does not bind tenant from a client x-shield360-database-config-id header", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u1" });
		(getCurrentOrganisation as jest.Mock).mockResolvedValue(null);
		const wrapped = withDbConfigAccess(handler);

		await wrapped(
			jsonRequest(
				{},
				{ [SHIELD360_CONTEXT_HEADERS.databaseConfigId]: "hdr-db" }
			),
			{}
		);

		expect(getDBConfigByIdForUser).not.toHaveBeenCalled();
		expect(handler).toHaveBeenCalledTimes(1);
	});

	it("treats invalid JSON body as empty and continues without db config id", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u1" });
		(getCurrentOrganisation as jest.Mock).mockResolvedValue(null);
		const request = {
			clone: () => ({
				json: jest.fn().mockRejectedValue(new Error("bad json")),
			}),
			headers: { get: () => null },
		} as unknown as Request;
		const wrapped = withDbConfigAccess(handler);

		await wrapped(request, {});

		expect(handler).toHaveBeenCalledTimes(1);
		expect(getDBConfigByIdForUser).not.toHaveBeenCalled();
	});

	it("uses empty body when request has no clone", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u1" });
		(getCurrentOrganisation as jest.Mock).mockResolvedValue(null);
		const request = {
			headers: { get: () => null },
		} as unknown as Request;
		const wrapped = withDbConfigAccess(handler);

		await wrapped(request, {});

		expect(handler).toHaveBeenCalledTimes(1);
	});

	it("ignores blank string database config ids", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u1" });
		(getCurrentOrganisation as jest.Mock).mockResolvedValue(null);
		const wrapped = withDbConfigAccess(handler);

		await wrapped(jsonRequest({ databaseConfigId: "   " }), {});

		expect(getDBConfigByIdForUser).not.toHaveBeenCalled();
		expect(handler).toHaveBeenCalledTimes(1);
	});
});
