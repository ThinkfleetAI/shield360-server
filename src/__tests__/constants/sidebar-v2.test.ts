import { existsSync, readFileSync } from "fs";
import { join } from "path";
import * as en from "@/constants/messages/en";
import { SIDEBAR_ITEMS } from "@/constants/sidebar";
import { NAV_V2_GROUP_IDS, SIDEBAR_GROUPS_V2, SIDEBAR_ITEMS_V2 } from "@/constants/sidebar-v2";
import { WAF_RASP_TABS, wafRaspTabLink } from "@/lib/security/waf-rasp-links";

// Navigation v2 regroups the sidebar; it must not lose, duplicate or re-gate a
// page. Every v1 entry (including the nested People, Computers, alert Rules
// and Channels) has to appear in v2 exactly once, at the same URL, with the
// same edition and licence gating.

type Item = {
	text?: string;
	title?: string;
	link?: string;
	target?: string;
	type?: string;
	id?: string;
	defaultCollapsed?: boolean;
	cloudOnly?: boolean;
	licenseOnly?: boolean;
	hiddenInDemo?: boolean;
	workspaceOnly?: boolean;
	activePaths?: string[];
	children?: Item[];
	groups?: Item[];
};

const flatten = (items: Item[]): Item[] =>
	items.flatMap((item) => [item, ...flatten(item.groups || []), ...flatten(item.children || [])]);

// SHIELD: security consolidation — v1 pages folded into another screen: v2 no longer lists them, and each old address redirects
// (security-consolidation-redirects.test.ts), so a v1 link still lands.
// SHIELD: one Live view — /traffic is Live's Outbound direction (it redirects to /security/live?view=outbound).
const FOLDED = ["/rule-engine", "/compliance/policies", "/compliance/openshell", "/analyst/findings", "/compliance/data-protection", "/compliance/prompt-injection", "/compliance/sandbox-decisions", "/traffic"];
const v1All = flatten(SIDEBAR_ITEMS as Item[]).filter((item) => item.link);
const v1 = v1All.filter((item) => !FOLDED.includes(item.link as string));
// SHIELD: workspace isolation — a workspace's own copies of a page (Security's
// logs and traces) are only in that workspace's menu, never in this one.
// SHIELD: query engine — each workspace's Query page shows in its workspace's menu only.
// SHIELD: query dashboards — and each workspace's dashboards of query-engine panels.
const WORKSPACE_ONLY = [
	// SHIELD: migration and the usage meter (Engineering, under Overview).
	"/telemetry/migrate",
	"/telemetry/usage",
	// SHIELD: unified explore — Engineering's Query page is a tab of Explore; Security's Explore is its own copy.
	"/explore/query",
	// SHIELD: Investigate an issue — each workspace's own page.
	"/telemetry/investigate",
	"/telemetry/dashboards",
	// SHIELD: Security's own Explore, Investigate, Query and Dashboards sit in its section (breadcrumb reads Security).
	"/security/explore",
	"/security/investigate",
	"/security/query",
	"/security/dashboards",
	// SHIELD: entity cost guardrails — AI controls, budgets, and drill-down (AI Cost & Governance workspace).
	"/costs/ai-controls",
	"/costs/budgets",
	"/costs/drill-down",
	"/finance/chargeback",
	"/finance/query",
	"/finance/dashboards",
	"/compliance/query",
	"/compliance/dashboards",
];
const v2 = flatten(SIDEBAR_ITEMS_V2 as Item[]).filter((item) => item.link && !item.workspaceOnly);
const v2Links = v2.map((item) => item.link as string);

const gating = (item: Item) => ({
	link: item.link,
	target: item.target,
	cloudOnly: Boolean(item.cloudOnly),
	licenseOnly: Boolean(item.licenseOnly),
	hiddenInDemo: Boolean(item.hiddenInDemo),
	activePaths: item.activePaths ?? [],
});

const messages = new Set<string>(
	(Object.values(en) as unknown[]).filter((value): value is string => typeof value === "string")
);

// SHIELD: navigation v4 — a heading must scan at a glance, and what a site
// owner sees before unfolding anything must fit a laptop screen without scrolling.
const NAV_MAX_ROWS_PER_HEADING = 8;
// 15 since 2026-11-10 (navigation v5): Overview, Monitoring and Security start
// open — 3 + 6 + 5 rows — plus the Settings link, the owner's Dash0-style shape.
const NAV_MAX_ROWS_OPEN_BY_DEFAULT = 15;

describe("navigation v2 config", () => {
	it("has the approved headings, in order", () => {
		expect(SIDEBAR_GROUPS_V2.map((group) => group.id)).toEqual([...NAV_V2_GROUP_IDS]);
		expect(SIDEBAR_GROUPS_V2.map((group) => group.heading || group.title)).toEqual([
			en.NAV_GROUP_OVERVIEW,
			en.NAV_GROUP_MONITORING,
			en.NAV_GROUP_TELEMETRY,
			en.NAV_GROUP_SECURITY,
			en.NAV_GROUP_AI_AGENTS,
			en.NAV_GROUP_COST,
			en.NAV_GROUP_GOVERNANCE,
			en.NAV_GROUP_MANAGE,
		]);
		// SHIELD: navigation v5 — Overview, Monitoring and Security start open.
		expect(SIDEBAR_GROUPS_V2.filter((group) => group.defaultCollapsed).map((group) => group.id)).toEqual(["telemetry", "agents", "cost", "governance"]);
	});

	it("lists the approved rows under each heading", () => {
		const rows = (id: string) => (SIDEBAR_GROUPS_V2.find((group) => group.id === id)?.children || []).map((item) => item.link);
		// SHIELD: landing — Home is gone; its Executive summary tab stands alone.
		expect(rows("overview")).toEqual(["/executive", "/dashboards", "/setup", "/telemetry/migrate", "/telemetry/usage"]);
		expect(rows("monitoring")).toEqual(["/command", "/telemetry/services", "/telemetry/browser", "/telemetry/uptime", "/telemetry/infrastructure", "/alerts"]);
		expect(rows("telemetry")).toEqual(["/explore", "/telemetry/investigate", "/telemetry/dashboards", "/security/live?view=outbound"]);
		expect(flatten(SIDEBAR_ITEMS_V2 as Item[]).filter((item) => item.workspaceOnly).map((item) => item.link)).toEqual(WORKSPACE_ONLY);
		expect(rows("security")).toEqual(["/security/explore", "/security/investigate", "/security/query", "/security/dashboards", "/account-protection", "/email-security", "/detections", "/application-security", "/bot-check"]);
		expect(rows("agents")).toEqual(["/agents", "/evaluations", "/prompt-hub"]);
		expect(rows("cost")).toEqual(["/costs", "/finance", "/costs/ai-controls", "/costs/budgets", "/costs/drill-down", "/finance/chargeback", "/finance/query", "/finance/dashboards"]);
		expect(rows("governance")).toEqual(["/compliance/ai-inventory", "/compliance", "/compliance/findings", "/compliance/query", "/compliance/dashboards"]);
	});

	it("gives each hub the tabs of the approved menu", () => {
		const tabs = (link: string) => (v2.find((item) => item.link === link)?.children || []).map((item) => item.link);
		// SHIELD: unified explore — the explorer's tabs: the other records read like logs, the trace analyses, exceptions, metrics and Query.
		expect(tabs("/explore")).toEqual([
			"/activity-provenance",
			"/compliance/ai-interactions",
			"/compliance/audit-log",
			"/explore/funnels",
			"/explore/compare",
			"/explore/exceptions",
			"/explore/metrics",
			"/explore/query",
		]);
		expect(tabs("/telemetry/services")).toEqual(["/telemetry/external-apis", "/telemetry/slos", "/telemetry/service-map", "/telemetry/problems", "/telemetry/issues", "/telemetry/behavior", "/telemetry/feedback", "/releases", "/feature-flags"]);
		expect(tabs("/telemetry/infrastructure")).toEqual(["/telemetry/kubernetes", "/telemetry/cloud"]);
		// SHIELD: web analytics — beside browser monitoring.
		expect(tabs("/telemetry/browser")).toEqual(["/telemetry/web-analytics"]);
		expect(tabs("/agents")).toEqual(["/agent-access", "/agent-authorization", "/mcp", "/compliance/data-dictionary", "/documents", "/coding-agents/copilot"]);
		expect(tabs("/prompt-hub")).toEqual(["/context", "/openground", "/memory", "/vault"]);
		expect(tabs("/finance")).toEqual(["/adoption", "/ai-code", "/reports"]);
		expect(tabs("/detections")).toEqual(["/security", "/security/ai-defense", "/security/ai-defense/containment", "/security/overview", "/security/live", "/security/journey", "/security/playbooks", "/security/risk"]);
		expect(tabs("/application-security")).toEqual(["/waf-rasp", "/security/events", "/security/vulnerabilities", "/security/rules", "/security/waf/edge", "/security/identity-providers", "/security/uploads", "/security/red-team", "/compliance/rasp-decisions"]);
		expect(tabs("/alerts")).toEqual(["/alerts/incidents", "/alerts/on-call", "/alerts/findings", "/cases", "/cases/review", "/cases/insider-risk", "/alerts/rules", "/alerts/channels", "/alerts/maintenance", "/alerts/routing", "/alerts/workflows"]);
		expect(tabs("/compliance/findings")).toEqual(["/compliance/internal-audits", "/compliance/management-review", "/compliance/change-control", "/compliance/transports", "/compliance/legal-holds", "/compliance/ediscovery", "/compliance/data-lineage", "/compliance/datasets"]);
	});

	it("keeps the three kinds of findings apart", () => {
		const labels = [en.NAV_V2_ANALYST_FINDINGS, en.SIDEBAR_FINDINGS, en.ALERTS_TAB_PROVIDER_FINDINGS];
		expect(new Set(labels).size).toBe(3);
		for (const label of labels) expect(label).not.toBe("Findings");
		const hub = v2.find((item) => item.link === "/compliance/findings") as Item & { tabText?: string };
		expect(hub.tabText).toBe(en.SIDEBAR_FINDINGS);
	});

	it("takes alerting, Edge and Bot Check out of Settings", () => {
		const settings = SIDEBAR_GROUPS_V2.find((group) => group.id === "settings");
		const links = (settings?.groups || []).flatMap((group) => group.children.map((item) => item.link));
		for (const link of ["/alerts/rules", "/alerts/channels", "/alerts/maintenance", "/alerts/routing", "/settings/collection?tab=edge", "/settings/setup-guides", "/settings/bot-check", "/bot-check"]) {
			expect(links).not.toContain(link);
		}
	});

	it("lists Bot Check as a tool of its own under Security, not as a tab", () => {
		const protect = SIDEBAR_GROUPS_V2.find((group) => group.id === "security");
		const entry = protect?.children?.find((item) => item.link === "/bot-check");
		expect(entry?.text).toBe(en.NAV_BOT_CHECK);
		expect(entry?.children ?? []).toEqual([]);
		const hub = v2.find((item) => item.link === "/application-security");
		expect(hub?.children?.map((item) => item.link)).not.toContain("/bot-check");
	});

	it("lists no folded page, and every folded v1 page is one v1 had", () => {
		for (const link of FOLDED) {
			expect(v1All.some((item) => item.link === link)).toBe(true);
			expect(v2Links).not.toContain(link);
		}
	});

	it.each(v1.map((item) => [item.link as string, item] as const))(
		"keeps %s exactly once, with the same gating",
		(link, item) => {
			const matches = v2.filter((candidate) => candidate.link === link);
			expect(matches).toHaveLength(1);
			expect(gating(matches[0])).toEqual(gating(item));
		}
	);

	it("adds no page that v1 did not have, except the settings it gathers and a hub's own tabs", () => {
		const v1Links = new Set(v1.map((item) => item.link));
		const added = v2Links.filter((link) => !v1Links.has(link));
		// The AI providers page, the Alerts page's own tabs, which v1 left to the
		// page, and the platform administrators' Super admin tools.
		// SHIELD: customer portal — its customers and support inbox, in Super admin.
		// SHIELD: managed services — the provider findings tab and its setting.
		expect(added.sort()).toEqual([
			"/alerts/findings",
			// SHIELD: incidents and on-call.
			"/alerts/incidents",
			"/alerts/maintenance",
			"/alerts/on-call",
			"/alerts/routing",
			// SHIELD: automation workflows — the Alerts hub's Workflows tab.
			"/alerts/workflows",
			// SHIELD: navigation v4 — the pages the approved menu adds.
			"/application-security",
			// SHIELD: bot check — Application security → Bot Check.
			"/bot-check",
			// SHIELD: Command — the command center.
			"/command",
			// SHIELD: NAIC AI system register — the AI inventory's Risk tiering tab.
			"/compliance/ai-inventory/risk-tiering",
			// SHIELD: RASP decision queue — the WAF & RASP hub's tab.
			"/compliance/rasp-decisions",
			// SHIELD: passive IAST — Application security's Vulnerabilities tab.
			// SHIELD: All detections — the Detections hub's first tab.
			"/detections",
			// SHIELD: unified explore — the Explore screen's tabs (v1's Telemetry link is /explore itself).
			"/explore/compare",
			"/explore/exceptions",
			"/explore/funnels",
			"/explore/metrics",
			// SHIELD: MCP and release tracking — their own Build entries.
			"/mcp",
			"/releases",
			// SHIELD: security overview — the Detections hub's tab, the Security workspace's home.
			"/security",
			// SHIELD: live security views — the actor investigation, a tab of the Security home.
			// SHIELD: AI Defense command center — the Detections hub's tab (a Security workspace entry).
			"/security/ai-defense",
			// SHIELD: one Security command center — AI containment, a tab beside AI Defense (was Rules → AI Defense).
			"/security/ai-defense/containment",
			// SHIELD: code security — Application security's tab.
			// SHIELD: security consolidation — App protection → Events (WAF, RASP and host events by layer).
			"/security/events",
			"/security/identity-providers",
			// SHIELD: security journey — a tab of the Security home.
			"/security/journey",
			// SHIELD: virtual patching — Application security's Known CVEs tab.
			// SHIELD: live security views — the live connection map, a tab of the Security home.
			"/security/live",
			// SHIELD: one Live view — Telemetry's Live traffic entry opens Live's Outbound direction.
			"/security/live?view=outbound",
			// SHIELD: security overview charts — a tab of the Security home.
			"/security/overview",
			// SHIELD: SOAR playbooks — the Detections hub's tab.
			"/security/playbooks",
			// SHIELD: red team — Application security's tab.
			"/security/red-team",
			// SHIELD: risk scoring — the Detections hub's tab.
			"/security/risk",
			// SHIELD: security rules engine — Application security → Rules.
			"/security/rules",
			// SHIELD: live security views — the attack stream, a tab of the Security home.
			// SHIELD: uploads — blocked and flagged uploads, upload policy and deep scan.
			"/security/uploads",
			// SHIELD: security consolidation — Vulnerabilities (Known CVEs, Code security and passive IAST in one).
			"/security/vulnerabilities",
			"/security/waf/edge",
			"/settings/ai-providers",
			// SHIELD: browser monitoring — Settings → Browser keys.
			"/settings/browser-keys",
			// SHIELD: email safety — its settings.
			"/settings/email-safety",
			"/settings/managed-service",
			// SHIELD: spam filters — Settings → Spam filters.
			"/settings/spam-filters",
			"/settings/super-admin/licenses",
			"/settings/super-admin/portal-customers",
			"/settings/super-admin/support",
			// SHIELD: trust center — Settings → Super admin → Trust center.
			"/settings/super-admin/trust-center",
			// SHIELD: usage true-up — Settings → True-up.
			"/settings/true-up",
			"/setup",
			// SHIELD: release tracking and user feedback — the Telemetry hub's tabs.
			// SHIELD: behavior engine — a tab of the Telemetry hub.
			"/telemetry/behavior",
			// SHIELD: browser monitoring — the Telemetry hub's Browser tab.
			"/telemetry/browser",
			// SHIELD: external APIs — a Services tab here, an Engineering → Monitor row in the workspace menu.
			// SHIELD: cloud metrics — a tab of Infrastructure.
			"/telemetry/cloud",
			"/telemetry/external-apis",
			"/telemetry/feedback",
			// SHIELD: app monitoring — Telemetry hub tabs.
			"/telemetry/infrastructure",
			"/telemetry/issues",
			// SHIELD: infrastructure — the Kubernetes tab.
			"/telemetry/kubernetes",
			// SHIELD: problems — the problems list and the service map, Telemetry hub tabs.
			"/telemetry/problems",
			"/telemetry/service-map",
			// SHIELD: APM — the Services list, a Telemetry hub tab.
			"/telemetry/services",
			// SHIELD: service level objectives — a Telemetry hub tab.
			"/telemetry/slos",
			"/telemetry/uptime",
			// SHIELD: web analytics — a tab of Websites.
			"/telemetry/web-analytics",
			"/waf-rasp",
		]);
	});

	it("keeps the menu scannable: every heading short, and a short list until someone unfolds more", () => {
		// SHIELD: navigation v4 — one list replaces the area switcher, so the old
		// 12-row limit on one area's screen becomes a limit on what starts open.
		// SHIELD: query dashboards — an item only a workspace's menu shows is not a row of this menu (use-nav-items.ts drops it).
		const rowsOf = (group: (typeof SIDEBAR_GROUPS_V2)[number]) => (group.page ? 1 : (group.children || []).filter((item) => !(item as { workspaceOnly?: boolean }).workspaceOnly).length);
		for (const group of SIDEBAR_GROUPS_V2) expect(rowsOf(group)).toBeLessThanOrEqual(NAV_MAX_ROWS_PER_HEADING);
		const open = SIDEBAR_GROUPS_V2.filter((group) => !group.defaultCollapsed).reduce((n, group) => n + rowsOf(group), 0);
		expect(open).toBeLessThanOrEqual(NAV_MAX_ROWS_OPEN_BY_DEFAULT);
	});

	it("reaches each Costs tab from the command palette", () => {
		const shortcuts = flatten(SIDEBAR_ITEMS_V2 as Item[]).flatMap(
			(item) => ((item as { shortcuts?: { link: string }[] }).shortcuts || []).map((shortcut) => shortcut.link)
		);
		expect(shortcuts).toEqual(
			expect.arrayContaining(["/costs?tab=budgets", "/costs?tab=keys", "/costs?tab=models", "/costs?tab=reconcile", "/costs?tab=subscriptions"])
		);
	});

	// SHIELD: security consolidation — application security, WAF and RASP are one App protection hub.
	it("gives each tab of the old WAF & RASP page a page of its own, as tabs of the App protection hub", () => {
		const hub = v2.find((item) => item.link === "/application-security") as Item & { shortcuts?: unknown[] };
		expect(hub.text).toBe(en.WORKSPACE_SECTION_APP_PROTECTION);
		expect(v2.find((item) => item.link === "/security/waf")).toBeUndefined();
		expect(hub.children?.map((item) => item.link)).toEqual(expect.arrayContaining(["/security/waf/edge", "/security/identity-providers", "/security/events", "/compliance/rasp-decisions"]));
		// SHIELD: one rules engine — WAF and RASP rules & setup are sections of Security → Rules → Protection settings.
		expect(Object.values(WAF_RASP_TABS).slice(1).map(wafRaspTabLink)).toEqual(["/security/rules?tab=settings&section=waf", "/security/waf/edge", "/security/rules?tab=settings&section=rasp"]);
		expect(hub.shortcuts).toBeUndefined();
	});

	it("points each link at one place only", () => {
		expect(new Set(v2Links).size).toBe(v2Links.length);
	});

	it("gives each entry a distinct label", () => {
		const labels = v2.map((item) => item.text);
		expect(new Set(labels).size).toBe(labels.length);
	});

	it.each(v2Links.filter((link) => link.startsWith("/")))("%s resolves to a page", (link) => {
		const segment = link.split("?")[0].split("/").filter(Boolean)[0];
		expect(existsSync(join(__dirname, "../../app/(playground)", segment))).toBe(true);
	});

	it("takes every label and group title from the messages file", () => {
		const labels = flatten(SIDEBAR_ITEMS_V2 as Item[])
			.flatMap((item) => [item.text, item.title])
			.filter((label): label is string => Boolean(label));
		expect(labels.filter((label) => !messages.has(label))).toEqual([]);
		const source = readFileSync(join(__dirname, "../../constants/sidebar-v2.tsx"), "utf8");
		expect(source).not.toMatch(/\b(text|title):\s*["'`]/);
	});

	it("files pages where the approved plan puts them", () => {
		const groupOf = (link: string) =>
			SIDEBAR_GROUPS_V2.find((group) => flatten([group as Item]).some((item) => item.link === link))?.id;
		expect(groupOf("/executive")).toBe("overview");
		// SHIELD: navigation v5 — Monitoring: is it up and healthy.
		for (const link of ["/command", "/telemetry/services", "/telemetry/external-apis", "/telemetry/slos", "/telemetry/service-map", "/releases", "/feature-flags", "/telemetry/browser", "/telemetry/uptime", "/telemetry/infrastructure", "/telemetry/kubernetes", "/alerts", "/alerts/incidents", "/alerts/rules", "/cases", "/cases/review"]) {
			expect(groupOf(link)).toBe("monitoring");
		}
		// Telemetry: the raw signals.
		for (const link of ["/explore", "/explore/funnels", "/explore/compare", "/security/live?view=outbound", "/activity-provenance", "/compliance/ai-interactions", "/compliance/audit-log"]) {
			expect(groupOf(link)).toBe("telemetry");
		}
		// Security: what was caught, and what stops it.
		for (const link of ["/detections", "/application-security", "/security/vulnerabilities", "/waf-rasp", "/compliance/rasp-decisions", "/bot-check", "/security/rules"]) {
			expect(groupOf(link)).toBe("security");
		}
		// AI agents: who they are, what they reach, how they are tested, what they run on.
		for (const link of ["/agents", "/agent-access", "/agent-authorization", "/mcp", "/evaluations", "/prompt-hub", "/openground", "/memory", "/vault"]) {
			expect(groupOf(link)).toBe("agents");
		}
		for (const link of ["/costs", "/finance", "/adoption", "/ai-code", "/reports"]) expect(groupOf(link)).toBe("cost");
		// Governance: what AI is in use, the frameworks and risks, the audits and records.
		for (const link of ["/compliance/ai-inventory", "/visibility", "/visibility/people", "/sensitive-data", "/scanner", "/compliance", "/compliance/risk-register", "/compliance/findings", "/compliance/change-control", "/compliance/legal-holds", "/compliance/datasets"]) {
			expect(groupOf(link)).toBe("governance");
		}
		expect(groupOf("/fleet-hub")).toBe("settings");
		// Configuration pages sit in Settings; alert rules and the like are worked beside the alerts.
		for (const link of ["/settings/collection", "/settings/data-retention", "/settings/ai-accounts", "/connectors", "/settings/ai-providers"]) {
			expect(groupOf(link)).toBe("settings");
		}
	});
});

describe("navigation v2 enterprise slots", () => {
	afterEach(() => {
		jest.resetModules();
		jest.dontMock("@/features/sidebar");
	});

	it("still offers the v1 slots, and one per group", () => {
		jest.resetModules();
		jest.doMock("@/features/sidebar", () => ({
			getEnterpriseSidebarItems: (section: string) => [
				{ text: `slot-${section}`, link: `/ee-slot/${section}`, type: "action" },
			],
		}));
		const { SIDEBAR_GROUPS_V2: groups } = require("@/constants/sidebar-v2");
		const slotsIn = (id: string) =>
			flatten([groups.find((group: Item) => group.id === id)])
				.map((item) => item.text)
				.filter((text) => text?.startsWith("slot-"));
		// SHIELD: navigation v4 — the slots keep their names, placed under the heading that took their pages.
		expect(slotsIn("monitoring")).toEqual(["slot-monitoring"]);
		expect(slotsIn("security")).toEqual(["slot-detect"]);
		expect(slotsIn("governance")).toEqual(["slot-discover", "slot-govern"]);
		expect(slotsIn("cost")).toEqual(["slot-spend"]);
		expect(slotsIn("agents")).toEqual(["slot-developer"]);
		expect(slotsIn("overview")).toEqual(["slot-overview"]);
		expect(slotsIn("settings")).toEqual(["slot-configuration", "slot-settings"]);
	});
});
