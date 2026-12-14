/**
 * @jest-environment node
 */

// Who may register on an installation that owns its own users: the first
// account becomes the owner, and after that only an invited email may.
//
// The database here is in memory. Its $transaction runs one callback at a
// time, as the advisory lock makes PostgreSQL do, so the concurrency test
// checks that the decision and the insert share one locked transaction. The
// same property against a real PostgreSQL is in
// registration.integration.test.ts.

type Row = { id: string; email: string; password: string | null; hasCompletedOnboarding: boolean };

const state = {
	users: [] as Row[],
	invitations: [] as { id: string; email: string }[],
	lockCalls: [] as string[],
};

// Yield between reads and writes so unsynchronised callers would interleave.
const tick = () => new Promise((resolve) => setImmediate(resolve));

const tx = {
	$executeRawUnsafe: jest.fn(async (sql: string) => {
		state.lockCalls.push(sql);
		return 1;
	}),
	user: {
		findUnique: jest.fn(async ({ where }: { where: { email: string } }) => {
			await tick();
			return state.users.find((u) => u.email === where.email) ?? null;
		}),
		findFirst: jest.fn(async () => {
			await tick();
			return state.users[0] ? { id: state.users[0].id } : null;
		}),
		create: jest.fn(async ({ data }: { data: Omit<Row, "id"> }) => {
			await tick();
			const row = { id: `u${state.users.length + 1}`, ...data };
			state.users.push(row);
			return row;
		}),
	},
	organisationInvitedUser: {
		findFirst: jest.fn(async ({ where }: { where: { email: { equals: string } } }) => {
			await tick();
			const email = where.email.equals.toLowerCase();
			return state.invitations.find((i) => i.email.toLowerCase() === email) ?? null;
		}),
	},
};

let queue: Promise<unknown> = Promise.resolve();
const fakePrisma = {
	...tx,
	$transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) => {
		const run = queue.then(() => fn(tx));
		queue = run.catch(() => undefined);
		return run;
	}),
};

// Getters: jest.mock is hoisted above these declarations, so the factories
// must not read them until the module under test is first used.
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fakePrisma;
	},
}));

const ensureOwnerWorkspace = jest.fn(async () => ({}));
jest.mock("../../../prisma/bootstrap-lib", () => ({
	...jest.requireActual("../../../prisma/bootstrap-lib"),
	ensureOwnerWorkspace: (...args: unknown[]) => ensureOwnerWorkspace(...(args as [])),
}));

import {
	admitRegistration,
	mayCreateFederatedAccount,
	registrationMode,
	REGISTRATION_CLOSED,
} from "@/lib/registration";

const hash = "hashed";

beforeEach(() => {
	state.users = [];
	state.invitations = [];
	state.lockCalls = [];
	queue = Promise.resolve();
	jest.clearAllMocks();
	delete process.env.SHIELD360_OPEN_REGISTRATION;
});

describe("admitRegistration", () => {
	it("makes the first registration the owner of the default workspace", async () => {
		const { user, bootstrap } = await admitRegistration({ email: "first@example.com", passwordHash: hash });

		expect(bootstrap).toBe(true);
		expect(user).toMatchObject({ email: "first@example.com", hasCompletedOnboarding: true });
		expect(ensureOwnerWorkspace).toHaveBeenCalledWith(tx, user.id);
		expect(state.lockCalls).toEqual([expect.stringContaining("pg_advisory_xact_lock")]);
	});

	it("refuses a second registration without an invitation", async () => {
		await admitRegistration({ email: "first@example.com", passwordHash: hash });

		await expect(
			admitRegistration({ email: "stranger@example.com", passwordHash: hash })
		).rejects.toThrow(REGISTRATION_CLOSED);
		expect(state.users.map((u) => u.email)).toEqual(["first@example.com"]);
		expect(ensureOwnerWorkspace).toHaveBeenCalledTimes(1);
	});

	it("admits an invited email, as a member rather than an owner", async () => {
		await admitRegistration({ email: "first@example.com", passwordHash: hash });
		state.invitations.push({ id: "inv1", email: "Invited@Example.com" });

		const { user, bootstrap } = await admitRegistration({
			email: "invited@example.com",
			passwordHash: hash,
		});

		expect(bootstrap).toBe(false);
		expect(user).toMatchObject({ email: "invited@example.com", hasCompletedOnboarding: false });
		expect(ensureOwnerWorkspace).toHaveBeenCalledTimes(1);
	});

	it("admits anybody when SHIELD360_OPEN_REGISTRATION=true", async () => {
		await admitRegistration({ email: "first@example.com", passwordHash: hash });
		process.env.SHIELD360_OPEN_REGISTRATION = "true";

		const { bootstrap } = await admitRegistration({ email: "anyone@example.com", passwordHash: hash });
		expect(bootstrap).toBe(false);
	});

	it("treats anything but the exact string true as closed", async () => {
		await admitRegistration({ email: "first@example.com", passwordHash: hash });
		process.env.SHIELD360_OPEN_REGISTRATION = "1";

		await expect(
			admitRegistration({ email: "anyone@example.com", passwordHash: hash })
		).rejects.toThrow(REGISTRATION_CLOSED);
	});

	it("refuses an email that already has an account", async () => {
		await admitRegistration({ email: "first@example.com", passwordHash: hash });
		await expect(
			admitRegistration({ email: "first@example.com", passwordHash: hash })
		).rejects.toThrow("User already exists");
	});

	it("lets exactly one of many simultaneous first registrations become owner", async () => {
		const emails = Array.from({ length: 8 }, (_, i) => `racer${i}@example.com`);
		const results = await Promise.allSettled(
			emails.map((email) => admitRegistration({ email, passwordHash: hash }))
		);

		const owners = results.filter(
			(r) => r.status === "fulfilled" && r.value.bootstrap
		);
		const refused = results.filter(
			(r) => r.status === "rejected" && (r.reason as Error).message === REGISTRATION_CLOSED
		);
		expect(owners).toHaveLength(1);
		expect(refused).toHaveLength(emails.length - 1);
		expect(state.users).toHaveLength(1);
		expect(ensureOwnerWorkspace).toHaveBeenCalledTimes(1);
	});
});

describe("registrationMode", () => {
	it("is bootstrap with no users, invitation after", async () => {
		await expect(registrationMode()).resolves.toBe("bootstrap");
		await admitRegistration({ email: "first@example.com", passwordHash: hash });
		await expect(registrationMode()).resolves.toBe("invitation");
	});

	it("is open when SHIELD360_OPEN_REGISTRATION=true", async () => {
		process.env.SHIELD360_OPEN_REGISTRATION = "true";
		await expect(registrationMode()).resolves.toBe("open");
	});
});

describe("mayCreateFederatedAccount", () => {
	it("admits only invited emails for Google and GitHub sign-up", async () => {
		state.invitations.push({ id: "inv1", email: "invited@example.com" });
		await expect(mayCreateFederatedAccount("Invited@Example.com")).resolves.toBe(true);
		await expect(mayCreateFederatedAccount("stranger@example.com")).resolves.toBe(false);
	});

	it("does not bootstrap an owner through a federated provider", async () => {
		// No users at all: the owner must come from the admin variables or
		// the password form, which attach the default organisation.
		await expect(mayCreateFederatedAccount("first@example.com")).resolves.toBe(false);
	});

	it("admits anybody when SHIELD360_OPEN_REGISTRATION=true", async () => {
		process.env.SHIELD360_OPEN_REGISTRATION = "true";
		await expect(mayCreateFederatedAccount("anyone@example.com")).resolves.toBe(true);
	});
});
