/**
 * @jest-environment node
 *
 * SHIELD: the environment's crumb secret is shared by Edge and the host
 * agents. A host can make it before anyone set Edge honeypots: that row is
 * "never set" for Edge (it keeps following its file) and the console, and
 * the first save keeps the secret.
 */
const mockRows: Record<string, any>[] = [];
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		edgeHoneypotSettings: {
			findUnique: jest.fn(async ({ where }: any) => mockRows.find((r) => r.databaseConfigId === where.databaseConfigId) ?? null),
			create: jest.fn(async ({ data }: any) => {
				if (mockRows.some((r) => r.databaseConfigId === data.databaseConfigId)) throw Object.assign(new Error("dup"), { code: "P2002" });
				const row = { enabled: false, mode: "monitor", secret: "", updatedByUserId: null, ...data };
				mockRows.push(row);
				return row;
			}),
			updateMany: jest.fn(async ({ where, data }: any) => {
				const rows = mockRows.filter((r) => r.databaseConfigId === where.databaseConfigId && r.secret === where.secret);
				for (const r of rows) Object.assign(r, data);
				return { count: rows.length };
			}),
			upsert: jest.fn(async ({ where, create, update }: any) => {
				const row = mockRows.find((r) => r.databaseConfigId === where.databaseConfigId);
				if (row) Object.assign(row, update);
				else mockRows.push({ ...create });
			}),
		},
	},
}));
jest.mock("@/utils/crypto", () => ({ encryptValue: (v: string) => `enc:${v}`, decryptValue: (v: string) => v.replace(/^enc:/, "") }));

import { crumbSecretFor, edgeHoneypotsFor, getHoneypotSettings, saveHoneypotSettings } from "@/lib/platform/edge/honeypots-store";

describe("crumb secret", () => {
	beforeEach(() => mockRows.splice(0));

	it("is made once by a host and left out of Edge's policy until a person saves", async () => {
		const a = await crumbSecretFor("db1");
		expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(await crumbSecretFor("db1")).toBe(a);
		expect(await getHoneypotSettings("db1")).toBeNull();
		expect(await edgeHoneypotsFor("db1")).toBeUndefined();
		await saveHoneypotSettings("db1", "u1", { enabled: true, mode: "block" });
		expect(await edgeHoneypotsFor("db1")).toMatchObject({ enabled: true, secret: a });
		expect(await getHoneypotSettings("db1")).toEqual({ enabled: true, mode: "block" });
	});

	it("is the one Edge already has", async () => {
		await saveHoneypotSettings("db2", "u1", { enabled: true, mode: "monitor" });
		const edge = (await edgeHoneypotsFor("db2"))!.secret;
		expect(await crumbSecretFor("db2")).toBe(edge);
	});

	it("fills a row whose secret is empty", async () => {
		mockRows.push({ databaseConfigId: "db3", enabled: false, mode: "monitor", secret: "", updatedByUserId: "u1" });
		expect(await crumbSecretFor("db3")).toMatch(/^[A-Za-z0-9_-]{43}$/);
	});
});
