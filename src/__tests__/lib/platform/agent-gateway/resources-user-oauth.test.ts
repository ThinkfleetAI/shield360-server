/**
 * @jest-environment node
 */
// SHIELD: per-person OAuth on tool resources — settings are required, the
// client secret is write-only, switching auth starts clean, a resource's
// connections go with it, and each person sees only their own connection.

process.env.SHIELD360_VAULT_ENCRYPTION_KEY = "test-key-for-resources";

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		toolResource: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), deleteMany: jest.fn() },
		agentGrant: { deleteMany: jest.fn() },
		gatewayUserConnection: { findFirst: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn() },
	},
}));
jest.mock("@/lib/platform/agent-gateway/mcp-client", () => ({ listRemoteTools: jest.fn(), callRemoteTool: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/vault", () => ({ readVaultKey: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/http", () => ({ gatewayFetch: jest.fn(), gatewayJson: jest.fn() }));
jest.mock("@/lib/security/injection/gateway", () => ({
	gatewayInjectionPolicy: jest.fn().mockResolvedValue({ mode: "off" }),
	checkToolDescription: jest.fn(),
}));

import prisma from "@/lib/prisma";
import { listRemoteTools } from "@/lib/platform/agent-gateway/mcp-client";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { createResource, deleteResource, listResources, remoteServerFor, updateResource } from "@/lib/platform/agent-gateway/resources";

const db = prisma as unknown as {
	toolResource: Record<string, jest.Mock>;
	agentGrant: Record<string, jest.Mock>;
	gatewayUserConnection: Record<string, jest.Mock>;
};

const OAUTH_INPUT = {
	kind: "mcp_server",
	name: "GitHub",
	url: "https://mcp.github.example/mcp",
	auth: "user_oauth",
	oauthAuthorizeUrl: "https://github.example/login/oauth/authorize",
	oauthTokenUrl: "https://github.example/login/oauth/access_token",
	oauthClientId: "client-1",
	oauthClientSecret: "client-secret",
	oauthScopes: "repo",
};

const row = (overrides: Record<string, unknown> = {}) => ({
	id: "res1",
	databaseConfigId: "tenant-a",
	kind: "mcp_server",
	name: "GitHub",
	slug: "github",
	description: "",
	settings: { url: "https://mcp.github.example/mcp", oauthAuthorizeUrl: OAUTH_INPUT.oauthAuthorizeUrl, oauthTokenUrl: OAUTH_INPUT.oauthTokenUrl, oauthClientId: "client-1" },
	credentials: encryptValue(JSON.stringify({ userOAuth: true, oauthClientSecret: "client-secret" })),
	toolCatalog: [],
	catalogRefreshedAt: null,
	catalogError: null,
	enabled: true,
	...overrides,
});

beforeEach(() => {
	jest.clearAllMocks();
	db.toolResource.create.mockImplementation(async ({ data }) => ({ ...row(), ...data, id: "res1" }));
	db.toolResource.update.mockImplementation(async ({ data }) => ({ ...row(), ...data }));
	(listRemoteTools as jest.Mock).mockResolvedValue([]);
});

describe("configuring per-person OAuth", () => {
	it("needs the sign-in URL, the token URL and the client ID", async () => {
		await expect(createResource("tenant-a", "u1", { ...OAUTH_INPUT, oauthClientId: "" })).rejects.toThrow(/needs the sign-in URL/);
		await expect(createResource("tenant-a", "u1", { ...OAUTH_INPUT, oauthTokenUrl: "javascript:alert(1)" })).rejects.toThrow(/http\(s\) URL/);
		expect(db.toolResource.create).not.toHaveBeenCalled();
	});

	it("stores the client secret only encrypted and reports the auth without it", async () => {
		db.toolResource.findFirst.mockImplementation(async () => db.toolResource.create.mock.results[0]?.value);
		const created = await createResource("tenant-a", "u1", OAUTH_INPUT);
		const data = db.toolResource.create.mock.calls[0][0].data;
		expect(JSON.stringify(data)).not.toContain("client-secret");
		expect(JSON.parse(decryptValue(data.credentials))).toEqual({ userOAuth: true, oauthClientSecret: "client-secret" });
		expect(data.settings).toMatchObject({ oauthClientId: "client-1", oauthScopes: "repo" });
		expect(created.auth).toBe("user_oauth");
		expect(JSON.stringify(created)).not.toContain("client-secret");
	});

	it("reads the tools with the creating person's account, and says so when they have not connected", async () => {
		db.toolResource.findFirst.mockResolvedValue(row());
		db.gatewayUserConnection.findFirst.mockResolvedValue(null);
		await createResource("tenant-a", "u1", OAUTH_INPUT);
		expect(db.gatewayUserConnection.findFirst).toHaveBeenCalledWith({ where: { resourceId: "res1", userId: "u1", databaseConfigId: "tenant-a" } });
		expect(listRemoteTools).not.toHaveBeenCalled();
		expect(db.toolResource.update).toHaveBeenCalledWith(expect.objectContaining({ data: { catalogError: expect.stringMatching(/has not connected/) } }));
	});

	it("keeps the saved secret when the field is left blank, and drops header credentials when switching to it", async () => {
		db.toolResource.findFirst.mockResolvedValue(row({ credentials: encryptValue(JSON.stringify({ headerName: "Authorization", headerValue: "Bearer shared" })) }));
		await updateResource("tenant-a", "res1", { ...OAUTH_INPUT, oauthClientSecret: "" }, "u1");
		const switched = JSON.parse(decryptValue(db.toolResource.update.mock.calls[0][0].data.credentials));
		expect(switched).toEqual({ userOAuth: true });

		jest.clearAllMocks();
		db.toolResource.update.mockImplementation(async ({ data }) => ({ ...row(), ...data }));
		db.toolResource.findFirst.mockResolvedValue(row());
		await updateResource("tenant-a", "res1", { auth: "user_oauth", oauthClientSecret: "" }, "u1");
		expect(JSON.parse(decryptValue(db.toolResource.update.mock.calls[0][0].data.credentials))).toEqual({ userOAuth: true, oauthClientSecret: "client-secret" });
	});

	it("starts clean when switching from per-person OAuth to a shared header", async () => {
		db.toolResource.findFirst.mockResolvedValue(row());
		await updateResource("tenant-a", "res1", { auth: "header", headerName: "Authorization", headerValue: "Bearer shared" }, "u1");
		expect(JSON.parse(decryptValue(db.toolResource.update.mock.calls[0][0].data.credentials))).toEqual({ headerName: "Authorization", headerValue: "Bearer shared" });
	});
});

describe("calling and listing", () => {
	it("calls a per-person service with the person's token, never a shared one", async () => {
		db.gatewayUserConnection.findFirst.mockResolvedValue({ id: "c1", accessToken: encryptValue("gho_mine"), refreshToken: null, expiresAt: null });
		await expect(remoteServerFor(row(), "u1")).resolves.toMatchObject({ headers: { Authorization: "Bearer gho_mine" } });
		await expect(remoteServerFor(row(), null)).rejects.toThrow(/does not know which person/);
	});

	it("shows each person only their own connection", async () => {
		db.toolResource.findMany.mockResolvedValue([row(), row({ id: "res2", slug: "jira", credentials: null })]);
		db.gatewayUserConnection.findMany.mockResolvedValue([{ resourceId: "res1", createdAt: new Date() }]);
		const listed = await listResources("tenant-a", "u1");
		expect(db.gatewayUserConnection.findMany).toHaveBeenCalledWith({ where: { databaseConfigId: "tenant-a", userId: "u1" }, select: { resourceId: true, createdAt: true } });
		expect(listed.find((r) => r.id === "res1")).toMatchObject({ connected: true });
		expect(listed.find((r) => r.id === "res2")?.connected).toBeUndefined();
	});

	it("removes people's connections with the service", async () => {
		db.toolResource.deleteMany.mockResolvedValue({ count: 1 });
		await deleteResource("tenant-a", "res1");
		expect(db.gatewayUserConnection.deleteMany).toHaveBeenCalledWith({ where: { databaseConfigId: "tenant-a", resourceId: "res1" } });
	});
});
