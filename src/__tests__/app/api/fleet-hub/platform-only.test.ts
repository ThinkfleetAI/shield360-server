/**
 * @jest-environment node
 *
 * SHIELD: Fleet Hub in the cloud. The OpAMP server has no tenants, and in the
 * cloud edition the collector reporting to it is Shield360's own ingest
 * collector, which receives every organisation's telemetry. So there every
 * Fleet Hub route refuses anyone but a platform administrator — an
 * organisation owner included — before it reaches the OpAMP server. An
 * installed deployment keeps its fleet permissions.
 */

jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/licensing/enforcement", () => ({
	refuseChangeForAccess: jest.fn(async () => null),
	refuseWhenLicenseReadOnly: jest.fn(async () => null),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "owner-1", organisationId: "org" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/posthog", () => ({ __esModule: true, default: { fireEvent: jest.fn() } }));
jest.mock("@/lib/platform/alerts/signals", () => ({ emitManagementAlertSignalSafe: jest.fn() }));
jest.mock("@/lib/platform/fleet-hub", () => ({
	getAllAgents: jest.fn(async () => ({ data: [] })),
	getAgentByInstanceId: jest.fn(async () => ({ data: {} })),
	updateAgentConfig: jest.fn(async () => ({ data: {} })),
	updateTlsConnection: jest.fn(async () => ({ data: {} })),
}));

import * as List from "@/app/api/fleet-hub/route";
import * as Detail from "@/app/api/fleet-hub/[id]/route";
import * as Config from "@/app/api/fleet-hub/[id]/config/route";
import * as Tls from "@/app/api/fleet-hub/[id]/tls-connection/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { getCurrentUser } from "@/lib/session";
import { getAgentByInstanceId, getAllAgents, updateAgentConfig, updateTlsConnection } from "@/lib/platform/fleet-hub";

const ID = "0190f3a2-7b1c-7d4e-8f00-123456789abc";

function req(method: string, body?: unknown) {
	const request = {
		method,
		url: "https://app.shield360.ai/api/fleet-hub",
		headers: { get: () => null },
		json: async () => (body === "not json" ? Promise.reject(new SyntaxError("bad")) : body),
		clone: () => request,
	};
	return request as unknown as Request;
}

const calls = () => [
	(List.GET as unknown as (r: Request, c: unknown) => Promise<Response>)(req("GET"), { params: {} }),
	Detail.GET(req("GET"), { params: Promise.resolve({ id: ID }) }),
	Config.POST(req("POST", { config: "receivers: {}" }), { params: Promise.resolve({ id: ID }) }),
	Tls.POST(req("POST", { tlsMin: "1.3" }), { params: Promise.resolve({ id: ID }) }),
];

const opamp = [getAllAgents, getAgentByInstanceId, updateAgentConfig, updateTlsConnection] as jest.Mock[];
const env = { ...process.env };

beforeEach(() => {
	jest.clearAllMocks();
	process.env = { ...env, SHIELD360_PLATFORM_ADMIN_USER_IDS: "staff-1" };
	// An organisation owner: every permission in their own organisation.
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "owner-1", organisationId: "org", roleKey: "owner", permissions: new Set(["*"]) });
	(getCurrentUser as jest.Mock).mockResolvedValue({ id: "owner-1", email: "owner@customer.example" });
});

afterAll(() => {
	process.env = env;
});

describe("in the cloud edition", () => {
	beforeEach(() => {
		process.env.SHIELD360_EDITION = "cloud";
	});

	it("refuses an organization owner on every route, and never reaches the OpAMP server", async () => {
		for (const res of await Promise.all(calls())) expect(res.status).toBe(403);
		for (const fn of opamp) expect(fn).not.toHaveBeenCalled();
	});

	it("lets a platform administrator through", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "staff-1" });
		for (const res of await Promise.all(calls())) expect(res.status).toBe(200);
		for (const fn of opamp) expect(fn).toHaveBeenCalledTimes(1);
	});

	it("still needs the fleet permission, even for a platform administrator", async () => {
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "staff-1" });
		(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "staff-1", organisationId: "org", roleKey: "viewer", permissions: new Set(["metrics.read"]) });
		for (const res of await Promise.all(calls())) expect(res.status).toBe(403);
		for (const fn of opamp) expect(fn).not.toHaveBeenCalled();
	});
});

describe("in an installed deployment", () => {
	beforeEach(() => {
		process.env.SHIELD360_EDITION = "enterprise";
	});

	it("keeps the fleet permissions: an owner manages their own collectors", async () => {
		for (const res of await Promise.all(calls())) expect(res.status).toBe(200);
		for (const fn of opamp) expect(fn).toHaveBeenCalledTimes(1);
	});

	it("refuses a malformed collector id or body before reaching the OpAMP server", async () => {
		const bad = await Promise.all([
			Config.POST(req("POST", { config: "x" }), { params: Promise.resolve({ id: "../agents" }) }),
			Config.POST(req("POST", "not json"), { params: Promise.resolve({ id: ID }) }),
			Config.POST(req("POST", { config: { receivers: {} } }), { params: Promise.resolve({ id: ID }) }),
			Tls.POST(req("POST", { tlsMin: 3 }), { params: Promise.resolve({ id: ID }) }),
		]);
		for (const res of bad) expect(res.status).toBe(400);
		expect(updateAgentConfig).not.toHaveBeenCalled();
		expect(updateTlsConnection).not.toHaveBeenCalled();
	});
});
