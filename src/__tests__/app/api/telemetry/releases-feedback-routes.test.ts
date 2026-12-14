jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (access: string, handler: unknown) => Object.assign(handler as object, { access }) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/releases/read", () => ({ listReleaseApps: jest.fn(), listReleases: jest.fn(), compareRelease: jest.fn() }));
jest.mock("@/lib/platform/feedback/read", () => ({
	FEEDBACK_DEFAULT_DAYS: 30,
	FEEDBACK_MAX_DAYS: 90,
	feedbackSummary: jest.fn(),
	feedbackForTrace: jest.fn(),
	feedbackWindow: () => ({ start: new Date(0), end: new Date(1) }),
	rootSpans: jest.fn(async () => new Map([["a".repeat(32), "b".repeat(16)]])),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { GET as releases } from "@/app/api/telemetry/releases/route";
import { GET as compare } from "@/app/api/telemetry/releases/compare/route";
import { GET as feedback } from "@/app/api/telemetry/feedback/route";
import { GET as traceFeedback } from "@/app/api/telemetry/feedback/trace/[traceId]/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { compareRelease, listReleaseApps, listReleases } from "@/lib/platform/releases/read";
import { feedbackForTrace, feedbackSummary } from "@/lib/platform/feedback/read";

// SHIELD: release tracking and user feedback — the dashboard's read routes:
// who may read, which environment they read, and what they refuse.

class TestResponse {
	status: number;
	private body: unknown;
	constructor(body: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new TestResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(global as any).Response = TestResponse;

const req = (path: string) => ({ url: `https://shield360.example${path}`, headers: { get: () => null } }) as unknown as Request;
const call = async (handler: unknown, path: string, context?: unknown) =>
	(await (handler as (r: Request, c?: unknown) => Promise<unknown>)(req(path), context)) as TestResponse;

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
});

describe("access", () => {
	it("asks for telemetry access, and request-content access for comments", () => {
		expect((releases as unknown as { access: string }).access).toBe("observability.read");
		expect((compare as unknown as { access: string }).access).toBe("observability.read");
		expect((feedback as unknown as { access: string }).access).toBe("observability.read");
		expect((traceFeedback as unknown as { access: string }).access).toBe("traces.read");
	});

	it("refuses a caller with no environment", async () => {
		(resolveCollectorTenant as jest.Mock).mockResolvedValue(["Unauthorized", null]);
		expect((await call(releases, "/api/telemetry/releases")).status).toBe(401);
		expect((await call(feedback, "/api/telemetry/feedback")).status).toBe(401);
		expect(listReleaseApps).not.toHaveBeenCalled();
	});
});

describe("GET /api/telemetry/releases", () => {
	it("lists applications, or one application's releases, in the caller's environment", async () => {
		(listReleaseApps as jest.Mock).mockResolvedValue([{ app: "checkout", calls: 1, releases: 2 }]);
		(listReleases as jest.Mock).mockResolvedValue([]);
		expect(await (await call(releases, "/api/telemetry/releases")).json()).toEqual({ apps: [{ app: "checkout", calls: 1, releases: 2 }] });
		await call(releases, "/api/telemetry/releases?app=checkout");
		expect(listReleases).toHaveBeenCalledWith("cfg_a", "checkout");
	});

	it("refuses an application name it cannot bound", async () => {
		expect((await call(releases, `/api/telemetry/releases?app=${"x".repeat(300)}`)).status).toBe(400);
		expect((await call(releases, "/api/telemetry/releases?app=a%00b")).status).toBe(400);
	});
});

describe("GET /api/telemetry/releases/compare", () => {
	it("needs an application and a release, and bounded numbers", async () => {
		expect((await call(compare, "/api/telemetry/releases/compare?release=2")).status).toBe(400);
		expect((await call(compare, "/api/telemetry/releases/compare?app=a")).status).toBe(400);
		expect((await call(compare, "/api/telemetry/releases/compare?app=a&release=2&hours=999")).status).toBe(400);
		expect((await call(compare, "/api/telemetry/releases/compare?app=a&release=2&threshold=-1")).status).toBe(400);
		expect(compareRelease).not.toHaveBeenCalled();
	});

	it("is 404 for a release not seen, and passes the options through", async () => {
		(compareRelease as jest.Mock).mockResolvedValue(null);
		expect((await call(compare, "/api/telemetry/releases/compare?app=a&release=2")).status).toBe(404);
		expect(compareRelease).toHaveBeenCalledWith("cfg_a", "a", "2", { hours: 24, thresholdPercent: 20, minCalls: 50 });
		(compareRelease as jest.Mock).mockResolvedValue({ app: "a" });
		const res = await call(compare, "/api/telemetry/releases/compare?app=a&release=2&baseline=1&hours=6&threshold=10&minCalls=500");
		expect(res.status).toBe(200);
		expect(compareRelease).toHaveBeenLastCalledWith("cfg_a", "a", "2", { hours: 6, thresholdPercent: 10, minCalls: 500, baseline: "1" });
	});

	it("says it is unavailable when the read fails", async () => {
		(compareRelease as jest.Mock).mockRejectedValue(new Error("down"));
		expect((await call(compare, "/api/telemetry/releases/compare?app=a&release=2")).status).toBe(503);
	});
});

describe("GET /api/telemetry/feedback", () => {
	it("fills in a worst-rated trace's first span so it can be opened", async () => {
		(feedbackSummary as jest.Mock).mockResolvedValue({ worst: [{ traceId: "a".repeat(32), spanId: "" }] });
		const res = await call(feedback, "/api/telemetry/feedback?days=7&app=checkout");
		expect(feedbackSummary).toHaveBeenCalledWith("cfg_a", { days: 7, app: "checkout" });
		expect(((await res.json()) as { worst: { spanId: string }[] }).worst[0].spanId).toBe("b".repeat(16));
	});

	it("refuses a period over 90 days", async () => {
		expect((await call(feedback, "/api/telemetry/feedback?days=365")).status).toBe(400);
	});
});

describe("GET /api/telemetry/feedback/trace/[traceId]", () => {
	it("reads one trace's feedback in the caller's environment, and refuses a bad id", async () => {
		(feedbackForTrace as jest.Mock).mockResolvedValue([]);
		expect((await call(traceFeedback, "/x", { params: { traceId: "nope" } })).status).toBe(400);
		expect((await call(traceFeedback, "/x", { params: { traceId: "a".repeat(32) } })).status).toBe(200);
		expect(feedbackForTrace).toHaveBeenCalledWith("cfg_a", "a".repeat(32));
	});
});
