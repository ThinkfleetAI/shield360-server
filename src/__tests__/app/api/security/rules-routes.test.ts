/**
 * @jest-environment node
 *
 * SHIELD: security rules engine routes (app/api/security/rules).
 *
 *   - Reads need collector.read; changes need collector.manage (the route)
 *     and policies.manage (checked in the route), since a rule set changes
 *     Edge and RASP alike.
 *   - The environment is the session's; one selected from another
 *     organization is refused.
 *   - Malformed JSON, invalid rules and unknown kinds are 400s.
 *   - Guardrails refuse private ranges, the caller's own address and the
 *     organization's people's addresses.
 *   - Every save is a new version; rollback makes another; change control
 *     turns a save into a pending change.
 */

const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of [
		"securityRuleSetVersion",
		"edgeSettings",
		"raspSetting",
		"raspCustomRule",
		"raspEnvironmentDefaults",
		"responseRule",
		"edgeInstance",
		"collectorDevice",
		"policyChangeControl",
		"pendingPolicyChange",
		"auditEvent",
		"user",
		// SHIELD: Edge firewall rules — the old network firewall table (moved into the rule set) and its IP sets.
		"edgeNetworkFirewallSettings",
	]) {
		mockDb[name] = model(name, {
			defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }),
			unique: name === "securityRuleSetVersion" ? [["databaseConfigId", "version"]] : name === "policyChangeControl" ? [["organisationId"]] : [],
		});
	}
	mockDb.auditEvent.findMany = async () => [{ ip: "198.51.100.77" }];
	mockDb.databaseConfig = {
		findUnique: async ({ where }: any) =>
			({ db_a: { id: "db_a", projectId: "proj_a", project: { organisationId: "org_a" } }, db_b: { id: "db_b", projectId: "proj_b", project: { organisationId: "org_b" } } })[where.id as string] ?? null,
	};
	mockDb.$transaction = async (fn: (tx: unknown) => unknown) => fn(mockDb);
	mockDb.$queryRaw = async () => [];
	mockDb.responseAction = model("responseAction", { defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }) });
}
resetDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
const requirePermission = jest.fn();
jest.mock("@/lib/rbac/current", () => ({
	withCurrentOrganisationPermission: (permission: string, handler: (r: Request, c: unknown) => Promise<Response>) => async (r: Request, c: unknown) => {
		const denied = await requirePermission(permission, r);
		return denied ?? handler(r, c);
	},
}));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
const principal = { kind: "user", userId: "user_admin", organisationId: "org_a", roleKey: "admin", permissions: ["*"] as string[] };
const mockPermissions = { currentPrincipal: jest.fn(async () => principal), allows: jest.fn((grants: string[], wanted: string) => grants.includes("*") || grants.includes(wanted)) };
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: (...a: unknown[]) => (mockPermissions.currentPrincipal as any)(...a),
	allows: (...a: unknown[]) => (mockPermissions.allows as any)(...a),
	allowsOrganisationWide: (p: { permissions: string[] }, w: string) => (mockPermissions.allows as any)(p.permissions, w),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	organisationOfConfig: jest.fn(async () => "org_a"),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/security/runtime-events/read", () => ({ readEdgeAppActivity: jest.fn(async () => [{ route: "api", app: "base316-api", blocked: 0, monitored: 0, mode: "", modeAt: null, lastSeen: null }]) }));
const mockCollector = jest.fn(async (..._a: unknown[]) => ({ data: [] as unknown[], err: null }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: (...a: unknown[]) => mockCollector(...a) }));
const mockTraces = jest.fn(async (..._a: unknown[]) => ({ data: [{ h0: 7 }] as unknown[], err: null }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: async () => ({ table: "otel_traces", where: "1 = 1" }), queryScopedTracesSql: (...a: unknown[]) => mockTraces(...a) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Root from "@/app/api/security/rules/route";
import * as Hits from "@/app/api/security/rules/hits/route";
import * as Test from "@/app/api/security/rules/test/route";
import * as Versions from "@/app/api/security/rules/versions/route";
import * as Rollback from "@/app/api/security/rules/versions/[version]/rollback/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai/api/security/rules";
type Handler = (r: Request, c: unknown) => Promise<Response>;
const req = (method: string, path = "", body?: unknown, headers: Record<string, string> = {}) =>
	new Request(`${BASE}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
const call = (h: unknown, r: Request, params: Record<string, string> = {}) => (h as Handler)(r, { params });

const BLOCK_SQLI = { id: "sqli", name: "Block SQL injection", threat: { kind: "attack", category: "sql_injection" }, source: { kind: "any" }, action: { type: "block" } };
const SCANNER = { id: "scanner", name: "Scanner", threat: { kind: "attack", category: "sql_injection" }, source: { kind: "cidr", cidrs: ["203.0.113.0/24"] }, target: { apps: ["base316-api"] }, action: { type: "allow" } };
const SET = { rules: [SCANNER, BLOCK_SQLI], groups: { packs: {}, crawlerVerify: null } };

/**
 * A save, confirming the RASP setting changes it needs when the server asks
 * (409 confirm_setting_changes, with their digest): the editor's dialog.
 */
async function putConfirmed(body: Record<string, unknown>): Promise<Response> {
	const first = await call(Root.PUT, req("PUT", "", body));
	if (first.status !== 409) return first;
	const text = await first.text();
	const asked = JSON.parse(text);
	if (asked.code !== "confirm_setting_changes") return Response.json(asked, { status: first.status });
	return call(Root.PUT, req("PUT", "", { ...body, confirmSettingChanges: asked.digest }));
}

beforeEach(() => {
	resetDb();
	jest.clearAllMocks();
	requirePermission.mockResolvedValue(null);
	principal.permissions = ["*"];
	mockPermissions.currentPrincipal.mockResolvedValue(principal);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_a" }]);
});

describe("authorization", () => {
	it("reads with collector.read and changes with collector.manage", async () => {
		await call(Root.GET, req("GET"));
		expect(requirePermission).toHaveBeenLastCalledWith("collector.read", expect.anything());
		await call(Hits.GET, req("GET", "/hits"));
		expect(requirePermission).toHaveBeenLastCalledWith("collector.read", expect.anything());
		await call(Versions.GET, req("GET", "/versions"));
		expect(requirePermission).toHaveBeenLastCalledWith("collector.read", expect.anything());
		await call(Root.PUT, req("PUT", "", SET));
		expect(requirePermission).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		await call(Rollback.POST, req("POST", "/versions/1/rollback", {}), { version: "1" });
		expect(requirePermission).toHaveBeenLastCalledWith("collector.manage", expect.anything());
	});

	it("a change also needs policies.manage (RASP)", async () => {
		principal.permissions = ["collector.read", "collector.manage"];
		const res = await call(Root.PUT, req("PUT", "", SET));
		expect(res.status).toBe(403);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
	});

	it("refuses an environment of another organization", async () => {
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_b" }]);
		expect((await call(Root.GET, req("GET"))).status).toBe(403);
		expect((await call(Root.PUT, req("PUT", "", SET))).status).toBe(403);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
	});

	it("a refusal by the permission check stops the request before anything changes", async () => {
		requirePermission.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
		expect((await call(Root.PUT, req("PUT", "", SET))).status).toBe(403);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
	});
});

describe("input", () => {
	it("400 on malformed JSON, invalid rules and unknown kinds", async () => {
		expect((await call(Root.PUT, req("PUT", "", "{not json"))).status).toBe(400);
		expect((await call(Root.PUT, req("PUT", "", { rules: "x" }))).status).toBe(400);
		const unknownSource = await call(Root.PUT, req("PUT", "", { rules: [{ ...BLOCK_SQLI, source: { kind: "identity", provider: "okta" } }] }));
		expect(unknownSource.status).toBe(400);
		// SHIELD: identity-aware access — these kinds exist now and are checked in full.
		expect((await unknownSource.json()).problem).toBe("identity");
		const unknownAction = await call(Root.PUT, req("PUT", "", { rules: [{ ...BLOCK_SQLI, action: { type: "require_sign_in" } }] }));
		expect((await unknownAction.json()).problem).toBe("sign_in");
		const unknownKind = await call(Root.PUT, req("PUT", "", { rules: [{ ...BLOCK_SQLI, source: { kind: "device_posture" } }] }));
		expect((await unknownKind.json()).problem).toBe("unsupported_kind");
		const crs = await call(Root.PUT, req("PUT", "", { rules: [{ id: "x", name: "x", threat: { kind: "managed_rule", ruleId: 999999 }, action: { type: "disable" } }] }));
		expect((await crs.json()).problem).toBe("managed_rule");
		expect((await call(Root.PUT, req("PUT", "", { ...SET, baseHash: "nope" }))).status).toBe(400);
		expect((await call(Test.POST, req("POST", "/test", "{"))).status).toBe(400);
		expect((await call(Rollback.POST, req("POST", "/versions/abc/rollback"), { version: "abc" })).status).toBe(400);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
	});
});

describe("guardrails", () => {
	const blockFrom = (cidr: string) => ({ rules: [{ id: "b", name: "b", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: [cidr] }, action: { type: "block" } }] });
	it("refuses private ranges, too wide ones, the caller's address and our people's", async () => {
		for (const [cidr, reason, headers] of [
			["10.0.0.0/8", "private", {}],
			["8.0.0.0/8", "too_wide", {}],
			["192.0.2.44", "caller_address", { "x-forwarded-for": "192.0.2.44" }],
			["198.51.100.77", "console_address", {}],
		] as [string, string, Record<string, string>][]) {
			const res = await call(Root.PUT, req("PUT", "", blockFrom(cidr), headers));
			expect(res.status).toBe(400);
			expect((await res.json()).reason).toBe(reason);
		}
		const everyone = await call(Root.PUT, req("PUT", "", { rules: [{ id: "all", name: "all", threat: { kind: "any_request" }, action: { type: "block" } }] }));
		expect((await everyone.json()).reason).toBe("too_broad");
		const ours = await call(Root.PUT, req("PUT", "", { rules: [{ id: "o", name: "o", threat: { kind: "any_request" }, source: { kind: "our_people" }, action: { type: "challenge" } }] }));
		expect((await ours.json()).reason).toBe("our_people");
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
	});

	it("an allow of a private range is fine: guardrails are about blocking", async () => {
		const res = await call(Root.PUT, req("PUT", "", { rules: [{ ...SCANNER, source: { kind: "cidr", cidrs: ["10.20.0.0/16"] } }] }));
		expect(res.status).toBe(200);
	});
});

describe("versions", () => {
	it("each save is a new version, audited without addresses; a stale base is 409; rollback makes another version", async () => {
		const first = await putConfirmed(SET);
		expect(first.status).toBe(200);
		const v1 = await first.json();
		expect(v1.version).toBe(1);
		const audit = mocked(writeAuditEvent).mock.calls.map((c) => c[0] as { action: string; metadata: Record<string, unknown> }).find((e) => e.action === "security_rules.update");
		expect(audit?.metadata).toMatchObject({ rulesAfter: 2, added: "scanner,sqli" });
		expect(JSON.stringify(audit?.metadata)).not.toContain("203.0.113");

		const unchanged = await call(Root.PUT, req("PUT", "", { ...SET, baseHash: v1.hash }));
		expect((await unchanged.json()).unchanged).toBe(true);
		const second = await call(Root.PUT, req("PUT", "", { rules: [BLOCK_SQLI], baseHash: v1.hash }));
		expect((await second.json()).version).toBe(2);
		expect((await call(Root.PUT, req("PUT", "", { rules: [], baseHash: v1.hash }))).status).toBe(409);

		const listed = await (await call(Versions.GET, req("GET", "/versions"))).json();
		expect(listed.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
		expect(listed.versions[0].diff.some((d: { path: string }) => d.path.startsWith("rules.scanner"))).toBe(true);

		const back = await call(Rollback.POST, req("POST", "/versions/1/rollback", {}), { version: "1" });
		expect((await back.json()).version).toBe(3);
		const row = mockDb.securityRuleSetVersion.rows.find((r: { version: number }) => r.version === 3);
		expect(row.change).toBe("rolled_back");
		expect(row.rolledBackFromVersion).toBe(1);
		expect(row.rules.rules.map((r: { id: string }) => r.id)).toEqual(["scanner", "sqli"]);
		expect((await call(Rollback.POST, req("POST", "/versions/9/rollback", {}), { version: "9" })).status).toBe(404);
	});

	it("with approval required a save becomes a pending change and nothing is applied", async () => {
		await mockDb.policyChangeControl.create({ data: { organisationId: "org_a", requireApproval: true, commentMode: "off", freezeEnabled: false, freezeStartsAt: null, freezeEndsAt: null, freezeReason: "", freezeExceptionUserIds: [] } });
		const res = await putConfirmed(SET);
		expect(res.status).toBe(202);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
		expect(mockDb.pendingPolicyChange.rows[0]).toMatchObject({ targetType: "security_rules", targetId: "db_a", status: "pending" });
	});

	it("a second person's approval applies the pending change as a new version; the author cannot approve it", async () => {
		await mockDb.policyChangeControl.create({ data: { organisationId: "org_a", requireApproval: true, commentMode: "off", freezeEnabled: false, freezeStartsAt: null, freezeEndsAt: null, freezeReason: "", freezeExceptionUserIds: [] } });
		await putConfirmed(SET);
		const pending = mockDb.pendingPolicyChange.rows[0];
		const { approveChange } = await import("@/lib/platform/change-control/store");
		await expect(approveChange({ ...principal, organisationId: "org_a" } as never, pending.id, "")).rejects.toMatchObject({ status: 403 });
		const approver = { kind: "user", userId: "user_two", organisationId: "org_a", roleKey: "admin", permissions: ["*"] };
		const res = await approveChange(approver as never, pending.id, "ok");
		expect(res.status).toBe(200);
		const row = mockDb.securityRuleSetVersion.rows[0];
		expect(row).toMatchObject({ version: 1, source: "approval", approvedByUserId: "user_two", changedByUserId: "user_admin" });
		expect(row.rules.rules.map((r: { id: string }) => r.id)).toEqual(["scanner", "sqli"]);
		// The setting change the author confirmed is written with the approved version, and audited.
		expect(mockDb.raspSetting.rows.find((r: { app: string }) => r.app === "base316-api")?.attacks).toMatchObject({ custom_rule: "block" });
		const audit = mocked(writeAuditEvent).mock.calls.map((c) => c[0] as { action: string; metadata: Record<string, unknown> }).filter((e) => e.action === "security_rules.update").pop();
		expect(audit?.metadata).toMatchObject({ settingChanges: "base316-api custom_rule monitor>block", settingChangesConfirmed: true });
	});

	it("a freeze stops a save (423)", async () => {
		await mockDb.policyChangeControl.create({ data: { organisationId: "org_a", requireApproval: false, commentMode: "off", freezeEnabled: true, freezeStartsAt: null, freezeEndsAt: null, freezeReason: "release", freezeExceptionUserIds: [] } });
		expect((await putConfirmed(SET)).status).toBe(423);
	});
});

describe("reads", () => {
	it("GET compiles the rules for every layer; the WAF settings' deny list is imported as a rule, not read through", async () => {
		await putConfirmed(SET);
		await mockDb.edgeSettings.create({ data: { databaseConfigId: "db_a", waf: { access: { allow: [], deny: ["198.51.100.9"] } } } });
		const view = await (await call(Root.GET, req("GET"))).json();
		// Version 1 the save, version 2 the import.
		expect(view.version).toBe(2);
		expect(view.apps.map((a: { name: string }) => a.name)).toContain("base316-api");
		const sqli = view.compiled.find((c: { id: string }) => c.id === "sqli");
		expect(sqli.rasp.find((r: { app: string }) => r.app === "base316-api").outputs[0].code).toBe("rasp_custom_rule");
		const deny = view.set.rules.find((r: { id: string }) => r.id === "edge-deny-list");
		expect(deny).toMatchObject({ threat: { kind: "edge_entry", entry: { type: "access", list: "deny", cidrs: ["198.51.100.9"] } }, action: { type: "block" }, enforcedAt: "edge" });
		expect(view.readThrough.map((r: { kind: string }) => r.kind)).not.toContain("access_deny");
		expect(view.importPending).toBe(false);
		expect(mockDb.edgeSettings.rows[0].waf.access.deny).toEqual([]);
		expect(view.canManage).toBe(true);
	});

	it("shows a response rule's active blocks read-through, each with the rule it came from", async () => {
		await mockDb.responseAction.create({ data: { databaseConfigId: "db_a", ruleId: "rr1", ruleName: "Login flood", targetKind: "client_ip", target: "203.0.113.7", outcome: "blocked", expiresAt: new Date(Date.now() + 600_000) } });
		await mockDb.responseAction.create({ data: { databaseConfigId: "db_a", ruleId: "rr1", ruleName: "Login flood", targetKind: "client_ip", target: "203.0.113.8", outcome: "expired", expiresAt: new Date(Date.now() - 600_000) } });
		await mockDb.responseAction.create({ data: { databaseConfigId: "db_b", ruleId: "rr9", ruleName: "Other", targetKind: "client_ip", target: "203.0.113.9", outcome: "blocked", expiresAt: new Date(Date.now() + 600_000) } });
		const view = await (await call(Root.GET, req("GET"))).json();
		const rows = view.readThrough.filter((r: { kind: string }) => r.kind === "response_block");
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ name: "Login flood", responseRuleId: "rr1", action: "block", source: "response_rule" });
	});

	it("hits read Edge once and RASP once, bounded to the last day", async () => {
		await putConfirmed(SET);
		mockTraces.mockClear();
		mockCollector.mockClear();
		const hits = await (await call(Hits.GET, req("GET", "/hits"))).json();
		expect(mockTraces).toHaveBeenCalledTimes(1);
		expect(mockCollector).toHaveBeenCalledTimes(1);
		const [sql, , , options] = mockTraces.mock.calls[0] as [string, unknown, unknown, { query_params: Record<string, number> }];
		expect(sql).toContain("Timestamp >=");
		expect(options.query_params.end - options.query_params.start).toBe(86_400);
		expect(hits.rules.scanner.edge).toBe(7);
	});

	it("test compiles a draft and reports a guardrail without saving", async () => {
		const res = await call(Test.POST, req("POST", "/test", { rules: [{ id: "b", name: "b", threat: { kind: "any_request" }, source: { kind: "cidr", cidrs: ["10.1.0.0/16"] }, action: { type: "block" } }], ruleId: "b" }));
		const view = await res.json();
		expect(view.refusal.reason).toBe("private");
		expect(view.compiled.edge.outputs[0].code).toBe("edge_deny");
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
	});
});

describe("setting changes need the person's confirmation", () => {
	it("refuses (409) to raise an app's custom-rule mode without the confirm digest, names exactly what changes, and writes nothing", async () => {
		const res = await call(Root.PUT, req("PUT", "", SET));
		expect(res.status).toBe(409);
		const body = await res.json();
		expect(body.code).toBe("confirm_setting_changes");
		expect(body.settingChanges).toEqual([
			{ app: "base316-api", attack: "custom_rule", from: "monitor", to: "block", ruleIds: ["sqli"], startsBlocking: [{ id: "sqli", name: "Block SQL injection" }] },
		]);
		expect(body.digest).toMatch(/^[0-9a-f]{64}$/);
		// A wrong digest is no confirmation.
		expect((await call(Root.PUT, req("PUT", "", { ...SET, confirmSettingChanges: "0".repeat(64) }))).status).toBe(409);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
		expect(mockDb.raspSetting.rows).toHaveLength(0);
	});

	it("on confirmation saves the version, overwrites the app's custom-rule mode to block and audits it", async () => {
		await mockDb.raspSetting.create({ data: { databaseConfigId: "db_a", app: "base316-api", mode: "monitor", attacks: { sql_injection: "monitor" }, enabled: true, killSwitch: false } });
		const asked = await (await call(Root.PUT, req("PUT", "", SET))).json();
		const res = await call(Root.PUT, req("PUT", "", { ...SET, confirmSettingChanges: asked.digest }));
		expect(res.status).toBe(200);
		expect((await res.json()).settingChanges).toEqual([{ app: "base316-api", attack: "custom_rule", from: "monitor", to: "block" }]);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(1);
		const row = mockDb.raspSetting.rows.find((r: { app: string }) => r.app === "base316-api");
		expect(row.attacks).toEqual({ sql_injection: "monitor", custom_rule: "block" });
		expect(row.updatedByUserId).toBe("user_admin");
		const audit = mocked(writeAuditEvent).mock.calls.map((c) => c[0] as { action: string; metadata: Record<string, unknown> }).find((e) => e.action === "security_rules.update");
		expect(audit?.metadata).toMatchObject({ settingChanges: "base316-api custom_rule monitor>block", settingChangesConfirmed: true });
		// Now the mode is block: the next save asks for nothing.
		const again = await call(Root.PUT, req("PUT", "", { rules: [{ ...BLOCK_SQLI, name: "Block SQLi" }, SCANNER] }));
		expect(again.status).toBe(200);
	});
});

describe("approval carries the confirmed setting changes", () => {
	it("is refused when the settings it was confirmed against have changed since", async () => {
		await mockDb.policyChangeControl.create({ data: { organisationId: "org_a", requireApproval: true, commentMode: "off", freezeEnabled: false, freezeStartsAt: null, freezeEndsAt: null, freezeReason: "", freezeExceptionUserIds: [] } });
		expect((await putConfirmed(SET)).status).toBe(202);
		const pending = mockDb.pendingPolicyChange.rows[0];
		expect(JSON.parse(pending.payload).settingChanges).toEqual([{ app: "base316-api", attack: "custom_rule", from: "monitor", to: "block" }]);
		// Someone else raised the mode meanwhile: what the author confirmed is no longer what would happen.
		await mockDb.raspSetting.create({ data: { databaseConfigId: "db_a", app: "base316-api", mode: "monitor", attacks: { custom_rule: "block" }, enabled: true, killSwitch: false } });
		const { approveChange } = await import("@/lib/platform/change-control/store");
		const approver = { kind: "user", userId: "user_two", organisationId: "org_a", roleKey: "admin", permissions: ["*"] };
		const outcome = await approveChange(approver as never, pending.id, "ok").then(
			(r: Response) => r.status,
			(e: { status?: number }) => e.status ?? 500
		);
		expect(outcome).not.toBe(200);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
	});
});

describe("the old custom rules become rules of the rule set", () => {
	const legacy = [
		{ ruleId: "admin-block", name: "Block admin from outside", expression: 'request.path.startsWith("/admin") && !request.ip.inCidr("10.0.0.0/8")', action: "block", enabled: true, apps: ["base316-app"], position: 0 },
		{ ruleId: "curl-alert", name: "Alert on curl", expression: 'request.headers["user-agent"].startsWith("curl/")', action: "alert", enabled: true, apps: [], position: 1 },
		{ ruleId: "old-monitor", name: "Old monitor", expression: 'request.method == "TRACE"', action: "monitor", enabled: false, apps: [], position: 2 },
	];
	const seed = async () => {
		for (const r of legacy) await mockDb.raspCustomRule.create({ data: { databaseConfigId: "db_a", ...r } });
		await mockDb.edgeSettings.create({ data: { databaseConfigId: "db_a", waf: { access: { allow: ["198.51.100.0/24"], deny: [] }, geo: { source: null, maxmindAccountId: null, rules: [{ action: "block", countries: ["KP"], asns: [], except: false, routes: [] }] } } } });
	};

	it("imports every custom rule once, as it was, and records it in the version history", async () => {
		await seed();
		const view = await (await call(Root.GET, req("GET"))).json();
		expect(view.version).toBe(1);
		const ids = view.set.rules.map((r: { id: string }) => r.id);
		expect(ids).toEqual(["admin-block", "curl-alert", "old-monitor", "edge-allow-list", "edge-country-rules"]);
		expect(view.set.rules[0]).toMatchObject({ enabled: true, threat: { kind: "rasp_expression", raspId: "admin-block", expression: legacy[0].expression }, target: { apps: ["base316-app"] }, action: { type: "block" }, enforcedAt: "rasp" });
		expect(view.set.rules[2]).toMatchObject({ enabled: false, action: { type: "monitor" } });
		expect(mockDb.securityRuleSetVersion.rows[0]).toMatchObject({ change: "imported", source: "import", comment: "Imported 5 custom rules" });
		expect(mockDb.raspCustomRule.rows).toHaveLength(0);
		expect(mockDb.edgeSettings.rows[0].waf.access.allow).toEqual([]);
		expect(mockDb.edgeSettings.rows[0].waf.geo.rules).toEqual([]);
		expect(view.readThrough.filter((r: { source: string }) => r.source !== "response_rule")).toEqual([]);
		const history = await (await call(Versions.GET, req("GET", "/versions"))).json();
		expect(history.versions[0]).toMatchObject({ change: "imported", comment: "Imported 5 custom rules", rules: 5 });
		// Idempotent: a second read (and a save) imports nothing more.
		await call(Root.GET, req("GET"));
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(1);
		const audit = mocked(writeAuditEvent).mock.calls.map((c) => c[0] as { action: string; metadata: Record<string, unknown> }).filter((e) => e.action === "security_rules.import");
		expect(audit).toHaveLength(1);
		expect(audit[0].metadata).toMatchObject({ imported: 5, skipped: 0 });
	});

	it("a save imports first, so an editor loaded before the import cannot write over the imported rules", async () => {
		await seed();
		const { EMPTY_HASH } = await import("@/lib/security/rules/store");
		const res = await putConfirmed({ rules: [BLOCK_SQLI], baseHash: EMPTY_HASH });
		expect(res.status).toBe(409);
		expect((await res.json()).code).toBe("stale");
		expect(mockDb.securityRuleSetVersion.rows.map((r: { change: string }) => r.change)).toEqual(["imported"]);
		expect(mockDb.raspCustomRule.rows).toHaveLength(0);
	});

	it("an imported block expression in a monitor app keeps reporting; a new rule that needs block lists it among the rules that start blocking", async () => {
		await seed();
		const view = await (await call(Root.GET, req("GET"))).json();
		const app = view.compiled.find((c: { id: string }) => c.id === "admin-block").rasp.find((r: { app: string }) => r.app === "base316-app");
		expect(app?.status ?? "not_applicable").not.toBe("enforced");
		const next = { rules: [...view.set.rules, { ...SCANNER, target: { apps: ["base316-app"] } }, { ...BLOCK_SQLI, target: { apps: ["base316-app"] } }], baseHash: view.hash };
		const asked = await (await call(Root.PUT, req("PUT", "", next))).json();
		expect(asked.code).toBe("confirm_setting_changes");
		const change = asked.settingChanges.find((c: { app: string }) => c.app === "base316-app");
		expect(change).toMatchObject({ attack: "custom_rule", from: "monitor", to: "block" });
		expect(change.startsBlocking.map((r: { id: string }) => r.id).sort()).toEqual(["admin-block", "sqli"]);
	});
});

// SHIELD: one rules engine — threshold rules (the response rules, moved) keep their permission: collector.manage.
describe("threshold rules: one store, the permissions each kind had", () => {
	const THRESHOLD = { id: "scanners", name: "Scanners", trigger: { kind: "threshold", measure: "path_scan", per: "client_ip", count: 30, windowSeconds: 60, mode: "enforce" }, action: { type: "block" } };

	it("collector.manage alone may add, change and remove threshold rules, nothing else", async () => {
		await putConfirmed(SET);
		const v1 = mockDb.securityRuleSetVersion.rows.length;
		principal.permissions = ["collector.read", "collector.manage"];
		const view = await (await call(Root.GET, req("GET"))).json();
		expect(view).toMatchObject({ canManage: false, canManageThreshold: true });
		const added = await call(Root.PUT, req("PUT", "", { ...view.set, rules: [...view.set.rules, THRESHOLD], baseHash: view.hash }));
		expect(added.status).toBe(200);
		const saved = mockDb.securityRuleSetVersion.rows.at(-1);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(v1 + 1);
		expect(saved.hasThreshold).toBe(true);
		expect(saved.rules.rules.at(-1)).toMatchObject({ id: "scanners", trigger: { kind: "threshold", measure: "path_scan", durationMinutes: 60, cooldownMinutes: 15, requireApproval: false, aiJudge: true } });
		// An every-time rule changed alongside is refused whole, with a plain reason.
		const after = await (await call(Root.GET, req("GET"))).json();
		const mixed = await call(Root.PUT, req("PUT", "", { ...after.set, rules: after.set.rules.map((r: any) => (r.id === "sqli" ? { ...r, enabled: false } : r)), baseHash: after.hash }));
		expect(mixed.status).toBe(403);
		expect(await mixed.json()).toMatchObject({ code: "every_time_forbidden" });
		// Removing the threshold rule is theirs to do.
		const removed = await call(Root.PUT, req("PUT", "", { ...after.set, rules: after.set.rules.filter((r: any) => r.id !== "scanners"), baseHash: after.hash }));
		expect(removed.status).toBe(200);
		expect(mockDb.securityRuleSetVersion.rows.at(-1).hasThreshold).toBe(false);
	});

	it("without collector.manage nothing changes; with policies.manage alone nothing changes either", async () => {
		principal.permissions = ["collector.read", "policies.manage"];
		expect((await call(Root.PUT, req("PUT", "", { rules: [THRESHOLD] }))).status).toBe(403);
		principal.permissions = ["collector.read"];
		expect((await call(Root.PUT, req("PUT", "", { rules: [THRESHOLD] }))).status).toBe(403);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
		// The route's own check (collector.manage) still comes first.
		principal.permissions = ["*"];
		requirePermission.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
		expect((await call(Root.PUT, req("PUT", "", { rules: [THRESHOLD] }))).status).toBe(403);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
	});

	it("rollback still needs both permissions, even to a version that differs only in threshold rules", async () => {
		await putConfirmed({ rules: [THRESHOLD] });
		await putConfirmed({ rules: [] });
		principal.permissions = ["collector.read", "collector.manage"];
		expect((await call(Rollback.POST, req("POST", "/versions/1/rollback", {}), { version: "1" })).status).toBe(403);
	});

	it("a threshold rule is refused with a scope it cannot have, and compiles to no layer", async () => {
		// SHIELD: threshold scope — apps and one-segment paths it can count by; methods and deeper paths it cannot.
		for (const target of [{ methods: ["POST"] }, { paths: ["/api/login"] }]) {
			const scoped = await call(Root.PUT, req("PUT", "", { rules: [{ ...THRESHOLD, target }] }));
			expect(scoped.status).toBe(400);
			expect(await scoped.json()).toMatchObject({ problem: "trigger_scope" });
		}
		expect((await call(Root.PUT, req("PUT", "", { rules: [{ ...THRESHOLD, trigger: { ...THRESHOLD.trigger, per: "asn" } }] }))).status).toBe(400);
		expect((await putConfirmed({ rules: [THRESHOLD] })).status).toBe(200);
		const view = await (await call(Root.GET, req("GET"))).json();
		const compiled = view.compiled.find((c: any) => c.id === "scanners");
		expect(compiled.edge.status).toBe("not_applicable");
		expect(compiled.rasp.every((r: any) => r.status === "not_applicable")).toBe(true);
		expect(view.order.some((o: any) => o.ruleId === "scanners")).toBe(false);
	});
});

// SHIELD: Edge firewall rules — rules of the one rule set, under the same permissions, validation, versions and audit.
describe("Edge firewall rules", () => {
	const FW = { id: "ssh", name: "SSH from the office", threat: { kind: "edge_firewall", direction: "inbound", protocol: "tcp", fromPort: 22, priority: 10, ipSets: ["office"] }, source: { kind: "cidr", cidrs: ["203.0.113.0/24"] }, action: { type: "allow" } };

	it("need what every rule needs: collector.manage and policies.manage", async () => {
		principal.permissions = ["collector.read", "collector.manage"];
		const res = await call(Root.PUT, req("PUT", "", { rules: [FW], groups: { packs: {}, crawlerVerify: null } }));
		expect(res.status).toBe(403);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
	});

	it("are refused (400) when malformed, when Edge would refuse them, or when they name an IP set that does not exist", async () => {
		for (const body of ["{nope", { rules: [{ ...FW, threat: { ...FW.threat, protocol: "icmp" } }] }, { rules: [{ ...FW, source: { kind: "cidr", cidrs: ["::ffff:1.2.3.4"] } }] }, { rules: [{ ...FW, target: { apps: ["shop"] } }] }]) {
			const res = await call(Root.PUT, req("PUT", "", body));
			expect([body, res.status]).toEqual([body, 400]);
		}
		const unknown = await call(Root.PUT, req("PUT", "", { rules: [FW], groups: { packs: {}, crawlerVerify: null } }));
		expect(unknown.status).toBe(400);
		expect(((await unknown.json()) as { err: string }).err).toContain("office");
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
	});

	it("save as a new version of the environment's rule set once the IP set exists", async () => {
		await mockDb.edgeNetworkFirewallSettings.create({ data: { databaseConfigId: "db_a", groups: [{ name: "office", description: "", addresses: ["198.51.100.0/24"] }], rules: [] } });
		const res = await putConfirmed({ rules: [FW], groups: { packs: {}, crawlerVerify: null } });
		expect(res.status).toBe(200);
		expect(mockDb.securityRuleSetVersion.rows).toEqual([expect.objectContaining({ databaseConfigId: "db_a", version: 1 })]);
		expect(mockDb.securityRuleSetVersion.rows[0].rules.rules[0]).toMatchObject({ id: "ssh", threat: { kind: "edge_firewall", ipSets: ["office"] } });
	});
});

// SHIELD: crawler rules — the same permissions as every rule, every value checked.
describe("crawler rules", () => {
	const CRAWL = { id: "no-training", name: "No AI training on the blog", threat: { kind: "any_request" }, source: { kind: "crawler", categories: ["ai_training_crawler"], names: ["gptbot"], verification: [] }, target: { paths: ["/blog"] }, action: { type: "block" } };
	const groups = { packs: {}, crawlerVerify: null };

	it("need collector.manage and policies.manage, and an environment of the caller's organization", async () => {
		principal.permissions = ["collector.read", "collector.manage"];
		expect((await call(Root.PUT, req("PUT", "", { rules: [CRAWL], groups }))).status).toBe(403);
		principal.permissions = ["*"];
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_b" }]);
		expect((await call(Root.PUT, req("PUT", "", { rules: [CRAWL], groups }))).status).toBe(403);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
	});

	it("are refused (400) with a category, name or verification Edge does not know, a scope they cannot have, or an allow for clients not verified", async () => {
		const bad = [
			{ ...CRAWL, source: { ...CRAWL.source, categories: ["robots"] } },
			{ ...CRAWL, source: { ...CRAWL.source, names: ["not a crawler"] } },
			{ ...CRAWL, source: { ...CRAWL.source, names: ["unknownbot"] } },
			{ ...CRAWL, source: { ...CRAWL.source, verification: ["maybe"] } },
			{ ...CRAWL, source: { kind: "crawler", categories: [], names: [], verification: [] } },
			{ ...CRAWL, source: { kind: "crawler", categories: ["fake_crawler"], names: [], verification: ["verified"] } },
			{ ...CRAWL, threat: { kind: "attack", category: "sql_injection" } },
			{ ...CRAWL, source: { ...CRAWL.source, categories: ["ai_training_crawler", "unverified_bot"] }, action: { type: "allow" } },
			{ ...CRAWL, source: { kind: "crawler", categories: [], names: ["googlebot"], verification: [] }, action: { type: "allow" } },
			{ ...CRAWL, enforcedAt: "rasp" },
		];
		for (const rule of bad) {
			const res = await call(Root.PUT, req("PUT", "", { rules: [rule], groups }));
			expect([rule, res.status]).toEqual([rule, 400]);
		}
		expect(((await (await call(Root.PUT, req("PUT", "", { rules: [bad[0]], groups }))).json()) as { problem: string }).problem).toBe("crawler");
		expect((await call(Test.POST, req("POST", "/test", { rules: [bad[1]], groups }))).status).toBe(400);
		expect(mockDb.securityRuleSetVersion.rows).toHaveLength(0);
	});

	it("save, and an allow for verified crawlers is fine", async () => {
		const allow = { ...CRAWL, id: "search-ok", source: { kind: "crawler", categories: [], names: ["googlebot"], verification: ["verified"] }, action: { type: "allow" }, target: {} };
		const res = await putConfirmed({ rules: [CRAWL, allow], groups });
		expect(res.status).toBe(200);
		expect(mockDb.securityRuleSetVersion.rows[0].rules.rules[1]).toMatchObject({ id: "search-ok", source: { kind: "crawler", names: ["googlebot"], verification: ["verified"] } });
	});
});
