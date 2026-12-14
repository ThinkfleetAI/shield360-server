// SHIELD: connection codes for a browser extension installed by hand. A code
// is stored only as a hash, lives ten minutes, connects exactly one browser,
// and creates a browser device the same as the install key does.

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		collectorConnectCode: {
			create: jest.fn(),
			findUnique: jest.fn(),
			update: jest.fn(),
			updateMany: jest.fn(),
		},
		collectorDevice: { create: jest.fn() },
		$transaction: jest.fn(),
	},
}));

const mockReadOnly = jest.fn().mockResolvedValue(false);
jest.mock("@/lib/offboarding/lifecycle", () => ({
	isDatabaseConfigReadOnly: (...a: unknown[]) => mockReadOnly(...a),
}));

import prisma from "@/lib/prisma";
import {
	CODE_TTL_MS,
	createConnectCode,
	newConnectCode,
	normalizeConnectCode,
	parseConnectInput,
	redeemConnectCode,
} from "@/lib/platform/collector/connect-code";
import { COLLECTOR_TOKEN_PREFIX, hashSecret } from "@/lib/platform/collector/enrollment";

const db = prisma as unknown as {
	collectorConnectCode: Record<string, jest.Mock>;
	collectorDevice: Record<string, jest.Mock>;
	$transaction: jest.Mock;
};

const INPUT = { code: "K7QM4-XP2RB", hostname: "browser:r1", username: "ada@example.com", osType: "chrome", collectorVersion: "extension/0.1.1" };

function row(overrides: Record<string, unknown> = {}) {
	return {
		id: "cc-1",
		codeHash: hashSecret(INPUT.code),
		databaseConfigId: "db-1",
		createdByUserId: "u-1",
		expiresAt: new Date(Date.now() + 60_000),
		usedAt: null,
		deviceId: null,
		...overrides,
	};
}

beforeEach(() => {
	jest.clearAllMocks();
	mockReadOnly.mockResolvedValue(false);
	db.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(prisma));
	db.collectorConnectCode.updateMany.mockResolvedValue({ count: 1 });
	db.collectorDevice.create.mockResolvedValue({ id: "dev-1" });
});

describe("codes", () => {
	it("are ten characters from Crockford's alphabet, grouped in fives", () => {
		for (let i = 0; i < 50; i++) expect(newConnectCode()).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
	});

	it("read what people type: lower case, spaces, no dash, and I/L/O for 1/1/0", () => {
		expect(normalizeConnectCode("k7qm4 xp2rb")).toBe("K7QM4-XP2RB");
		expect(normalizeConnectCode("K7QM4XP2RB")).toBe("K7QM4-XP2RB");
		expect(normalizeConnectCode("abcde-fghil")).toBe("ABCDE-FGH11");
		expect(normalizeConnectCode("ooooo-00000")).toBe("00000-00000");
	});

	it.each([undefined, 42, "", "SHORT", "K7QM4-XP2RBX", "K7QM4-XP2R!", "K7QM4-XP2RU"])("refuse %p", (value) => {
		expect(normalizeConnectCode(value)).toBeNull();
	});
});

describe("createConnectCode", () => {
	it("stores only the hash, and the code expires in ten minutes", async () => {
		const before = Date.now();
		const { code, expiresAt } = await createConnectCode({ databaseConfigId: "db-1", userId: "u-1" });
		const data = db.collectorConnectCode.create.mock.calls[0][0].data;
		expect(data).toEqual({ codeHash: hashSecret(code), databaseConfigId: "db-1", createdByUserId: "u-1", expiresAt });
		expect(JSON.stringify(data)).not.toContain(code);
		expect(expiresAt.getTime() - before).toBeGreaterThanOrEqual(CODE_TTL_MS);
		expect(expiresAt.getTime() - before).toBeLessThan(CODE_TTL_MS + 5_000);
	});
});

describe("parseConnectInput", () => {
	it("needs a code and a hostname, and normalizes the code", () => {
		expect(parseConnectInput({ ...INPUT, code: "k7qm4xp2rb" })?.code).toBe("K7QM4-XP2RB");
		expect(parseConnectInput({ ...INPUT, hostname: " " })).toBeNull();
		expect(parseConnectInput({ ...INPUT, code: "nope" })).toBeNull();
		expect(parseConnectInput(null)).toBeNull();
		expect(parseConnectInput([INPUT])).toBeNull();
	});

	it("reads the kind: browser by default, ide for the VS Code extension, nothing else", () => {
		expect(parseConnectInput(INPUT)?.kind).toBe("browser");
		expect(parseConnectInput({ ...INPUT, kind: "ide" })?.kind).toBe("ide");
		expect(parseConnectInput({ ...INPUT, kind: "machine" })).toBeNull();
		expect(parseConnectInput({ ...INPUT, kind: "proxy" })).toBeNull();
		expect(parseConnectInput({ ...INPUT, kind: 1 })).toBeNull();
	});
});

describe("redeemConnectCode", () => {
	it("creates a browser device in the code's environment and returns its token", async () => {
		db.collectorConnectCode.findUnique.mockResolvedValue(row());
		const result = await redeemConnectCode(INPUT);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.token.startsWith(COLLECTOR_TOKEN_PREFIX)).toBe(true);
		expect(db.collectorConnectCode.findUnique).toHaveBeenCalledWith({ where: { codeHash: hashSecret(INPUT.code) } });
		const device = db.collectorDevice.create.mock.calls[0][0].data;
		expect(device).toMatchObject({ databaseConfigId: "db-1", kind: "browser", hostname: "browser:r1", username: "ada@example.com" });
		expect(device.tokenHash).toBe(hashSecret(result.token));
		expect(db.collectorConnectCode.update).toHaveBeenCalledWith({ where: { id: "cc-1" }, data: { deviceId: "dev-1" } });
	});

	it("records an ide device when the VS Code extension redeems the code", async () => {
		db.collectorConnectCode.findUnique.mockResolvedValue(row());
		const result = await redeemConnectCode({ ...INPUT, kind: "ide", hostname: "dev-laptop", osType: "darwin" });
		expect(result.ok).toBe(true);
		expect(db.collectorDevice.create.mock.calls[0][0].data).toMatchObject({ kind: "ide", hostname: "dev-laptop" });
	});

	it("claims the code before creating anything, and only if it is still unused and unexpired", async () => {
		db.collectorConnectCode.findUnique.mockResolvedValue(row());
		await redeemConnectCode(INPUT);
		const claim = db.collectorConnectCode.updateMany.mock.calls[0][0];
		expect(claim.where).toMatchObject({ id: "cc-1", usedAt: null, expiresAt: { gt: expect.any(Date) } });
		expect(db.collectorConnectCode.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
			db.collectorDevice.create.mock.invocationCallOrder[0]
		);
	});

	it("gives a second browser racing with the same code nothing", async () => {
		db.collectorConnectCode.findUnique.mockResolvedValue(row());
		db.collectorConnectCode.updateMany.mockResolvedValue({ count: 0 });
		expect(await redeemConnectCode(INPUT)).toEqual({ ok: false, reason: "used" });
		expect(db.collectorDevice.create).not.toHaveBeenCalled();
	});

	it("refuses an unknown, used or expired code", async () => {
		db.collectorConnectCode.findUnique.mockResolvedValue(null);
		expect(await redeemConnectCode(INPUT)).toEqual({ ok: false, reason: "invalid" });
		db.collectorConnectCode.findUnique.mockResolvedValue(row({ usedAt: new Date() }));
		expect(await redeemConnectCode(INPUT)).toEqual({ ok: false, reason: "used" });
		db.collectorConnectCode.findUnique.mockResolvedValue(row({ expiresAt: new Date(Date.now() - 1) }));
		expect(await redeemConnectCode(INPUT)).toEqual({ ok: false, reason: "expired" });
		expect(db.collectorDevice.create).not.toHaveBeenCalled();
	});

	it("connects no browser to a closing organization", async () => {
		db.collectorConnectCode.findUnique.mockResolvedValue(row());
		mockReadOnly.mockResolvedValue(true);
		expect(await redeemConnectCode(INPUT)).toEqual({ ok: false, reason: "closed" });
		expect(mockReadOnly).toHaveBeenCalledWith("db-1");
		expect(db.collectorDevice.create).not.toHaveBeenCalled();
	});
});
