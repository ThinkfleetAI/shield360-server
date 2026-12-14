// SHIELD: log explorer — the surrounding-lines route keeps logs.read with the
// project's database config and refuses a request it cannot bound.

const mockGetLogContext = jest.fn();
jest.mock("@/lib/platform/logs/read", () => ({ getLogContext: (...args: unknown[]) => mockGetLogContext(...args) }));
jest.mock("@/lib/platform/observability", () => ({ logTimestampHint: (v: unknown) => (typeof v === "string" && /^\d{4}-/.test(v) ? v : null) }));
jest.mock("@/lib/access/route-access", () => {
	const wrapped: unknown[][] = [];
	return { __wrapped: wrapped, withRouteAccess: (access: unknown, handler: unknown, options: unknown) => (wrapped.push([access, options]), handler) };
});
jest.mock("@/constants/shield360-context", () => ({ getRequestEnvironment: () => "production" }));

import { GET } from "@/app/api/telemetry/logs/[id]/context/route";
import * as routeAccess from "@/lib/access/route-access";
import { encodeLogCursor } from "@/lib/platform/logs/stream";
import { LOG_STREAM_CURSOR_INVALID } from "@/constants/messages/en";

(globalThis as unknown as { Response: { json: unknown } }).Response = {
	json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }),
};
const get = (qs: string) => (GET as unknown as (r: Request) => Promise<{ status: number; json: () => Promise<any> }>)(new Request(`http://x/api/telemetry/logs/1/context?${qs}`));

beforeEach(() => mockGetLogContext.mockReset().mockResolvedValue({ err: null, lines: [] }));

it("needs logs.read and a database config", () => {
	expect((routeAccess as unknown as { __wrapped: unknown[][] }).__wrapped[0]).toEqual(["logs.read", { requireDbConfig: true }]);
});

it.each([
	["no timestamp", "svc=orders"],
	["no service", "ts=2026-11-02 12:00:00"],
	["too many lines", "ts=2026-11-02 12:00:00&svc=orders&n=101"],
	["a scope key off the list", "ts=2026-11-02 12:00:00&svc=orders&hk=user.email&hv=a"],
	["a scope key with no value", "ts=2026-11-02 12:00:00&svc=orders&hk=host.name"],
	["a stream off the list", "ts=2026-11-02 12:00:00&svc=orders&hk=host.name&hv=h&st=x"],
	["a stream with no place", "ts=2026-11-02 12:00:00&svc=orders&st=stderr"],
])("refuses %s with 400", async (_why, qs) => {
	expect((await get(qs)).status).toBe(400);
	expect(mockGetLogContext).not.toHaveBeenCalled();
});

it("hands the anchor and the environment to the read", async () => {
	const res = await get("ts=2026-11-02 12:00:00&svc=orders&hk=k8s.pod.name&hv=p1&n=40");
	expect(res.status).toBe(200);
	expect(mockGetLogContext).toHaveBeenCalledWith(
		{ at: "2026-11-02 12:00:00", service: "orders", scope: { key: "k8s.pod.name", value: "p1" }, stream: null, lines: 40 },
		{ environment: "production", sourceId: undefined }
	);
});

it("passes a stream with its place", async () => {
	await get("ts=2026-11-02 12:00:00&svc=orders&hk=k8s.pod.name&hv=p1&st=stderr");
	expect(mockGetLogContext.mock.calls[0][0]).toMatchObject({ scope: { key: "k8s.pod.name", value: "p1" }, stream: "stderr" });
});

// SHIELD: log stream — one page from a line toward older or newer lines.
describe("cursor paging", () => {
	const position = { ts: "2026-11-02 12:00:01.000000000", part: "all_1_1_0", row: 7 };
	const base = "ts=2026-11-02 12:00:00&svc=orders&n=50";

	it("hands the cursor and direction to the read with the same anchor", async () => {
		const res = await get(`${base}&cur=${encodeLogCursor(position)}&dir=older`);
		expect(res.status).toBe(200);
		expect(mockGetLogContext.mock.calls[0][0]).toEqual({ at: "2026-11-02 12:00:00", service: "orders", scope: null, stream: null, lines: 50, cursor: position, direction: "older" });
	});

	it.each([
		["a malformed cursor", `${base}&cur=@@@&dir=older`],
		["a cursor that does not decode to a position", `${base}&cur=${Buffer.from("[1,2,3]").toString("base64url")}&dir=older`],
		["a cursor with no direction", `${base}&cur=${encodeLogCursor(position)}`],
		["a direction off the list", `${base}&cur=${encodeLogCursor(position)}&dir=up`],
		["a direction with no cursor", `${base}&dir=newer`],
	])("refuses %s with 400", async (_why, qs) => {
		const res = await get(qs);
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ err: LOG_STREAM_CURSOR_INVALID });
		expect(mockGetLogContext).not.toHaveBeenCalled();
	});
});
