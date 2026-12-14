/**
 * @jest-environment node
 *
 * The seed's first administrator: created only from SHIELD360_ADMIN_EMAIL and
 * SHIELD360_ADMIN_PASSWORD, never with a default, never over an existing
 * account, and refused when the password is weak.
 */

const {
	ADMIN_MIN_PASSWORD_LENGTH,
	adminPasswordProblem,
	readAdminConfig,
	runSeed,
	usesLegacyDefaultPassword,
} = require("../../../prisma/bootstrap-lib");

const STRONG = "Correct-Horse-Battery-9";
// Assembled so the old published password is not a literal in the tree.
const OLD_DEFAULT = ["shield360", "user"].join("");

type Row = Record<string, any>;

/** An in-memory Prisma with just what runSeed and the workspace touch. */
function createDb(initial: { users?: Row[]; organisations?: Row[] } = {}) {
	const users: Row[] = [...(initial.users ?? [])];
	const organisations: Row[] = [...(initial.organisations ?? [])];
	const lockCalls: string[] = [];

	const client: Record<string, any> = {
		$executeRawUnsafe: jest.fn(async (sql: string) => {
			lockCalls.push(sql);
			return 1;
		}),
		user: {
			findUnique: jest.fn(async ({ where }: { where: Row }) =>
				users.find((u) => (where.email ? u.email === where.email : u.id === where.id)) ?? null
			),
			count: jest.fn(async () => users.length),
			create: jest.fn(async ({ data }: { data: Row }) => {
				const row = { id: `u${users.length + 1}`, ...data };
				users.push(row);
				return row;
			}),
			update: jest.fn(),
			upsert: jest.fn(),
		},
		organisation: {
			findUnique: jest.fn(async ({ where }: { where: Row }) =>
				organisations.find((o) => o.slug === where.slug) ?? null
			),
			upsert: jest.fn(async ({ where, create }: { where: Row; create: Row }) => {
				const found = organisations.find((o) => o.slug === where.slug);
				if (found) return found;
				const row = { id: `org${organisations.length + 1}`, ...create };
				organisations.push(row);
				return row;
			}),
		},
		organisationUser: { upsert: jest.fn(), update: jest.fn() },
		project: { upsert: jest.fn(async () => ({ id: "proj1" })) },
		projectEnvironment: { upsert: jest.fn() },
		databaseConfig: {
			findMany: jest.fn(async () => []),
			findFirst: jest.fn(async () => null),
			findUnique: jest.fn(async () => null),
			upsert: jest.fn(),
			update: jest.fn(),
			updateMany: jest.fn(),
		},
		databaseConfigUser: { findFirst: jest.fn(), findMany: jest.fn(async () => []), upsert: jest.fn() },
		connectorInstance: { upsert: jest.fn(), findMany: jest.fn(async () => []) },
		telemetrySourceBinding: { upsert: jest.fn(), findMany: jest.fn(async () => []) },
	};
	client.$transaction = jest.fn(async (fn: (tx: typeof client) => unknown) => fn(client));

	return { client, users, organisations, lockCalls };
}

const hashPassword = jest.fn((password: string) => `bcrypt(${password})`);
const quiet = () => undefined;

beforeEach(() => jest.clearAllMocks());

describe("adminPasswordProblem", () => {
	it(`requires at least ${ADMIN_MIN_PASSWORD_LENGTH} characters`, () => {
		expect(adminPasswordProblem("Short-1", "a@b.co")).toMatch(/at least 12/);
		expect(adminPasswordProblem(STRONG, "a@b.co")).toBeNull();
	});

	it("refuses the old published default and other well-known values", () => {
		expect(adminPasswordProblem(OLD_DEFAULT, "a@b.co")).not.toBeNull();
		expect(adminPasswordProblem(OLD_DEFAULT.toUpperCase(), "a@b.co")).not.toBeNull();
		expect(adminPasswordProblem("password1234", "a@b.co")).toMatch(/well-known/);
		expect(adminPasswordProblem("123456789012", "a@b.co")).toMatch(/well-known/);
	});

	it("refuses a repeated character and the email itself", () => {
		expect(adminPasswordProblem("aaaaaaaaaaaaaa", "a@b.co")).toMatch(/repeated/);
		expect(adminPasswordProblem("administrator@corp.example", "administrator@corp.example")).toMatch(
			/email/
		);
	});
});

describe("readAdminConfig", () => {
	it("is null when neither variable is set", () => {
		expect(readAdminConfig({})).toBeNull();
	});

	it("throws when only one of the pair is set", () => {
		expect(() => readAdminConfig({ SHIELD360_ADMIN_EMAIL: "a@b.co" })).toThrow(/Set both/);
		expect(() => readAdminConfig({ SHIELD360_ADMIN_PASSWORD: STRONG })).toThrow(/Set both/);
	});

	it("normalizes the email and returns the pair", () => {
		expect(
			readAdminConfig({ SHIELD360_ADMIN_EMAIL: " Admin@Example.COM ", SHIELD360_ADMIN_PASSWORD: STRONG })
		).toEqual({ email: "admin@example.com", password: STRONG });
	});

	it("throws on an invalid email", () => {
		expect(() =>
			readAdminConfig({ SHIELD360_ADMIN_EMAIL: "not-an-email", SHIELD360_ADMIN_PASSWORD: STRONG })
		).toThrow(/valid email/);
	});
});

describe("runSeed", () => {
	it("seeds no user at all when no administrator is configured", async () => {
		const db = createDb();
		const result = await runSeed(db.client, { env: {}, hashPassword, log: quiet });

		expect(result).toEqual({ owner: null });
		expect(db.users).toHaveLength(0);
		expect(db.client.user.create).not.toHaveBeenCalled();
		expect(db.client.user.upsert).not.toHaveBeenCalled();
		expect(db.organisations).toHaveLength(0);
	});

	it("refuses a weak administrator password and creates nothing", async () => {
		const db = createDb();
		await expect(
			runSeed(db.client, {
				env: { SHIELD360_ADMIN_EMAIL: "admin@example.com", SHIELD360_ADMIN_PASSWORD: OLD_DEFAULT },
				hashPassword,
				log: quiet,
			})
		).rejects.toThrow(/SHIELD360_ADMIN_PASSWORD/);
		expect(db.users).toHaveLength(0);
		expect(hashPassword).not.toHaveBeenCalled();
	});

	it("creates the configured administrator as owner, hashed, under the bootstrap lock", async () => {
		const db = createDb();
		const result = await runSeed(db.client, {
			env: { SHIELD360_ADMIN_EMAIL: "Admin@Example.com", SHIELD360_ADMIN_PASSWORD: STRONG },
			hashPassword,
			log: quiet,
		});

		expect(db.users).toEqual([
			expect.objectContaining({
				email: "admin@example.com",
				password: `bcrypt(${STRONG})`,
				hasCompletedOnboarding: true,
			}),
		]);
		expect(db.lockCalls).toEqual([expect.stringContaining("pg_advisory_xact_lock")]);
		expect(db.organisations).toEqual([
			expect.objectContaining({ slug: "default", createdByUserId: db.users[0].id }),
		]);
		expect(result).toEqual({ owner: db.users[0].id });
	});

	it("never overwrites an existing administrator's password", async () => {
		const existing = { id: "u1", email: "admin@example.com", password: "bcrypt(changed-since)" };
		const db = createDb({
			users: [existing],
			organisations: [{ id: "org1", slug: "default", createdByUserId: "u1" }],
		});

		await runSeed(db.client, {
			env: { SHIELD360_ADMIN_EMAIL: "admin@example.com", SHIELD360_ADMIN_PASSWORD: STRONG },
			hashPassword,
			log: quiet,
		});

		expect(db.users).toEqual([existing]);
		expect(db.users[0].password).toBe("bcrypt(changed-since)");
		expect(db.client.user.create).not.toHaveBeenCalled();
		expect(db.client.user.update).not.toHaveBeenCalled();
		expect(db.client.user.upsert).not.toHaveBeenCalled();
		expect(hashPassword).not.toHaveBeenCalled();
	});

	it("does not add a configured administrator once other users exist", async () => {
		const db = createDb({
			users: [{ id: "u1", email: "owner@example.com", password: "x" }],
			organisations: [{ id: "org1", slug: "default", createdByUserId: "u1" }],
		});
		const log = jest.fn();

		await runSeed(db.client, {
			env: { SHIELD360_ADMIN_EMAIL: "late@example.com", SHIELD360_ADMIN_PASSWORD: STRONG },
			hashPassword,
			log,
		});

		expect(db.users.map((u) => u.email)).toEqual(["owner@example.com"]);
		expect(log).toHaveBeenCalledWith(expect.stringMatching(/Invite it/));
	});

	it("keeps an upgraded install's workspace complete for its existing owner", async () => {
		const db = createDb({
			users: [{ id: "u1", email: "owner@example.com", password: "x" }],
			organisations: [{ id: "org1", slug: "default", createdByUserId: "u1" }],
		});

		const result = await runSeed(db.client, { env: {}, hashPassword, log: quiet });

		expect(result).toEqual({ owner: "u1" });
		expect(db.client.organisationUser.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { organisationId_userId: { organisationId: "org1", userId: "u1" } },
			})
		);
		expect(db.client.user.create).not.toHaveBeenCalled();
	});

	it("warns while the old default account still has its published password", async () => {
		const legacyHash = "$2a$10$TrIkgiKVO9lVU9r3YvNuyOV.zDpd8zpgrpW.gWBsBGwc721n/dvFq";
		const legacy = { id: "u1", email: "user@shield360.ai", password: legacyHash };
		expect(usesLegacyDefaultPassword(legacy)).toBe(true);
		expect(usesLegacyDefaultPassword({ ...legacy, password: "bcrypt(new)" })).toBe(false);

		const db = createDb({
			users: [legacy],
			organisations: [{ id: "org1", slug: "default", createdByUserId: "u1" }],
		});
		const log = jest.fn();
		await runSeed(db.client, { env: {}, hashPassword, log });
		expect(log).toHaveBeenCalledWith(expect.stringMatching(/WARNING/));
		// Warned about, not changed.
		expect(db.users[0].password).toBe(legacyHash);
	});
});
