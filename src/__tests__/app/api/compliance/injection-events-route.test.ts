/**
 * @jest-environment node
 */

// SHIELD: who may read and export prompt-injection detections, and whose.

jest.mock("@/lib/rbac/permissions", () => {
	const actual = jest.requireActual("@/lib/rbac/permissions");
	return { ...actual, currentPrincipal: jest.fn() };
});
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/audit/route", () => ({
	withAccessLog: (_event: unknown, handler: unknown) => handler,
	reportScope: jest.fn(),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/compliance/injection-events", () => ({
	...jest.requireActual("@/lib/platform/compliance/injection-events"),
	getInjectionEventsReport: jest.fn(),
	buildInjectionEventsCsv: jest.fn(),
}));
jest.mock("@/lib/platform/collector/policy", () => ({
	getCollectorPolicy: jest.fn().mockResolvedValue({ injectionMode: "block", gatewayInjectionMode: "warn" }),
}));

import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { buildInjectionEventsCsv, getInjectionEventsReport } from "@/lib/platform/compliance/injection-events";
import { POST as REPORT } from "@/app/api/compliance/injection-events/route";
import { POST as EXPORT } from "@/app/api/compliance/injection-events/export/route";

const roleGrants = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const as = (permissions: string[] | null) =>
	(currentPrincipal as jest.Mock).mockResolvedValue(
		permissions ? { userId: "u1", organisationId: "org1", roleKey: "custom", permissions } : null
	);

const WINDOW = { timeLimit: { start: "2026-09-20T00:00:00Z", end: "2026-09-27T00:00:00Z" } };
const post = (body: string) =>
	new Request("http://localhost/api/compliance/injection-events", { method: "POST", body, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "tenant-a"]);
	(getInjectionEventsReport as jest.Mock).mockResolvedValue({ summary: { events: 1 }, events: [] });
	(buildInjectionEventsCsv as jest.Mock).mockResolvedValue("Event ID\n");
});

describe("POST /api/compliance/injection-events", () => {
	it("refuses a caller who is not signed in", async () => {
		as(null);
		expect((await REPORT(post(JSON.stringify(WINDOW)))).status).toBe(401);
		expect(getInjectionEventsReport).not.toHaveBeenCalled();
	});

	it("refuses a role without compliance.injection.view", async () => {
		as(["metrics.read", "compliance.dataprotection.view"]);
		expect((await REPORT(post(JSON.stringify(WINDOW)))).status).toBe(403);
		expect(getInjectionEventsReport).not.toHaveBeenCalled();
	});

	it("lets the compliance, analyst and viewer roles read it, for their own tenant only", async () => {
		for (const role of ["compliance", "analyst", "viewer", "admin"]) {
			as(roleGrants(role));
			const res = await REPORT(post(JSON.stringify({ ...WINDOW, tenantId: "tenant-b", databaseConfigId: "tenant-b" })));
			expect(res.status).toBe(200);
		}
		for (const call of (getInjectionEventsReport as jest.Mock).mock.calls) expect(call[0]).toBe("tenant-a");
		const body = await (await REPORT(post(JSON.stringify(WINDOW)))).json();
		expect(body.data.modes).toEqual({ agents: "block", gateway: "warn" });
	});

	it("keeps the member role out", async () => {
		as(roleGrants("member"));
		expect((await REPORT(post(JSON.stringify(WINDOW)))).status).toBe(403);
	});

	it("answers malformed JSON with 400", async () => {
		as(roleGrants("compliance"));
		expect((await REPORT(post("{not json"))).status).toBe(400);
		expect((await REPORT(post("[1,2]"))).status).toBe(400);
		expect(getInjectionEventsReport).not.toHaveBeenCalled();
	});

	it("refuses a caller with no database config for the current project", async () => {
		as(roleGrants("compliance"));
		(resolveCollectorTenant as jest.Mock).mockResolvedValue(["No database config present!", null]);
		expect((await REPORT(post(JSON.stringify(WINDOW)))).status).toBe(403);
		expect(getInjectionEventsReport).not.toHaveBeenCalled();
	});

	it("drops filters that are not well formed before they reach a query", async () => {
		as(roleGrants("compliance"));
		await REPORT(post(JSON.stringify({ ...WINDOW, action: "delete", source: "x'; DROP", category: "exfil", fingerprint: "zz" })));
		expect((getInjectionEventsReport as jest.Mock).mock.calls[0][2]).toEqual(
			expect.objectContaining({ action: undefined, source: undefined, category: "exfil", fingerprint: undefined })
		);
	});

	// SHIELD: the AI proxy records detections with origin "proxy".
	it("filters by the AI proxy origin, and drops an origin it does not know", async () => {
		as(roleGrants("compliance"));
		await REPORT(post(JSON.stringify({ ...WINDOW, origin: "proxy" })));
		expect((getInjectionEventsReport as jest.Mock).mock.calls[0][2]).toEqual(expect.objectContaining({ origin: "proxy" }));
		await REPORT(post(JSON.stringify({ ...WINDOW, origin: "proxy' OR 1=1" })));
		expect((getInjectionEventsReport as jest.Mock).mock.calls[1][2]).toEqual(expect.objectContaining({ origin: undefined }));
	});
});

// SHIELD: security per app — the app filter reaches the report only as a well-formed name.
describe("app filter", () => {
	it("passes a well-formed app and drops anything else", async () => {
		as(roleGrants("compliance"));
		await REPORT(post(JSON.stringify({ ...WINDOW, app: "checkout-api" })));
		expect((getInjectionEventsReport as jest.Mock).mock.calls[0][2]).toEqual(expect.objectContaining({ app: "checkout-api" }));
		await REPORT(post(JSON.stringify({ ...WINDOW, app: "x' OR 1=1" })));
		expect((getInjectionEventsReport as jest.Mock).mock.calls[1][2]).toEqual(expect.objectContaining({ app: undefined }));
	});
});

describe("POST /api/compliance/injection-events/export", () => {
	it("needs compliance.injection.export, which viewers and analysts do not have", async () => {
		for (const role of ["viewer", "analyst"]) {
			as(roleGrants(role));
			expect((await EXPORT(post(JSON.stringify(WINDOW)))).status).toBe(403);
		}
		as(roleGrants("compliance"));
		const res = await EXPORT(post(JSON.stringify(WINDOW)));
		expect(res.status).toBe(200);
		expect(buildInjectionEventsCsv).toHaveBeenCalledWith("tenant-a", expect.anything(), expect.anything());
	});

	it("answers malformed JSON with 400", async () => {
		as(roleGrants("compliance"));
		expect((await EXPORT(post("{"))).status).toBe(400);
	});
});
