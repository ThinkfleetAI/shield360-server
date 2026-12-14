/**
 * @jest-environment node
 *
 * SHIELD: block everywhere — the model, the layers and the shared function.
 *
 *   - Requests are checked strictly: actor, action, paths (nothing that could
 *     break out of an expression), scope ids, TTL.
 *   - Edge applies only addresses, only site-wide (paths only when widening
 *     was asked for), and maps its guardrails to plain reasons.
 *   - The external-firewall and Defend ports report honestly whether they are
 *     installed; RASP says it has no actor list.
 *   - blockEverywhere records every target; a throwing layer fails its
 *     targets without stopping the others; undo and retry update them.
 *   - Scope: every environment must be the organization's; the permission is
 *     needed in each project; every project needs the organization role.
 */
const { model } = require("../../../fixtures/alerts-db.js");

const mockPrisma: any = {};
function resetDb() {
	mockPrisma.blockAction = model("blockAction", { defaults: () => ({ undoneAt: null, paths: [], databaseConfigIds: [], widenPaths: false, createdAt: new Date(), updatedAt: new Date() }) });
	mockPrisma.blockActionTarget = model("blockActionTarget", { defaults: () => ({ attempts: 0, createdAt: new Date(), updatedAt: new Date() }) });
	mockPrisma.project = model("project", { defaults: () => ({}) });
	mockPrisma.databaseConfig = model("databaseConfig", { defaults: () => ({}) });
	mockPrisma.project.rows.push({ id: "p1", organisationId: "org_a", name: "Shop" }, { id: "p2", organisationId: "org_a", name: "Blog" }, { id: "px", organisationId: "org_b", name: "Theirs" });
	mockPrisma.databaseConfig.rows.push({ id: "db1", name: "production", projectId: "p1" }, { id: "db2", name: "staging", projectId: "p1" }, { id: "db3", name: "production", projectId: "p2" }, { id: "dbx", name: "production", projectId: "px" });
}
resetDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/security-command/act", () => ({ placeBlock: jest.fn() }));
jest.mock("@/lib/platform/response-rules/store", () => ({ actOn: jest.fn() }));

import { edgeLayer } from "@/lib/platform/blocking/edge-layer";
import { defendLayer, externalFirewallLayer, raspLayer, registerExternalFirewallEnforcer, type BlockLayer, type LayerContext } from "@/lib/platform/blocking/layers";
import { orderTargets, parseBlockRequest } from "@/lib/platform/blocking/model";
import { resolveScope, type ScopeDeps } from "@/lib/platform/blocking/scope";
import { blockEverywhere, getBlock, retryTarget, undoBlock, undoBlocksResting } from "@/lib/platform/blocking/service";

const env = (id: string, projectId = "p1") => ({ databaseConfigId: id, projectId, organisationId: "org_a", name: id, projectName: projectId });
const ctx = (over: Partial<LayerContext> = {}): LayerContext => ({
	blockId: "b1",
	organisationId: "org_a",
	environments: [env("db1")],
	actor: { kind: "ip", value: "203.0.113.7" },
	action: "block",
	paths: [],
	expiresAt: new Date(Date.now() + 3600_000),
	ttlMinutes: 60,
	userId: "u1",
	callerAddress: "198.51.100.1",
	widenPaths: false,
	source: "block:b1",
	...over,
});

beforeEach(() => {
	resetDb();
	registerExternalFirewallEnforcer(null);
});

describe("parseBlockRequest", () => {
	it("normalizes and defaults safely", () => {
		expect(parseBlockRequest({ actor: { kind: "asn", value: "AS64500" } })).toEqual({
			ok: true,
			value: { actor: { kind: "asn", value: "64500" }, action: "block", paths: [], scope: { kind: "environment" }, ttlMinutes: 60, widenPaths: false, reason: null },
		});
		expect(parseBlockRequest({ actor: { kind: "country", value: "kp" }, scope: { kind: "environments", databaseConfigIds: ["db1", "db1"] } })).toMatchObject({ ok: true, value: { actor: { value: "KP" }, scope: { databaseConfigIds: ["db1"] } } });
	});
	it("refuses bad actors, paths, scopes and TTLs", () => {
		expect(parseBlockRequest(null)).toEqual({ ok: false, error: "body" });
		expect(parseBlockRequest({ actor: { kind: "ip", value: "999.1.1.1" } })).toEqual({ ok: false, error: "actor" });
		expect(parseBlockRequest({ actor: { kind: "ip", value: "203.0.113.7" }, paths: ['/a"'] })).toEqual({ ok: false, error: "paths" });
		expect(parseBlockRequest({ actor: { kind: "ip", value: "203.0.113.7" }, scope: { kind: "environments", databaseConfigIds: ["../x"] } })).toEqual({ ok: false, error: "scope" });
		expect(parseBlockRequest({ actor: { kind: "ip", value: "203.0.113.7" }, ttlMinutes: 20000 })).toEqual({ ok: false, error: "ttl" });
		expect(parseBlockRequest({ actor: { kind: "ip", value: "203.0.113.7" }, action: "allow" })).toEqual({ ok: false, error: "action" });
	});
	it("orders failures first", () => {
		const t = (status: any, layer: any, targetName = "x") => ({ status, layer, targetName });
		expect(orderTargets([t("applied", "edge"), t("not_supported", "rasp"), t("failed", "external_firewall")]).map((x) => x.status)).toEqual(["failed", "applied", "not_supported"]);
	});
});

describe("Edge layer", () => {
	it("applies addresses through placeBlock and maps guardrails", async () => {
		const placeBlock = jest.fn().mockResolvedValueOnce({ ok: true, action: { id: "ra1" } }).mockResolvedValueOnce({ ok: false, reason: "allow_listed" });
		const layer = edgeLayer({ placeBlock, actOn: jest.fn() } as never);
		const out = await layer.enforce(ctx({ environments: [env("db1"), env("db2")] }));
		expect(placeBlock).toHaveBeenCalledWith({ databaseConfigId: "db1", projectId: "p1", organisationId: "org_a" }, { op: "block", target: "203.0.113.7", ttlMinutes: 60, sourceActionId: null }, "u1", "198.51.100.1");
		expect(out.map((r) => [r.databaseConfigId, r.status, r.reason, r.targetRef])).toEqual([
			["db1", "applied", null, "ra1"],
			["db2", "failed", "allow_listed", null],
		]);
	});
	it("is honest about countries and paths, and widens only when asked", async () => {
		const placeBlock = jest.fn().mockResolvedValue({ ok: true, action: { id: "ra1" } });
		const layer = edgeLayer({ placeBlock, actOn: jest.fn() } as never);
		expect((await layer.enforce(ctx({ actor: { kind: "country", value: "KP" } })))[0]).toMatchObject({ status: "not_supported", reason: "actor_not_supported" });
		expect((await layer.enforce(ctx({ paths: ["/login"] })))[0]).toMatchObject({ status: "not_supported", reason: "paths_not_supported" });
		expect(placeBlock).not.toHaveBeenCalled();
		expect((await layer.enforce(ctx({ paths: ["/login"], widenPaths: true })))[0]).toMatchObject({ status: "applied", widened: true });
	});
	it("undoes through actOn; already ended counts as removed", async () => {
		const actOn = jest.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, reason: "conflict" });
		const layer = edgeLayer({ placeBlock: jest.fn(), actOn } as never);
		const targets = [{ id: "t1", layer: "edge" as const, databaseConfigId: "db1", targetRef: "ra1", targetName: "Edge", status: "applied" as const }, { id: "t2", layer: "edge" as const, databaseConfigId: "db1", targetRef: "ra2", targetName: "Edge", status: "applied" as const }];
		const out = await layer.release(ctx(), targets);
		expect(actOn).toHaveBeenCalledWith({ databaseConfigId: "db1", projectId: "p1", organisationId: "org_a" }, "ra1", "undo", "u1", null);
		expect(out.map((r) => r.status)).toEqual(["removed", "removed"]);
	});
});

describe("ports", () => {
	it("Defend and RASP say why they do not enforce; firewalls report nothing until installed", async () => {
		expect(await defendLayer.enforce(ctx())).toEqual([expect.objectContaining({ status: "not_supported", reason: "layer_unavailable" })]);
		expect(await raspLayer.enforce(ctx())).toEqual([expect.objectContaining({ status: "not_supported", reason: "rasp_no_actor_list" })]);
		expect(await externalFirewallLayer.enforce(ctx())).toEqual([]);
	});
	it("maps the external-firewall module's results", async () => {
		const enforce = jest.fn(async () => [
			{ firewallId: "fw1", firewallName: "CF", databaseConfigIds: ["db1"], status: "applied" as const, reason: null, detail: null, retryable: false },
			{ firewallId: "fw2", firewallName: "SG", databaseConfigIds: ["db1"], status: "not_supported" as const, reason: "actor", detail: null, retryable: false },
			{ firewallId: "fw3", firewallName: "WAF", databaseConfigIds: ["db1"], status: "failed" as const, reason: "forbidden", detail: "AccessDenied", retryable: true },
		]);
		const release = jest.fn(async () => [{ firewallId: "fw1", firewallName: "CF", databaseConfigIds: [], status: "applied" as const, reason: null, detail: null, retryable: false }]);
		registerExternalFirewallEnforcer({ enforce, release });
		const out = await externalFirewallLayer.enforce(ctx({ paths: ["/a"] }));
		expect(enforce).toHaveBeenCalledWith(expect.objectContaining({ organisationId: "org_a", databaseConfigIds: ["db1"], paths: ["/a"], source: "block:b1" }));
		expect(out.map((r) => [r.targetName, r.status, r.reason])).toEqual([["CF", "applied", null], ["SG", "not_supported", "actor_not_supported"], ["WAF", "failed", "forbidden"]]);
		const released = await externalFirewallLayer.release(ctx(), [{ id: "t", layer: "external_firewall", databaseConfigId: "db1", targetRef: "fw1", targetName: "CF", status: "applied" }]);
		expect(released[0].status).toBe("removed");
	});
});

describe("blockEverywhere", () => {
	const request = parseBlockRequest({ actor: { kind: "ip", value: "203.0.113.7" } });
	if (!request.ok) throw new Error("fixture");
	const ok: BlockLayer = { id: "edge", enforce: async (c) => c.environments.map((e) => ({ layer: "edge", databaseConfigId: e.databaseConfigId, targetRef: `ra-${e.databaseConfigId}`, targetName: "Edge", status: "applied", reason: null, detail: null, retryable: false, widened: false })), release: async (_c, t) => t.map((x) => ({ ...x, status: "removed", reason: null, detail: null, retryable: false, widened: false })) };
	let fail = true;
	const flaky: BlockLayer = {
		id: "external_firewall",
		enforce: async () => {
			if (fail) throw new Error("boom");
			return [{ layer: "external_firewall", databaseConfigId: null, targetRef: "fw1", targetName: "CF", status: "applied", reason: null, detail: null, retryable: false, widened: false }];
		},
		release: async (_c, t) => t.map((x) => ({ ...x, status: "removed", reason: null, detail: null, retryable: false, widened: false })),
	};

	it("records every target, survives a throwing layer, retries and undoes", async () => {
		fail = true;
		const view = await blockEverywhere({ organisationId: "org_a", userId: "u1", callerAddress: null, request: request.value, environments: [env("db1"), env("db2")], origin: "manual" }, { layers: [ok, flaky] });
		expect(view.summary).toMatchObject({ applied: 2, failed: 1 });
		expect(view.targets[0]).toMatchObject({ layer: "external_firewall", status: "failed", reason: "error", retryable: true });
		expect(view.targets.slice(1).map((t) => [t.environmentName, t.projectName])).toEqual([["production", "Shop"], ["staging", "Shop"]]);
		const row = (await getBlock("org_a", view.id))!;
		expect(await getBlock("org_b", view.id)).toBeNull();
		fail = false;
		const retried = await retryTarget(row, view.targets[0].id, "u1", null, { layers: [ok, flaky] });
		expect(retried).not.toBe("not_found");
		expect((retried as any).summary).toMatchObject({ applied: 3, failed: 0 });
		expect(await retryTarget(row, "nope", "u1", null, { layers: [ok, flaky] })).toBe("not_found");
		const undone = await undoBlock(row, "u1", { layers: [ok, flaky] });
		expect(undone.undoneAt).not.toBeNull();
		expect(undone.summary).toMatchObject({ removed: 3, applied: 0 });
		expect(await retryTarget((await getBlock("org_a", view.id))!, view.targets[0].id, "u1", null, { layers: [ok, flaky] })).toBe("not_retryable");
	});

	it("undoing the Edge record a block rests on (Automatic responses) ends the block on every layer, once, in its own organization only", async () => {
		fail = false;
		const view = await blockEverywhere({ organisationId: "org_a", userId: "ai", callerAddress: null, request: request.value, environments: [env("db1")], origin: "containment" }, { layers: [ok, flaky] });
		expect(await undoBlocksResting({ organisationId: "org_b", databaseConfigId: "db1" }, "ra-db1", "u2", new Date(), { layers: [ok, flaky] })).toBe(0);
		expect(await undoBlocksResting({ organisationId: "org_a", databaseConfigId: "db2" }, "ra-db1", "u2", new Date(), { layers: [ok, flaky] })).toBe(0);
		expect(await undoBlocksResting({ organisationId: "org_a", databaseConfigId: "db1" }, "ra-db1", "u2", new Date(), { layers: [ok, flaky] })).toBe(1);
		const row = (await getBlock("org_a", view.id))!;
		expect(row).toMatchObject({ undoneByUserId: "u2" });
		expect(row.undoneAt).not.toBeNull();
		expect(mockPrisma.blockActionTarget.rows.filter((t: any) => t.blockId === view.id).map((t: any) => t.status)).toEqual(["removed", "removed"]);
		// Already undone: nothing more.
		expect(await undoBlocksResting({ organisationId: "org_a", databaseConfigId: "db1" }, "ra-db1", "u2", new Date(), { layers: [ok, flaky] })).toBe(0);
	});
});

describe("resolveScope", () => {
	const deps = (grants: Record<string, string[]>): ScopeDeps => ({
		allows: (g, wanted) => new Set(g).has(wanted),
		grantsInProjects: async (_u, _o, ids) => new Map(ids.filter((id) => grants[id]).map((id) => [id, new Set(grants[id])])),
	});
	const principal = (perms: string[], orgPerms?: string[]) => ({ userId: "u1", organisationId: "org_a", permissions: new Set(perms), ...(orgPerms ? { organisationPermissions: new Set(orgPerms) } : {}), projectId: "p1" });

	it("this environment needs the permission in its project", async () => {
		expect(await resolveScope(principal(["collector.manage"]), { kind: "environment" }, "db1", deps({ p1: ["collector.manage"] }))).toMatchObject({ ok: true, environments: [{ databaseConfigId: "db1" }] });
		expect(await resolveScope(principal([]), { kind: "environment" }, "db1", deps({ p1: [] }))).toEqual({ ok: false, status: 403, reason: "forbidden" });
		expect(await resolveScope(principal(["collector.manage"]), { kind: "environment" }, "dbx", deps({ px: ["collector.manage"] }))).toEqual({ ok: false, status: 404, reason: "no_environment" });
	});
	it("chosen environments must all be the organization's, with the permission in each project", async () => {
		expect(await resolveScope(principal([]), { kind: "environments", databaseConfigIds: ["db1", "dbx"] }, null, deps({ p1: ["collector.manage"], px: ["collector.manage"] }))).toEqual({ ok: false, status: 400, reason: "foreign" });
		expect(await resolveScope(principal([]), { kind: "environments", databaseConfigIds: ["db1", "db3"] }, null, deps({ p1: ["collector.manage"] }))).toEqual({ ok: false, status: 403, reason: "forbidden" });
		expect(await resolveScope(principal([]), { kind: "environments", databaseConfigIds: ["db1", "db3"] }, null, deps({ p1: ["collector.manage"], p2: ["collector.manage"] }))).toMatchObject({ ok: true });
	});
	it("a project reaches its environments; another organization's project is refused", async () => {
		const r = await resolveScope(principal([]), { kind: "project" }, null, deps({ p1: ["collector.manage"] }));
		expect(r.ok && r.environments.map((e) => e.databaseConfigId)).toEqual(["db1", "db2"]);
		expect(await resolveScope(principal([]), { kind: "project", projectId: "px" }, null, deps({ px: ["collector.manage"] }))).toEqual({ ok: false, status: 404, reason: "foreign" });
	});
	it("every project needs the permission from the organization role, not a project role", async () => {
		expect(await resolveScope(principal(["collector.manage"], []), { kind: "organization" }, null, deps({}))).toEqual({ ok: false, status: 403, reason: "organization_forbidden" });
		const r = await resolveScope(principal([], ["collector.manage"]), { kind: "organization" }, null, deps({}));
		expect(r.ok && r.environments.map((e) => e.databaseConfigId)).toEqual(["db1", "db2", "db3"]);
	});
});
