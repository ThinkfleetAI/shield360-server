// SHIELD: application logs — the Logs routes keep the logs.read check with
// the project's database config, answer a body that is not JSON with 400
// before any read, and hand the explorer's filters (search, a trace's logs)
// to the read facade.

const mockGetLogs = jest.fn();
const mockGetLogsConfig = jest.fn();
const mockGetLogAttributeKeys = jest.fn();

jest.mock("@/lib/platform/logs/read", () => ({
	getLogs: (...args: unknown[]) => mockGetLogs(...args),
	getLogsConfig: (...args: unknown[]) => mockGetLogsConfig(...args),
	getLogAttributeKeys: (...args: unknown[]) => mockGetLogAttributeKeys(...args),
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

import { POST as listPost } from "@/app/api/telemetry/logs/route";
import { POST as configPost } from "@/app/api/telemetry/logs/config/route";
import { POST as keysPost } from "@/app/api/telemetry/logs/attribute-keys/route";
import { LOG_STREAM_CURSOR_INVALID, TELEMETRY_SOURCE_INVALID_JSON } from "@/constants/messages/en";
import { encodeLogCursor } from "@/lib/platform/logs/stream";
import * as routeAccess from "@/lib/access/route-access";

const wrappedRoutes = (routeAccess as unknown as { __wrapped: unknown[][] }).__wrapped;

(globalThis as unknown as { Response: { json: unknown } }).Response = {
	json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }),
};

type Handler = (req: Request) => Promise<{ status: number; json: () => Promise<any> }>;
const timeLimit = { start: "2026-10-28T00:00:00.000Z", end: "2026-10-29T00:00:00.000Z", type: "CUSTOM" };

function request(body: unknown) {
	return {
		url: "http://localhost/api/telemetry/logs",
		headers: new Headers(),
		json: async () => {
			if (body instanceof Error) throw body;
			return body;
		},
	} as unknown as Request;
}

beforeEach(() => {
	mockGetLogs.mockReset().mockResolvedValue({ err: null, records: [], total: 0 });
	mockGetLogsConfig.mockReset().mockResolvedValue({ err: null, data: [{}] });
	mockGetLogAttributeKeys.mockReset().mockResolvedValue({ err: null });
});

it("every Logs route is wrapped in logs.read with a project database config", () => {
	expect(wrappedRoutes).toEqual([
		["logs.read", { requireDbConfig: true }],
		["logs.read", { requireDbConfig: true }],
		["logs.read", { requireDbConfig: true }],
	]);
});

it.each([
	["list", listPost, mockGetLogs],
	["config", configPost, mockGetLogsConfig],
	["attribute keys", keysPost, mockGetLogAttributeKeys],
])("the %s route answers malformed JSON with 400 and reads nothing", async (_name, post, read) => {
	const res = await (post as unknown as Handler)(request(new SyntaxError("Unexpected token")));
	expect(res.status).toBe(400);
	expect(await res.json()).toEqual({ err: TELEMETRY_SOURCE_INVALID_JSON });
	expect(read).not.toHaveBeenCalled();
});

it("passes a body search and a trace's logs to the read", async () => {
	const res = await (listPost as unknown as Handler)(
		request({ timeLimit, limit: 50, offset: 0, selectedConfig: { search: "payment failed", traceIds: ["ab12"] } })
	);
	expect(res.status).toBe(200);
	expect(mockGetLogs).toHaveBeenCalledWith(
		expect.objectContaining({ limit: 50, environment: "production", selectedConfig: { search: "payment failed", traceIds: ["ab12"] } })
	);
});

it("answers a source failure with 503", async () => {
	mockGetLogs.mockRejectedValue(new Error("ECONNREFUSED"));
	const res = await (listPost as unknown as Handler)(request({ timeLimit }));
	expect(res.status).toBe(503);
});

// SHIELD: log stream — the list continues from a line by cursor; a cursor this
// server did not issue, or a direction off the list, is a 400 before any read.
describe("cursor paging", () => {
	const position = { ts: "2026-10-28 12:00:00.123000000", part: "20261028_7_7_0", row: 41 };

	it("hands a decoded cursor and its direction to the read", async () => {
		const res = await (listPost as unknown as Handler)(request({ timeLimit, limit: 100, cursor: encodeLogCursor(position), direction: "newer" }));
		expect(res.status).toBe(200);
		expect(mockGetLogs).toHaveBeenCalledWith(expect.objectContaining({ logCursor: position, logDirection: "newer", environment: "production" }));
	});

	it("reads older lines when no direction is given", async () => {
		await (listPost as unknown as Handler)(request({ timeLimit, cursor: encodeLogCursor(position) }));
		expect(mockGetLogs.mock.calls[0][0]).toMatchObject({ logCursor: position, logDirection: "older" });
	});

	it("reads the first page without a cursor", async () => {
		await (listPost as unknown as Handler)(request({ timeLimit }));
		expect(mockGetLogs.mock.calls[0][0]).not.toHaveProperty("logCursor");
	});

	it.each([
		["text that is not a cursor", { cursor: "not a cursor!" }],
		["a cursor object", { cursor: { ts: position.ts, spanId: "x" } }],
		["a cursor with SQL in it", { cursor: Buffer.from(JSON.stringify(["2026-10-28 12:00:00' OR 1=1", "p", 1])).toString("base64url") }],
		["a direction off the list", { cursor: "", direction: "sideways" }],
	])("refuses %s with 400 and reads nothing", async (_why, extra) => {
		const res = await (listPost as unknown as Handler)(request({ timeLimit, ...extra }));
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ err: LOG_STREAM_CURSOR_INVALID });
		expect(mockGetLogs).not.toHaveBeenCalled();
	});
});
