// An in-memory DatabaseConfig table that understands the filters the backfill uses.
type Row = { id: string; password: string | null };
let rows: Row[] = [];
let beforeUpdate: ((row: Row) => void) | null = null;

function matches(row: Row, where: any): boolean {
	if (!where) return true;
	if (where.AND) return where.AND.every((clause: any) => matches(row, clause));
	if (where.NOT) return !matches(row, where.NOT);
	if (where.id !== undefined) {
		if (typeof where.id === "string" && row.id !== where.id) return false;
		if (where.id?.gt !== undefined && !(row.id > where.id.gt)) return false;
	}
	if (where.password !== undefined) {
		const p = where.password;
		if (p === null || typeof p === "string") {
			if (row.password !== p) return false;
		} else {
			if ("not" in p && row.password === p.not) return false;
			if (p.startsWith !== undefined && !(row.password ?? "").startsWith(p.startsWith)) return false;
		}
	}
	return true;
}

const findMany = jest.fn(async ({ where, take, orderBy }: any) => {
	expect(orderBy).toEqual({ id: "asc" });
	return rows
		.filter((row) => matches(row, where))
		.sort((a, b) => (a.id < b.id ? -1 : 1))
		.slice(0, take)
		.map((row) => ({ ...row }));
});
const updateMany = jest.fn(async ({ where, data }: any) => {
	const row = rows.find((r) => r.id === where.id);
	if (row && beforeUpdate) beforeUpdate(row);
	if (!row || !matches(row, where)) return { count: 0 };
	row.password = data.password;
	return { count: 1 };
});

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { databaseConfig: { findMany: (a: any) => findMany(a), updateMany: (a: any) => updateMany(a) } },
}));

import { encryptLegacyDatabaseConfigPasswords } from "@/lib/tenancy/db-config-password-backfill";
import { openDatabaseConfigPassword, sealDatabaseConfigPassword } from "@/lib/tenancy/db-config-password";

const ORIGINAL_ENV = process.env;

beforeEach(() => {
	process.env = { ...ORIGINAL_ENV, SHIELD360_VAULT_ENCRYPTION_KEY: "backfill-key" };
	delete process.env.NEXTAUTH_SECRET;
	jest.clearAllMocks();
	beforeUpdate = null;
});

afterAll(() => {
	process.env = ORIGINAL_ENV;
});

describe("encryptLegacyDatabaseConfigPasswords", () => {
	it("encrypts plaintext rows in batches and leaves encrypted, empty and null rows alone", async () => {
		const alreadySealed = sealDatabaseConfigPassword("already");
		rows = [
			{ id: "a", password: "plain-a" },
			{ id: "b", password: alreadySealed },
			{ id: "c", password: null },
			{ id: "d", password: "" },
			{ id: "e", password: "plain-e" },
			{ id: "f", password: "plain-f" },
		];
		const lines: string[] = [];
		const summary = await encryptLegacyDatabaseConfigPasswords({ batchSize: 2, log: (m) => lines.push(m) });

		expect(summary).toEqual({ ran: true, scanned: 3, encrypted: 3, skipped: 0, failed: 0 });
		expect(findMany.mock.calls.length).toBeGreaterThanOrEqual(2);
		for (const id of ["a", "e", "f"]) {
			const row = rows.find((r) => r.id === id)!;
			expect(row.password).toMatch(/^enc:v1:/);
			expect(openDatabaseConfigPassword(row.password)).toBe(`plain-${id}`);
		}
		expect(rows.find((r) => r.id === "b")!.password).toBe(alreadySealed);
		expect(rows.find((r) => r.id === "c")!.password).toBeNull();
		expect(rows.find((r) => r.id === "d")!.password).toBe("");

		// Counts only: never a password, plaintext or sealed.
		const logged = lines.join("\n");
		expect(logged).toMatch(/3 encrypted/);
		for (const row of rows) if (row.password) expect(logged).not.toContain(row.password);
		expect(logged).not.toContain("plain-");
	});

	it("is idempotent: a second run finds nothing to do", async () => {
		rows = [{ id: "a", password: "plain-a" }];
		await encryptLegacyDatabaseConfigPasswords({ log: () => undefined });
		const sealed = rows[0].password;
		updateMany.mockClear();

		const second = await encryptLegacyDatabaseConfigPasswords({ log: () => undefined });
		expect(second).toEqual({ ran: true, scanned: 0, encrypted: 0, skipped: 0, failed: 0 });
		expect(updateMany).not.toHaveBeenCalled();
		expect(rows[0].password).toBe(sealed);
	});

	it("never overwrites a password changed between the read and the write", async () => {
		rows = [{ id: "a", password: "plain-a" }];
		const savedFromUi = sealDatabaseConfigPassword("new-from-ui");
		beforeUpdate = (row) => {
			row.password = savedFromUi;
		};
		const summary = await encryptLegacyDatabaseConfigPasswords({ log: () => undefined });
		expect(summary).toMatchObject({ encrypted: 0, skipped: 1 });
		expect(rows[0].password).toBe(savedFromUi);
		expect(updateMany).toHaveBeenCalledWith({
			where: { id: "a", password: "plain-a" },
			data: { password: expect.stringMatching(/^enc:v1:/) },
		});
	});

	it("counts a failed write without logging the error", async () => {
		rows = [{ id: "a", password: "plain-a" }, { id: "b", password: "plain-b" }];
		updateMany.mockImplementationOnce(async () => {
			throw new Error("write failed for plain-a");
		});
		const lines: string[] = [];
		const summary = await encryptLegacyDatabaseConfigPasswords({ log: (m) => lines.push(m) });
		expect(summary).toMatchObject({ scanned: 2, encrypted: 1, failed: 1 });
		expect(lines.join("\n")).not.toContain("plain-a");
	});

	it("changes nothing, and says so, when no encryption key is configured", async () => {
		delete process.env.SHIELD360_VAULT_ENCRYPTION_KEY;
		rows = [{ id: "a", password: "plain-a" }];
		const lines: string[] = [];
		const summary = await encryptLegacyDatabaseConfigPasswords({ log: (m) => lines.push(m) });
		expect(summary.ran).toBe(false);
		expect(rows[0].password).toBe("plain-a");
		expect(findMany).not.toHaveBeenCalled();
		expect(lines.join("\n")).toMatch(/no encryption key/);
	});
});
