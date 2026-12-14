/**
 * @jest-environment node
 *
 * SHIELD: trusted device keys — the console's routes. Reading needs
 * collector.read, revoking collector.manage (the wrappers are named on the
 * exported handlers); both act on the signed-in user's current environment
 * only, revocations are audited with a hash of the user id, and bad input is 400.
 */
import { createDeviceDb } from "../../../../../test-support/edge-devices";

const db = createDeviceDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return db;
	},
}));
const session = { databaseConfigId: "cfg_a" as string | null };
jest.mock("@/lib/platform/collector/session", () => ({
	requireCollectorSession: jest.fn(async () =>
		session.databaseConfigId ? [null, { userId: "user_a", databaseConfigId: session.databaseConfigId }] : [Response.json({ err: "unauthorized" }, { status: 401 }), null]
	),
}));
const granted = new Set<string>(["collector.read", "collector.manage"]);
jest.mock("@/lib/rbac/current", () => ({
	withCurrentOrganisationPermission: (permission: string, handler: (...a: unknown[]) => unknown) =>
		Object.assign(async (...args: unknown[]) => (granted.has(permission) ? handler(...args) : Response.json({ err: "forbidden" }, { status: 403 })), { permission }),
}));
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: jest.fn(async () => ({ permissions: granted })),
	allows: (permissions: Set<string>, p: string) => permissions.has(p),
}));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined), withAudit: (h: unknown) => h }));

import * as List from "@/app/api/edge/trusted-devices/route";
import * as One from "@/app/api/edge/trusted-devices/[kid]/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { routeContext } from "@/lib/next/route-params";

const audit = recordAuditEvent as jest.Mock;
const row = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	databaseConfigId: "cfg_a",
	userRef: "u_1",
	label: "Laptop",
	publicKey: `pk_${id}`,
	app: "",
	routes: [],
	paths: [],
	trust: "software",
	requestsPerMinute: null,
	expiresAt: null,
	revokedAt: null,
	lastSeenAt: null,
	createdAt: new Date("2026-11-01T00:00:00Z"),
	updatedAt: new Date(),
	...over,
});
const get = (q = "") => List.GET(new Request(`http://localhost/api/edge/trusted-devices${q}`));

beforeEach(() => {
	db.edgeDevice.rows.length = 0;
	db.edgeDevice.rows.push(
		row("cldevice0000000001"),
		row("cldevice0000000002", { userRef: "u_2", label: "Kiosk", paths: ["/display"] }),
		row("cldevice0000000003", { revokedAt: new Date() }),
		row("cldevice0000000004", { databaseConfigId: "cfg_b", label: "Other env" })
	);
	session.databaseConfigId = "cfg_a";
	granted.clear();
	granted.add("collector.read");
	granted.add("collector.manage");
	audit.mockClear();
});

it("lists the current environment's live devices, with search, a user filter and revoked ones on request", async () => {
	const body = await (await get()).json();
	expect(body.devices.map((d: { kid: string }) => d.kid).sort()).toEqual(["cldevice0000000001", "cldevice0000000002"]);
	expect(body.canManage).toBe(true);
	expect(JSON.stringify(body)).not.toContain("pk_");
	expect((await (await get("?q=kio")).json()).devices.map((d: { kid: string }) => d.kid)).toEqual(["cldevice0000000002"]);
	expect((await (await get("?userRef=u_1")).json()).devices.map((d: { kid: string }) => d.kid)).toEqual(["cldevice0000000001"]);
	const all = await (await get("?all=1")).json();
	expect(all.devices.find((d: { kid: string }) => d.kid === "cldevice0000000003").status).toBe("revoked");
	expect(JSON.stringify(all)).not.toContain("Other env");
});

it("says read-only when the caller cannot manage, and refuses without read", async () => {
	granted.delete("collector.manage");
	expect((await (await get()).json()).canManage).toBe(false);
	granted.delete("collector.read");
	expect((await get()).status).toBe(403);
	expect((List.GET as unknown as { permission: string }).permission).toBe("collector.read");
	expect((List.DELETE as unknown as { permission: string }).permission).toBe("collector.manage");
});

it("answers 400 for a bad search or user id", async () => {
	expect((await get(`?q=${"x".repeat(129)}`)).status).toBe(400);
	expect((await get("?userRef=a@b.co")).status).toBe(400);
});

it("revokes one device of the current environment only, audited", async () => {
	const del = (kid: string) => One.DELETE(new Request(`http://localhost/api/edge/trusted-devices/${kid}`, { method: "DELETE" }), routeContext({ params: { kid } }));
	expect((await del("cldevice0000000004")).status).toBe(404);
	expect((await del("not valid!")).status).toBe(400);
	expect((await del("cldevice0000000001")).status).toBe(200);
	expect(db.edgeDevice.rows[0].revokedAt).toBeInstanceOf(Date);
	expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "edge.device.revoke", targetId: "cldevice0000000001" }));
	granted.delete("collector.manage");
	expect((await del("cldevice0000000002")).status).toBe(403);
});

it("revokes all of a user's devices, audited without the user id", async () => {
	const res = await List.DELETE(new Request("http://localhost/api/edge/trusted-devices?userRef=u_1", { method: "DELETE" }));
	expect(await res.json()).toEqual({ revoked: 1 });
	expect(db.edgeDevice.rows.find((r) => r.id === "cldevice0000000004")?.revokedAt).toBeNull();
	expect(JSON.stringify(audit.mock.calls[0][0])).not.toContain("u_1");
	expect((await List.DELETE(new Request("http://localhost/api/edge/trusted-devices", { method: "DELETE" }))).status).toBe(400);
});
