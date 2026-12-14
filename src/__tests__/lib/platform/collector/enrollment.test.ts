jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		collectorInstallKey: {
			create: jest.fn(),
			findMany: jest.fn(),
			findUnique: jest.fn(),
			update: jest.fn(),
			updateMany: jest.fn(),
		},
		collectorDevice: {
			create: jest.fn(),
			findMany: jest.fn(),
			findUnique: jest.fn(),
			update: jest.fn(),
			updateMany: jest.fn(),
		},
		$transaction: jest.fn(),
	},
}));

// SHIELD: a closing organisation's collectors are refused.
const mockReadOnly = jest.fn().mockResolvedValue(false);
jest.mock("@/lib/offboarding/lifecycle", () => ({
	isDatabaseConfigReadOnly: (...a: unknown[]) => mockReadOnly(...a),
}));

import prisma from "@/lib/prisma";
import {
	authenticateCollector,
	COLLECTOR_TOKEN_PREFIX,
	createInstallKey,
	enrollCollector,
	listInstallKeys,
	hashSecret,
	INSTALL_KEY_PREFIX,
	parseEnrollInput,
	revokeCollectorDevice,
	revokeInstallKey,
} from "@/lib/platform/collector/enrollment";

const db = prisma as unknown as {
	collectorInstallKey: Record<string, jest.Mock>;
	collectorDevice: Record<string, jest.Mock>;
	$transaction: jest.Mock;
};

beforeEach(() => {
	jest.clearAllMocks();
	db.$transaction.mockImplementation(async (ops: Promise<unknown>[]) => Promise.all(ops));
});

describe("createInstallKey", () => {
	it("stores only a hash and returns the key once", async () => {
		db.collectorInstallKey.create.mockImplementation(async ({ data }) => ({ id: "k1", ...data }));

		const { installKey } = await createInstallKey({
			databaseConfigId: "db-1",
			userId: "u1",
			name: "Fleet",
		});

		expect(installKey.startsWith(INSTALL_KEY_PREFIX)).toBe(true);
		const { data } = db.collectorInstallKey.create.mock.calls[0][0];
		expect(data.keyHash).toBe(hashSecret(installKey));
		expect(JSON.stringify(data)).not.toContain(installKey);
		expect(data.keyPrefix.length).toBeLessThan(installKey.length);
		// SHIELD: no character of the key is stored, only its public type marker.
		expect(data.keyPrefix).toBe(INSTALL_KEY_PREFIX);
	});

	it("lists keys by type marker and id, never the characters older keys kept", async () => {
		db.collectorInstallKey.findMany.mockResolvedValue([
			{ id: "ckey00000000k3x9q2ab", name: "Fleet", keyPrefix: `${INSTALL_KEY_PREFIX}Ab3d…`, createdAt: new Date(), expiresAt: null, revokedAt: null, lastUsedAt: null, enrollCount: 2 },
		]);
		const [key] = await listInstallKeys("db-1");
		expect(key.keyPrefix).toBe(`${INSTALL_KEY_PREFIX}… #k3x9q2ab`);
		expect(JSON.stringify(key)).not.toContain("Ab3d");
	});
});

describe("parseEnrollInput", () => {
	it("requires an install key with the right prefix and a hostname", () => {
		expect(parseEnrollInput({ installKey: `${INSTALL_KEY_PREFIX}abc`, hostname: "mac-1" })).toMatchObject({
			hostname: "mac-1",
		});
		expect(parseEnrollInput({ installKey: "something-else", hostname: "mac-1" })).toBeNull();
		expect(parseEnrollInput({ installKey: `${INSTALL_KEY_PREFIX}abc` })).toBeNull();
		expect(parseEnrollInput("nope")).toBeNull();
	});

	it("bounds field lengths", () => {
		const parsed = parseEnrollInput({
			installKey: `${INSTALL_KEY_PREFIX}abc`,
			hostname: "h".repeat(5000),
		});
		expect(parsed?.hostname.length).toBe(256);
	});
});

describe("enrollCollector", () => {
	const input = { installKey: `${INSTALL_KEY_PREFIX}fleet`, hostname: "mac-1", osType: "darwin" };

	it("refuses an unknown key", async () => {
		db.collectorInstallKey.findUnique.mockResolvedValue(null);
		await expect(enrollCollector(input)).resolves.toEqual({ ok: false, reason: "invalid" });
		expect(db.collectorDevice.create).not.toHaveBeenCalled();
	});

	it("refuses a revoked key", async () => {
		db.collectorInstallKey.findUnique.mockResolvedValue({ id: "k1", revokedAt: new Date() });
		await expect(enrollCollector(input)).resolves.toEqual({ ok: false, reason: "revoked" });
	});

	it("refuses an expired key", async () => {
		db.collectorInstallKey.findUnique.mockResolvedValue({
			id: "k1",
			revokedAt: null,
			expiresAt: new Date(Date.now() - 1000),
		});
		await expect(enrollCollector(input)).resolves.toEqual({ ok: false, reason: "expired" });
	});

	it("gives each machine its own token, stored hashed, under the key's database config", async () => {
		db.collectorInstallKey.findUnique.mockResolvedValue({
			id: "k1",
			databaseConfigId: "db-1",
			revokedAt: null,
			expiresAt: null,
		});
		db.collectorDevice.create.mockResolvedValue({ id: "dev-1" });
		db.collectorInstallKey.update.mockResolvedValue({});

		const result = await enrollCollector(input);

		expect(result).toMatchObject({ ok: true, collectorId: "dev-1" });
		const token = (result as { token: string }).token;
		expect(token.startsWith(COLLECTOR_TOKEN_PREFIX)).toBe(true);
		expect(db.collectorInstallKey.findUnique).toHaveBeenCalledWith({
			where: { keyHash: hashSecret(input.installKey) },
		});
		const { data } = db.collectorDevice.create.mock.calls[0][0];
		expect(data).toMatchObject({ databaseConfigId: "db-1", installKeyId: "k1", hostname: "mac-1" });
		expect(data.tokenHash).toBe(hashSecret(token));
		expect(db.collectorInstallKey.update).toHaveBeenCalledWith(
			expect.objectContaining({ data: expect.objectContaining({ enrollCount: { increment: 1 } }) })
		);
	});
});

describe("authenticateCollector", () => {
	it("rejects missing, malformed and unknown tokens without a lookup for malformed ones", async () => {
		await expect(authenticateCollector(null)).resolves.toBeNull();
		await expect(authenticateCollector("Bearer something")).resolves.toBeNull();
		expect(db.collectorDevice.findUnique).not.toHaveBeenCalled();

		db.collectorDevice.findUnique.mockResolvedValue(null);
		await expect(authenticateCollector(`${COLLECTOR_TOKEN_PREFIX}unknown`)).resolves.toBeNull();
	});

	it("rejects a revoked machine", async () => {
		db.collectorDevice.findUnique.mockResolvedValue({ id: "dev-1", revokedAt: new Date() });
		await expect(authenticateCollector(`${COLLECTOR_TOKEN_PREFIX}t`)).resolves.toBeNull();
	});

	it("rejects a machine whose organization is closing (read-only)", async () => {
		db.collectorDevice.findUnique.mockResolvedValue({
			id: "dev-1",
			databaseConfigId: "db-1",
			hostname: "mac-1",
			revokedAt: null,
			lastSeenAt: new Date(),
		});
		mockReadOnly.mockResolvedValueOnce(true);
		await expect(authenticateCollector(`${COLLECTOR_TOKEN_PREFIX}t`)).resolves.toBeNull();
		expect(mockReadOnly).toHaveBeenCalledWith("db-1");
	});

	it("accepts a live token and refreshes a stale last-seen", async () => {
		db.collectorDevice.findUnique.mockResolvedValue({
			id: "dev-1",
			databaseConfigId: "db-1",
			hostname: "mac-1",
			revokedAt: null,
			lastSeenAt: new Date(Date.now() - 10 * 60_000),
		});
		db.collectorDevice.update.mockResolvedValue({});

		await expect(authenticateCollector(`${COLLECTOR_TOKEN_PREFIX}t`)).resolves.toEqual({
			id: "dev-1",
			databaseConfigId: "db-1",
			hostname: "mac-1",
			// SHIELD: a row from before device kinds reads as a machine.
			kind: "machine",
			// SHIELD: policy targeting — and one without an account name as nobody.
			username: "",
		});
		expect(db.collectorDevice.update).toHaveBeenCalled();
	});

	it("does not write on every request", async () => {
		db.collectorDevice.findUnique.mockResolvedValue({
			id: "dev-1",
			databaseConfigId: "db-1",
			hostname: "mac-1",
			revokedAt: null,
			lastSeenAt: new Date(),
		});
		await authenticateCollector(`${COLLECTOR_TOKEN_PREFIX}t`);
		expect(db.collectorDevice.update).not.toHaveBeenCalled();
	});
});

describe("revocation", () => {
	it("is scoped to the caller's database config", async () => {
		db.collectorInstallKey.updateMany.mockResolvedValue({ count: 0 });
		db.collectorDevice.updateMany.mockResolvedValue({ count: 1 });

		await expect(revokeInstallKey("db-1", "k-other")).resolves.toBe(false);
		await expect(revokeCollectorDevice("db-1", "dev-1")).resolves.toBe(true);

		expect(db.collectorInstallKey.updateMany.mock.calls[0][0].where).toEqual({
			id: "k-other",
			databaseConfigId: "db-1",
			revokedAt: null,
		});
		expect(db.collectorDevice.updateMany.mock.calls[0][0].where).toEqual({
			id: "dev-1",
			databaseConfigId: "db-1",
			revokedAt: null,
		});
	});
});

// SHIELD: browsers enrol as devices of their own kind.
describe("device kinds", () => {
	const key = `${INSTALL_KEY_PREFIX}abc`;

	it("defaults to a machine and accepts a browser", () => {
		expect(parseEnrollInput({ installKey: key, hostname: "mac-1" })?.kind).toBe("machine");
		expect(parseEnrollInput({ installKey: key, hostname: "browser:r1", kind: "browser" })?.kind).toBe("browser");
		expect(parseEnrollInput({ installKey: key, hostname: "mac-1", kind: "machine" })?.kind).toBe("machine");
	});

	it.each(["phone", "BROWSER", "", 1, null, {}, ["browser"]])("refuses kind %p rather than guessing", (kind) => {
		expect(parseEnrollInput({ installKey: key, hostname: "h", kind })).toBeNull();
	});

	it("stores the kind with the device", async () => {
		db.collectorInstallKey.findUnique.mockResolvedValue({ id: "k1", databaseConfigId: "db-1", revokedAt: null, expiresAt: null });
		db.collectorDevice.create.mockResolvedValue({ id: "dev-b" });
		db.collectorInstallKey.update.mockResolvedValue({});
		await enrollCollector({ installKey: key, hostname: "browser:r1", kind: "browser" });
		expect(db.collectorDevice.create.mock.calls[0][0].data).toMatchObject({ kind: "browser", hostname: "browser:r1" });
	});

	it("reads a browser token as a browser", async () => {
		db.collectorDevice.findUnique.mockResolvedValue({
			id: "dev-b",
			databaseConfigId: "db-1",
			hostname: "browser:r1",
			kind: "browser",
			revokedAt: null,
			lastSeenAt: new Date(),
		});
		await expect(authenticateCollector(`${COLLECTOR_TOKEN_PREFIX}t`)).resolves.toMatchObject({ kind: "browser" });
	});
});

// SHIELD: the AI proxy (`shield360 proxy serve`) enrols as a device of its own kind.
describe("device kinds — AI proxy", () => {
	const key = `${INSTALL_KEY_PREFIX}abc`;

	it("accepts a proxy", () => {
		expect(parseEnrollInput({ installKey: key, hostname: "proxy-1", kind: "proxy" })?.kind).toBe("proxy");
	});

	it.each(["PROXY", "Proxy", "gateway", ["proxy"]])("still refuses kind %p", (kind) => {
		expect(parseEnrollInput({ installKey: key, hostname: "proxy-1", kind })).toBeNull();
	});

	it("stores the proxy kind with the device", async () => {
		db.collectorInstallKey.findUnique.mockResolvedValue({ id: "k1", databaseConfigId: "db-1", revokedAt: null, expiresAt: null });
		db.collectorDevice.create.mockResolvedValue({ id: "dev-p" });
		db.collectorInstallKey.update.mockResolvedValue({});
		await enrollCollector({ installKey: key, hostname: "proxy-1", kind: "proxy" });
		expect(db.collectorDevice.create.mock.calls[0][0].data).toMatchObject({ kind: "proxy", hostname: "proxy-1", databaseConfigId: "db-1" });
	});

	it("reads a proxy token as a proxy", async () => {
		db.collectorDevice.findUnique.mockResolvedValue({
			id: "dev-p",
			databaseConfigId: "db-1",
			hostname: "proxy-1",
			kind: "proxy",
			revokedAt: null,
			lastSeenAt: new Date(),
		});
		await expect(authenticateCollector(`${COLLECTOR_TOKEN_PREFIX}t`)).resolves.toEqual({
			id: "dev-p",
			databaseConfigId: "db-1",
			hostname: "proxy-1",
			kind: "proxy",
			username: "",
		});
	});
});

// SHIELD: the VS Code extension (ide/vscode) enrols as a device of its own kind.
describe("device kinds — IDE", () => {
	const key = `${INSTALL_KEY_PREFIX}abc`;

	it("accepts an ide, and refuses other spellings", () => {
		expect(parseEnrollInput({ installKey: key, hostname: "dev-laptop", kind: "ide" })?.kind).toBe("ide");
		for (const kind of ["IDE", "vscode", ["ide"]]) expect(parseEnrollInput({ installKey: key, hostname: "dev-laptop", kind })).toBeNull();
	});

	it("reads an ide token as an ide", async () => {
		db.collectorDevice.findUnique.mockResolvedValue({
			id: "dev-i",
			databaseConfigId: "db-1",
			hostname: "dev-laptop",
			kind: "ide",
			revokedAt: null,
			lastSeenAt: new Date(),
		});
		await expect(authenticateCollector(`${COLLECTOR_TOKEN_PREFIX}t`)).resolves.toMatchObject({ kind: "ide" });
	});
});
