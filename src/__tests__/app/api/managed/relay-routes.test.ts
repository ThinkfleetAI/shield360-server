/**
 * @jest-environment node
 *
 * SHIELD: managed relay routes (customer side) — only the organisation's
 * managers connect, change or disconnect the relay; a provider's staff member
 * never can, whatever their grant (the request guard refuses them, and they
 * hold no manage permission); malformed JSON, bad fields and a bad connection
 * string are 400; turning it off never needs the plan.
 */
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn(async () => undefined) }));
jest.mock("@/lib/managed/relay/store", () => ({
	...jest.requireActual("@/lib/managed/relay/store"),
	relayStatus: jest.fn(async () => ({ connected: true, enabled: false })),
	updateRelay: jest.fn(async () => ({ connected: true, enabled: true })),
	disconnectRelay: jest.fn(async () => undefined),
	connectRelay: jest.fn(async () => ({ connected: true, enabled: false })),
}));
jest.mock("@/lib/managed/relay/preview", () => ({ relayPreview: jest.fn(async () => ({ batch: { summary: {} } })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Relay from "@/app/api/managed/relay/route";
import * as Connect from "@/app/api/managed/relay/connect/route";
import * as Preview from "@/app/api/managed/relay/preview/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { connectRelay, disconnectRelay, updateRelay } from "@/lib/managed/relay/store";
import { relayPreview } from "@/lib/managed/relay/preview";
import { formatConnection, generateRelayKeyPair, newEnrolCode } from "@/lib/managed/relay/protocol";
import { providerMayRequest } from "@/lib/managed/policy";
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
const as = (permissions: string[], provider = false) =>
	mocked(currentPrincipal).mockResolvedValue({
		kind: "user",
		userId: provider ? "staff_1" : "admin_1",
		organisationId: "org_a",
		roleKey: provider ? "provider" : "x",
		permissions: new Set(permissions),
		organisationPermissions: new Set(permissions),
		...(provider ? { provider: { key: "shield360", grantId: "grant_1", expiresAt: null, ended: false } } : {}),
	});
const req = (url: string, method: string, body?: string) => new Request(`http://localhost${url}`, { method, body, headers: { "Content-Type": "application/json" } });
const status = (r: unknown) => (r as FullResponse).status;
const connection = formatConnection({ url: "https://ops.example.com", customerId: "cust_a", code: newEnrolCode(), consoleKey: generateRelayKeyPair().publicKey });

beforeEach(() => {
	jest.clearAllMocks();
	as(role("admin"));
});

it("lets an admin read, connect, change, preview and disconnect, for their own organisation only", async () => {
	expect(status(await Relay.GET(req("/api/managed/relay", "GET")))).toBe(200);
	expect(status(await Connect.POST(req("/api/managed/relay/connect", "POST", JSON.stringify({ connection }))))).toBe(201);
	expect(mocked(connectRelay)).toHaveBeenCalledWith({ userId: "admin_1", organisationId: "org_a" }, expect.objectContaining({ customerId: "cust_a" }), "shield360");
	expect(status(await Relay.PUT(req("/api/managed/relay", "PUT", JSON.stringify({ enabled: true, optIns: ["titles"] }))))).toBe(200);
	expect(mocked(updateRelay)).toHaveBeenCalledWith({ userId: "admin_1", organisationId: "org_a" }, { enabled: true, optIns: ["titles"] });
	expect(status(await Preview.GET(req("/api/managed/relay/preview?optIns=titles,notes", "GET")))).toBe(200);
	expect(mocked(relayPreview)).toHaveBeenCalledWith("org_a", ["titles", "notes"]);
	expect(status(await Relay.DELETE(req("/api/managed/relay", "DELETE")))).toBe(200);
	expect(mocked(disconnectRelay)).toHaveBeenCalledWith({ userId: "admin_1", organisationId: "org_a" });
});

it("answers malformed JSON, bad fields and a bad connection string with 400", async () => {
	expect(status(await Relay.PUT(req("/api/managed/relay", "PUT", "{nope")))).toBe(400);
	expect(status(await Relay.PUT(req("/api/managed/relay", "PUT", JSON.stringify({ enabled: "yes" }))))).toBe(400);
	expect(status(await Relay.PUT(req("/api/managed/relay", "PUT", JSON.stringify({ optIns: ["everything"] }))))).toBe(400);
	expect(status(await Relay.PUT(req("/api/managed/relay", "PUT", JSON.stringify({}))))).toBe(400);
	expect(status(await Connect.POST(req("/api/managed/relay/connect", "POST", "{nope")))).toBe(400);
	expect(status(await Connect.POST(req("/api/managed/relay/connect", "POST", JSON.stringify({ connection: "S360C1.bogus" }))))).toBe(400);
	expect(status(await Connect.POST(req("/api/managed/relay/connect", "POST", JSON.stringify({ connection, providerKey: "nobody" }))))).toBe(400);
	expect(mocked(updateRelay)).not.toHaveBeenCalled();
	expect(mocked(connectRelay)).not.toHaveBeenCalled();
});

it("refuses a member without the manage permission", async () => {
	as(["managed_service.read"]);
	expect(status(await Relay.PUT(req("/api/managed/relay", "PUT", JSON.stringify({ enabled: false }))))).toBe(403);
	expect(status(await Connect.POST(req("/api/managed/relay/connect", "POST", JSON.stringify({ connection }))))).toBe(403);
	expect(status(await Relay.DELETE(req("/api/managed/relay", "DELETE")))).toBe(403);
	expect(status(await Preview.GET(req("/api/managed/relay/preview", "GET")))).toBe(403);
});

it("never lets a provider's staff member change the relay", async () => {
	as(PROVIDER_PERMISSIONS, true);
	expect(status(await Relay.PUT(req("/api/managed/relay", "PUT", JSON.stringify({ enabled: true }))))).toBe(403);
	expect(status(await Connect.POST(req("/api/managed/relay/connect", "POST", JSON.stringify({ connection }))))).toBe(403);
	expect(status(await Relay.DELETE(req("/api/managed/relay", "DELETE")))).toBe(403);
	for (const [method, path] of [
		["PUT", "/api/managed/relay"],
		["DELETE", "/api/managed/relay"],
		["POST", "/api/managed/relay/connect"],
	]) {
		expect(providerMayRequest({ pathname: path, method, ended: false, declaredKey: "managed_service.manage" })).toBe(false);
	}
	expect(mocked(updateRelay)).not.toHaveBeenCalled();
	expect(mocked(connectRelay)).not.toHaveBeenCalled();
});
