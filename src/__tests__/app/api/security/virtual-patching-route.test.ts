/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — the Known CVEs routes. Reading needs the RASP
 * read permission and is always the caller's current environment (another
 * organization's config is refused, the collector query carries the caller's
 * tenant only, whatever the request names). Protect needs policies.manage
 * (and, for Edge, the Rules page's permissions through rulesCaller), parses
 * JSON safely (400), validates identifiers (400), refuses an advisory that
 * does not affect the app (404), gates block on confirmBlock (409), only
 * undoes what it switched on (409), stops on a change freeze (423), writes
 * the app's RASP settings or a rule set version, records what it switched on
 * and audits it. The scheduled retire is cron-only.
 *
 * With the public advisory import: imported advisories (global, public) join
 * the match only for packages this environment reported, the components
 * read still carries the caller's tenant only, KEV/EPSS and the coverage
 * summary come back, a failed advisory read is named unavailable, and the
 * import route is cron-only and does nothing while switched off.
 *
 * Automatic protection: the list says its mode (monitor when never saved);
 * switching it needs policies.manage, takes only off or monitor (400
 * otherwise), stops on a change freeze, saves the caller's environment only
 * and audits it.
 *
 * Automatic promotion to block: off when never saved (opt-in); switching it
 * needs policies.manage, takes only off or kev (400 otherwise, also for
 * malformed JSON and extra fields), stops on a change freeze, saves the
 * caller's environment only and audits virtual_patch.auto_promote.
 */
// SHIELD: patch verification — the red team context imports the session helper, which loads an ESM-only hashing library.
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn(async () => null) }));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined), withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/billing/app-protection", () => ({ refuseUnprotectedApp: jest.fn(async () => null) }));
jest.mock("@/lib/security/patch-feed/catalog", () => ({ ensurePatchFeed: jest.fn(async () => undefined) }));
jest.mock("@/lib/security/rules/read", () => ({
	readInventory: jest.fn(async () => ({ apps: new Map(), unavailable: [] })),
	appRoutesOf: jest.fn(() => ({ shop: ["web"] })),
	readHits: jest.fn(async () => ({ window: {}, rules: { "pack-88000001": { edge: 4, rasp: null, reported: null } }, raspRules: {}, unavailable: [] })),
}));
jest.mock("@/lib/security/rules/http", () => ({ rulesCaller: jest.fn(), commitRuleSet: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn((...a: unknown[]) => process.env.DEBUG_KCVE && console.error(...a)) }));
// SHIELD: Edge route → service links from traces (edge-links.test.ts covers the read); none unless a test says so.
const edgeLinks = jest.fn(async () => [] as { route: string; service: string; traces: number }[]);
jest.mock("@/lib/security/patch-feed/edge-links", () => ({ ...jest.requireActual("@/lib/security/patch-feed/edge-links"), readEdgeServiceLinks: () => edgeLinks() }));
jest.mock("@/lib/prisma", () => {
	const client = {
		databaseConfig: { findUnique: jest.fn() },
		raspSetting: { findUnique: jest.fn(), findMany: jest.fn(), upsert: jest.fn() },
		raspEnvironmentDefaults: { findUnique: jest.fn(async () => null), upsert: jest.fn(async () => ({})) },
		edgeSettings: { findUnique: jest.fn(async () => null) },
		securityRuleSetVersion: { findFirst: jest.fn(async () => null) },
		policyChangeControl: { findUnique: jest.fn(async () => null) },
		virtualPatchProtection: { findMany: jest.fn(), findUnique: jest.fn(), upsert: jest.fn(), update: jest.fn() },
		virtualPatchProtectionStat: { findMany: jest.fn(async () => []) },
		knownCveImportRun: { findFirst: jest.fn(async () => null) },
		virtualPatchDraft: { findMany: jest.fn(async () => []) },
		knownCveAdvisory: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
		knownCveSignal: { findMany: jest.fn(async () => []) },
		codeScanComponent: { findMany: jest.fn(async () => []), groupBy: jest.fn(async () => []) },
	};
	return { __esModule: true, default: client };
});

import { GET } from "@/app/api/security/virtual-patching/route";
import { POST as PROTECT } from "@/app/api/security/virtual-patching/protect/route";
import { POST as RETIRE } from "@/app/api/security/virtual-patching/retire/route";
import { POST as IMPORT } from "@/app/api/security/virtual-patching/import/route";
import { PUT as AUTO } from "@/app/api/security/virtual-patching/auto/route";
import { PUT as AUTO_PROMOTE } from "@/app/api/security/virtual-patching/auto-promote/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { applyProtect, recordSdkBlockFound } from "@/lib/security/patch-feed/protect-store";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import prisma from "@/lib/prisma";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { commitRuleSet, rulesCaller } from "@/lib/security/rules/http";

const READ = ["compliance.dataprotection.view"];
const MANAGE = ["compliance.dataprotection.view", "policies.manage"];
const as = (permissions: string[] | null, organisationId = "org_a") =>
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: "u1", organisationId, roleKey: "custom", permissions: new Set(permissions) } : null);

const get = (query = "") => GET(new Request(`http://localhost/api/security/virtual-patching${query}`));
const protect = (body: unknown) =>
	PROTECT(new Request("http://localhost/api/security/virtual-patching/protect", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }));

const recent = new Date(Date.now() - 3_600_000).toISOString().replace("T", " ").replace("Z", "");
const VULNERABLE = { app: "shop", ecosystem: "npm", name: "next", version: "14.2.0", first_seen: recent, last_seen: recent };
const SDK = { advisory: "CVE-2025-29927", asset: "shop", layer: "sdk", mode: "monitor" };
const raspRow = (attacks: Record<string, string> = {}) => ({ app: "shop", enabled: true, killSwitch: false, snippets: false, mode: "monitor", attacks, allowCommands: [], allowHosts: [], allowFileRoots: [], sinks: [], patches: [], deception: {}, followDefaults: true, updatedAt: new Date() });

beforeEach(() => {
	jest.clearAllMocks();
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
	(prisma.databaseConfig.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { id: string } }) =>
		where.id === "cfg_a" ? { projectId: "proj_a", project: { organisationId: "org_a" } } : { projectId: "proj_b", project: { organisationId: "org_b" } }
	);
	(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [VULNERABLE] });
	(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([]);
	(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(null);
	(prisma.raspSetting.upsert as jest.Mock).mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ ...raspRow(), ...create }));
	(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([]);
	(prisma.virtualPatchProtection.findUnique as jest.Mock).mockResolvedValue(null);
	(prisma.policyChangeControl.findUnique as jest.Mock).mockResolvedValue(null);
	(prisma.securityRuleSetVersion.findFirst as jest.Mock).mockResolvedValue(null);
	(prisma.knownCveImportRun.findFirst as jest.Mock).mockResolvedValue(null);
	(prisma.knownCveAdvisory.findMany as jest.Mock).mockResolvedValue([]);
	(prisma.knownCveSignal.findMany as jest.Mock).mockResolvedValue([]);
});

describe("GET /api/security/virtual-patching", () => {
	// SHIELD: Known CVEs — a service behind an Edge route Edge names by product is behind Edge (trace links), and its SDK runs.
	it("puts a service behind the Edge routes traces link it to, and reads which apps run the SDK for the caller's tenant only", async () => {
		as(READ);
		edgeLinks.mockResolvedValueOnce([{ route: "web", service: "shop-api", traces: 9 }]);
		(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [{ ...VULNERABLE, app: "shop-api" }] });
		const { data } = await (await get("?databaseConfigId=cfg_b")).json();
		const asset = data.exposures[0].assets[0];
		expect(asset).toMatchObject({ name: "shop-api", sdkRunning: true, deployment: "running", edge: { available: true } });
		const sdkApps = (intelligenceDataCollector as jest.Mock).mock.calls.map(([q]) => q.query as string).find((q) => q.startsWith("SELECT app FROM"));
		expect(sdkApps).toContain("'cfg_a'");
		expect(sdkApps).not.toContain("cfg_b");
		expect(data.unavailable).toEqual([]);
		expect(data.feedSetup).toMatchObject({ state: "off" });
	});

	it("needs the RASP read permission", async () => {
		as(null);
		expect((await get()).status).toBe(401);
		as(["metrics.read"]);
		expect((await get()).status).toBe(403);
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
	});

	it("refuses an environment of another organization", async () => {
		as(READ, "org_b");
		(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, "cfg_a"]);
		expect((await get()).status).toBe(403);
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
	});

	it("reads only the caller's environment, whatever the request names, and matches what apps reported", async () => {
		as(READ);
		const res = await get("?tenantId=cfg_b&databaseConfigId=cfg_b");
		expect(res.status).toBe(200);
		const { data } = await res.json();
		const [query, kind, tenant] = (intelligenceDataCollector as jest.Mock).mock.calls[0];
		expect(kind).toBe("query");
		expect(tenant).toBe("cfg_a");
		expect(query.query).toContain("'cfg_a'");
		expect(query.query).not.toContain("cfg_b");
		expect(query.query_params.names).toContain("next");
		expect(prisma.virtualPatchProtection.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId: "cfg_a", retiredAt: null } }));
		expect(data.exposures.map((e: { advisory: string }) => e.advisory)).toEqual(["CVE-2025-29927"]);
		expect(data.exposures[0].assets[0]).toMatchObject({ name: "shop", version: "14.2.0", fixed: "14.2.25", status: "affected", edge: { available: true, mode: "off" }, sdk: { available: true, mode: "monitor" } });
		expect(data).toMatchObject({ canManage: false, canManageEdge: false, freeze: { stopsYou: false } });
	});

	// SHIELD: virtual patching — effectiveness: the stored attempts per protection, the caller's environment only.
	it("answers each protection's attempts over 7 and 30 days, null when they cannot be read", async () => {
		as(READ);
		const today = new Date();
		const daysAgo = (n: number) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - n * 86_400_000);
		(prisma.virtualPatchProtectionStat.findMany as jest.Mock).mockResolvedValue([
			{ advisory: "CVE-2025-29927", asset: "shop", layer: "edge", basis: "rule", day: daysAgo(0), monitored: 2, blocked: 5, clients: 3 },
			{ advisory: "CVE-2025-29927", asset: "shop", layer: "edge", basis: "rule", day: daysAgo(10), monitored: 4, blocked: 0, clients: 7 },
		]);
		const { data } = await (await get("?databaseConfigId=cfg_b")).json();
		expect((prisma.virtualPatchProtectionStat.findMany as jest.Mock).mock.calls[0][0].where.databaseConfigId).toBe("cfg_a");
		expect(data.attempts.rows).toEqual([
			{ advisory: "CVE-2025-29927", asset: "shop", layer: "edge", basis: "rule", d7: { monitored: 2, blocked: 5, peakClients: 3 }, d30: { monitored: 6, blocked: 5, peakClients: 7 }, lastDay: daysAgo(0).toISOString().slice(0, 10) },
		]);
		(prisma.virtualPatchProtectionStat.findMany as jest.Mock).mockRejectedValue(new Error("down"));
		const res = await get();
		expect(res.status).toBe(200);
		expect((await res.json()).data.attempts).toBeNull();
	});

	it("names the components as unavailable when they cannot be read, never as nothing found", async () => {
		as(READ);
		(intelligenceDataCollector as jest.Mock).mockResolvedValue({ err: "boom" });
		const { data } = await (await get()).json();
		expect(data.unavailable).toContain("components");
		expect(data.exposures).toEqual([]);
	});

	it("returns one advisory with its rules' recent matches, 404 when it affects nothing, 400 for a bad id", async () => {
		as(READ);
		(intelligenceDataCollector as jest.Mock).mockImplementation(async (q: { query: string }) =>
			q.query.includes("shield360_rasp_events") ? { data: [{ rule: "vp.next-middleware-bypass", app: "shop", decision: "monitored", events: "3", last_seen: recent }] } : { data: [VULNERABLE] }
		);
		const res = await get("?advisory=CVE-2025-29927");
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.hits.edge).toEqual({ "88000001": 4 });
		expect(data.hits.rasp).toEqual([expect.objectContaining({ rule: "vp.next-middleware-bypass", app: "shop", events: 3 })]);
		const raspQuery = (intelligenceDataCollector as jest.Mock).mock.calls.find(([q]) => q.query.includes("shield360_rasp_events"))[0];
		expect(raspQuery.query).toContain("'cfg_a'");
		expect((await get("?advisory=CVE-2017-5941")).status).toBe(404);
		expect((await get("?advisory=bad%20id")).status).toBe(400);
	});
});

describe("POST /api/security/virtual-patching/protect", () => {
	it("needs policies.manage", async () => {
		as(READ);
		expect((await protect(SDK)).status).toBe(403);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
	});

	it("is 400 for malformed JSON and bad fields, writing nothing", async () => {
		as(MANAGE);
		expect((await protect("{not json")).status).toBe(400);
		expect((await protect({ ...SDK, layer: "host" })).status).toBe(400);
		expect((await protect({ ...SDK, asset: "a\"b" })).status).toBe(400);
		expect((await protect({ ...SDK, advisory: "../x" })).status).toBe(400);
		expect((await protect({ ...SDK, extra: true })).status).toBe(400);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
	});

	it("refuses another organization's environment and an advisory that does not affect the app", async () => {
		as(MANAGE, "org_b");
		expect((await protect(SDK)).status).toBe(403);
		as(MANAGE);
		expect((await protect({ ...SDK, asset: "billing" })).status).toBe(404);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
	});

	it("switches the SDK patch to monitor in the app's RASP settings, records it and audits it", async () => {
		as(MANAGE);
		(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([raspRow({ virtual_patch: "off" })]);
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(raspRow({ virtual_patch: "off" }));
		const res = await protect(SDK);
		expect(res.status).toBe(200);
		expect((await res.json()).data).toMatchObject({ changed: true, mode: "monitor", viaFlow: true });
		const upsert = (prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0];
		expect(upsert.where).toEqual({ databaseConfigId_app: { databaseConfigId: "cfg_a", app: "shop" } });
		expect(upsert.update.attacks).toEqual({ virtual_patch: "monitor" });
		const record = (prisma.virtualPatchProtection.upsert as jest.Mock).mock.calls[0][0];
		expect(record.create).toMatchObject({ databaseConfigId: "cfg_a", advisory: "CVE-2025-29927", asset: "shop", layer: "sdk", mode: "monitor", previous: { attack: "off" } });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.protect", targetId: "shop", metadata: expect.objectContaining({ tenantId: "cfg_a", advisory: "CVE-2025-29927", layer: "sdk" }) }));
	});

	it("refuses block without confirmBlock (409) and blocks with it", async () => {
		as(MANAGE);
		(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([raspRow({ virtual_patch: "off" })]);
		const refused = await protect({ ...SDK, mode: "block" });
		expect(refused.status).toBe(409);
		expect((await refused.json()).code).toBe("confirm_block");
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		const ok = await protect({ ...SDK, mode: "block", confirmBlock: true });
		expect(ok.status).toBe(200);
		expect((prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0].update.attacks).toEqual({ virtual_patch: "block" });
	});

	it("only switches off what it switched on (409 otherwise), putting back the mode before", async () => {
		as(MANAGE);
		(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([raspRow({ virtual_patch: "monitor" })]);
		const refused = await protect({ ...SDK, mode: "off" });
		expect(refused.status).toBe(409);
		expect((await refused.json()).code).toBe("not_flow_enabled");
		(prisma.virtualPatchProtection.findUnique as jest.Mock).mockResolvedValue({ id: "r1", mode: "monitor", previous: { attack: "off" }, retiredAt: null });
		const ok = await protect({ ...SDK, mode: "off" });
		expect(ok.status).toBe(200);
		expect((prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0].update.attacks).toEqual({ virtual_patch: "off" });
		expect(prisma.virtualPatchProtection.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ retiredReason: "off" }) }));
	});

	it("stops on a change freeze (423) and writes nothing", async () => {
		as(MANAGE);
		(prisma.policyChangeControl.findUnique as jest.Mock).mockResolvedValue({
			requireApproval: false,
			commentMode: "off",
			freezeEnabled: true,
			freezeStartsAt: null,
			freezeEndsAt: null,
			freezeReason: "Release week",
			freezeExceptionUserIds: [],
			updatedAt: new Date(),
		});
		const res = await protect(SDK);
		expect(res.status).toBe(423);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect(prisma.virtualPatchProtection.upsert).not.toHaveBeenCalled();
	});

	it("needs the Rules page's permissions for Edge, and saves the pack override as a rule set version", async () => {
		as(MANAGE);
		(rulesCaller as jest.Mock).mockResolvedValue([Response.json({ err: "no" }, { status: 403 }), null]);
		expect((await protect({ ...SDK, layer: "edge" })).status).toBe(403);
		expect(commitRuleSet).not.toHaveBeenCalled();

		(rulesCaller as jest.Mock).mockResolvedValue([null, { env: { databaseConfigId: "cfg_a" }, userId: "u1", organisationId: "org_a" }]);
		(commitRuleSet as jest.Mock).mockResolvedValue(Response.json({ version: 7, hash: "h" }));
		const res = await protect({ ...SDK, layer: "edge", changeComment: "patch it" });
		expect(res.status).toBe(200);
		const commit = (commitRuleSet as jest.Mock).mock.calls[0][0];
		expect(commit.next.groups.packs).toEqual({ "next-middleware-subrequest": true });
		expect(commit.body).toEqual({ changeComment: "patch it" });
		expect((prisma.virtualPatchProtection.upsert as jest.Mock).mock.calls[0][0].create).toMatchObject({ layer: "edge", previous: { packs: { "next-middleware-subrequest": null } } });
	});

	// SHIELD: virtual patching — the owner's report "our virtual patch doesn't appear to be set from the CVE screen":
	// with no WAF mode set in the console (the instance's edge.yaml decides), a pack switched on was answered and shown as Off.
	it("switches an Edge patch on where the console sets no WAF mode, shows it on, and compiles it into the policy Edge is sent", async () => {
		as(MANAGE);
		(rulesCaller as jest.Mock).mockResolvedValue([null, { env: { databaseConfigId: "cfg_a" }, userId: "u1", organisationId: "org_a" }]);
		(commitRuleSet as jest.Mock).mockResolvedValue(Response.json({ version: 1, hash: "h1" }));
		const res = await protect({ ...SDK, layer: "edge" });
		expect(res.status).toBe(200);
		expect((await res.json()).data).toMatchObject({ changed: true, mode: "monitor", viaFlow: true });
		const saved = (commitRuleSet as jest.Mock).mock.calls[0][0].next;
		expect(saved.groups.packs).toEqual({ "next-middleware-subrequest": true });
		// SHIELD: virtual patching — in monitor, the pack's own mode: it never blocks.
		expect(saved.groups.packModes).toEqual({ "next-middleware-subrequest": "monitor" });
		const record = (prisma.virtualPatchProtection.upsert as jest.Mock).mock.calls[0][0].create;
		expect(record).toMatchObject({ databaseConfigId: "cfg_a", advisory: "CVE-2025-29927", asset: "shop", layer: "edge", mode: "monitor" });

		// The screen reads the saved state back: the rule set version in force and the record.
		(prisma.securityRuleSetVersion.findFirst as jest.Mock).mockResolvedValue({ id: "v1", version: 1, rules: saved, appRoutes: { shop: ["web"] }, hash: "h1", change: "updated", source: "direct", comment: "", changedByUserId: "u1", approvedByUserId: null, rolledBackFromVersion: null, createdAt: new Date() });
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([{ advisory: "CVE-2025-29927", asset: "shop", layer: "edge", mode: "monitor", previous: record.previous }]);
		const list = (await (await get()).json()).data;
		expect(list.exposures[0].assets[0].edge).toEqual({ available: true, mode: "monitor", viaFlow: true });

		// And the pack reaches Edge: the policy's WAF settings carry it.
		const { edgeWafWithRules } = await import("@/lib/security/rules/serve");
		const { emptyEdgeWaf } = await import("@/lib/platform/edge/waf-settings");
		const { getEdgeRulePacks } = await import("@/lib/security/patch-feed/effective");
		const { edgeWafPolicy } = await import("@/lib/platform/edge/waf-policy");
		const waf = await edgeWafWithRules("cfg_a", emptyEdgeWaf());
		expect(waf.rulePacks).toContain("next-middleware-subrequest");
		const pack = getEdgeRulePacks().find((p) => p.id === "next-middleware-subrequest");
		expect(edgeWafPolicy(waf, { packModes: true })?.rulePacks).toEqual([{ id: "next-middleware-subrequest", rules: pack?.rules }]);
		expect(edgeWafPolicy(waf, { packModes: true })?.packModes).toEqual({ "next-middleware-subrequest": "monitor" });
		// An Edge that predates pack modes is not sent the monitor pack (it would block with it).
		expect(edgeWafPolicy(waf)).toBeUndefined();
	});

	it("passes change control's answer through for Edge (freeze, approval) and records nothing", async () => {
		as(MANAGE);
		(rulesCaller as jest.Mock).mockResolvedValue([null, { env: { databaseConfigId: "cfg_a" }, userId: "u1", organisationId: "org_a" }]);
		(commitRuleSet as jest.Mock).mockResolvedValue(Response.json({ code: "change_freeze" }, { status: 423 }));
		expect((await protect({ ...SDK, layer: "edge" })).status).toBe(423);
		(commitRuleSet as jest.Mock).mockResolvedValue(Response.json({ pending: true }, { status: 202 }));
		expect((await protect({ ...SDK, layer: "edge" })).status).toBe(202);
		expect(prisma.virtualPatchProtection.upsert).not.toHaveBeenCalled();
	});

	it("refuses an Edge caller resolved to another environment", async () => {
		as(MANAGE);
		(rulesCaller as jest.Mock).mockResolvedValue([null, { env: { databaseConfigId: "cfg_b" }, userId: "u1", organisationId: "org_a" }]);
		expect((await protect({ ...SDK, layer: "edge" })).status).toBe(403);
		expect(commitRuleSet).not.toHaveBeenCalled();
	});
});

describe("POST /api/security/virtual-patching/retire", () => {
	it("is cron-only", async () => {
		const res = await RETIRE(new Request("http://localhost/api/security/virtual-patching/retire", { method: "POST" }));
		expect(res.status).toBe(401);
		expect(prisma.virtualPatchProtection.findMany).not.toHaveBeenCalled();
	});
});

describe("Known CVEs with imported public advisories", () => {
	const LODASH = { app: "shop", ecosystem: "npm", name: "lodash", version: "4.17.20", first_seen: recent, last_seen: recent };
	const ROW = {
		advisoryId: "GHSA-35jh-r3h4-6jhm",
		ecosystem: "npm",
		package: "lodash",
		aliases: ["CVE-2021-23337"],
		ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "4.17.21" }] }],
		versions: [],
		fixed: ["4.17.21"],
		severity: "high",
		cvss: 7.2,
		summary: "Command Injection in lodash",
		references: ["https://osv.dev/vulnerability/GHSA-35jh-r3h4-6jhm"],
		source: "ghsa",
		modified: new Date("2024-01-02T00:00:00Z"),
	};

	beforeEach(() => {
		(prisma.knownCveImportRun.findFirst as jest.Mock).mockResolvedValue({ startedAt: new Date("2026-11-21T04:23:00Z"), finishedAt: new Date("2026-11-21T04:25:00Z"), status: "ok" });
		(prisma.knownCveAdvisory.count as jest.Mock).mockResolvedValue(2);
		(prisma.knownCveAdvisory.findMany as jest.Mock).mockImplementation(async (args: { distinct?: string[]; where?: { package?: { in: string[] } } }) =>
			args.distinct ? [{ ecosystem: "npm", package: "lodash" }, { ecosystem: "pypi", package: "django" }] : (args.where?.package?.in ?? []).includes("lodash") ? [ROW] : []
		);
		(prisma.knownCveSignal.findMany as jest.Mock).mockResolvedValue([{ cve: "CVE-2021-23337", kev: true, kevDateAdded: new Date("2024-05-01T00:00:00Z"), epss: 0.0123, epssPercentile: 0.85 }]);
		(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [VULNERABLE, LODASH] });
	});

	it("matches imported advisories for the packages this environment reported, with KEV, EPSS and coverage", async () => {
		as(READ);
		const { data } = await (await get("?tenantId=cfg_b")).json();
		const [query, , tenant] = (intelligenceDataCollector as jest.Mock).mock.calls[0];
		expect(tenant).toBe("cfg_a");
		expect(query.query).toContain("'cfg_a'");
		expect(query.query).not.toContain("cfg_b");
		expect(query.query_params.names).toEqual(expect.arrayContaining(["next", "lodash", "django"]));
		// Only the reported package's imported rows are read.
		const rowsRead = (prisma.knownCveAdvisory.findMany as jest.Mock).mock.calls.find(([a]) => !a.distinct)[0];
		expect(rowsRead.where.package.in).toEqual(["lodash"]);
		expect(data.exposures.map((e: { advisory: string }) => e.advisory)).toEqual(["CVE-2021-23337", "CVE-2025-29927"]);
		// SHIELD: CVE function guards — lodash template has a curated function guard.
		expect(data.exposures[0]).toMatchObject({ origins: ["osv"], coverage: "guarded", kev: { dateAdded: "2024-05-01" }, epss: { score: 0.0123, percentile: 0.85 }, cvss: 7.2 });
		expect(data.exposures[0].assets[0]).toMatchObject({ name: "shop", version: "4.17.20", fixed: "4.17.21", edge: { available: false, reason: "no_patch" } });
		expect(data.exposures[1].coverage).toBe("patched");
		expect(data.coverage).toEqual({ patched: 1, guarded: 1, generic: 0, upgrade: 0, total: 2 });
		expect(data.import).toEqual({ enabled: false, last: { startedAt: "2026-11-21T04:23:00.000Z", finishedAt: "2026-11-21T04:25:00.000Z", status: "ok", held: 2 } });
		expect(data.unavailable).toEqual([]);
	});

	it("stops narrowing the components read by name when the import holds many packages, still tenant-filtered and limited", async () => {
		as(READ);
		const many = Array.from({ length: 2500 }, (_, i) => ({ ecosystem: "npm", package: `pkg-${i}` }));
		(prisma.knownCveAdvisory.findMany as jest.Mock).mockImplementation(async (args: { distinct?: string[] }) => (args.distinct ? [...many, { ecosystem: "npm", package: "lodash" }] : [ROW]));
		const { data } = await (await get()).json();
		const [query] = (intelligenceDataCollector as jest.Mock).mock.calls[0];
		expect(query.query).not.toContain("{names:Array(String)}");
		expect(query.query).toContain("'cfg_a'");
		expect(query.query).toMatch(/LIMIT \d+/);
		expect(query.query_params).toEqual({});
		expect(data.exposures.map((e: { advisory: string }) => e.advisory)).toContain("CVE-2021-23337");
	});

	it("says the import has not run, and matches the bundled catalog alone", async () => {
		as(READ);
		(prisma.knownCveImportRun.findFirst as jest.Mock).mockResolvedValue(null);
		const { data } = await (await get()).json();
		expect(data.import.last).toBeNull();
		expect(data.exposures.map((e: { advisory: string }) => e.advisory)).toEqual(["CVE-2025-29927"]);
		expect((intelligenceDataCollector as jest.Mock).mock.calls[0][0].query_params.names).not.toContain("lodash");
	});

	it("names the public advisories unavailable when they cannot be read, and still shows the bundled matches", async () => {
		as(READ);
		(prisma.knownCveImportRun.findFirst as jest.Mock).mockRejectedValue(new Error("db down"));
		const { data } = await (await get()).json();
		expect(data.unavailable).toContain("imported");
		expect(data.exposures.map((e: { advisory: string }) => e.advisory)).toEqual(["CVE-2025-29927"]);
	});

	it("opens an imported advisory's detail by its id", async () => {
		as(READ);
		const res = await get("?advisory=CVE-2021-23337");
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.exposure).toMatchObject({ advisory: "CVE-2021-23337", aliases: ["GHSA-35jh-r3h4-6jhm"], osv: [{ id: "GHSA-35jh-r3h4-6jhm", source: "ghsa" }] });
	});
});

describe("POST /api/security/virtual-patching/import", () => {
	const ENV = ["CRON_JOB_SECRET", "SHIELD360_KNOWN_CVE_IMPORT"] as const;
	const saved: Record<string, string | undefined> = {};
	beforeEach(() => ENV.forEach((k) => (saved[k] = process.env[k])));
	afterEach(() => ENV.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))));

	it("is cron-only", async () => {
		process.env.CRON_JOB_SECRET = "cron-test-value";
		const res = await IMPORT(new Request("http://localhost/api/security/virtual-patching/import", { method: "POST", headers: { "X-CRON-JOB": "wrong" } }));
		expect(res.status).toBe(401);
	});

	it("does nothing while the import is switched off", async () => {
		process.env.CRON_JOB_SECRET = "cron-test-value";
		delete process.env.SHIELD360_KNOWN_CVE_IMPORT;
		const fetchSpy = jest.spyOn(global, "fetch");
		const res = await IMPORT(new Request("http://localhost/api/security/virtual-patching/import", { method: "POST", headers: { "X-CRON-JOB": "cron-test-value" } }));
		expect(res.status).toBe(200);
		expect((await res.json()).skipped).toMatch(/off/);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
		fetchSpy.mockRestore();
	});
});

// SHIELD: generic protection — an imported advisory whose CWE maps to an SDK attack class, protected for one app.
describe("generic protection (sdk_class)", () => {
	const ORM = { app: "shop", ecosystem: "npm", name: "lodash", version: "4.17.20", first_seen: recent, last_seen: recent };
	const ROW = {
		advisoryId: "GHSA-35jh-r3h4-6jhm",
		ecosystem: "npm",
		package: "lodash",
		aliases: ["CVE-2021-23337"],
		ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "4.17.21" }] }],
		versions: [],
		fixed: ["4.17.21"],
		severity: "high",
		cvss: 7.2,
		summary: "Command Injection in lodash",
		references: [],
		source: "ghsa",
		cwe: ["CWE-94"],
		modified: new Date("2024-01-02T00:00:00Z"),
	};
	const CLASS = { advisory: "CVE-2021-23337", asset: "shop", layer: "sdk_class", mode: "monitor" };
	const other = (asset: string, advisory = "CVE-2099-0001") => ({ advisory, asset, layer: "sdk_class", mode: "monitor", previous: { attacks: { code_injection: "off" } } });

	beforeEach(() => {
		(prisma.knownCveImportRun.findFirst as jest.Mock).mockResolvedValue({ startedAt: new Date("2026-11-21T04:23:00Z"), finishedAt: new Date("2026-11-21T04:25:00Z"), status: "ok" });
		(prisma.knownCveAdvisory.findMany as jest.Mock).mockImplementation(async (args: { distinct?: string[] }) => (args.distinct ? [{ ecosystem: "npm", package: "lodash" }] : [ROW]));
		(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [ORM] });
	});

	it("lists the CVE as generic with the SDK class available for the app", async () => {
		as(READ);
		const { data } = await (await get()).json();
		const e = data.exposures.find((x: { advisory: string }) => x.advisory === "CVE-2021-23337");
		// SHIELD: CVE function guards — a curated guard ranks above generic protection, which stays available.
		expect(e).toMatchObject({ coverage: "guarded", cwe: ["CWE-94"], generic: { sdk: ["code_injection"], edge: [{ group: "934", rules: [934100] }] } });
		expect(e.assets[0].generic.sdk).toMatchObject({ available: true, mode: "monitor", sdkClasses: ["code_injection"] });
		expect(e.assets[0].generic.edge).toMatchObject({ available: true, viaFlow: false, edgeClasses: [{ group: "934", rules: [934100] }] });
		expect(data.coverage).toMatchObject({ guarded: 1, generic: 0 });
	});

	it("needs policies.manage, and is 400 for malformed input", async () => {
		as(READ);
		expect((await protect(CLASS)).status).toBe(403);
		as(MANAGE);
		expect((await protect("{")).status).toBe(400);
		expect((await protect({ ...CLASS, layer: "edge_class" })).status).toBe(400);
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
	});

	it("switches the class on for that app only, records it in this environment and audits it", async () => {
		as(MANAGE);
		(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([raspRow({ code_injection: "off" })]);
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(raspRow({ code_injection: "off" }));
		const res = await protect(CLASS);
		expect(res.status).toBe(200);
		expect((await res.json()).data).toMatchObject({ layer: "sdk_class", changed: true, mode: "monitor", viaFlow: true });
		const upsert = (prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0];
		expect(upsert.where).toEqual({ databaseConfigId_app: { databaseConfigId: "cfg_a", app: "shop" } });
		expect(upsert.update.attacks).toEqual({ code_injection: "monitor" });
		const record = (prisma.virtualPatchProtection.upsert as jest.Mock).mock.calls[0][0];
		expect(record.where).toEqual({ databaseConfigId_advisory_asset_layer: { databaseConfigId: "cfg_a", advisory: "CVE-2021-23337", asset: "shop", layer: "sdk_class" } });
		expect(record.create).toMatchObject({ databaseConfigId: "cfg_a", layer: "sdk_class", mode: "monitor", previous: { attacks: { code_injection: "off" } } });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.protect", targetId: "shop", metadata: expect.objectContaining({ tenantId: "cfg_a", layer: "sdk_class", classes: "code_injection" }) }));
		// The records it weighs are this environment's only.
		for (const [args] of (prisma.virtualPatchProtection.findMany as jest.Mock).mock.calls) expect(args.where.databaseConfigId).toBe("cfg_a");
	});

	it("refuses block without confirmBlock", async () => {
		as(MANAGE);
		(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([raspRow({ code_injection: "monitor" })]);
		const res = await protect({ ...CLASS, mode: "block" });
		expect(res.status).toBe(409);
		expect((await res.json()).code).toBe("confirm_block");
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
	});

	it("never switches off a class another open CVE's record still needs for the same app", async () => {
		as(MANAGE);
		(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([raspRow({ code_injection: "monitor" })]);
		(prisma.virtualPatchProtection.findUnique as jest.Mock).mockResolvedValue({ id: "r1", mode: "monitor", previous: { attacks: { code_injection: "off" } }, retiredAt: null });
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([other("shop")]);
		const res = await protect({ ...CLASS, mode: "off" });
		expect(res.status).toBe(200);
		expect((await res.json()).data).toMatchObject({ changed: false, viaFlow: false });
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect(prisma.virtualPatchProtection.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ retiredReason: "still_needed" }) }));
	});

	it("puts the class back when only another app's record holds it", async () => {
		as(MANAGE);
		(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([raspRow({ code_injection: "monitor" })]);
		(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(raspRow({ code_injection: "monitor" }));
		(prisma.virtualPatchProtection.findUnique as jest.Mock).mockResolvedValue({ id: "r1", mode: "monitor", previous: { attacks: { code_injection: "off" } }, retiredAt: null });
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([other("cart")]);
		const res = await protect({ ...CLASS, mode: "off" });
		expect(res.status).toBe(200);
		expect((prisma.raspSetting.upsert as jest.Mock).mock.calls[0][0].update.attacks).toEqual({ code_injection: "off" });
		expect(prisma.virtualPatchProtection.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ retiredReason: "off" }) }));
	});

	it("refuses the class for an app whose package only a code scan found", async () => {
		as(MANAGE);
		(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [] });
		expect((await protect(CLASS)).status).toBe(404);
	});
});

describe("automatic protection", () => {
	const auto = (body: unknown) =>
		AUTO(new Request("http://localhost/api/security/virtual-patching/auto", { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }));

	it("is in the list: on (monitor) when never saved, with what it cannot protect", async () => {
		as(READ);
		const { data } = await (await get()).json();
		expect(data.auto).toMatchObject({ mode: "monitor", missing: { notBehindEdge: [], noSdk: [] } });
		expect(typeof data.auto.pending).toBe("number");
	});

	it("needs policies.manage to switch", async () => {
		as(READ);
		expect((await auto({ mode: "off" })).status).toBe(403);
		expect(prisma.raspEnvironmentDefaults.upsert).not.toHaveBeenCalled();
	});

	it("is 400 for malformed JSON, another mode or extra fields, writing nothing", async () => {
		as(MANAGE);
		expect((await auto("{")).status).toBe(400);
		expect((await auto({ mode: "block" })).status).toBe(400);
		expect((await auto({ mode: "off", databaseConfigId: "cfg_b" })).status).toBe(400);
		expect(prisma.raspEnvironmentDefaults.upsert).not.toHaveBeenCalled();
	});

	it("switches it off for the caller's environment only and audits it", async () => {
		as(MANAGE);
		const res = await auto({ mode: "off" });
		expect(res.status).toBe(200);
		expect((await res.json()).data).toEqual({ mode: "off" });
		expect(prisma.raspEnvironmentDefaults.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId: "cfg_a" }, update: { autoPatch: "off", updatedByUserId: "u1" } }));
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.auto", targetId: "cfg_a", metadata: expect.objectContaining({ before: "monitor", after: "off" }) }));
	});

	it("stops on a change freeze (423) and writes nothing", async () => {
		as(MANAGE);
		(prisma.policyChangeControl.findUnique as jest.Mock).mockResolvedValue({
			requireApproval: false,
			commentMode: "off",
			freezeEnabled: true,
			freezeStartsAt: null,
			freezeEndsAt: null,
			freezeReason: "Release",
			freezeExceptionUserIds: [],
			updatedAt: new Date(),
		});
		expect((await auto({ mode: "off" })).status).toBe(423);
		expect(prisma.raspEnvironmentDefaults.upsert).not.toHaveBeenCalled();
	});
});

// SHIELD: virtual patching — automatic promotion monitor -> block, opt-in.
describe("automatic promotion", () => {
	const promote = (body: unknown) =>
		AUTO_PROMOTE(new Request("http://localhost/api/security/virtual-patching/auto-promote", { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }));

	it("is in the list and off when never saved", async () => {
		as(READ);
		const { data } = await (await get()).json();
		expect(data.promote).toMatchObject({ mode: "off" });
	});

	it("needs a signed-in caller with policies.manage", async () => {
		as(null);
		expect((await promote({ mode: "kev" })).status).toBe(401);
		as(READ);
		expect((await promote({ mode: "kev" })).status).toBe(403);
		expect(prisma.raspEnvironmentDefaults.upsert).not.toHaveBeenCalled();
	});

	it("is 400 for malformed JSON, a body that is not an object, another mode or extra fields, writing nothing", async () => {
		as(MANAGE);
		expect((await promote("{")).status).toBe(400);
		expect((await promote("[]")).status).toBe(400);
		expect((await promote({ mode: "block" })).status).toBe(400);
		expect((await promote({ mode: "monitor" })).status).toBe(400);
		expect((await promote({})).status).toBe(400);
		expect((await promote({ mode: "kev", databaseConfigId: "cfg_b" })).status).toBe(400);
		expect(prisma.raspEnvironmentDefaults.upsert).not.toHaveBeenCalled();
	});

	it("switches it on for the caller's environment only and audits it", async () => {
		as(MANAGE);
		const res = await promote({ mode: "kev" });
		expect(res.status).toBe(200);
		expect((await res.json()).data).toEqual({ mode: "kev" });
		expect(prisma.raspEnvironmentDefaults.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId: "cfg_a" }, update: { autoPromote: "kev", updatedByUserId: "u1" } }));
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.auto_promote", targetId: "cfg_a", metadata: expect.objectContaining({ before: "off", after: "kev" }) }));
	});

	it("stops on a change freeze (423) and writes nothing", async () => {
		as(MANAGE);
		(prisma.policyChangeControl.findUnique as jest.Mock).mockResolvedValue({
			requireApproval: false,
			commentMode: "off",
			freezeEnabled: true,
			freezeStartsAt: null,
			freezeEndsAt: null,
			freezeReason: "Release",
			freezeExceptionUserIds: [],
			updatedAt: new Date(),
		});
		expect((await promote({ mode: "kev" })).status).toBe(423);
		expect(prisma.raspEnvironmentDefaults.upsert).not.toHaveBeenCalled();
	});
});

// SHIELD: virtual patching — promotion through the Protect action: only the scheduled promotion may block without a person.
describe("applyProtect for automatic runs", () => {
	const ctx = { databaseConfigId: "cfg_a", projectId: "proj_a", userId: null, rulesCaller: null };

	it("never raises an Edge pack to block without a person unless it is the promotion run", async () => {
		const out = await applyProtect(ctx, { ...SDK, layer: "edge", mode: "block", confirmBlock: true });
		expect(out).toEqual({ kind: "unavailable" });
		expect(prisma.virtualPatchProtection.upsert).not.toHaveBeenCalled();
	});

	it("starts the record's clock again and clears the promotion when its mode changes, and keeps both when it does not", async () => {
		(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([raspRow({ virtual_patch: "monitor" })]);
		(prisma.virtualPatchProtection.findUnique as jest.Mock).mockResolvedValue({ id: "r1", mode: "monitor", previous: { attack: null }, retiredAt: null });
		const now = new Date("2026-11-25T12:00:00Z");
		const out = await applyProtect({ ...ctx, automatic: "promote" }, { ...SDK, layer: "sdk" as const, mode: "block" as const, confirmBlock: true }, now);
		expect(out).toMatchObject({ kind: "done", changed: true, mode: "block" });
		expect((prisma.virtualPatchProtection.upsert as jest.Mock).mock.calls[0][0].update).toMatchObject({ mode: "block", modeSince: now, promotedAt: null });

		(prisma.virtualPatchProtection.upsert as jest.Mock).mockClear();
		(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([raspRow({ virtual_patch: "off" })]);
		await applyProtect(ctx, { ...SDK, layer: "sdk" as const, mode: "monitor" as const, confirmBlock: false }, now);
		const update = (prisma.virtualPatchProtection.upsert as jest.Mock).mock.calls[0][0].update;
		expect(update).toMatchObject({ mode: "monitor" });
		expect(update).not.toHaveProperty("modeSince");
	});
});

// SHIELD: virtual patching — automatic protection on an app whose SDK mode a person set to block: the record says block.
describe("recordSdkBlockFound", () => {
	it("records the SDK patch as block with the app's own mode as previous, writes no RASP setting and audits why", async () => {
		const now = new Date("2026-11-25T12:00:00Z");
		await recordSdkBlockFound({ databaseConfigId: "cfg_a", projectId: "proj_a", userId: null, rulesCaller: null }, { advisory: "CVE-2025-29927", asset: "shop" }, "block", now);
		const call = (prisma.virtualPatchProtection.upsert as jest.Mock).mock.calls[0][0];
		expect(call.where).toEqual({ databaseConfigId_advisory_asset_layer: { databaseConfigId: "cfg_a", advisory: "CVE-2025-29927", asset: "shop", layer: "sdk" } });
		expect(call.create).toMatchObject({ databaseConfigId: "cfg_a", layer: "sdk", mode: "block", previous: { attack: "block" }, modeSince: now, promotedAt: null, enabledByUserId: null });
		expect(prisma.raspSetting.upsert).not.toHaveBeenCalled();
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.protect", targetId: "shop", metadata: expect.objectContaining({ tenantId: "cfg_a", layer: "sdk", mode: "block", recordedAs: "block", note: "sdk_block_already_set" }) }));
	});
});
