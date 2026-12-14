/**
 * @jest-environment node
 *
 * SHIELD: dashboard variables — saving checks every definition (400 with the
 * reason, nothing written), and the options route reads the board's own
 * definitions. Who may call them is the route-access suites' job.
 */
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (_access: unknown, handler: unknown) => handler,
}));
jest.mock("@/lib/audit/route", () => ({
	withAudit: (handler: unknown) => handler,
}));
const mockUpdate = jest.fn();
const mockGet = jest.fn();
jest.mock("@/lib/platform/manage-dashboard/board", () => ({
	updateBoardVariables: (...a: unknown[]) => mockUpdate(...a),
	getBoardVariables: (...a: unknown[]) => mockGet(...a),
}));
const mockOptions = jest.fn();
jest.mock("@/lib/platform/manage-dashboard/variable-options", () => ({
	variableOptions: (...a: unknown[]) => mockOptions(...a),
}));

import { PUT } from "@/app/api/manage-dashboard/board/[id]/variables/route";
import { POST } from "@/app/api/manage-dashboard/board/[id]/variables/options/route";

const BOARD = "11111111-2222-3333-4444-555555555555";
const call = (handler: unknown, id: string, body: string, headers: Record<string, string> = {}) =>
	(handler as (r: Request, c: unknown) => Promise<Response>)(new Request(`http://localhost/x`, { method: "POST", body, headers }), { params: { id } });

beforeEach(() => {
	mockUpdate.mockReset().mockResolvedValue({ data: [] });
	mockGet.mockReset();
	mockOptions.mockReset();
});

it("saves checked definitions", async () => {
	const res = await call(PUT, BOARD, JSON.stringify({ variables: [{ name: "service", kind: "service", includeAll: true }] }));
	expect(res.status).toBe(200);
	expect(mockUpdate).toHaveBeenCalledWith(BOARD, [{ name: "service", label: "service", kind: "service", multi: false, includeAll: true }]);
});

it("refuses malformed JSON, a bad board id and a bad definition without writing", async () => {
	expect((await call(PUT, BOARD, "{")).status).toBe(400);
	expect((await call(PUT, "x' OR 1=1", JSON.stringify({ variables: [] }))).status).toBe(400);
	const bad = await call(PUT, BOARD, JSON.stringify({ variables: [{ name: "a", kind: "query", query: "DELETE FROM shield360_board" }] }));
	expect(bad.status).toBe(400);
	expect((await bad.json()).err).toMatch(/^Variable 1: /);
	expect(mockUpdate).not.toHaveBeenCalled();
});

it("lists each saved variable's values with the request's environment", async () => {
	mockGet.mockResolvedValue([{ name: "tier", label: "Tier", kind: "custom", values: ["gold"], multi: false, includeAll: false }]);
	mockOptions.mockResolvedValue({ values: ["gold"] });
	const res = await call(POST, BOARD, JSON.stringify({ filter: {} }), { "x-shield360-environment": "prod" });
	expect(await res.json()).toEqual({ data: { tier: { values: ["gold"] } } });
	expect(mockGet).toHaveBeenCalledWith(BOARD);
	expect(mockOptions.mock.calls[0][2]).toMatchObject({ environment: "prod" });
});
