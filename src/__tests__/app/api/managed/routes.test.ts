/**
 * @jest-environment node
 *
 * SHIELD: managed services — the /api/managed routes: who may grant, change
 * and revoke a provider's access; that only a provider's staff report
 * findings and only the organisation acts on them; malformed JSON is a 400;
 * and every change is audited without addresses.
 */
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => ({ id: "staff_1", name: "Ana", email: "ana@shield360.ai" })) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn(async () => undefined) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/managed/grants", () => {
	const actual = jest.requireActual("@/lib/managed/grants");
	return {
		...actual,
		createGrant: jest.fn(async () => ({ id: "grant_1", providerKey: "shield360", expiresAt: "2027-01-01T23:59:59.999Z", staff: [{ email: "ana@shield360.ai", added: true }] })),
		listGrants: jest.fn(async () => []),
		updateGrant: jest.fn(async () => ({ id: "grant_1", providerKey: "shield360", expiresAt: "2027-01-01T23:59:59.999Z", staff: [] })),
		revokeGrant: jest.fn(async () => ({ id: "grant_1", removed: 2 })),
		grantProvider: jest.fn(async () => jest.requireActual("@/lib/managed/providers").managedProvider("shield360")),
	};
});
jest.mock("@/lib/managed/findings", () => ({
	createFinding: jest.fn(async (_org: string, author: { providerKey: string }) => ({
		finding: { id: "f1", severity: "high", category: "spend", providerKey: author.providerKey },
		created: true,
	})),
	listFindings: jest.fn(async () => []),
	updateFindingStatus: jest.fn(async () => ({ id: "f1", status: "resolved" })),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Grants from "@/app/api/managed/grants/route";
import * as Grant from "@/app/api/managed/grants/[id]/route";
import * as Findings from "@/app/api/managed/findings/route";
import * as Finding from "@/app/api/managed/findings/[id]/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { recordAuditEvent } from "@/lib/audit/route";
import { createFinding, updateFindingStatus } from "@/lib/managed/findings";
import { createGrant, revokeGrant } from "@/lib/managed/grants";
import { PROVIDER_PERMISSIONS, SYSTEM_ROLES } from "@/lib/rbac/catalog";

class FullResponse {
	status: number;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new FullResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const as = (permissions: string[], provider?: { key: string; ended: boolean }) =>
	mocked(currentPrincipal).mockResolvedValue({
		kind: "user",
		userId: provider ? "staff_1" : "admin_1",
		organisationId: "org_a",
		roleKey: provider ? "provider" : "x",
		permissions: new Set(permissions),
		organisationPermissions: new Set(permissions),
		...(provider ? { provider: { key: provider.key, grantId: "grant_1", expiresAt: null, ended: provider.ended } } : {}),
	});
const asProvider = (ended = false) => as(ended ? [] : PROVIDER_PERMISSIONS, { key: "shield360", ended });
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const req = (url: string, method: string, body?: string) =>
	new Request(`http://localhost${url}`, { method, body, headers: { "Content-Type": "application/json" } });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const res = (r: unknown) => r as FullResponse;

beforeEach(() => {
	jest.clearAllMocks();
	as(role("admin"));
});

describe("granting a provider access", () => {
	const body = JSON.stringify({ providerKey: "shield360", expiresOn: day(30), staff: ["ana@shield360.ai"] });

	it("is for whoever manages the managed service, never a provider or a member", async () => {
		expect(res(await Grants.POST(req("/api/managed/grants", "POST", body))).status).toBe(201);
		expect(createGrant).toHaveBeenCalledWith("org_a", "admin_1", expect.objectContaining({ staff: ["ana@shield360.ai"] }));
		for (const who of [() => as(role("member")), () => as(role("analyst")), () => asProvider()]) {
			who();
			expect(res(await Grants.POST(req("/api/managed/grants", "POST", body))).status).toBe(403);
			expect(res(await Grants.GET(req("/api/managed/grants", "GET"))).status).toBe(403);
		}
		expect(createGrant).toHaveBeenCalledTimes(1);
	});

	it("refuses malformed JSON and addresses that are not the provider's with 400", async () => {
		expect(res(await Grants.POST(req("/api/managed/grants", "POST", "{nope"))).status).toBe(400);
		const outsider = JSON.stringify({ providerKey: "shield360", expiresOn: day(30), staff: ["friend@customer.example"] });
		expect(res(await Grants.POST(req("/api/managed/grants", "POST", outsider))).status).toBe(400);
		expect(res(await Grant.PATCH(req("/api/managed/grants/grant_1", "PATCH", "{nope"), ctx("grant_1"))).status).toBe(400);
		expect(createGrant).not.toHaveBeenCalled();
	});

	it("audits the grant without the addresses", async () => {
		await Grants.POST(req("/api/managed/grants", "POST", body));
		const event = mocked(recordAuditEvent).mock.calls[0][0];
		expect(event.action).toBe("managed.grant.create");
		expect(JSON.stringify(event)).not.toContain("ana@shield360.ai");
	});

	it("revokes, and refuses an id that is not one", async () => {
		expect(res(await Grant.DELETE(req("/api/managed/grants/grant_1", "DELETE"), ctx("grant_1"))).status).toBe(200);
		expect(revokeGrant).toHaveBeenCalledWith("org_a", "grant_1", "admin_1");
		expect(res(await Grant.DELETE(req("/api/managed/grants/x", "DELETE"), ctx("a b"))).status).toBe(404);
		asProvider();
		expect(res(await Grant.DELETE(req("/api/managed/grants/grant_1", "DELETE"), ctx("grant_1"))).status).toBe(403);
	});
});

describe("findings", () => {
	const finding = JSON.stringify({ severity: "high", category: "spend", title: "Opus in CI", summary: "Three jobs call Opus every five minutes." });

	it("are reported by a provider's staff member under a current grant, and nobody else", async () => {
		asProvider();
		expect(res(await Findings.POST(req("/api/managed/findings", "POST", finding))).status).toBe(201);
		expect(createFinding).toHaveBeenCalledWith("org_a", expect.objectContaining({ userId: "staff_1", providerKey: "shield360" }), expect.anything());
		// The owner's "everything" covers the permission, but a finding is only ever a provider's.
		as(["*"]);
		expect(res(await Findings.POST(req("/api/managed/findings", "POST", finding))).status).toBe(403);
		as(role("admin"));
		expect(res(await Findings.POST(req("/api/managed/findings", "POST", finding))).status).toBe(403);
		asProvider(true);
		expect(res(await Findings.POST(req("/api/managed/findings", "POST", finding))).status).toBe(403);
		expect(createFinding).toHaveBeenCalledTimes(1);
	});

	it("refuse malformed JSON and invalid findings with 400", async () => {
		asProvider();
		expect(res(await Findings.POST(req("/api/managed/findings", "POST", "{nope"))).status).toBe(400);
		expect(res(await Findings.POST(req("/api/managed/findings", "POST", JSON.stringify({ severity: "urgent" })))).status).toBe(400);
		expect(createFinding).not.toHaveBeenCalled();
	});

	it("are read by the organization and its provider, and say who may report", async () => {
		as(role("viewer"));
		const own = res(await Findings.GET(req("/api/managed/findings", "GET")));
		expect(own.status).toBe(200);
		expect(((await own.json()) as { data: { canReport: boolean } }).data.canReport).toBe(false);
		asProvider();
		const theirs = res(await Findings.GET(req("/api/managed/findings?status=open", "GET")));
		expect(((await theirs.json()) as { data: { canReport: boolean } }).data.canReport).toBe(true);
	});

	it("are acted on by the organization, never by the provider", async () => {
		const resolve = JSON.stringify({ status: "resolved", note: "Moved CI to Haiku" });
		expect(res(await Finding.PATCH(req("/api/managed/findings/f1", "PATCH", resolve), ctx("f1"))).status).toBe(200);
		expect(updateFindingStatus).toHaveBeenCalledWith("org_a", "f1", "admin_1", { status: "resolved", note: "Moved CI to Haiku" });
		asProvider();
		expect(res(await Finding.PATCH(req("/api/managed/findings/f1", "PATCH", resolve), ctx("f1"))).status).toBe(403);
		as(role("viewer"));
		expect(res(await Finding.PATCH(req("/api/managed/findings/f1", "PATCH", resolve), ctx("f1"))).status).toBe(403);
		as(role("admin"));
		expect(res(await Finding.PATCH(req("/api/managed/findings/f1", "PATCH", "{nope"), ctx("f1"))).status).toBe(400);
		expect(updateFindingStatus).toHaveBeenCalledTimes(1);
	});
});
