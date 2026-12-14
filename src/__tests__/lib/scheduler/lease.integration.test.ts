/**
 * @jest-environment node
 */

// Leases, against a real PostgreSQL — the property depends on what the
// database does with a conditional upsert under contention, which a mock
// cannot show. Skipped without a database.
//
//   SHIELD360_PG_TEST_URL=postgresql://... npx jest lease.integration

const url = process.env.SHIELD360_PG_TEST_URL;
if (url) process.env.DATABASE_URL = url;

const describeWithDb = url ? describe : describe.skip;

describeWithDb("leases", () => {
	let prisma: typeof import("@/lib/prisma").default;
	let lease: typeof import("@/lib/scheduler/lease");

	const name = () => `it-lease-${Date.now()}-${Math.random().toString(36).slice(2)}`;

	beforeAll(async () => {
		prisma = (await import("@/lib/prisma")).default;
		lease = await import("@/lib/scheduler/lease");
	});

	afterAll(async () => {
		await prisma.lease.deleteMany({ where: { name: { startsWith: "it-lease-" } } });
		await prisma.$disconnect();
	});

	it("goes to exactly one of many pods racing for it", async () => {
		const n = name();
		const results = await Promise.all(
			Array.from({ length: 20 }, (_, i) => lease.acquireLease(n, 60_000, `pod-${i}`))
		);
		expect(results.filter(Boolean)).toHaveLength(1);
	});

	it("can be renewed by its holder and not taken by anyone else", async () => {
		const n = name();
		expect(await lease.acquireLease(n, 60_000, "pod-a")).toBe(true);
		expect(await lease.acquireLease(n, 60_000, "pod-a")).toBe(true);
		expect(await lease.acquireLease(n, 60_000, "pod-b")).toBe(false);
	});

	// A pod that dies mid-task must not hold the task forever.
	it("can be taken over once it lapses", async () => {
		const n = name();
		expect(await lease.acquireLease(n, 1, "pod-dead")).toBe(true);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(await lease.acquireLease(n, 60_000, "pod-alive")).toBe(true);
	});

	it("runs a task on one pod only when several try at once", async () => {
		const n = name();
		let runs = 0;
		const task = async () => {
			runs += 1;
			await new Promise((resolve) => setTimeout(resolve, 100));
			return "done";
		};

		// withLease uses this process's worker id, so the race is simulated by
		// taking the lease as another pod first and then trying.
		expect(await lease.acquireLease(n, 60_000, "other-pod")).toBe(true);
		const outcome = await lease.withLease(n, 60_000, task);

		expect(outcome).toEqual({ ran: false, heldBy: "other-pod" });
		expect(runs).toBe(0);
	});

	it("runs the task and gives the lease back afterwards", async () => {
		const n = name();
		const outcome = await lease.withLease(n, 60_000, async () => 42);
		expect(outcome).toEqual({ ran: true, result: 42 });
		expect(await prisma.lease.findUnique({ where: { name: n } })).toBeNull();
	});

	it("gives the lease back even when the task throws", async () => {
		const n = name();
		await expect(
			lease.withLease(n, 60_000, async () => {
				throw new Error("boom");
			})
		).rejects.toThrow("boom");
		expect(await prisma.lease.findUnique({ where: { name: n } })).toBeNull();
	});
});

export {};
