// SHIELD: a signed-in owner opening Telemetry → Releases or Feedback. A session
// request carries no database config of its own (only an API key binds one), so
// these routes read the caller's current config; they once refused every
// browser session with "Unauthorized user!".

jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (_access: string, handler: unknown) => handler }));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn() }));
jest.mock("@/lib/tenancy/request-database", () => ({ DatabaseSelectionError: class extends Error {} }));
jest.mock("@/lib/platform/releases/read", () => ({ listReleaseApps: jest.fn().mockResolvedValue([]), listReleases: jest.fn(), compareRelease: jest.fn() }));
jest.mock("@/lib/platform/feedback/read", () => ({ FEEDBACK_DEFAULT_DAYS: 30, FEEDBACK_MAX_DAYS: 90, feedbackSummary: jest.fn().mockResolvedValue({ worst: [] }), feedbackForTrace: jest.fn(), rootSpans: jest.fn(), feedbackWindow: () => ({ start: new Date() }) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { GET as releases } from "@/app/api/telemetry/releases/route";
import { GET as feedback } from "@/app/api/telemetry/feedback/route";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { getDBConfigByUser } from "@/lib/db-config";
import { listReleaseApps } from "@/lib/platform/releases/read";

(globalThis as unknown as { Response: { json: unknown } }).Response = {
	json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }),
};
const call = (handler: unknown, url: string) => (handler as (r: Request) => Promise<{ status: number }>)(new Request(url));

beforeEach(() => {
	(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { databaseConfigId: undefined, userId: "owner", via: "session" }]);
	(getDBConfigByUser as jest.Mock).mockResolvedValue({ id: "clcurrentconfig0000000000" });
});

it("reads a session's current config for Releases and Feedback", async () => {
	expect((await call(releases, "http://x/api/telemetry/releases")).status).toBe(200);
	expect(listReleaseApps).toHaveBeenCalledWith("clcurrentconfig0000000000");
	expect((await call(feedback, "http://x/api/telemetry/feedback?days=7")).status).toBe(200);
});

it("still refuses a session with no config selected", async () => {
	(getDBConfigByUser as jest.Mock).mockResolvedValue(null);
	expect((await call(releases, "http://x/api/telemetry/releases")).status).toBe(401);
});
