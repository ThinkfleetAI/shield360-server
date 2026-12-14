import { isValidCronJobRequest, timingSafeEqualString } from "@/helpers/server/cron-auth";

describe("isValidCronJobRequest", () => {
	const original = process.env.CRON_JOB_SECRET;
	const env = process.env as Record<string, string | undefined>;
	const originalNodeEnv = env.NODE_ENV;

	afterEach(() => {
		env.NODE_ENV = originalNodeEnv;
		if (original === undefined) {
			delete process.env.CRON_JOB_SECRET;
		} else {
			process.env.CRON_JOB_SECRET = original;
		}
	});

	function requestWith(header: string, value: string) {
		return {
			headers: {
				get: (name: string) =>
					name.toLowerCase() === header.toLowerCase() ? value : null,
			},
		};
	}

	it("accepts the true sentinel when no secret is configured outside production", () => {
		env.NODE_ENV = "development";
		delete process.env.CRON_JOB_SECRET;
		expect(isValidCronJobRequest(requestWith("X-CRON-JOB", "true"))).toBe(true);
		expect(isValidCronJobRequest(requestWith("X-CRON-JOB", "other"))).toBe(
			false
		);
	});

	it("requires an exact match when a secret is configured", () => {
		process.env.CRON_JOB_SECRET = "per-install-secret";
		expect(
			isValidCronJobRequest(requestWith("X-CRON-JOB", "per-install-secret"))
		).toBe(true);
		expect(isValidCronJobRequest(requestWith("X-CRON-JOB", "true"))).toBe(false);
		expect(isValidCronJobRequest(requestWith("x-cron-job", "per-install-secret"))).toBe(
			true
		);
	});

	it("fails closed in production when no secret is configured", () => {
		env.NODE_ENV = "production";
		delete process.env.CRON_JOB_SECRET;
		expect(isValidCronJobRequest(requestWith("X-CRON-JOB", "true"))).toBe(false);
		expect(isValidCronJobRequest(requestWith("X-CRON-JOB", ""))).toBe(false);
		process.env.CRON_JOB_SECRET = "";
		expect(isValidCronJobRequest(requestWith("X-CRON-JOB", "true"))).toBe(false);
		expect(isValidCronJobRequest(requestWith("X-CRON-JOB", ""))).toBe(false);
	});

	it("still accepts the configured secret in production", () => {
		env.NODE_ENV = "production";
		process.env.CRON_JOB_SECRET = "per-install-secret";
		expect(isValidCronJobRequest(requestWith("X-CRON-JOB", "per-install-secret"))).toBe(true);
		expect(isValidCronJobRequest(requestWith("X-CRON-JOB", "per-install-secre"))).toBe(false);
		expect(isValidCronJobRequest({ headers: { get: () => null } })).toBe(false);
	});
});

describe("timingSafeEqualString", () => {
	it("compares content and length", () => {
		expect(timingSafeEqualString("abc", "abc")).toBe(true);
		expect(timingSafeEqualString("abc", "abd")).toBe(false);
		expect(timingSafeEqualString("abc", "abcd")).toBe(false);
		expect(timingSafeEqualString("", "a")).toBe(false);
		expect(timingSafeEqualString("", "")).toBe(true);
	});
});
