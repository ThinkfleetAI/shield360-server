/** @jest-environment node */

// SHIELD: Application security — the reader: every read names the current
// environment, a part the role cannot read is not read, a part that fails is
// reported without losing the rest, and the rows follow the rules of the lists
// they open.

const mockData = jest.fn();
const mockIntelligence = jest.fn();
jest.mock("@/lib/platform/common", () => ({
	dataCollector: (...args: unknown[]) => mockData(...args),
	intelligenceDataCollector: (...args: unknown[]) => mockIntelligence(...args),
}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { agentIdentity: { findMany: jest.fn() } } }));
jest.mock("@/lib/command/security", () => ({ readSettings: jest.fn() }));
jest.mock("@/lib/platform/edge/store", () => ({ getEdgeSettings: jest.fn() }));
jest.mock("@/lib/security/code/exposure", () => ({ edgeRoutedApps: jest.fn() }));
jest.mock("@/lib/security/code/read", () => ({ listCodeFindings: jest.fn() }));
jest.mock("@/lib/security/edge-traffic/read", () => ({ readEdgeRoutes: jest.fn() }));
jest.mock("@/lib/security/rasp/vulnerabilities", () => ({ listRaspVulnerabilities: jest.fn() }));
jest.mock("@/lib/security/runtime-events/read", () => ({ readEdgeRouteModes: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// SHIELD: app identity — the environment's route → service index.
const mockAliasIndex = jest.fn();
jest.mock("@/lib/security/app-aliases-read", () => ({ readAppAliasIndex: (...a: unknown[]) => mockAliasIndex(...a) }));

import { readSettings } from "@/lib/command/security";
import prisma from "@/lib/prisma";
import { knownAppsQuery, mergeApplicationSecurity, readApplicationSecurity, type ApplicationSecurityReads } from "@/lib/application-security/read";
import { appSecurityHref, appSecurityTab, appWafRoute, wafRaspHref, appWafStatus, configuredRouteMode, isUnprotected, APP_SECURITY_PARTS } from "@/lib/application-security/shared";
import { getEdgeSettings } from "@/lib/platform/edge/store";
import { emptyEdgeWaf, emptyRouteSettings } from "@/lib/platform/edge/waf-settings";
import { edgeRoutedApps } from "@/lib/security/code/exposure";
import { listCodeFindings } from "@/lib/security/code/read";
import { readEdgeRoutes } from "@/lib/security/edge-traffic/read";
import { listRaspVulnerabilities } from "@/lib/security/rasp/vulnerabilities";
import { readEdgeRouteModes } from "@/lib/security/runtime-events/read";

const CONFIG = "cfg_current";
const NOW = new Date("2026-11-07T12:00:00.000Z");
const P = (priority: string) => ({ priority }) as never;

const scope = (parts: string[] = [...APP_SECURITY_PARTS], extra = {}) => ({ databaseConfigId: CONFIG, can: new Set(parts) as never, canSeeAgents: true, canContain: true, ...extra });

beforeEach(() => {
	jest.clearAllMocks();
	mockAliasIndex.mockResolvedValue({ routeServices: {}, routeEdgeApp: {}, services: [] });
	mockData.mockImplementation(async ({ query }: { query: string }) => ({
		data: query.includes("max(enforcing)") ? [{ app: "orders", last: "2026-11-07 10:00:00.000", enforcing: 1 }] : [{ app: "orders", last: "2026-11-07 10:00:00.000" }],
	}));
	mockIntelligence.mockResolvedValue({
		data: [
			{ app: "orders", agent_key: "key-orders" },
			{ app: "billing", agent_key: "key-billing" },
		],
	});
	(readSettings as jest.Mock).mockResolvedValue({ settings: [{ app: "orders", enabled: true, killSwitch: false, mode: "block", attacks: null }], fallback: { mode: "monitor", attacks: {} } });
	(getEdgeSettings as jest.Mock).mockResolvedValue({ budget: null, waf: emptyEdgeWaf() });
	(readEdgeRoutes as jest.Mock).mockResolvedValue([{ route: "orders-web", app: "orders", last: "2026-11-07 10:00:00.123456789" }]);
	(readEdgeRouteModes as jest.Mock).mockResolvedValue([{ route: "orders-web", mode: "monitor" }]);
	(edgeRoutedApps as jest.Mock).mockResolvedValue(new Set<string>());
	(listRaspVulnerabilities as jest.Mock).mockResolvedValue({ vulnerabilities: [{ apps: ["orders"], status: "open", seenSinceFixed: false }], unavailable: false });
	(listCodeFindings as jest.Mock).mockResolvedValue({ findings: [{ app: "orders", kind: "secret", priority: P("P1") }], truncated: false });
	(prisma.agentIdentity.findMany as jest.Mock).mockResolvedValue([{ id: "agent-1", name: "Orders agent", agentKey: "key-orders", authorizationProfile: { killedAt: null } }]);
});

describe("reading", () => {
	it("gives each app its protection and counts", async () => {
		const out = await readApplicationSecurity(scope(), null, NOW);
		expect(out.apps.map((a) => a.app)).toEqual(["billing", "orders"]);
		const orders = out.apps[1];
		expect(orders.runtime?.status).toBe("blocking");
		expect(orders.guard?.status).toBe("enforcing");
		expect(orders.waf).toEqual({ status: "monitor", routes: [{ route: "orders-web", mode: "monitor", configured: null, reported: "monitor", reporting: true, lastSeen: "2026-11-07T10:00:00.123Z" }] });
		expect(orders.vulnerabilities).toEqual({ open: 1, reappeared: 0 });
		expect(orders.code).toEqual({ open: 1, p1: 1, secrets: 1 });
		expect(orders.agent).toEqual({ id: "agent-1", name: "Orders agent", profile: { killedAt: null } });
		// Known only from telemetry: shown as unprotected, not left out.
		expect(out.apps[0]).toMatchObject({ app: "billing", runtime: { status: "not_reporting" }, waf: { status: "none", routes: [] }, vulnerabilities: { open: 0 }, agent: null });
	});

	it("names the current environment in every read", async () => {
		await readApplicationSecurity(scope(), null, NOW);
		for (const call of mockData.mock.calls) {
			expect(call[2]).toBe(CONFIG);
			expect(call[0].query).toContain(CONFIG);
		}
		expect(mockIntelligence.mock.calls[0][2]).toBe(CONFIG);
		for (const reader of [readSettings, getEdgeSettings, readEdgeRoutes, readEdgeRouteModes, edgeRoutedApps, listRaspVulnerabilities, listCodeFindings]) {
			expect((reader as jest.Mock).mock.calls[0][0]).toBe(CONFIG);
		}
		expect((prisma.agentIdentity.findMany as jest.Mock).mock.calls[0][0].where.databaseConfigId).toBe(CONFIG);
	});

	it("does not read a part the role cannot see", async () => {
		const out = await readApplicationSecurity(scope(["runtime", "vulnerabilities"], { canSeeAgents: false }), null, NOW);
		expect(listCodeFindings).not.toHaveBeenCalled();
		expect(getEdgeSettings).not.toHaveBeenCalled();
		expect(readEdgeRoutes).not.toHaveBeenCalled();
		expect(prisma.agentIdentity.findMany).not.toHaveBeenCalled();
		expect(out.restricted).toEqual(["waf", "code"]);
		expect(out.apps.every((a) => a.code === null && a.waf === null && a.agent === null)).toBe(true);
	});

	it("reports a part that fails and keeps the rest", async () => {
		(listCodeFindings as jest.Mock).mockRejectedValue(new Error("secret host in here"));
		const out = await readApplicationSecurity(scope(), null, NOW);
		expect(out.unavailable).toEqual(["code"]);
		expect(out.apps.find((a) => a.app === "orders")).toMatchObject({ code: null, vulnerabilities: { open: 1 } });
		expect(JSON.stringify(out)).not.toContain("secret host");
	});

	it("still lists the apps the parts name when telemetry's list fails", async () => {
		mockIntelligence.mockResolvedValue({ err: "boom" });
		const out = await readApplicationSecurity(scope(), null, NOW);
		expect(out.apps.map((a) => a.app)).toEqual(["orders"]);
		expect(out.apps[0].agentKey).toBeNull();
	});

	it("narrows to one app, and asks the code list for that app only", async () => {
		const out = await readApplicationSecurity(scope(), "billing", NOW);
		expect(out.apps.map((a) => a.app)).toEqual(["billing"]);
		expect((listCodeFindings as jest.Mock).mock.calls[0][1]).toEqual({ status: "open", app: "billing" });
	});

	it("opens an Edge route's service, reading the current environment's index (SHIELD: app identity)", async () => {
		mockAliasIndex.mockResolvedValue({ routeServices: { "orders-web": ["orders"] }, routeEdgeApp: { "orders-web": "shop" }, services: ["billing", "orders"] });
		const out = await readApplicationSecurity(scope(), "orders-web", NOW);
		expect(mockAliasIndex).toHaveBeenCalledWith(CONFIG, NOW);
		expect(out.apps.map((a) => a.app)).toEqual(["orders"]);
		expect(out.apps[0].aliases).toMatchObject({ names: ["orders", "orders-web", "shop"], routes: ["orders-web"] });
		expect((listCodeFindings as jest.Mock).mock.calls[0][1]).toEqual({ status: "open", app: "orders" });
	});

	it("still answers when the index cannot be read", async () => {
		mockAliasIndex.mockRejectedValue(new Error("down"));
		const out = await readApplicationSecurity(scope(), "billing", NOW);
		expect(out.apps.map((a) => a.app)).toEqual(["billing"]);
	});

	it("reads the telemetry apps without coding agents", () => {
		expect(knownAppsQuery()).toContain("source != 'coding'");
	});
});

describe("merging", () => {
	const reads = (over: Partial<ApplicationSecurityReads>): ApplicationSecurityReads => ({ known: [], runtime: null, waf: null, vulnerabilities: null, code: null, agents: [], ...over });

	it("counts a vulnerability under each app, as open or seen again after a fix", () => {
		const rows = mergeApplicationSecurity(
			reads({
				vulnerabilities: [
					{ apps: ["a", "b"], status: "open", seenSinceFixed: false },
					{ apps: ["a"], status: "fixed", seenSinceFixed: true },
					{ apps: ["a"], status: "fixed", seenSinceFixed: false },
					{ apps: ["a"], status: "accepted_risk", seenSinceFixed: false },
				],
			})
		);
		expect(rows.map((r) => [r.app, r.vulnerabilities])).toEqual([
			["a", { open: 2, reappeared: 1 }],
			["b", { open: 1, reappeared: 0 }],
		]);
	});

	it("takes Edge's own route names as apps, and drops names that are not app names", () => {
		const rows = mergeApplicationSecurity(reads({ known: [{ app: "bad'name", agentKey: "k" }], waf: { settings: emptyEdgeWaf(), traffic: [{ route: "", app: "x", last: "" }], modes: [], routed: new Set(["shop"]) } }));
		expect(rows.map((r) => r.app)).toEqual(["shop"]);
		expect(rows[0].waf).toEqual({ status: "unknown", routes: [{ route: "shop", mode: null, configured: null, reported: null, reporting: true, lastSeen: null }] });
	});

	it("never calls a route protected once Edge has gone quiet, whatever the console set", () => {
		const blocked = emptyEdgeWaf();
		blocked.defaults = { ...emptyRouteSettings(), mode: "block" };
		const waf = (last: string, routed: string[] = []) => ({ settings: blocked, traffic: [{ route: "shop", app: "shop", last }], modes: [], routed: new Set(routed) });
		const status = (w: ReturnType<typeof waf>) => mergeApplicationSecurity(reads({ waf: w }), NOW)[0].waf?.status;
		expect(status(waf("2026-11-07 11:00:00.000000000"))).toBe("block");
		expect(status(waf("2026-11-05 11:00:00.000000000"))).toBe("not_reporting");
		expect(status(waf(""))).toBe("not_reporting");
		// An instance that checked in still counts as reporting.
		expect(status(waf("2026-11-05 11:00:00.000000000", ["shop"]))).toBe("block");
	});

	it("never links an identity without an agent key to an app", () => {
		const rows = mergeApplicationSecurity(reads({ known: [{ app: "orders", agentKey: "" }], agents: [{ id: "a1", name: "n", agentKey: null, authorizationProfile: null }] }));
		expect(rows[0].agent).toBeNull();
	});
});

describe("WAF mode", () => {
	const settings = () => {
		const waf = emptyEdgeWaf();
		waf.defaults = { ...emptyRouteSettings(), mode: "monitor" };
		waf.routes.shop = { ...emptyRouteSettings(), mode: "block" };
		waf.routes.off = { ...emptyRouteSettings(), enabled: false, mode: "block" };
		return waf;
	};

	it("prefers the route's setting, then the defaults", () => {
		expect(configuredRouteMode(settings(), "shop")).toBe("block");
		expect(configuredRouteMode(settings(), "other")).toBe("monitor");
		expect(configuredRouteMode(settings(), "off")).toBe("off");
		expect(configuredRouteMode(emptyEdgeWaf(), "shop")).toBeNull();
	});

	const live = { reporting: true, lastSeen: null };

	it("takes what Edge reported over what the console set, and ignores anything else Edge sends", () => {
		expect(appWafRoute(emptyEdgeWaf(), "r", "block", live)).toMatchObject({ mode: "block", configured: null, reported: "block" });
		// An instance that never got the console's block is still monitoring.
		expect(appWafRoute(settings(), "shop", "monitor", live)).toMatchObject({ mode: "monitor", configured: "block", reported: "monitor" });
		expect(appWafRoute(settings(), "shop", undefined, live)).toMatchObject({ mode: "block", reported: null });
		expect(appWafRoute(emptyEdgeWaf(), "r", "<script>", live).reported).toBeNull();
	});

	it("keeps a route the console switched off as off", () => {
		expect(appWafRoute(settings(), "off", "block", live).mode).toBe("off");
	});

	it("rolls routes up to one status", () => {
		const route = (mode: "block" | "monitor" | "off" | null, reporting = true) => ({ route: "r", mode, configured: null, reported: null, reporting, lastSeen: null });
		expect(appWafStatus([])).toBe("none");
		expect(appWafStatus([route("block"), route("block")])).toBe("block");
		expect(appWafStatus([route("block"), route("monitor")])).toBe("mixed");
		expect(appWafStatus([route("off")])).toBe("off");
		expect(appWafStatus([route(null)])).toBe("unknown");
		expect(appWafStatus([route(null), route("block")])).toBe("mixed");
		expect(appWafStatus([route("block", false)])).toBe("not_reporting");
		expect(appWafStatus([route("block", false), route("block")])).toBe("mixed");
	});
});

describe("helpers", () => {
	it("calls an app unprotected only when both parts are known and neither protects", () => {
		const waf = (status: "none" | "monitor" | "not_reporting") => ({ status, routes: [] });
		const runtime = (status: "off" | "not_reporting" | "blocking") => ({ status, lastSeen: null });
		expect(isUnprotected({ runtime: runtime("not_reporting"), waf: waf("none") })).toBe(true);
		expect(isUnprotected({ runtime: runtime("off"), waf: waf("none") })).toBe(true);
		expect(isUnprotected({ runtime: runtime("off"), waf: waf("not_reporting") })).toBe(true);
		expect(isUnprotected({ runtime: runtime("blocking"), waf: waf("none") })).toBe(false);
		expect(isUnprotected({ runtime: runtime("off"), waf: waf("monitor") })).toBe(false);
		expect(isUnprotected({ runtime: null, waf: waf("none") })).toBe(false);
		expect(isUnprotected({ runtime: runtime("off"), waf: null })).toBe(false);
	});

	it("encodes an app name into its link, and falls back to the overview", () => {
		expect(appSecurityHref("team/orders api", "code")).toBe("/application-security/team%2Forders%20api?tab=code");
		expect(appSecurityHref("orders")).toBe("/application-security/orders");
		expect(wafRaspHref("team/orders api")).toBe("/waf-rasp?app=team%2Forders%20api");
		expect(appSecurityTab("logs")).toBe("logs");
		expect(appSecurityTab("nonsense")).toBe("overview");
		expect(appSecurityTab(null)).toBe("overview");
	});
});
