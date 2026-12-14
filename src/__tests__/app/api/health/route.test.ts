/**
 * @jest-environment node
 *
 * /api/health: liveness answers without the database; readiness pings it
 * once, bounded, and says nothing beyond a status word.
 */
const queryRaw = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	prisma: { $queryRaw: (...args: unknown[]) => queryRaw(...args) },
	default: { $queryRaw: (...args: unknown[]) => queryRaw(...args) },
}));

import { GET } from "@/app/api/health/route";
import {
	checkHealth,
	databaseReachable,
	resetHealthStateForTests,
	wantsReadiness,
} from "@/lib/health/check";

const get = (path: string) => GET(new Request(`http://localhost${path}`));

beforeEach(() => {
	queryRaw.mockReset();
	resetHealthStateForTests();
});

describe("GET /api/health (liveness)", () => {
	it("answers 200 without touching the database", async () => {
		const res = await get("/api/health");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "ok" });
		expect(queryRaw).not.toHaveBeenCalled();
	});

	it("is never cached", async () => {
		const json = jest.spyOn(Response, "json");
		await get("/api/health");
		expect(json).toHaveBeenCalledWith(
			{ status: "ok" },
			expect.objectContaining({ headers: { "Cache-Control": "no-store" } })
		);
		json.mockRestore();
	});

	it("stays up when the database is down", async () => {
		queryRaw.mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.1:5432"));
		const res = await get("/api/health?ready=0");
		expect(res.status).toBe(200);
		expect(queryRaw).not.toHaveBeenCalled();
	});
});

describe("GET /api/health?ready=1 (readiness)", () => {
	it("answers 200 when PostgreSQL answers", async () => {
		queryRaw.mockResolvedValue([{ "?column?": 1 }]);
		const res = await get("/api/health?ready=1");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "ready" });
		expect(queryRaw).toHaveBeenCalledTimes(1);
	});

	it("answers 503 with no error detail when PostgreSQL fails", async () => {
		queryRaw.mockRejectedValue(new Error("password authentication failed for user shield360"));
		const res = await get("/api/health?ready=true");
		expect(res.status).toBe(503);
		const body = await res.json();
		expect(body).toEqual({ status: "unavailable" });
		expect(JSON.stringify(body)).not.toMatch(/password|shield360|5432/);
	});
});

describe("readiness timeout", () => {
	it("gives up on a hung database within the timeout", async () => {
		const hung = () => new Promise(() => {});
		const started = Date.now();
		const result = await checkHealth({ ready: true, ping: hung, timeoutMs: 50 });
		expect(result).toEqual({ httpStatus: 503, status: "unavailable" });
		expect(Date.now() - started).toBeLessThan(1_000);
	});

	it("shares one ping between concurrent probes", async () => {
		let calls = 0;
		const ping = () => {
			calls += 1;
			return new Promise((resolve) => setTimeout(resolve, 20));
		};
		const [a, b] = await Promise.all([databaseReachable(ping, 500), databaseReachable(ping, 500)]);
		expect([a, b]).toEqual([true, true]);
		expect(calls).toBe(1);
	});

	it("starts a fresh ping once the previous one timed out", async () => {
		const hung = jest.fn(() => new Promise(() => {}));
		expect(await databaseReachable(hung, 10)).toBe(false);
		await new Promise((r) => setImmediate(r));
		expect(await databaseReachable(async () => 1, 10)).toBe(true);
	});

	it("treats a ping that throws synchronously as unavailable", async () => {
		const throws = () => {
			throw new Error("no client");
		};
		expect(await databaseReachable(throws, 50)).toBe(false);
	});
});

describe("wantsReadiness", () => {
	it.each([
		["/api/health", false],
		["/api/health?ready=1", true],
		["/api/health?ready=true", true],
		["/api/health?ready=yes", false],
	])("%s -> %s", (path, expected) => {
		expect(wantsReadiness(`http://localhost${path}`)).toBe(expected);
	});
});
