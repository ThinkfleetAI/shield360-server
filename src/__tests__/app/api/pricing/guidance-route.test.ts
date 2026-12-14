/**
 * @jest-environment node
 *
 * SHIELD: route access — the pricing guidance reads the caller's spans, so it
 * needs a signed-in caller who may read metrics.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined), withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/platform/pricing/guidance", () => ({ getCostPricingGuidance: jest.fn(async () => ({ autoEnabled: true, missingCostSpans: 0, showBackfillBanner: false })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { POST } from "@/app/api/pricing/guidance/route";
import { getCostPricingGuidance } from "@/lib/platform/pricing/guidance";
import { currentPrincipal } from "@/lib/rbac/permissions";

const as = (permissions: string[] | null) =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
const post = (body: unknown) =>
	POST(new Request("http://localhost/api/pricing/guidance", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }));
const WINDOW = { timeLimit: { start: "2026-11-15T00:00:00.000Z", end: "2026-11-16T00:00:00.000Z", type: "24H" } };

beforeEach(() => jest.clearAllMocks());

describe("POST /api/pricing/guidance", () => {
	it("refuses a caller who is not signed in, or may not read metrics", async () => {
		as(null);
		expect((await post(WINDOW)).status).toBe(401);
		as(["compliance.dataprotection.view"]);
		expect((await post(WINDOW)).status).toBe(403);
		expect(getCostPricingGuidance).not.toHaveBeenCalled();
	});

	it("answers a caller who may read metrics, and refuses a malformed body", async () => {
		as(["metrics.read"]);
		expect((await post(WINDOW)).status).toBe(200);
		expect((await post("{not json")).status).toBe(400);
	});
});
