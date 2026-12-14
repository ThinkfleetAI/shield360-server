/**
 * @jest-environment node
 *
 * SHIELD: cost behind everything — the three entity cost routes. Each serves
 * only its own workspace's kinds (Engineering never gets a person's spend),
 * sits under its workspace's module so the workspace gate refuses everyone
 * else, reads the caller's own environment (never one in the request), and
 * refuses malformed input with a 400.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (key: string, handler: (request: Request) => Promise<Response>) => {
		const wrapped = (request: Request) => handler(request);
		(wrapped as unknown as { access: string }).access = key;
		return wrapped;
	},
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn(async () => [null, "cfg_session"]) }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn(async () => [null, { databaseConfigId: "cfg_session", userId: "u1" }]) }));
jest.mock("@/lib/platform/cost/entity-cost", () => ({
	readEngineeringCosts: jest.fn(async (_t: string, req: { kind: string }) => ({ kind: req.kind, costs: {} })),
	readAiAssetCosts: jest.fn(async () => ({ kind: "ai_asset", costs: {} })),
}));
jest.mock("@/lib/platform/cost/case-cost", () => ({ readCaseCosts: jest.fn(async () => ({ kind: "case", costs: {} })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Engineering from "@/app/api/telemetry/cost/route";
import * as Security from "@/app/api/cases/cost/route";
import * as Compliance from "@/app/api/governance/inventory/cost/route";
import { readAiAssetCosts, readEngineeringCosts } from "@/lib/platform/cost/entity-cost";
import { readCaseCosts } from "@/lib/platform/cost/case-cost";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { eitherModulesForApi, moduleForApiPath, sharedModulesForApi } from "@/lib/modules/routes";
import { workspacesReach } from "@/lib/workspaces/access";
import type { WorkspaceId } from "@/lib/workspaces/catalog";

const mocked = (fn: unknown) => fn as jest.Mock;
const get = (path: string) => ({ method: "GET", url: `https://app.shield360.ai${path}`, headers: { get: () => null } }) as unknown as Request;
const call = async (handler: unknown, path: string) => {
	const res = await (handler as (r: Request) => Promise<Response>)(get(path));
	return { status: res.status, body: await res.json() };
};

beforeEach(() => jest.clearAllMocks());

describe("Engineering: /api/telemetry/cost", () => {
	it("reads a page of services in the session's own environment", async () => {
		const { status } = await call(Engineering.GET, "/api/telemetry/cost?kind=service&id=checkout&id=search&range=1h&databaseConfigId=cfg_other");
		expect(status).toBe(200);
		const [tenant, req] = mocked(readEngineeringCosts).mock.calls[0];
		expect(tenant).toBe("cfg_session");
		expect(req).toMatchObject({ kind: "service", ids: ["checkout", "search"] });
		expect(req.window.end.getTime() - req.window.start.getTime()).toBe(3_600_000);
	});

	it.each([
		["a person's spend is Finance's", "kind=person&id=u1&range=1h"],
		["a team's spend is Finance's", "kind=team&id=t1&range=1h"],
		["a case is Security's", "kind=case&id=abcdefgh12&range=1h"],
		["no ids", "kind=service&range=1h"],
		["a range the page has not", "kind=service&id=a&range=90d"],
		["two windows at once", "kind=service&id=a&range=1h&from=2026-11-17T00:00:00Z&to=2026-11-17T01:00:00Z"],
		["a trace id that is not one", "kind=trace&id=nope&range=1h"],
		["an endpoint without its service", "kind=endpoint&id=GET%20%2Fcart&range=1h"],
		["a service on a kind that takes none", "kind=host&id=vm&range=1h&service=x"],
		["a window longer than a week", "kind=trace&id=abcdabcdabcdabcd&from=2026-11-01T00:00:00Z&to=2026-11-17T00:00:00Z"],
	])("refuses %s with a 400", async (_what, query) => {
		const { status } = await call(Engineering.GET, `/api/telemetry/cost?${query}`);
		expect(status).toBe(400);
		expect(readEngineeringCosts).not.toHaveBeenCalled();
	});

	it("a caller with no environment of their own reads nothing", async () => {
		mocked(resolveCollectorTenant).mockResolvedValueOnce(["Unauthorized", null]);
		const { status } = await call(Engineering.GET, "/api/telemetry/cost?kind=service&id=a&range=1h");
		expect(status).toBe(401);
		expect(readEngineeringCosts).not.toHaveBeenCalled();
	});

	it("needs telemetry read", () => {
		expect((Engineering.GET as unknown as { access: string }).access).toBe("observability.read");
	});
});

describe("Security: /api/cases/cost", () => {
	it("reads a page of cases in the session's environment, with cases.read", async () => {
		const { status } = await call(Security.GET, "/api/cases/cost?kind=case&id=ckabc12345&id=ckdef67890");
		expect(status).toBe(200);
		expect(mocked(readCaseCosts).mock.calls[0]).toEqual(["cfg_session", ["ckabc12345", "ckdef67890"]]);
		expect((Security.GET as unknown as { access: string }).access).toBe("cases.read");
	});

	it("serves no Engineering kinds", async () => {
		expect((await call(Security.GET, "/api/cases/cost?kind=service&id=checkout")).status).toBe(400);
		expect(readCaseCosts).not.toHaveBeenCalled();
	});
});

describe("Compliance: /api/governance/inventory/cost", () => {
	it("reads the inventory's applications and models over 30 days by default, with inventory.read", async () => {
		const { status } = await call(Compliance.GET, "/api/governance/inventory/cost?kind=ai_asset&id=app%3Acheckout&id=model%3Agpt-4o");
		expect(status).toBe(200);
		const [tenant, ids, window] = mocked(readAiAssetCosts).mock.calls[0];
		expect(tenant).toBe("cfg_session");
		expect(ids).toEqual(["app:checkout", "model:gpt-4o"]);
		expect(window.end.getTime() - window.start.getTime()).toBe(30 * 86_400_000);
		expect((Compliance.GET as unknown as { access: string }).access).toBe("inventory.read");
	});

	it("refuses another kind, another id shape and a range", async () => {
		expect((await call(Compliance.GET, "/api/governance/inventory/cost?kind=service&id=checkout")).status).toBe(400);
		expect((await call(Compliance.GET, "/api/governance/inventory/cost?kind=ai_asset&id=vendor%3Aopenai")).status).toBe(400);
		expect((await call(Compliance.GET, "/api/governance/inventory/cost?kind=ai_asset&id=app%3Ax&range=1h")).status).toBe(400);
		expect((await call(Compliance.GET, "/api/governance/inventory/cost?kind=ai_asset&id=app%3Ax&days=90")).status).toBe(400);
		expect(readAiAssetCosts).not.toHaveBeenCalled();
	});
});

describe("workspace authorization", () => {
	const reaches = (workspaces: WorkspaceId[], path: string) =>
		workspacesReach(workspaces, [moduleForApiPath(path)!, ...eitherModulesForApi(path, "GET"), ...sharedModulesForApi(path, "GET")]);

	it("each route belongs to its own workspace's module", () => {
		expect(moduleForApiPath("/api/telemetry/cost")).toBe("observability");
		expect(moduleForApiPath("/api/cases/cost")).toBe("security");
		expect(moduleForApiPath("/api/governance/inventory/cost")).toBe("compliance");
		// No second module opens them.
		for (const path of ["/api/telemetry/cost", "/api/cases/cost", "/api/governance/inventory/cost"]) {
			expect(eitherModulesForApi(path, "GET")).toEqual([]);
			expect(sharedModulesForApi(path, "GET")).toEqual([]);
		}
	});

	it("an Engineering-only person reaches service costs and nothing else's", () => {
		expect(reaches(["engineering"], "/api/telemetry/cost")).toBe(true);
		expect(reaches(["engineering"], "/api/cases/cost")).toBe(false);
		expect(reaches(["engineering"], "/api/governance/inventory/cost")).toBe(false);
		// Per-person spend stays Finance's.
		expect(reaches(["engineering"], "/api/costs")).toBe(false);
	});

	it("Security, Finance reach only their own; compliance kinds are in security", () => {
		expect(reaches(["security"], "/api/telemetry/cost")).toBe(false);
		expect(reaches(["security"], "/api/cases/cost")).toBe(true);
		expect(reaches(["security"], "/api/governance/inventory/cost")).toBe(true);
		expect(reaches(["finance"], "/api/telemetry/cost")).toBe(false);
		expect(reaches(["finance"], "/api/cases/cost")).toBe(false);
	});
});
