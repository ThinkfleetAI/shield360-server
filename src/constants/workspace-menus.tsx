import {
	Activity,
	AppWindow,
	Bot,
	Briefcase,
	Code2,
	DollarSign,
	FileSearch,
	LayoutGrid,
	ListChecks,
	Rocket,
	Scale,
	ScrollText,
	ShieldAlert,
	Telescope,
	Wallet,
} from "lucide-react";
import getMessage from "@/constants/messages";
import type { WorkspaceMenus } from "@/lib/workspaces/menu";
import { EXPLORE_COMPARE_PATH, EXPLORE_EXCEPTIONS_PATH, EXPLORE_FUNNELS_PATH, EXPLORE_METRICS_PATH, EXPLORE_PATH, EXPLORE_QUERY_PATH, SECURITY_EXPLORE_PATH } from "@/lib/platform/explore/links";
import { SECURITY_RULES_PATH } from "@/lib/security/rules/view";
import { VULNERABILITIES_PATH } from "@/lib/security/vulnerabilities/links";
import { RED_TEAM_PATH } from "@/lib/red-team/links";
import { PLAYBOOKS_PATH, RISK_PATH } from "@/lib/security/automation/links";
import { EDGE_INSTANCES_PATH, WAF_RASP_PATH } from "@/lib/security/waf-rasp-links";
import { PROTECTION_EVENTS_PATH } from "@/lib/security/protection-events";
import { AID_ROGUE_PATH } from "@/lib/platform/rogue/shared";

// SHIELD: workspaces — the menu of each workspace (lib/workspaces/catalog.ts).
// Each page has one home (lib/workspaces/routes.ts): Engineering reads logs
// and traces at /explore, Security at its own copy, /security/explore. The items themselves (icon, label) come from
// constants/sidebar-v2.tsx, so a page is named the same everywhere. A test
// checks that every page of that menu has a home here.

const ICON = "shrink-0 size-4";
const m = getMessage();

export const WORKSPACE_MENUS: WorkspaceMenus = {
	engineering: [
		{
			id: "eng-overview",
			title: m.WORKSPACE_SECTION_OVERVIEW,
			icon: <LayoutGrid className={ICON} />,
			// SHIELD: Engineering command center — Engineering's home comes first.
			// SHIELD: migration and the usage meter sit with Setup: how telemetry gets in, and how much.
			entries: [{ link: "/command" }, { link: "/dashboards" }, { link: "/setup" }, { link: "/telemetry/migrate" }, { link: "/telemetry/usage" }],
		},
		{
			id: "eng-monitor",
			title: m.WORKSPACE_SECTION_MONITOR,
			icon: <Activity className={ICON} />,
			entries: [
				// The first places an engineer looks each get an entry: what is broken
				// now (Problems), the services, their errors (Issues) and their targets.
				{ link: "/telemetry/problems" },
				// SHIELD: Investigate an issue — describe a problem in plain words, beside the problems Shield360 found itself.
				{ link: "/telemetry/investigate" },
				{ link: "/telemetry/services", tabs: ["/telemetry/service-map", "/telemetry/behavior", "/telemetry/feedback"] },
				// SHIELD: external APIs — the third parties the services call, beside them.
				{ link: "/telemetry/external-apis" },
				{ link: "/telemetry/issues" },
				{ link: "/telemetry/slos" },
				// SHIELD: web analytics — a tab of Websites.
				{ link: "/telemetry/browser", tabs: ["/telemetry/web-analytics"] },
				{ link: "/telemetry/uptime" },
				{ link: "/telemetry/infrastructure", tabs: ["/telemetry/kubernetes", "/telemetry/cloud"] },
				{
					link: "/alerts",
					tabs: ["/alerts/incidents", "/alerts/on-call", "/alerts/findings", "/alerts/rules", "/alerts/channels", "/alerts/maintenance", "/alerts/routing", "/alerts/workflows"],
				},
			],
		},
		{
			id: "eng-explore",
			title: m.WORKSPACE_SECTION_EXPLORE,
			icon: <Telescope className={ICON} />,
			// SHIELD: unified explore — logs and spans on one screen; the old explorers redirect to it.
			entries: [
				{ link: EXPLORE_PATH, tabs: [EXPLORE_FUNNELS_PATH, EXPLORE_COMPARE_PATH, EXPLORE_EXCEPTIONS_PATH, EXPLORE_METRICS_PATH, EXPLORE_QUERY_PATH] },
				{ link: "/telemetry/dashboards", text: m.QD_NAV_ENGINEERING },
			],
		},
		{
			id: "eng-ship",
			title: m.WORKSPACE_SECTION_SHIP,
			icon: <Rocket className={ICON} />,
			entries: [{ link: "/releases" }, { link: "/feature-flags" }],
		},
		{
			id: "eng-ai",
			title: m.WORKSPACE_SECTION_AI_APPS,
			icon: <Bot className={ICON} />,
			entries: [
				{ link: "/evaluations", tabs: ["/agent-tests"] },
				{ link: "/prompt-hub", tabs: ["/context", "/openground", "/memory", "/vault"] },
			],
		},
		{
			id: "eng-cost",
			title: m.WORKSPACE_SECTION_COST,
			icon: <Code2 className={ICON} />,
			// SHIELD: GitHub Copilot usage — Engineering's coding-agent page, beside AI code.
			entries: [{ link: "/ai-code" }, { link: "/coding-agents/copilot" }],
		},
	],
	security: [
		// SHIELD: security overview — what needs attention, by kind, each opening its list.
		{
			id: "sec-overview",
			title: m.WORKSPACE_SECTION_OVERVIEW,
			icon: <LayoutGrid className={ICON} />,
			// SHIELD: one Security command center — AI Defense is a tab of it (its URL unchanged), beside the charts and live views.
			// SHIELD: security overview charts and live security views — tabs of the home.
			// SHIELD: investigation — Live stays here; the attack stream, the actor view and a
			// case's attack story became Investigate (sec-investigate), their old addresses redirect.
			// SHIELD: security journey — a tab of the home.
			entries: [{ link: "/security", tabs: ["/security/ai-defense", AID_ROGUE_PATH, "/security/overview", "/security/live", "/security/journey"] }],
		},
		{
			id: "sec-detect",
			title: m.WORKSPACE_SECTION_DETECT,
			icon: <ShieldAlert className={ICON} />,
			// SHIELD: merged detect + respond — Detections, Cases, Playbooks and Risk in one section.
			entries: [
				{ link: "/detections" },
				{ link: "/cases", tabs: ["/cases/review", "/cases/insider-risk"] },
				{ link: PLAYBOOKS_PATH, text: m.PB_NAV },
				{ link: RISK_PATH, text: m.RISK_NAV },
			],
		},
		{
			id: "sec-investigate",
			title: m.WORKSPACE_SECTION_INVESTIGATE,
			icon: <FileSearch className={ICON} />,
			// SHIELD: Investigate — Account Protection and Email Security are tabs of the main
			// Investigate screen (they are investigation workflows, not separate features).
			entries: [
				{ link: "/security/investigate", tabs: ["/account-protection", "/email-security"] },
				{ link: SECURITY_EXPLORE_PATH, tabs: ["/activity-provenance"] },
				{ link: "/security/query" },
				{ link: "/security/dashboards" },
			],
		},
		// SHIELD: security consolidation — App protection: application security, WAF and RASP in one section.
		// The protection overview first (its tab: every app), then what was caught (one Events page, by layer), what is
		// vulnerable, the rules, and the tools each layer has. Vulnerabilities and Rules are rows here: both are about
		// protecting the apps, and a section of their own would hold one row each.
		{
			id: "sec-protect",
			title: m.WORKSPACE_SECTION_APP_PROTECTION,
			icon: <AppWindow className={ICON} />,
			// SHIELD: trimmed — RASP Decisions tab of Events, Bot Check + IdP tabs of Edge.
			entries: [
				{ link: WAF_RASP_PATH, tabs: ["/application-security"] },
				{ link: PROTECTION_EVENTS_PATH, text: m.PEV_NAV, tabs: ["/compliance/rasp-decisions"] },
				{ link: VULNERABILITIES_PATH },
				{ link: SECURITY_RULES_PATH, text: m.SR_NAV },
				{ link: EDGE_INSTANCES_PATH, text: m.NAV_EDGE_INSTANCES, tabs: ["/bot-check", "/security/identity-providers"] },
				{ link: "/security/uploads", text: m.UPLOADS_NAV },
				{ link: RED_TEAM_PATH, text: m.RT_NAV },
			],
		},
		{
			id: "sec-ai",
			title: m.WORKSPACE_SECTION_AI_AGENTS,
			icon: <Bot className={ICON} />,
			entries: [
				{ link: "/agents", tabs: ["/agent-access", "/agent-authorization", "/mcp", "/documents"] },
				{ link: "/visibility", tabs: ["/visibility/people", "/visibility/computers", "/visibility/ai-accounts", "/visibility/coverage"] },
				{ link: "/sensitive-data", tabs: ["/scanner"] },
			],
		},
		// SHIELD: three-pillar consolidation — compliance from 5 sections → 3.
		{
			id: "sec-compliance",
			title: m.WORKSPACE_SECTION_INVENTORY,
			icon: <ListChecks className={ICON} />,
			// SHIELD: merged compliance overview + inventory + frameworks into one section.
			entries: [
				{ link: "/compliance" },
				{ link: "/compliance/ai-inventory", tabs: ["/compliance/ai-inventory/risk-tiering"] },
				{ link: "/compliance/ai-requests" },
				{ link: "/compliance/vendors" },
				{ link: "/compliance/apps" },
				{ link: "/compliance/datasets", tabs: ["/compliance/data-lineage", "/compliance/data-dictionary"] },
				{ link: "/compliance/controls", tabs: ["/compliance/eu-ai-act", "/compliance/ais-program"] },
				{ link: "/compliance/risk-register", tabs: ["/compliance/impact-assessments", "/compliance/model-testing"] },
			],
			defaultCollapsed: true,
		},
		{
			id: "sec-audits",
			title: m.WORKSPACE_SECTION_AUDITS,
			icon: <ScrollText className={ICON} />,
			// SHIELD: merged audits + legal into one section.
			entries: [
				{ link: "/compliance/findings", tabs: ["/compliance/internal-audits", "/compliance/management-review"] },
				{ link: "/compliance/change-control", tabs: ["/compliance/transports"] },
				{ link: "/compliance/audit-log", tabs: ["/compliance/ai-interactions"] },
				{ link: "/compliance/query" },
				{ link: "/compliance/dashboards" },
				{ link: "/compliance/legal-holds" },
				{ link: "/compliance/ediscovery" },
			],
			defaultCollapsed: true,
		},
	],
	finance: [
		{
			id: "fin-overview",
			title: m.WORKSPACE_SECTION_OVERVIEW,
			icon: <Briefcase className={ICON} />,
			entries: [{ link: "/finance" }, { link: "/executive" }],
		},
		{
			id: "fin-spend",
			title: m.WORKSPACE_SECTION_SPEND,
			icon: <Wallet className={ICON} />,
			entries: [{ link: "/costs" }, { link: "/adoption" }, { link: "/reports" }, { link: "/finance/chargeback" }, { link: "/finance/query" }, { link: "/finance/dashboards" }],
		},
		// SHIELD: AI governance — rules engine, controls, budgets, sensitive data and drill-down.
		{
			id: "fin-governance",
			title: m.WORKSPACE_SECTION_GOVERNANCE,
			icon: <Scale className={ICON} />,
			entries: [
				{ link: "/costs/governance-rules", text: m.NAV_GOVERNANCE_RULES },
				{ link: "/costs/ai-controls" },
				{ link: "/costs/budgets" },
				{ link: "/costs/drill-down" },
			],
		},
	],
};

/** The switcher's icon for each workspace. */
export const WORKSPACE_ICONS = {
	engineering: Activity,
	security: ShieldAlert,
	finance: DollarSign,
} as const;
