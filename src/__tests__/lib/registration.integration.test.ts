/**
 * @jest-environment node
 */

// Bootstrap registration against a real PostgreSQL.
//
// Only one of several simultaneous first registrations may become owner. That
// rests on what PostgreSQL does with pg_advisory_xact_lock, so a mocked client
// cannot prove it; these run against a live database and are skipped without
// one. The database must have no users: point this at a throwaway database
// with the migrations applied (`npx prisma migrate deploy`).
//
//   SHIELD360_PG_TEST_URL=postgresql://... npx jest registration.integration

const url = process.env.SHIELD360_PG_TEST_URL;
if (url) process.env.DATABASE_URL = url;

const describeWithDb = url ? describe : describe.skip;

describeWithDb("registration against PostgreSQL", () => {
	// Imported lazily so DATABASE_URL is set before the client is created.
	let prisma: typeof import("@/lib/prisma").default;
	let registration: typeof import("@/lib/registration");
	const { runSeed } = require("../../../prisma/bootstrap-lib");

	const DOMAIN = `it-${Date.now()}.example.com`;
	const email = (name: string) => `${name}@${DOMAIN}`;

	beforeAll(async () => {
		prisma = (await import("@/lib/prisma")).default;
		registration = await import("@/lib/registration");
		const existing = await prisma.user.count();
		if (existing > 0) {
			throw new Error(
				`SHIELD360_PG_TEST_URL has ${existing} users; bootstrap needs an empty, throwaway database.`
			);
		}
	});

	afterAll(async () => {
		if (!prisma) return;
		const ours = await prisma.user.findMany({
			where: { email: { endsWith: `@${DOMAIN}` } },
			select: { id: true },
		});
		const ids = ours.map((u) => u.id);
		await prisma.organisation.deleteMany({ where: { createdByUserId: { in: ids } } });
		await prisma.user.deleteMany({ where: { id: { in: ids } } });
		await prisma.$disconnect();
	});

	it("makes exactly one of many simultaneous first registrations the owner", async () => {
		const racers = Array.from({ length: 12 }, (_, i) => email(`racer${i}`));
		const results = await Promise.allSettled(
			racers.map((address) =>
				registration.admitRegistration({ email: address, passwordHash: "x" })
			)
		);

		const owners = results.flatMap((r) =>
			r.status === "fulfilled" && r.value.bootstrap ? [r.value.user] : []
		);
		const refused = results.filter(
			(r) =>
				r.status === "rejected" &&
				(r.reason as Error).message === registration.REGISTRATION_CLOSED
		);

		expect(owners).toHaveLength(1);
		expect(refused).toHaveLength(racers.length - 1);
		expect(await prisma.user.count()).toBe(1);

		const org = await prisma.organisation.findUnique({
			where: { slug: "default" },
			include: { members: true },
		});
		expect(org?.createdByUserId).toBe(owners[0].id);
		expect(org?.members).toEqual([
			expect.objectContaining({ userId: owners[0].id, role: "owner" }),
		]);
	});

	it("refuses a later registration without an invitation", async () => {
		await expect(
			registration.admitRegistration({ email: email("stranger"), passwordHash: "x" })
		).rejects.toThrow(registration.REGISTRATION_CLOSED);
	});

	it("admits a later registration holding an invitation", async () => {
		const org = await prisma.organisation.findUniqueOrThrow({ where: { slug: "default" } });
		await prisma.organisationInvitedUser.create({
			data: {
				organisationId: org.id,
				email: email("invited"),
				invitedByUserId: org.createdByUserId,
			},
		});

		const { user, bootstrap } = await registration.admitRegistration({
			email: email("invited"),
			passwordHash: "x",
		});
		expect(bootstrap).toBe(false);
		expect(user.email).toBe(email("invited"));
	});

	it("leaves an existing administrator's password alone on the next seed", async () => {
		const owner = await prisma.user.findFirstOrThrow({
			where: { email: { endsWith: `@${DOMAIN}` }, hasCompletedOnboarding: true },
		});
		await runSeed(prisma, {
			env: {
				SHIELD360_ADMIN_EMAIL: owner.email,
				SHIELD360_ADMIN_PASSWORD: "Correct-Horse-Battery-9",
			},
			hashPassword: () => "overwritten",
			log: () => undefined,
		});
		const after = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } });
		expect(after.password).toBe(owner.password);
	});
});
