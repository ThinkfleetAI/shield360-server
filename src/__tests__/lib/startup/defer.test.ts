/** @jest-environment node */
import { deferStartupWork, runsStartupMigrations, startupDelayMs } from "@/lib/startup/defer";

describe("deferStartupWork", () => {
	beforeEach(() => jest.useFakeTimers());
	afterEach(() => jest.useRealTimers());

	it("returns before the work starts, and runs it after the delay", async () => {
		const work = jest.fn(async () => {});
		deferStartupWork(work, 15_000, () => {});
		expect(work).not.toHaveBeenCalled();
		jest.advanceTimersByTime(14_999);
		expect(work).not.toHaveBeenCalled();
		jest.advanceTimersByTime(1);
		expect(work).toHaveBeenCalledTimes(1);
	});

	it("logs a failure instead of rejecting unhandled", async () => {
		const log = jest.fn();
		deferStartupWork(async () => {
			throw new Error("boom");
		}, 0, log);
		jest.advanceTimersByTime(0);
		jest.useRealTimers();
		await new Promise((r) => setImmediate(r));
		expect(log).toHaveBeenCalledWith(expect.stringContaining("failed"), expect.any(Error));
	});
});

describe("startupDelayMs", () => {
	it("defaults to 15 s and honors a valid override", () => {
		expect(startupDelayMs({})).toBe(15_000);
		expect(startupDelayMs({ SHIELD360_STARTUP_DEFER_MS: "0" })).toBe(0);
		expect(startupDelayMs({ SHIELD360_STARTUP_DEFER_MS: "30000" })).toBe(30_000);
	});

	it("ignores nonsense and caps at ten minutes", () => {
		expect(startupDelayMs({ SHIELD360_STARTUP_DEFER_MS: "soon" })).toBe(15_000);
		expect(startupDelayMs({ SHIELD360_STARTUP_DEFER_MS: "-5" })).toBe(15_000);
		expect(startupDelayMs({ SHIELD360_STARTUP_DEFER_MS: "99999999" })).toBe(600_000);
	});
});

describe("runsStartupMigrations", () => {
	it("migrates unless told not to", () => {
		expect(runsStartupMigrations({})).toBe(true);
		expect(runsStartupMigrations({ SHIELD360_RUN_MIGRATIONS: "true" })).toBe(true);
		expect(runsStartupMigrations({ SHIELD360_RUN_MIGRATIONS: "false" })).toBe(false);
		expect(runsStartupMigrations({ SHIELD360_RUN_MIGRATIONS: "FALSE" })).toBe(false);
	});

	it("always migrates in the migrate role, whatever the config map says", () => {
		expect(
			runsStartupMigrations({ SHIELD360_RUN_MIGRATIONS: "false", SHIELD360_MIGRATE_ONLY: "true" })
		).toBe(true);
	});
});
