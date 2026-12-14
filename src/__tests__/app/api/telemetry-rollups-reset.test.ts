/**
 * @jest-environment node
 */
// SHIELD: the operator's reset of span rollup coverage (after a restore from
// backup): the cron secret only, a validated id, never a customer's ClickHouse.
const mockReset = jest.fn();
jest.mock("@/lib/platform/telemetry/trace-rollups/backfill", () => ({
	resetTraceRollupCoverageFor: (...a: unknown[]) => mockReset(...a),
	runTraceRollupBackfill: jest.fn(async () => ({ ran: false, reason: "disabled", tenants: [] })),
}));

import { POST as reset } from "@/app/api/telemetry-rollups/reset/route";
import { POST as backfill } from "@/app/api/telemetry-rollups/backfill/route";

const SECRET = "reset-secret-value";
const request = (body: string, secret = SECRET) =>
	new Request("http://localhost/api/telemetry-rollups/reset", { method: "POST", headers: { "X-CRON-JOB": secret, "content-type": "application/json" }, body });

const ORIGINAL = process.env.CRON_JOB_SECRET;
beforeEach(() => {
	process.env.CRON_JOB_SECRET = SECRET;
	mockReset.mockReset().mockResolvedValue({ ok: true });
});
afterAll(() => {
	process.env.CRON_JOB_SECRET = ORIGINAL;
});

it("needs the cron secret", async () => {
	expect((await reset(request(JSON.stringify({ databaseConfigId: "cfg-123456" }), "nope"))).status).toBe(401);
	expect((await backfill(request("{}", "nope"))).status).toBe(401);
	expect(mockReset).not.toHaveBeenCalled();
});

it("is a 400 for a body that is not JSON or an id that is not one", async () => {
	expect((await reset(request("{oops"))).status).toBe(400);
	expect((await reset(request(JSON.stringify({ databaseConfigId: "x'; DROP" })))).status).toBe(400);
	expect(mockReset).not.toHaveBeenCalled();
});

it("resets a managed database, and refuses a customer's own", async () => {
	expect((await reset(request(JSON.stringify({ databaseConfigId: "cfg-123456" })))).status).toBe(200);
	expect(mockReset).toHaveBeenCalledWith("cfg-123456");
	mockReset.mockResolvedValueOnce({ ok: false, reason: "customer-owned" });
	expect((await reset(request(JSON.stringify({ databaseConfigId: "cfg-999999" })))).status).toBe(409);
});

it("the backfill does nothing until it is turned on", async () => {
	const res = await backfill(request("{}"));
	expect(await res.json()).toMatchObject({ ran: false, reason: "disabled" });
});
