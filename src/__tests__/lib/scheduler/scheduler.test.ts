/**
 * @jest-environment node
 */

jest.mock("@/lib/scheduler/store", () => ({
	claimDueJobs: jest.fn(),
	completeJob: jest.fn(),
}));
jest.mock("@/lib/scheduler/runner", () => ({
	runJob: jest.fn(),
}));

import { nextRunAfter, isValidSchedule } from "@/lib/scheduler/schedule";
import { jobEnvironment } from "@/lib/scheduler/runner";
import { currentRole, runsJobs, tick, WORKER_ID } from "@/lib/scheduler/worker";
import { claimDueJobs, completeJob } from "@/lib/scheduler/store";
import { runJob } from "@/lib/scheduler/runner";

/** A partial environment, as a test hands one over. */
const env = (vars: Record<string, string> = {}) => vars as unknown as NodeJS.ProcessEnv;

const { jobEnvironment: realJobEnvironment } = jest.requireActual(
	"@/lib/scheduler/runner"
) as { jobEnvironment: typeof jobEnvironment };

describe("when a schedule next fires", () => {
	it("finds the next quarter hour", () => {
		expect(
			nextRunAfter("*/15 * * * *", new Date("2026-09-18T10:07:00Z")).toISOString()
		).toBe("2026-09-18T10:15:00.000Z");
	});

	it("is strictly after the given moment, never equal to it", () => {
		expect(
			nextRunAfter("*/15 * * * *", new Date("2026-09-18T10:15:00Z")).toISOString()
		).toBe("2026-09-18T10:30:00.000Z");
	});

	// Every pod has to agree, whatever time zone its container was built in.
	it("reads schedules in UTC", () => {
		expect(nextRunAfter("0 3 * * *", new Date("2026-09-18T01:00:00Z")).toISOString()).toBe(
			"2026-09-18T03:00:00.000Z"
		);
	});

	it("crosses a month end correctly", () => {
		expect(nextRunAfter("0 0 1 * *", new Date("2026-09-30T23:59:00Z")).toISOString()).toBe(
			"2026-10-01T00:00:00.000Z"
		);
	});

	it("refuses what the old crontab would also have refused", () => {
		expect(isValidSchedule("not a schedule")).toBe(false);
		expect(() => nextRunAfter("61 * * * *", new Date())).toThrow(/valid schedule/);
	});
});

describe("what a pod does", () => {
	// A single container must keep doing what it always did: serve the UI and
	// run the jobs.
	it("serves and runs jobs by default", () => {
		expect(currentRole(env({}))).toBe("all");
		expect(runsJobs("all")).toBe(true);
	});

	it("runs jobs on a worker and not on a web pod", () => {
		expect(currentRole(env({ SHIELD360_ROLE: "worker" }))).toBe("worker");
		expect(runsJobs("worker")).toBe(true);
		expect(currentRole(env({ SHIELD360_ROLE: "web" }))).toBe("web");
		expect(runsJobs("web")).toBe(false);
	});

	it("treats anything unrecognised as the safe default", () => {
		expect(currentRole(env({ SHIELD360_ROLE: "banana" }))).toBe("all");
		expect(currentRole(env({ SHIELD360_ROLE: "WORKER" }))).toBe("worker");
	});

	it("identifies itself in a way an operator can read", () => {
		expect(WORKER_ID).toMatch(/^.+:\d+:[0-9a-f]{8}$/);
	});
});

describe("the environment a job runs with", () => {
	const job = {
		id: "pricing-1",
		schedule: "* * * * *",
		scriptPath: "/app/scripts/pricing/auto.js",
		envVars: { PRICING_CONFIG_ID: "cfg-1", API_URL: "http://localhost:3000" },
		logPath: "/tmp/x.log",
		nextRunAt: new Date(),
	};

	it("carries the job's own variables and its id", () => {
		const result = realJobEnvironment(job, env({}));
		expect(result.PRICING_CONFIG_ID).toBe("cfg-1");
		expect(result.CRON_ID).toBe("pricing-1");
	});

	// A dedicated worker serves no HTTP, so a job calling "localhost" would be
	// calling a pod with nothing listening.
	it("sends callbacks to the web service when one is named", () => {
		const result = realJobEnvironment(
			job,
			env({ SHIELD360_INTERNAL_API_URL: "http://shield360-web:3000" })
		);
		expect(result.API_URL).toBe("http://shield360-web:3000");
	});

	it("keeps the stored callback address on a single container", () => {
		expect(realJobEnvironment(job, env({})).API_URL).toBe("http://localhost:3000");
	});

	it("adds the cron secret from the worker, where it is never stored", () => {
		expect(realJobEnvironment(job, env({ CRON_JOB_SECRET: "s3" })).CRON_JOB_SECRET).toBe("s3");
		expect(realJobEnvironment(job, env({})).CRON_JOB_SECRET).toBeUndefined();
	});
});

describe("a tick", () => {
	beforeEach(() => jest.clearAllMocks());

	// Otherwise a slow job's lease lapses mid-run and a second worker starts it.
	it("refuses a timeout that could outlive the lease", async () => {
		await expect(tick({ leaseMs: 1000, timeoutMs: 1000 })).rejects.toThrow(/shorter/);
		expect(claimDueJobs).not.toHaveBeenCalled();
	});

	it("runs what it claimed and records each outcome", async () => {
		const jobs = [
			{ id: "a", schedule: "* * * * *", scriptPath: "/x", envVars: {}, logPath: "/l", nextRunAt: new Date() },
			{ id: "b", schedule: "* * * * *", scriptPath: "/y", envVars: {}, logPath: "/l", nextRunAt: new Date() },
		];
		(claimDueJobs as jest.Mock).mockResolvedValue(jobs);
		(runJob as jest.Mock)
			.mockResolvedValueOnce({ outcome: "ok" })
			.mockResolvedValueOnce({ outcome: "failed", error: "exited with 1" });
		(completeJob as jest.Mock).mockResolvedValue(true);

		expect(await tick()).toBe(2);
		expect(completeJob).toHaveBeenCalledWith(jobs[0], WORKER_ID, "ok", undefined);
		expect(completeJob).toHaveBeenCalledWith(jobs[1], WORKER_ID, "failed", "exited with 1");
	});

	it("does nothing when nothing is due", async () => {
		(claimDueJobs as jest.Mock).mockResolvedValue([]);
		expect(await tick()).toBe(0);
		expect(runJob).not.toHaveBeenCalled();
	});
});
