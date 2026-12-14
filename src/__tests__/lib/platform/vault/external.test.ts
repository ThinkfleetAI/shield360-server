/**
 * @jest-environment node
 */

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		externalSecretStore: {
			findFirst: jest.fn(),
			findMany: jest.fn(),
			create: jest.fn(),
			update: jest.fn(),
			deleteMany: jest.fn(),
		},
	},
}));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/utils/crypto", () => ({
	encryptValue: (v: string) => `enc:${v}`,
	decryptValue: (v: string) => v.replace(/^enc:/, ""),
}));
jest.mock("@/lib/platform/connectors/datasource/http/safe-fetch", () => ({
	safeFetch: (...args: unknown[]) => mockSafeFetch(...args),
	selfHostedNetworkOptions: () => ({ allowHttp: false, allowPrivateNetwork: true }),
}));

const mockSafeFetch = jest.fn();

import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import {
	createStore,
	decodeReference,
	encodeReference,
	invalidateExternalSecretCache,
	isReferenceValue,
	referenceProblem,
	resolveVaultRows,
	resolveVaultValue,
	updateStore,
} from "@/lib/platform/vault/external";
import { pickField } from "@/lib/platform/vault/external/providers";

const stores = prisma.externalSecretStore as unknown as Record<string, jest.Mock>;

const VAULT_STORE = {
	id: "st1",
	databaseConfigId: "tenant-a",
	name: "prod",
	provider: "hashicorp",
	settings: { address: "https://vault.internal:8200", mount: "secret" },
	credentials: `enc:${JSON.stringify({ token: "hvs.test" })}`,
	createdAt: new Date(),
	updatedAt: new Date(),
};

beforeEach(() => {
	jest.clearAllMocks();
	invalidateExternalSecretCache();
});

describe("references", () => {
	it("round-trip, trimmed, without empty optional parts", () => {
		const encoded = encodeReference({ store: " st1 ", name: " app/db ", field: "", version: " 3 " });
		expect(isReferenceValue(encoded)).toBe(true);
		expect(decodeReference(encoded)).toEqual({ store: "st1", name: "app/db", version: "3" });
	});

	it("are told apart from ordinary values", () => {
		expect(isReferenceValue("sk-live-123")).toBe(false);
		expect(decodeReference("sk-live-123")).toBeNull();
		expect(decodeReference("shield360-ref:v1:{not json")).toBeNull();
	});

	it("need a store and a name", () => {
		expect(referenceProblem({ store: "", name: "x" })).toEqual(expect.any(String));
		expect(referenceProblem({ store: "s", name: "" })).toEqual(expect.any(String));
		expect(referenceProblem({ store: "s", name: "x" })).toBeNull();
	});

	it("pick one field of a JSON secret", () => {
		expect(pickField('{"user":"u","password":"p"}', "password")).toBe("p");
		expect(pickField("plain", undefined)).toBe("plain");
		expect(() => pickField("plain", "password")).toThrow(/not JSON/);
		expect(() => pickField('{"a":1}', "b")).toThrow(/no field/);
	});
});

describe("resolving", () => {
	const ref = encodeReference({ store: "st1", name: "app/openai" });

	it("passes plain values through without touching any store", async () => {
		await expect(resolveVaultValue("literal", { tenantId: "tenant-a", via: "sdk" })).resolves.toBe("literal");
		expect(stores.findFirst).not.toHaveBeenCalled();
	});

	it("looks the store up inside the reading tenant only", async () => {
		stores.findFirst.mockResolvedValue(null); // st1 belongs to tenant-a, not tenant-b
		await expect(resolveVaultValue(ref, { tenantId: "tenant-b", via: "sdk" })).rejects.toThrow(/no longer exists/);
		expect(stores.findFirst).toHaveBeenCalledWith({ where: { id: "st1", databaseConfigId: "tenant-b" } });
		expect(mockSafeFetch).not.toHaveBeenCalled();
	});

	it("refuses to resolve without a tenant", async () => {
		await expect(resolveVaultValue(ref, { tenantId: "", via: "sdk" })).rejects.toThrow(/without a tenant/);
	});

	it("reads HashiCorp KV v2 with the store's token, and caches the value", async () => {
		stores.findFirst.mockResolvedValue(VAULT_STORE);
		mockSafeFetch.mockResolvedValue({ data: { data: { value: "sk-123" } } });

		await expect(resolveVaultValue(ref, { tenantId: "tenant-a", via: "sdk" })).resolves.toBe("sk-123");
		const [url, init] = mockSafeFetch.mock.calls[0];
		expect(url).toBe("https://vault.internal:8200/v1/secret/data/app/openai");
		expect(init.headers["X-Vault-Token"]).toBe("hvs.test");

		await expect(resolveVaultValue(ref, { tenantId: "tenant-a", via: "sdk" })).resolves.toBe("sk-123");
		expect(mockSafeFetch).toHaveBeenCalledTimes(1);
	});

	it("keeps tenants' caches apart", async () => {
		stores.findFirst.mockResolvedValueOnce(VAULT_STORE).mockResolvedValueOnce(null);
		mockSafeFetch.mockResolvedValue({ data: { data: { value: "sk-123" } } });
		await resolveVaultValue(ref, { tenantId: "tenant-a", via: "sdk" });
		// Same reference, other tenant: must not be served from tenant-a's cache.
		await expect(resolveVaultValue(ref, { tenantId: "tenant-b", via: "sdk" })).rejects.toThrow();
	});

	it("logs every read by name and outcome, never by value", async () => {
		stores.findFirst.mockResolvedValue(VAULT_STORE);
		mockSafeFetch.mockResolvedValue({ data: { data: { value: "sk-very-secret" } } });
		await resolveVaultValue(ref, { tenantId: "tenant-a", via: "connector", secretKey: "OPENAI" });
		const logged = (consoleLog as jest.Mock).mock.calls.map(([line]) => String(line)).join("\n");
		expect(logged).toContain('"outcome":"ok"');
		expect(logged).toContain('"secretName":"app/openai"');
		expect(logged).not.toContain("sk-very-secret");
		expect(logged).not.toContain("hvs.test");
	});

	it("resolves rows, leaving one failure from spoiling the rest", async () => {
		stores.findFirst.mockResolvedValue(null);
		const rows = await resolveVaultRows(
			[
				{ id: "1", key: "PLAIN", value: "v" },
				{ id: "2", key: "BROKEN", value: ref },
			],
			{ tenantId: "tenant-a", via: "sdk" }
		);
		expect(rows[0]).toEqual({ id: "1", key: "PLAIN", value: "v" });
		expect(rows[1]).toMatchObject({ key: "BROKEN", value: "", resolutionError: expect.any(String) });
	});
});

describe("stores", () => {
	it("keep only the provider's own settings and credentials, encrypted", async () => {
		stores.create.mockImplementation(async ({ data }) => ({ id: "st9", ...data, createdAt: new Date(), updatedAt: new Date() }));
		const created = await createStore("tenant-a", "u1", {
			name: " prod ",
			provider: "aws",
			settings: { region: "us-east-2", roleArn: "arn:aws:iam::1:role/r", address: "ignored" },
			credentials: { accessKeyId: "AKIA", secretAccessKey: "s3cr3t", token: "ignored" },
		});
		const { data } = stores.create.mock.calls[0][0];
		expect(data.databaseConfigId).toBe("tenant-a");
		expect(data.settings).toEqual({ region: "us-east-2", roleArn: "arn:aws:iam::1:role/r" });
		expect(data.credentials).toBe(`enc:${JSON.stringify({ accessKeyId: "AKIA", secretAccessKey: "s3cr3t" })}`);
		// What goes back to the browser names the fields and nothing more.
		expect(created.credentialFields).toEqual(["accessKeyId", "secretAccessKey"]);
		expect(JSON.stringify(created)).not.toContain("s3cr3t");
	});

	it("keep saved credentials a blank edit leaves out", async () => {
		stores.findFirst.mockResolvedValue(VAULT_STORE);
		stores.update.mockImplementation(async ({ data }) => ({ ...VAULT_STORE, ...data }));
		await updateStore("tenant-a", "st1", { credentials: { namespace: "x" } as Record<string, string> });
		expect(stores.update.mock.calls[0][0].data.credentials).toBe(`enc:${JSON.stringify({ token: "hvs.test" })}`);
	});

	it("cannot be edited from another tenant", async () => {
		stores.findFirst.mockResolvedValue(null);
		await expect(updateStore("tenant-b", "st1", { name: "x" })).rejects.toThrow(/not found/);
		expect(stores.findFirst).toHaveBeenCalledWith({ where: { id: "st1", databaseConfigId: "tenant-b" } });
		expect(stores.update).not.toHaveBeenCalled();
	});
});
