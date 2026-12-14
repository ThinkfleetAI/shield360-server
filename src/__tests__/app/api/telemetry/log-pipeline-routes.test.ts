// SHIELD: log pipelines — reading needs logs.read, saving needs
// collector.policy and is audited; malformed bodies and invalid steps are
// answered 400 before the store; a stale version is answered 409.

jest.mock("@/lib/platform/logs/pipeline/store", () => ({ getLogPipeline: jest.fn(), saveLogPipeline: jest.fn() }));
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
				const data = await work({ userId: "u1", databaseConfigId: "db1", organisationId: "o1", projectId: "p1" });
				return { status, json: async () => ({ data }) };
			} catch (err) {
				return { status: (err as { status: number }).status, json: async () => ({ err: (err as Error).message }) };
			}
		},
	};
});
jest.mock("@/lib/access/route-access", () => {
	const wrapped: unknown[] = [];
	return { __wrapped: wrapped, withRouteAccess: (access: unknown, handler: unknown) => (wrapped.push(access), handler) };
});
jest.mock("@/lib/audit/route", () => {
	const audited: unknown[] = [];
	return { __audited: audited, withAudit: (handler: unknown) => (audited.push(handler), handler) };
});
jest.mock("@/lib/demo/read-only", () => ({ withDemoReadOnly: (handler: unknown) => handler }));

import * as pipeline from "@/app/api/telemetry/logs/pipeline/route";
import * as preview from "@/app/api/telemetry/logs/pipeline/preview/route";
import * as routeAccess from "@/lib/access/route-access";
import * as audit from "@/lib/audit/route";
import * as store from "@/lib/platform/logs/pipeline/store";

const mockStore = store as unknown as Record<string, jest.Mock>;

(globalThis as unknown as { Response: { json: unknown } }).Response = {
	json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }),
};
const req = (body?: string, method = "PUT") => new Request("http://x/api/telemetry/logs/pipeline", { method, body });
const drop = { id: "d", type: "drop", when: [{ field: "body", op: "contains", value: "healthz" }] };

it("reads with logs.read, saves with collector.policy (audited), previews with logs.read", () => {
	expect((routeAccess as unknown as { __wrapped: unknown[] }).__wrapped).toEqual(["logs.read", "collector.policy", "logs.read"]);
	expect((audit as unknown as { __audited: unknown[] }).__audited).toHaveLength(1);
});

it("answers malformed JSON, invalid steps and bad versions with 400 before the store", async () => {
	expect((await (pipeline.PUT as any)(req("{nope"))).status).toBe(400);
	expect((await (pipeline.PUT as any)(req(JSON.stringify({ processors: [{ id: "d", type: "drop" }] })))).status).toBe(400);
	expect((await (pipeline.PUT as any)(req(JSON.stringify({ processors: [], version: "1" })))).status).toBe(400);
	expect(mockStore.saveLogPipeline).not.toHaveBeenCalled();
});

it("saves a checked pipeline from the version the editor started at", async () => {
	mockStore.saveLogPipeline.mockResolvedValueOnce({ version: 2 });
	const res = await (pipeline.PUT as any)(req(JSON.stringify({ processors: [drop], version: 1 })));
	expect(res.status).toBe(200);
	const [scope, config, version] = mockStore.saveLogPipeline.mock.calls[0];
	expect(scope.databaseConfigId).toBe("db1");
	expect(config.processors[0].id).toBe("d");
	expect(version).toBe(1);
});

it("answers 409 when someone saved since", async () => {
	mockStore.saveLogPipeline.mockResolvedValueOnce(null);
	expect((await (pipeline.PUT as any)(req(JSON.stringify({ processors: [drop], version: 1 })))).status).toBe(409);
});

it("previews sample lines without storing anything", async () => {
	const res = await (preview.POST as any)(req(JSON.stringify({ processors: [drop], samples: ["GET /healthz", "GET /pay"] }), "POST"));
	const json = await res.json();
	expect(res.status).toBe(200);
	expect(json.data.map((r: { dropped: boolean }) => r.dropped)).toEqual([true, false]);
	expect((await (preview.POST as any)(req(JSON.stringify({ processors: [drop], samples: [] }), "POST"))).status).toBe(400);
	expect((await (preview.POST as any)(req("nope", "POST"))).status).toBe(400);
});
