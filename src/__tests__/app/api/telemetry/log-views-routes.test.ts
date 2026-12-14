// SHIELD: saved views — the log explorer's view routes need logs.read and
// answer a body that is not JSON with 400 before touching the store.

jest.mock("@/lib/platform/saved-views/store", () => ({ listSavedViews: jest.fn(), createSavedView: jest.fn(), updateSavedView: jest.fn(), deleteSavedView: jest.fn() }));
jest.mock("@/lib/platform/saved-views/scope", () => ({
	readSavedViewJson: async (r: Request) => {
		try {
			const b = JSON.parse(await r.text());
			return b && typeof b === "object" && !Array.isArray(b) ? b : null;
		} catch {
			return null;
		}
	},
	withSavedViewScope: async (_r: Request, work: (s: unknown) => Promise<unknown>, status = 200) => {
		const data = await work({ userId: "u1" });
		return { status, json: async () => ({ data }) };
	},
}));
jest.mock("@/lib/access/route-access", () => {
	const wrapped: unknown[] = [];
	return { __wrapped: wrapped, withRouteAccess: (access: unknown, handler: unknown) => (wrapped.push(access), handler) };
});

import * as views from "@/app/api/telemetry/logs/views/route";
import * as view from "@/app/api/telemetry/logs/views/[id]/route";
import * as routeAccess from "@/lib/access/route-access";
import * as store from "@/lib/platform/saved-views/store";

const mockStore = store as unknown as Record<string, jest.Mock>;

(globalThis as unknown as { Response: { json: unknown } }).Response = {
	json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }),
};
const req = (body?: string) => new Request("http://x/api/telemetry/logs/views", { method: "POST", body });

it("guards every handler with logs.read", () => {
	expect((routeAccess as unknown as { __wrapped: unknown[] }).__wrapped).toEqual(["logs.read", "logs.read", "logs.read", "logs.read"]);
});

it("answers malformed JSON with 400 and never reaches the store", async () => {
	expect((await (views.POST as any)(req("{nope"))).status).toBe(400);
	expect((await (view.PATCH as any)(req("[]"), { params: { id: "v1" } })).status).toBe(400);
	expect(mockStore.createSavedView).not.toHaveBeenCalled();
	expect(mockStore.updateSavedView).not.toHaveBeenCalled();
});

it("creates log views with 201 and deletes by id", async () => {
	mockStore.createSavedView.mockResolvedValue({ id: "v1" });
	expect((await (views.POST as any)(req(JSON.stringify({ name: "x" })))).status).toBe(201);
	expect(mockStore.createSavedView.mock.calls[0][1]).toBe("logs");
	mockStore.deleteSavedView.mockResolvedValue({ id: "v1" });
	await (view.DELETE as any)(new Request("http://x", { method: "DELETE" }), { params: { id: "v1" } });
	expect(mockStore.deleteSavedView.mock.calls[0].slice(1)).toEqual(["logs", "v1"]);
});
