/**
 * @jest-environment node
 *
 * SHIELD: trace funnels and trace compare routes — every handler needs
 * traces.read (saved-funnel writes also pass the demo guard); malformed JSON,
 * a bad funnel, a bad window and bad trace ids are 400 before any read; the
 * environment comes from the session scope, never the request; only the
 * funnel's owner changes it.
 */
const mockRun = jest.fn();
const mockCompare = jest.fn();
jest.mock("@/lib/platform/traces/funnel-read", () => ({ runFunnel: (...a: unknown[]) => mockRun(...a), compareTraceIds: (...a: unknown[]) => mockCompare(...a) }));
jest.mock("@/lib/demo/read-only", () => {
	const guarded: unknown[] = [];
	return { __guarded: guarded, withDemoReadOnly: (handler: unknown) => (guarded.push(handler), handler) };
});
jest.mock("@/lib/access/route-access", () => {
	const wrapped: unknown[] = [];
	return { __wrapped: wrapped, withRouteAccess: (access: unknown, handler: unknown) => (wrapped.push(access), handler) };
});
const SCOPE = { organisationId: "org1", projectId: "proj1", databaseConfigId: "db1", userId: "u1" };
jest.mock("@/lib/platform/saved-views/scope", () => {
	class SavedViewError extends Error {
		constructor(message: string, readonly status: number) {
			super(message);
		}
	}
	return {
		SavedViewError,
		readSavedViewJson: async (r: Request) => {
			try {
				const b = JSON.parse(await r.text());
				return b && typeof b === "object" && !Array.isArray(b) ? b : null;
			} catch {
				return null;
			}
		},
		withSavedViewScope: async (_r: Request, work: (s: unknown) => Promise<unknown>, status = 200) => {
			try {
				return Response.json({ data: await work(SCOPE) }, { status });
			} catch (err) {
				return Response.json({ err: (err as Error).message }, { status: (err as { status?: number }).status ?? 500 });
			}
		},
	};
});
type Row = Record<string, any>;
const rows: Row[] = [];
const matches = (row: Row, where: Row = {}): boolean =>
	Object.entries(where).every(([k, v]) => (k === "OR" ? (v as Row[]).some((w) => matches(row, w)) : row[k] === v));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		traceFunnel: {
			findMany: jest.fn(async ({ where }: { where: Row }) => rows.filter((r) => matches(r, where))),
			findFirst: jest.fn(async ({ where }: { where: Row }) => rows.find((r) => matches(r, where)) ?? null),
			count: jest.fn(async ({ where }: { where: Row }) => rows.filter((r) => matches(r, where)).length),
			create: jest.fn(async ({ data }: { data: Row }) => {
				const row = { id: `f${rows.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...data };
				rows.push(row);
				return row;
			}),
			updateMany: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
				const hit = rows.filter((r) => matches(r, where));
				for (const r of hit) Object.assign(r, data);
				return { count: hit.length };
			}),
			deleteMany: jest.fn(async ({ where }: { where: Row }) => {
				const i = rows.findIndex((r) => matches(r, where));
				if (i >= 0) rows.splice(i, 1);
				return { count: i >= 0 ? 1 : 0 };
			}),
		},
	},
}));

import * as funnels from "@/app/api/telemetry/traces/funnels/route";
import * as funnel from "@/app/api/telemetry/traces/funnels/[id]/route";
import * as run from "@/app/api/telemetry/traces/funnels/run/route";
import * as compare from "@/app/api/telemetry/traces/compare/route";
import * as routeAccess from "@/lib/access/route-access";
import * as demo from "@/lib/demo/read-only";

const steps = [{ service: "web", operation: "POST /checkout" }, { service: "payments" }];
const post = (url: string, body: string) => new Request(`http://x${url}`, { method: "POST", body });

beforeEach(() => {
	rows.length = 0;
	mockRun.mockReset();
	mockCompare.mockReset();
});

it("guards every handler with traces.read and the writes with the demo guard", () => {
	expect((routeAccess as unknown as { __wrapped: unknown[] }).__wrapped).toEqual(["traces.read", "traces.read", "traces.read", "traces.read", "traces.read", "traces.read", "traces.read"]);
	expect((demo as unknown as { __guarded: unknown[] }).__guarded).toHaveLength(3);
});

describe("run", () => {
	it("answers malformed JSON, a bad funnel and a bad window with 400 before any read", async () => {
		expect((await (run.POST as any)(post("/run", "{nope"))).status).toBe(400);
		expect((await (run.POST as any)(post("/run", JSON.stringify({ definition: { steps: [steps[0]] }, window: { range: "1h" } })))).status).toBe(400);
		const res = await (run.POST as any)(post("/run", JSON.stringify({ definition: { steps }, window: { start: 0, end: 30 * 86_400_000 } })));
		expect(res.status).toBe(400);
		expect((await res.json()).err).toMatch(/7 days/);
		expect(mockRun).not.toHaveBeenCalled();
	});
	it("runs on the session's environment", async () => {
		mockRun.mockResolvedValue({ steps: [], entered: 0 });
		const res = await (run.POST as any)(post("/run", JSON.stringify({ definition: { steps }, window: { range: "1h" }, databaseConfigId: "someone-elses" })));
		expect(res.status).toBe(200);
		expect(mockRun.mock.calls[0][0]).toBe(SCOPE);
	});
	it("does not leak a read failure's details", async () => {
		mockRun.mockRejectedValue(new Error("Code: 241. Memory limit (for query) exceeded: SELECT secret_column"));
		const res = await (run.POST as any)(post("/run", JSON.stringify({ definition: { steps }, window: { range: "1h" } })));
		expect(res.status).toBe(503);
		expect(JSON.stringify(await res.json())).not.toContain("secret_column");
	});
});

describe("compare", () => {
	const get = (qs: string) => (compare.GET as any)(new Request(`http://x/api/telemetry/traces/compare?${qs}`));
	it("refuses missing, malformed or identical trace ids with 400", async () => {
		for (const qs of ["", "a=4bf92f3577b34da6", "a=4bf92f3577b34da6&b=4bf92f3577b34da6", "a=x'--&b=4bf92f3577b34da6", "a=4bf92f3577b34da6&b=abc&baseline=typical"]) expect((await get(qs)).status).toBe(400);
		expect(mockCompare).not.toHaveBeenCalled();
	});
	it("compares two traces, or a trace with its typical trace", async () => {
		mockCompare.mockResolvedValue({ rows: [] });
		expect((await get("a=4bf92f3577b34da6&b=00f067aa0ba902b7")).status).toBe(200);
		expect(mockCompare.mock.calls[0]).toEqual([SCOPE, "4bf92f3577b34da6", "00f067aa0ba902b7"]);
		expect((await get("a=4bf92f3577b34da6&baseline=typical")).status).toBe(200);
		expect(mockCompare.mock.calls[1]).toEqual([SCOPE, "4bf92f3577b34da6", null]);
	});
});

describe("saved funnels", () => {
	it("saves, lists and refuses bad bodies", async () => {
		expect((await (funnels.POST as any)(post("", "[]"))).status).toBe(400);
		expect((await (funnels.POST as any)(post("", JSON.stringify({ name: "x", definition: { steps: [{}] } })))).status).toBe(400);
		const created = await (funnels.POST as any)(post("", JSON.stringify({ name: "Checkout", definition: { steps } })));
		expect(created.status).toBe(201);
		expect(rows[0]).toMatchObject({ organisationId: "org1", projectId: "proj1", databaseConfigId: "db1", createdByUserId: "u1", shared: false });
		const list = await (await (funnels.GET as any)(new Request("http://x"))).json();
		expect(list.data.map((f: any) => f.name)).toEqual(["Checkout"]);
	});
	it("lets only the owner change or delete one, and hides others' private funnels", async () => {
		rows.push({ id: "theirs", name: "T", shared: true, createdByUserId: "u2", databaseConfigId: "db1", definition: { steps }, updatedAt: new Date() });
		rows.push({ id: "private", name: "P", shared: false, createdByUserId: "u2", databaseConfigId: "db1", definition: { steps }, updatedAt: new Date() });
		rows.push({ id: "elsewhere", name: "E", shared: true, createdByUserId: "u1", databaseConfigId: "db2", definition: { steps }, updatedAt: new Date() });
		const patch = (id: string, b: unknown) => (funnel.PATCH as any)(new Request("http://x", { method: "PATCH", body: JSON.stringify(b) }), { params: { id } });
		expect((await patch("theirs", { name: "Mine now" })).status).toBe(403);
		expect((await patch("private", { name: "x" })).status).toBe(404);
		expect((await patch("elsewhere", { name: "x" })).status).toBe(404);
		expect((await patch("bad id!", { name: "x" })).status).toBe(404);
		expect((await (funnel.DELETE as any)(new Request("http://x", { method: "DELETE" }), { params: { id: "theirs" } })).status).toBe(403);
		expect(rows.find((r) => r.id === "theirs")?.name).toBe("T");
		expect((await (funnel.GET as any)(new Request("http://x"), { params: { id: "theirs" } })).status).toBe(200);
	});
});
