// SHIELD: shared filter bar — the field-count route and the list routes
// refuse malformed filters with 400 before any read, and keep their access
// checks; well-formed ones reach the read.

const mockKeys = jest.fn();
const mockValues = jest.fn();
const mockGetLogs = jest.fn();
const mockListTraces = jest.fn();

jest.mock("@/lib/platform/filter-query/counts", () => ({
	getFilterFieldKeys: (...args: unknown[]) => mockKeys(...args),
	getFilterFieldValues: (...args: unknown[]) => mockValues(...args),
}));
jest.mock("@/lib/platform/logs/read", () => ({ getLogs: (...args: unknown[]) => mockGetLogs(...args) }));
jest.mock("@/lib/platform/traces/read", () => ({
	listTraceRecords: (...args: unknown[]) => mockListTraces(...args),
	listTraceSummaries: (...args: unknown[]) => mockListTraces(...args),
}));
jest.mock("@/lib/access/route-access", () => {
	const wrapped: unknown[][] = [];
	return {
		__wrapped: wrapped,
		withRouteAccess: (access: unknown, handler: unknown, options: unknown) => {
			wrapped.push([access, options]);
			return handler;
		},
	};
});
jest.mock("@/constants/shield360-context", () => ({ getRequestEnvironment: () => "production" }));

import { POST as fieldsPost } from "@/app/api/telemetry/filter-fields/route";
import { POST as logsPost } from "@/app/api/telemetry/logs/route";
import { POST as tracesPost } from "@/app/api/metrics/request/route";
import { FILTER_BAR_INVALID, TELEMETRY_SOURCE_INVALID_JSON } from "@/constants/messages/en";
import * as routeAccess from "@/lib/access/route-access";

const wrappedRoutes = (routeAccess as unknown as { __wrapped: unknown[][] }).__wrapped;

(globalThis as unknown as { Response: { json: unknown } }).Response = {
	json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }),
};

type Handler = (req: Request) => Promise<{ status: number; json: () => Promise<any> }>;
const timeLimit = { start: "2026-10-28T00:00:00.000Z", end: "2026-10-29T00:00:00.000Z", type: "CUSTOM" };
const good = [{ scope: "attribute", key: "http.route", op: "is", values: ["/orders"] }];

function request(body: unknown, url = "http://localhost/api/telemetry/filter-fields") {
	return {
		url,
		headers: new Headers(),
		json: async () => {
			if (body instanceof Error) throw body;
			return body;
		},
	} as unknown as Request;
}
const fields = (body: unknown) => (fieldsPost as unknown as Handler)(request(body));

beforeEach(() => {
	mockKeys.mockReset().mockResolvedValue({ err: null, keys: [], window: {} });
	mockValues.mockReset().mockResolvedValue({ err: null, values: [], window: {} });
	mockGetLogs.mockReset().mockResolvedValue({ err: null, records: [], total: 0 });
	mockListTraces.mockReset().mockResolvedValue({ err: null, records: [], total: 0 });
});

it("keeps a read access check with the project's database config", () => {
	expect(wrappedRoutes[0]).toEqual(["observability.read", { requireDbConfig: true }]);
});

it("answers malformed JSON with 400 and reads nothing", async () => {
	const res = await fields(new SyntaxError("Unexpected token"));
	expect(res.status).toBe(400);
	expect(await res.json()).toEqual({ err: TELEMETRY_SOURCE_INVALID_JSON });
	expect(mockKeys).not.toHaveBeenCalled();
});

it.each([
	["an unknown signal", { signal: "events", mode: "keys", timeLimit }],
	["an unknown mode", { signal: "logs", mode: "sql", timeLimit }],
	["no range", { signal: "logs", mode: "keys" }],
	["a bad time", { signal: "logs", mode: "keys", timeLimit: { start: "yesterday; DROP", end: timeLimit.end } }],
	["filters that are not an object", { signal: "logs", mode: "keys", timeLimit, selectedConfig: [] }],
	["a bad operator in the filters", { signal: "logs", mode: "keys", timeLimit, selectedConfig: { filterClauses: [{ ...good[0], op: "LIKE" }] } }],
	["an oversize value in the filters", { signal: "logs", mode: "keys", timeLimit, selectedConfig: { filterClauses: [{ ...good[0], values: ["v".repeat(600)] }] } }],
	["an injection-shaped field key", { signal: "logs", mode: "values", timeLimit, scope: "attribute", key: "a'] OR 1=1 --" }],
	["an unknown fixed field", { signal: "traces", mode: "values", timeLimit, scope: "field", key: "Duration" }],
	["an unknown scope", { signal: "traces", mode: "values", timeLimit, scope: "column", key: "x" }],
])("refuses %s with 400 and reads nothing", async (_label, body) => {
	const res = await fields(body);
	expect(res.status).toBe(400);
	expect(mockKeys).not.toHaveBeenCalled();
	expect(mockValues).not.toHaveBeenCalled();
});

it("reads the keys and a field's values for a well-formed request", async () => {
	expect((await fields({ signal: "traces", mode: "keys", timeLimit, selectedConfig: { filterClauses: good } })).status).toBe(200);
	expect(mockKeys).toHaveBeenCalledWith("traces", expect.objectContaining({ selectedConfig: { filterClauses: good } }));
	expect((await fields({ signal: "logs", mode: "values", timeLimit, scope: "resource", key: "host.name" })).status).toBe(200);
	expect(mockValues).toHaveBeenCalledWith("logs", expect.anything(), { scope: "resource", key: "host.name" });
});

it.each([
	["logs list", logsPost, mockGetLogs, "http://localhost/api/telemetry/logs"],
	["traces list", tracesPost, mockListTraces, "http://localhost/api/telemetry/request?view=traces"],
])("the %s refuses bad filter clauses with 400 and reads nothing", async (_name, post, read, url) => {
	const res = await (post as unknown as Handler)(request({ timeLimit, selectedConfig: { filterClauses: [{ scope: "field", key: "service", op: "drop", values: ["x"] }] } }, url));
	expect(res.status).toBe(400);
	expect(JSON.stringify(await res.json())).toContain(FILTER_BAR_INVALID);
	expect(read).not.toHaveBeenCalled();
	const ok = await (post as unknown as Handler)(request({ timeLimit, selectedConfig: { filterClauses: good } }, url));
	expect(ok.status).toBe(200);
	expect(read).toHaveBeenCalledTimes(1);
});
