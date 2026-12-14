import * as en from "@/constants/messages/en";
import { SIDEBAR_ITEMS_V2 } from "@/constants/sidebar-v2";
import { findNavLocation } from "@/lib/navigation/nav-match";
import { navV2Enabled } from "@/lib/navigation/nav-v2-flag";
import { getActiveApp } from "@/utils/active-app";

describe("navV2Enabled", () => {
	it("is on unless turned off", () => {
		expect(navV2Enabled({})).toBe(true);
		expect(navV2Enabled({ SHIELD360_NAV_V2: "" })).toBe(true);
		expect(navV2Enabled({ SHIELD360_NAV_V2: "true" })).toBe(true);
	});

	it.each(["false", "0", "off", "no", " FALSE "])("is off for SHIELD360_NAV_V2=%s", (value) => {
		expect(navV2Enabled({ SHIELD360_NAV_V2: value })).toBe(false);
	});

	it("honours a build-time NEXT_PUBLIC_NAV_V2=false", () => {
		expect(navV2Enabled({ NEXT_PUBLIC_NAV_V2: "false" })).toBe(false);
	});
});

describe("navigation v2 active entry", () => {
	const at = (pathname: string, search = "") => {
		const location = findNavLocation(SIDEBAR_ITEMS_V2, pathname, search);
		// The page open: a hub's tab, or the entry itself.
		const page = location?.tab ?? location?.item;
		return location && page ? [location.section?.title, page.text, page.link] : null;
	};

	it.each([
		["/executive", "", en.NAV_GROUP_OVERVIEW, en.NAV_V2_EXECUTIVE_SUMMARY, "/executive"],
		["/dashboards/explorer", "", en.NAV_GROUP_OVERVIEW, en.SIDEBAR_DASHBOARDS, "/dashboards"],
		["/d/12345678-1234-1234-1234-123456789012", "", en.NAV_GROUP_OVERVIEW, en.SIDEBAR_DASHBOARDS, "/dashboards"],
		["/visibility", "tab=flow", en.NAV_GROUP_GOVERNANCE, en.NAV_HUB_AI_USAGE, "/visibility"],
		["/visibility/person", "id=a", en.NAV_GROUP_GOVERNANCE, en.SIDEBAR_PEOPLE, "/visibility/people"],
		["/visibility/computer", "", en.NAV_GROUP_GOVERNANCE, en.SIDEBAR_COMPUTERS, "/visibility/computers"],
		["/compliance/ai-inventory/asset", "id=1", en.NAV_GROUP_GOVERNANCE, en.NAV_HUB_AI_INVENTORY_USAGE, "/compliance/ai-inventory"],
		["/agents/claude-code", "", en.NAV_GROUP_AI_AGENTS, en.NAV_V2_APPS_AND_AGENTS, "/agents"],
		["/coding-agents/users/a%40b.com", "", en.NAV_GROUP_AI_AGENTS, en.NAV_V2_APPS_AND_AGENTS, "/agents"],
		["/alerts", "", en.NAV_GROUP_MONITORING, en.NAV_HUB_ALERTS_INCIDENTS, "/alerts"],
		["/alerts/maintenance", "", en.NAV_GROUP_MONITORING, en.NAV_V2_ALERT_MAINTENANCE, "/alerts/maintenance"],
		// SHIELD: All detections — the Detections hub opens on every source in one list; analyst findings are its tab.
		["/detections", "", en.NAV_GROUP_SECURITY, en.NAV_HUB_DETECTIONS, "/detections"],
		// SHIELD: security consolidation — a source's own view sits under the one Detections list.
		["/detections/analyst", "finding=f1", en.NAV_GROUP_SECURITY, en.NAV_HUB_DETECTIONS, "/detections"],
		["/alerts/rules", "", en.NAV_GROUP_MONITORING, en.NAV_V2_ALERT_RULES, "/alerts/rules"],
		["/alerts/channels", "", en.NAV_GROUP_MONITORING, en.NAV_V2_CHANNELS, "/alerts/channels"],
		// SHIELD: security consolidation — detection rules are a tab of Rules; a rule's own page sits under it.
		["/rule-engine/detections/1", "", en.NAV_GROUP_SECURITY, en.SR_NAV, "/security/rules"],
		["/detections/data-protection", "", en.NAV_GROUP_SECURITY, en.NAV_HUB_DETECTIONS, "/detections"],
		["/compliance", "", en.NAV_GROUP_GOVERNANCE, en.NAV_HUB_FRAMEWORKS_RISK, "/compliance"],
		["/compliance/controls", "", en.NAV_GROUP_GOVERNANCE, en.NAV_V2_FRAMEWORK_CONTROLS, "/compliance/controls"],
		["/compliance/legal-holds", "", en.NAV_GROUP_GOVERNANCE, en.SIDEBAR_LEGAL_HOLDS, "/compliance/legal-holds"],
		// SHIELD: navigation v5 — the four-pillar headings.
		["/command", "", en.NAV_GROUP_MONITORING, en.COMMAND_VIEW_NAV, "/command"],
		["/telemetry/services", "", en.NAV_GROUP_MONITORING, en.APM_SERVICES_TITLE, "/telemetry/services"],
		["/telemetry/kubernetes", "", en.NAV_GROUP_MONITORING, en.KUBE_TITLE, "/telemetry/kubernetes"],
		["/telemetry/uptime", "", en.NAV_GROUP_MONITORING, en.UPTIME_TITLE, "/telemetry/uptime"],
		["/telemetry/browser", "", en.NAV_GROUP_MONITORING, en.NAV_V2_WEBSITES, "/telemetry/browser"],
		// SHIELD: unified explore — logs and spans on one screen, its trace analyses as tabs.
		["/explore", "source=both", en.NAV_GROUP_TELEMETRY, en.NAV_EXPLORE, "/explore"],
		["/explore/funnels", "", en.NAV_GROUP_TELEMETRY, en.TRACE_FUNNEL_TITLE, "/explore/funnels"],
		["/telemetry/exceptions/abc", "", en.NAV_GROUP_TELEMETRY, en.OBSERVABILITY_EXCEPTIONS, "/explore/exceptions"],
		// SHIELD: one Live view — Live traffic opens Live's Outbound direction.
		["/security/live", "view=outbound", en.NAV_GROUP_TELEMETRY, en.NAV_V2_LIVE_TRAFFIC, "/security/live?view=outbound"],
		["/compliance/audit-log", "", en.NAV_GROUP_TELEMETRY, en.SIDEBAR_AUDIT_LOG, "/compliance/audit-log"],
		["/compliance/ai-interactions", "", en.NAV_GROUP_TELEMETRY, en.AI_INTERACTIONS_NAV, "/compliance/ai-interactions"],
		["/application-security/checkout", "", en.NAV_GROUP_SECURITY, en.WORKSPACE_SECTION_APP_PROTECTION, "/application-security"],
		// SHIELD: security consolidation — WAF, RASP and host events are one Events page.
		["/security/events", "layer=rasp", en.NAV_GROUP_SECURITY, en.PEV_NAV, "/security/events"],
		["/security/vulnerabilities", "tab=code", en.NAV_GROUP_SECURITY, en.VULN_NAV, "/security/vulnerabilities"],
		["/compliance/rasp-decisions", "", en.NAV_GROUP_SECURITY, en.RASP_QUEUE_NAV, "/compliance/rasp-decisions"],
		["/compliance/change-control", "", en.NAV_GROUP_GOVERNANCE, en.CHANGE_CONTROL_NAV, "/compliance/change-control"],
		["/compliance/risk-register", "", en.NAV_GROUP_GOVERNANCE, en.SIDEBAR_RISK_REGISTER, "/compliance/risk-register"],
		["/compliance/data-lineage", "", en.NAV_GROUP_GOVERNANCE, en.DATA_LINEAGE_NAV, "/compliance/data-lineage"],
		["/adoption", "", en.NAV_GROUP_COST, en.ADOPTION_TITLE, "/adoption"],
		["/reports", "", en.NAV_GROUP_COST, en.AI_SPEND_RISK_UI_NAV, "/reports"],
		["/cases/review", "", en.NAV_GROUP_MONITORING, en.SIDEBAR_REVIEW_QUEUE, "/cases/review"],
		["/security/rules", "tab=policy", en.NAV_GROUP_SECURITY, en.SR_NAV, "/security/rules"],
		["/detections/violations", "violation=v1", en.NAV_GROUP_SECURITY, en.NAV_HUB_DETECTIONS, "/detections"],
		["/settings/data-retention", "", en.SIDEBAR_SETTINGS, en.DATA_RETENTION_NAV, "/settings/data-retention"],
		["/finance", "", en.NAV_GROUP_COST, en.NAV_HUB_FINANCE_ADOPTION, "/finance"],
		["/costs", "", en.NAV_GROUP_COST, en.NAV_TAB_COSTS, "/costs"],
		["/costs", "tab=cloud", en.NAV_GROUP_COST, en.NAV_TAB_COSTS, "/costs"],
		["/costs", "tab=budgets", en.NAV_GROUP_COST, en.NAV_TAB_COSTS, "/costs"],
		["/telemetry/traces/abc", "", en.NAV_GROUP_TELEMETRY, en.NAV_EXPLORE, "/explore"],
		["/telemetry/logs/77", "", en.NAV_GROUP_TELEMETRY, en.NAV_EXPLORE, "/explore"],
		// SHIELD: OTel collectors are in Settings → Data; releases are a Services tab, MCP an Apps & agents tab.
		["/fleet-hub/abc", "", en.SIDEBAR_SETTINGS, en.NAV_V2_OTEL_COLLECTORS, "/fleet-hub"],
		["/releases", "app=checkout", en.NAV_GROUP_MONITORING, en.RELEASES_TITLE, "/releases"],
		["/mcp", "tab=workspaces", en.NAV_GROUP_AI_AGENTS, en.MCP_NAV, "/mcp"],
		["/organisation", "", en.SIDEBAR_SETTINGS, en.ORGANISATION, "/organisation"],
		["/organisation/project/p1/environments", "", en.SIDEBAR_SETTINGS, en.ORGANISATION, "/organisation"],
		["/organisation/projects", "", en.SIDEBAR_SETTINGS, en.SIDEBAR_PROJECTS, "/organisation/projects"],
		["/settings/profile", "", en.SIDEBAR_SETTINGS, en.NAV_V2_PROFILE, "/settings/profile"],
		["/settings", "", en.SIDEBAR_SETTINGS, en.SIDEBAR_SETTINGS, "/settings"],
		["/settings/ai-providers", "", en.SIDEBAR_SETTINGS, en.AI_PROVIDERS_NAV, "/settings/ai-providers"],
	])("%s?%s is %s › %s", (pathname, search, group, label, link) => {
		expect(at(pathname, search)).toEqual([group, label, link]);
	});

	it("matches no entry for pages outside the sidebar", () => {
		expect(at("/chat")).toBeNull();
		expect(at("/onboarding")).toBeNull();
		expect(at("/dashboard")).toBeNull();
		expect(at("/costsx")).toBeNull();
	});
});

describe("getActiveApp with navigation v2", () => {
	it("names the page as the v2 sidebar does, with its group", () => {
		expect(getActiveApp("/visibility/person", { navV2: true })).toEqual({
			title: en.SIDEBAR_PEOPLE,
			href: "/visibility/people",
			group: en.NAV_GROUP_GOVERNANCE,
		});
		expect(getActiveApp("/costs", { navV2: true })).toEqual({
			title: en.NAV_TAB_COSTS,
			href: "/costs",
			group: en.NAV_GROUP_COST,
		});
	});

	it("keeps the v1 answer with the flag off", () => {
		expect(getActiveApp("/costs")).toEqual({ title: en.COSTS_TITLE, href: "/costs" });
		expect(getActiveApp("/costs", { navV2: false })).toEqual({ title: en.COSTS_TITLE, href: "/costs" });
	});

	it("keeps Rex and onboarding as they are", () => {
		expect(getActiveApp("/chat", { navV2: true })).toEqual({ title: en.CHAT_TITLE, href: "/chat" });
		expect(getActiveApp("/onboarding", { navV2: true })).toBeNull();
	});

	it("names every v2 entry the same way in the header", () => {
		for (const group of SIDEBAR_ITEMS_V2) {
			if (group.type !== "section") continue;
			const entries = (group.children || []).concat((group.groups || []).flatMap((sub) => sub.children));
			for (const item of entries.flatMap((entry) => [entry, ...(entry.children || [])])) {
				if (!item.link || item.link.includes("?")) continue;
				expect(getActiveApp(item.link, { navV2: true })).toEqual({
					title: item.text,
					href: item.link,
					// SHIELD: Home — the cross-area overview is named alone, in no group.
					...(item.link === "/home" ? {} : { group: group.title }),
				});
			}
		}
	});
});
