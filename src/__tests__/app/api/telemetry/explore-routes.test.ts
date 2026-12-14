/** @jest-environment node */
// SHIELD: unified explore — the explore routes need the telemetry view and
// the project's database config, then each source's own permission; they
// answer bad input with 400 before any read.
const mockReadPage = jest.fn();
const mockReadHistogram = jest.fn();
const mockRequireAccess = jest.fn();

jest.mock("@/lib/platform/explore/read", () => ({
	readExplorePage: (...a: unknown[]) => mockReadPage(...a),
	readExploreHistogram: (...a: unknown[]) => mockReadHistogram(...a),
}));
jest.mock("@/lib/access/route-access", () => {
	const wrapped: unknown[][] = [];
	return {
		__wrapped: wrapped,
		requireRouteAccess: (...a: unknown[]) => mockRequireAccess(...a),
		withRouteAccess: (access: unknown, handler: unknown, options: unknown) => {
			wrapped.push([access, options]);
			return handler;
		},
	};
});
jest.mock("@/constants/shield360-context", () => ({ getRequestEnvironment: () => "production" }));

import { POST as listPost } from "@/app/api/telemetry/explore/route";
import { POST as histogramPost } from "@/app/api/telemetry/explore/histogram/route";
import * as routeAccess from "@/lib/access/route-access";
import { EXPLORE_INVALID_CURSOR, EXPLORE_INVALID_LIMIT, EXPLORE_INVALID_SOURCE, EXPLORE_WINDOW_REQUIRED, TELEMETRY_SOURCE_INVALID_JSON } from "@/constants/messages/en";
import { decodeExploreCursor, encodeExploreCursor, EXPLORE_MAX_PAGE } from "@/lib/platform/explore/merge";
import { eitherModulesForApi, moduleForApiPath } from "@/lib/modules/routes";

const wrapped = (routeAccess as unknown as { __wrapped: unknown[][] }).__wrapped;
type Handler = (req: Request) => Promise<Response>;
const timeLimit = { start: "2026-11-24T00:00:00.000Z", end: "2026-11-24T12:00:00.000Z", type: "CUSTOM" };

function request(body: unknown) {
	return {
		url: "http://localhost/api/telemetry/explore",
		headers: new Headers(),
		json: async () => {
			if (body instanceof Error) throw body;
			return body;
		},
	} as unknown as Request;
}

const routes: [string, Handler, jest.Mock][] = [
	["list", listPost as unknown as Handler, mockReadPage],
	["histogram", histogramPost as unknown as Handler, mockReadHistogram],
];

beforeEach(() => {
	mockRequireAccess.mockReset().mockResolvedValue(null);
	mockReadPage.mockReset().mockResolvedValue({ err: null, rows: [{ kind: "log", id: "l1", time: "t", record: {} }], nextCursor: { logs: { offset: 1 }, spans: { done: true } }, errors: {} });
	mockReadHistogram.mockReset().mockResolvedValue({ err: null, buckets: [], totals: { logs: 0, spans: 0 } });
});

it("wraps both routes in the telemetry view with the project's database config", () => {
	expect(wrapped).toEqual([
		["observability.read", { requireDbConfig: true }],
		["observability.read", { requireDbConfig: true }],
	]);
});

it("are Observability's routes that Security's copy of Explore may read too", () => {
	for (const path of ["/api/telemetry/explore", "/api/telemetry/explore/histogram"]) {
		expect(moduleForApiPath(path)).toBe("observability");
		expect(eitherModulesForApi(path, "POST")).toEqual(["security"]);
		expect(eitherModulesForApi(path, "GET")).toEqual([]);
	}
});

describe.each(routes)("the %s route", (_name, post, read) => {
	it("answers malformed JSON with 400 and reads nothing", async () => {
		const res = await post(request(new SyntaxError("Unexpected token")));
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ err: TELEMETRY_SOURCE_INVALID_JSON });
		expect(read).not.toHaveBeenCalled();
	});

	it.each([
		["an unknown source", { timeLimit, source: "metrics" }, EXPLORE_INVALID_SOURCE],
		["no window", { source: "both" }, EXPLORE_WINDOW_REQUIRED],
		["a window without an end", { source: "both", timeLimit: { start: timeLimit.start } }, EXPLORE_WINDOW_REQUIRED],
	])("refuses %s with 400 before any read", async (_case, body, err) => {
		const res = await post(request(body));
		expect(res.status).toBe(400);
		expect((await res.json()).err).toBe(err);
		expect(read).not.toHaveBeenCalled();
		expect(mockRequireAccess).not.toHaveBeenCalled();
	});

	it("refuses a window with SQL in it", async () => {
		const res = await post(request({ source: "both", timeLimit: { start: "x') OR 1=1 --", end: timeLimit.end } }));
		expect(res.status).toBe(400);
		expect(read).not.toHaveBeenCalled();
	});

	it("refuses a filter the list routes would refuse", async () => {
		const res = await post(request({ source: "both", timeLimit, selectedConfig: { filterClauses: [{ scope: "attribute", key: "a' OR 1", op: "is", values: ["v"] }] } }));
		expect(res.status).toBe(400);
		expect(read).not.toHaveBeenCalled();
	});

	it("asks for each source's own permission, and reads nothing when one is refused", async () => {
		mockRequireAccess.mockImplementation(async (key: string) => (key === "traces.read" ? Response.json({ err: "no" }, { status: 403 }) : null));
		const res = await post(request({ source: "both", timeLimit }));
		expect(res.status).toBe(403);
		expect(mockRequireAccess.mock.calls.map((c) => c[0])).toEqual(["logs.read", "traces.read"]);
		expect(read).not.toHaveBeenCalled();
	});

	it("needs only logs.read for logs", async () => {
		mockRequireAccess.mockImplementation(async (key: string) => (key === "traces.read" ? Response.json({ err: "no" }, { status: 403 }) : null));
		const res = await post(request({ source: "logs", timeLimit }));
		expect(res.status).toBe(200);
		expect(mockRequireAccess.mock.calls.map((c) => c[0])).toEqual(["logs.read"]);
		expect(read.mock.calls[0][1]).toEqual({ logs: true, spans: false });
	});

	it("is a 503 when the source cannot answer", async () => {
		read.mockResolvedValue({ err: "down", rows: [], buckets: [], nextCursor: null, errors: {} });
		expect((await post(request({ source: "both", timeLimit }))).status).toBe(503);
		read.mockRejectedValue(new Error("boom"));
		expect((await post(request({ source: "both", timeLimit }))).status).toBe(503);
	});
});

describe("the list route", () => {
	const post = listPost as unknown as Handler;

	it("passes the window, filters and environment, and a bounded page size", async () => {
		const res = await post(request({ source: "both", timeLimit, selectedConfig: { services: ["api"] }, limit: 5000 }));
		expect(res.status).toBe(200);
		const [params, sources, cursor, limit] = mockReadPage.mock.calls[0];
		expect(params).toMatchObject({ timeLimit, selectedConfig: { services: ["api"] }, environment: "production" });
		expect(sources).toEqual({ logs: true, spans: true });
		expect(cursor).toEqual({ logs: {}, spans: {} });
		expect(limit).toBe(EXPLORE_MAX_PAGE);
		const body = await res.json();
		expect(body.rows).toHaveLength(1);
		expect(decodeExploreCursor(body.nextCursor)).toEqual({ logs: { offset: 1 }, spans: { done: true } });
	});

	it.each([["a string", "50"], ["zero", 0], ["a fraction", 2.5], ["negative", -1]])("refuses a page size that is %s", async (_c, limit) => {
		const res = await post(request({ source: "both", timeLimit, limit }));
		expect(res.status).toBe(400);
		expect((await res.json()).err).toBe(EXPLORE_INVALID_LIMIT);
	});

	it("refuses a cursor this server did not issue, and takes one it did", async () => {
		const bad = await post(request({ source: "both", timeLimit, cursor: "not-a-cursor!" }));
		expect(bad.status).toBe(400);
		expect((await bad.json()).err).toBe(EXPLORE_INVALID_CURSOR);
		expect(mockReadPage).not.toHaveBeenCalled();
		const cursor = encodeExploreCursor({ logs: { offset: 40 }, spans: { cursor: { ts: "2026-11-24 10:00:00.000000000", spanId: "s1" } } });
		expect((await post(request({ source: "both", timeLimit, cursor }))).status).toBe(200);
		expect(mockReadPage.mock.calls[0][2]).toEqual({ logs: { offset: 40 }, spans: { cursor: { ts: "2026-11-24 10:00:00.000000000", spanId: "s1" } } });
	});

	it("answers no next cursor at the end of both", async () => {
		mockReadPage.mockResolvedValue({ err: null, rows: [], nextCursor: null, errors: {} });
		expect((await (await post(request({ source: "both", timeLimit }))).json()).nextCursor).toBeNull();
	});
});
