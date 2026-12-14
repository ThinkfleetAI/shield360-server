/**
 * @jest-environment node
 *
 * SHIELD: in-flight evaluation — the coverage route: permission enforced,
 * malformed JSON refused, mode follows the data retention setting.
 */
const mockAccess = jest.fn();
jest.mock("@/lib/rbac/current", () => ({
	withCurrentOrganisationPermission: (permission: string, handler: (r: Request) => Promise<Response>) => async (r: Request) => {
		const denied = await mockAccess(permission);
		return denied || handler(r);
	},
}));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn() }));
jest.mock("@/lib/platform/retention/apply", () => ({ mayStoreContent: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { evaluationConfigs: { findFirst: jest.fn() } } }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));

import { POST } from "@/app/api/evaluation/in-flight/route";
import { getDBConfigByUser } from "@/lib/db-config";
import { mayStoreContent } from "@/lib/platform/retention/apply";
import prisma from "@/lib/prisma";
import { intelligenceDataCollector } from "@/lib/platform/common";

const req = (body: string) => new Request("http://x/api/evaluation/in-flight", { method: "POST", body }) as never;
const range = JSON.stringify({ timeLimit: { start: "2026-10-01T00:00:00Z", end: "2026-10-02T00:00:00Z" } });

beforeEach(() => {
	jest.clearAllMocks();
	mockAccess.mockResolvedValue(null);
	(getDBConfigByUser as jest.Mock).mockResolvedValue({ id: "db-1" });
	(prisma.evaluationConfigs.findFirst as jest.Mock).mockResolvedValue({ auto: true, meta: JSON.stringify({ inFlightPerMinute: 30 }) });
	(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [{ outcome: "evaluated", n: 3 }] });
});

it("asks for the evaluation read permission with a neutral key", async () => {
	mockAccess.mockResolvedValue(new Response(null, { status: 403 }));
	expect((await POST(req(range))).status).toBe(403);
	expect(mockAccess).toHaveBeenCalledWith("evaluation.read");
});

it("refuses malformed JSON and a malformed period", async () => {
	expect((await POST(req("{nope"))).status).toBe(400);
	expect((await POST(req(JSON.stringify({ timeLimit: { start: "x", end: "y" } })))).status).toBe(400);
});

it("reports in-flight mode with counts and caps when content is not stored", async () => {
	(mayStoreContent as jest.Mock).mockResolvedValue(false);
	const res = await POST(req(range));
	expect(res.status).toBe(200);
	expect(await res.json()).toEqual({
		mode: "in_flight",
		auto: true,
		counts: { evaluated: 3, skipped: 0, expired: 0, failed: 0, capped: 0 },
		caps: { perMinute: 30, dailyCalls: 2000, dailyCostUsd: 0 },
	});
	expect(mayStoreContent).toHaveBeenCalledWith("db-1", "prompt");
});

it("reports stored mode, without reading coverage, when content is stored", async () => {
	(mayStoreContent as jest.Mock).mockResolvedValue(true);
	const body = await (await POST(req(range))).json();
	expect(body.mode).toBe("stored");
	expect(intelligenceDataCollector).not.toHaveBeenCalled();
});

it("answers 404 without a current environment", async () => {
	(getDBConfigByUser as jest.Mock).mockResolvedValue(undefined);
	expect((await POST(req(range))).status).toBe(404);
});
