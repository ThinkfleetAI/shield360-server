/**
 * @jest-environment node
 *
 * SHIELD: the dashboard layout, import, export and folder routes were reachable
 * by any signed-in member. Each one now asks for a dashboard permission, and a
 * refusal stops the handler before anything is read or written.
 */
const mockAllowed = { value: true };
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (access: string, handler: (...a: unknown[]) => unknown) => {
		const wrapped = (...a: unknown[]) =>
			mockAllowed.value ? handler(...a) : Response.json({ err: "refused" }, { status: 403 });
		(wrapped as unknown as { access: string }).access = access;
		return wrapped;
	},
}));
jest.mock("@/lib/audit/route", () => ({
	withAudit: (handler: unknown) => handler,
}));
jest.mock("@/lib/posthog", () => ({ __esModule: true, default: { fireEvent: jest.fn() } }));
const mockBoard = {
	importBoardLayout: jest.fn(),
	getBoardLayout: jest.fn(),
	updateBoardLayout: jest.fn(),
	getMainDashboard: jest.fn(),
};
jest.mock("@/lib/platform/manage-dashboard/board", () => ({
	importBoardLayout: (...a: unknown[]) => mockBoard.importBoardLayout(...a),
	getBoardLayout: (...a: unknown[]) => mockBoard.getBoardLayout(...a),
	updateBoardLayout: (...a: unknown[]) => mockBoard.updateBoardLayout(...a),
	getMainDashboard: (...a: unknown[]) => mockBoard.getMainDashboard(...a),
}));
const mockHeirarchy = jest.fn();
jest.mock("@/lib/platform/manage-dashboard/heirarchy", () => ({
	getHeirarchy: (...a: unknown[]) => mockHeirarchy(...a),
}));
jest.mock("@/lib/demo/read-only", () => ({ isDemoRequest: async () => false }));

import { POST as importPOST } from "@/app/api/manage-dashboard/board/layout/import/route";
import { GET as layoutGET, PUT as layoutPUT } from "@/app/api/manage-dashboard/board/[id]/layout/route";
import { GET as exportGET } from "@/app/api/manage-dashboard/board/[id]/layout/export/route";
import { GET as mainGET } from "@/app/api/manage-dashboard/board/main/layout/route";
import { GET as heirarchyGET } from "@/app/api/manage-dashboard/folder/get-heirarchy/route";

const accessOf = (handler: unknown) => (handler as { access?: string }).access;
const call = (handler: unknown, body?: string) =>
	(handler as (r: Request, c: unknown) => Promise<Response>)(
		new Request("http://localhost/x", { method: body === undefined ? "GET" : "POST", body }),
		{ params: { id: "11111111-2222-3333-4444-555555555555" } }
	);

beforeEach(() => {
	mockAllowed.value = true;
	Object.values(mockBoard).forEach((m) => m.mockReset().mockResolvedValue({ data: {} }));
	mockHeirarchy.mockReset().mockResolvedValue({ data: [] });
});

it("asks each route for the matching dashboard permission", () => {
	expect(accessOf(importPOST)).toBe("dashboard.create");
	expect(accessOf(layoutPUT)).toBe("dashboard.update");
	expect(accessOf(layoutGET)).toBe("dashboard.read");
	expect(accessOf(exportGET)).toBe("dashboard.read");
	expect(accessOf(mainGET)).toBe("dashboard.read");
	expect(accessOf(heirarchyGET)).toBe("dashboard.read");
});

it("reads and writes nothing when the permission is refused", async () => {
	mockAllowed.value = false;
	for (const [handler, body] of [
		[importPOST, "{}"],
		[layoutPUT, "{}"],
		[layoutGET, undefined],
		[exportGET, undefined],
		[mainGET, undefined],
		[heirarchyGET, undefined],
	] as const) {
		expect((await call(handler, body)).status).toBe(403);
	}
	Object.values(mockBoard).forEach((m) => expect(m).not.toHaveBeenCalled());
	expect(mockHeirarchy).not.toHaveBeenCalled();
});

it("refuses a malformed layout update with 400 and writes nothing", async () => {
	const res = await call(layoutPUT, "{");
	expect(res.status).toBe(400);
	expect(mockBoard.updateBoardLayout).not.toHaveBeenCalled();
});
