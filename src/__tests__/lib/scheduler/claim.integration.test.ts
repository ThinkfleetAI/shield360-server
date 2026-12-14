/**
 * @jest-environment node
 */

// The claim, against a real PostgreSQL.
//
// This is the property the whole scheduler exists for: with many pods looking
// at once, each due job runs exactly once. It depends on what the database
// actually does with FOR UPDATE SKIP LOCKED, so a mocked client cannot prove
// it — these run against a live database and are skipped without one.
//
//   SHIELD360_PG_TEST_URL=postgresql://... npx jest claim.integration

const url = process.env.SHIELD360_PG_TEST_URL;
if (url) process.env.DATABASE_URL = url;

const describeWithDb = url ? describe : describe.skip;

describeWithDb("claiming scheduled jobs", () => {
	// Imported lazily so DATABASE_URL is set before the client is created.
	let prisma: typeof import("@/lib/prisma").default;
	let store: typeof import("@/lib/scheduler/store");

	const PREFIX = `it-${Date.now()}-`;

	beforeAll(async () => {
		prisma = (await import("@/lib/prisma")).default;
		store = await import("@/lib/scheduler/store");
	});

	afterEach(async () => {
		await prisma.scheduledJob.deleteMany({ where: { id: { startsWith: PREFIX } } });
	});

	afterAll(async () => {
		await prisma.$disconnect();
	});

	/** Jobs that are due right now. */
	async function seedDue(count: number) {
		const past = new Date(Date.now() - 60_000);
		await prisma.scheduledJob.createMany({
			data: Array.from({ length: count }, (_, i) => ({
				id: `${PREFIX}${i}`,
				schedule: "*/5 * * * *",
				scriptPath: "/bin/true",
				logPath: "/tmp/it.log",
				nextRunAt: past,
			})),
		});
	}

	const ours = <T extends { id: string }>(jobs: T[]): T[] =>
		jobs.filter((j) => j.id.startsWith(PREFIX));

	it("hands each due job to exactly one of many concurrent workers", async () => {
		await seedDue(40);

		// Twenty pods, all looking at once.
		const results = await Promise.all(
			Array.from({ length: 20 }, (_, w) => store.claimDueJobs(`worker-${w}`, 60_000, 40))
		);

		const claimedIds = results.flatMap((jobs) => ours(jobs).map((j) => j.id));
		// Every job claimed…
		expect(new Set(claimedIds).size).toBe(40);
		// …and none claimed twice.
		expect(claimedIds.length).toBe(40);
	});

	it("does not hand a claimed job to anyone else while the lease holds", async () => {
		await seedDue(3);
		const first = ours(await store.claimDueJobs("worker-a", 60_000));
		const second = ours(await store.claimDueJobs("worker-b", 60_000));
		expect(first).toHaveLength(3);
		expect(second).toHaveLength(0);
	});

	// A worker that dies mid-job must not hold the job forever.
	it("hands a job to another worker once the lease lapses", async () => {
		await seedDue(1);
		expect(ours(await store.claimDueJobs("worker-dead", 1))).toHaveLength(1);
		await new Promise((resolve) => setTimeout(resolve, 50));

		const reclaimed = ours(await store.claimDueJobs("worker-alive", 60_000));
		expect(reclaimed).toHaveLength(1);
	});

	it("schedules the next run and releases the claim on completion", async () => {
		await seedDue(1);
		const [job] = ours(await store.claimDueJobs("worker-a", 60_000));
		const recorded = await store.completeJob(job, "worker-a", "ok");
		expect(recorded).toBe(true);

		const row = await prisma.scheduledJob.findUnique({ where: { id: job.id } });
		expect(row?.lockedBy).toBeNull();
		expect(row?.lastStatus).toBe("ok");
		expect(row!.nextRunAt.getTime()).toBeGreaterThan(Date.now());
		// Not due again, so nobody claims it.
		expect(ours(await store.claimDueJobs("worker-b", 60_000))).toHaveLength(0);
	});

	// A worker whose lease lapsed, and whose job someone else then claimed, must
	// not overwrite the other worker's claim when it finally finishes.
	it("ignores a completion from a worker that lost its claim", async () => {
		await seedDue(1);
		const [stale] = ours(await store.claimDueJobs("worker-slow", 1));
		await new Promise((resolve) => setTimeout(resolve, 50));
		ours(await store.claimDueJobs("worker-fast", 60_000));

		expect(await store.completeJob(stale, "worker-slow", "ok")).toBe(false);
		const row = await prisma.scheduledJob.findUnique({ where: { id: stale.id } });
		expect(row?.lockedBy).toBe("worker-fast");
	});

	it("never stores the cron secret with a job", async () => {
		await store.upsertJob({
			id: `${PREFIX}secret`,
			schedule: "0 * * * *",
			scriptPath: "/bin/true",
			logPath: "/tmp/it.log",
			envVars: { CRON_JOB_SECRET: "must-not-persist", API_URL: "http://x" },
		});
		const row = await prisma.scheduledJob.findUnique({ where: { id: `${PREFIX}secret` } });
		expect(row?.envVars).not.toContain("must-not-persist");
		expect(JSON.parse(row!.envVars)).toEqual({ API_URL: "http://x" });
	});

	// Every pod re-registers every job at startup. That must not keep pushing
	// a job's next run into the future, or a job due in a minute would never
	// fire in a deployment that restarts often.
	it("leaves the next run alone when a job is re-registered unchanged", async () => {
		const job = {
			id: `${PREFIX}steady`,
			schedule: "0 3 * * *",
			scriptPath: "/bin/true",
			logPath: "/tmp/it.log",
		};
		await store.upsertJob(job, new Date("2026-09-18T01:00:00Z"));
		const before = await prisma.scheduledJob.findUnique({ where: { id: job.id } });

		await store.upsertJob(job, new Date("2026-09-18T02:59:00Z"));
		const after = await prisma.scheduledJob.findUnique({ where: { id: job.id } });
		expect(after!.nextRunAt.getTime()).toBe(before!.nextRunAt.getTime());

		// A changed schedule does reset it.
		await store.upsertJob({ ...job, schedule: "30 3 * * *" }, new Date("2026-09-18T02:59:00Z"));
		const changed = await prisma.scheduledJob.findUnique({ where: { id: job.id } });
		expect(changed!.nextRunAt.toISOString()).toBe("2026-09-18T03:30:00.000Z");
	});
});

export {};
