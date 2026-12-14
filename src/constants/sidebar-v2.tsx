// SHIELD: navigation v2 — the sidebar by job.
//
// Same pages and the same URLs as constants/sidebar.tsx, regrouped (v4): one
// list under headings, shaped like Cloudflare's: Overview, Monitor, Protect,
// Build, Govern, Spend and Manage. Every page has one home. Every link in
// SIDEBAR_ITEMS appears here exactly once, with the same gating (cloudOnly,
// licenseOnly, enterprise slots); the test in __tests__/constants/sidebar-v2.test.ts
// holds that. On unless SHIELD360_NAV_V2 is set off (lib/navigation/nav-v2-flag.ts).
//
// A link with children is a hub: its children are tabs on the page
// (components/(playground)/hub-tabs.tsx), not sidebar rows. Settings is one
// link; its groups are the settings page's own menu
// (components/(playground)/settings-nav.tsx). Who sees what is
// lib/modules/role-views.ts.
import OpenTelemetrySvg from "@/components/svg/opentelemetry";
import { CopilotIcon } from "@/components/svg/coding-agents";
import { getEnterpriseSidebarItems } from "@/features/sidebar";
import getMessage from "@/constants/messages";
import { BOT_CHECK_PATH } from "@/lib/platform/bot-check/links";
import {
	EXPLORE_COMPARE_PATH,
	EXPLORE_EXCEPTIONS_PATH,
	EXPLORE_FUNNELS_PATH,
	EXPLORE_METRICS_PATH,
	EXPLORE_PATH,
	EXPLORE_QUERY_PATH,
	SECURITY_EXPLORE_PATH,
} from "@/lib/platform/explore/links";
import { SECURITY_RULES_PATH } from "@/lib/security/rules/view";
import { VULNERABILITIES_PATH } from "@/lib/security/vulnerabilities/links";
import { PROTECTION_EVENTS_PATH } from "@/lib/security/protection-events";
import { RED_TEAM_PATH } from "@/lib/red-team/links";
import { PLAYBOOKS_PATH, RISK_PATH } from "@/lib/security/automation/links";
import { EDGE_INSTANCES_PATH, WAF_RASP_PATH } from "@/lib/security/waf-rasp-links";
import { OUTBOUND_LIVE_HREF } from "@/lib/security/live/directions";
import { SidebarItemProps, SidebarSection } from "@/types/sidebar";
import {
	// SHIELD: trace funnels and trace compare (Filter is imported below, for spam filters).
	GitCompare,
	// SHIELD: feature flags.
	ToggleRight,
	// SHIELD: setup guides.
	PlugZap,
	Boxes,
	Flame,
	Activity,
	Archive,
	// SHIELD: managed services.
	Handshake,
	MessageSquareWarning,
	BadgeCheck,
	Bell,
	BellOff,
	BookKey,
	BookOpen,
	// SHIELD: NAIC AIS Program.
	BookOpenCheck,
	BookText,
	Bot,
	// SHIELD: NVIDIA OpenShell sandbox decisions.
	BrainCircuit,
	Briefcase,
	Building2,
	Cable,
	CircleDollarSign,
	ClipboardCheck,
	ClipboardX,
	// SHIELD: AI intake.
	FilePlus2,
	// SHIELD: impact assessments.
	Scale,
	ScanFace,
	// SHIELD: agent data gateway.
	DatabaseZap,
	// SHIELD: data lineage.
	Workflow,
	// SHIELD: dataset registry.
	Library,
	// SHIELD: agent authorization.
	UserCog,
	Presentation,
	SearchCheck,
	ClipboardList,
	CodeXml,
	Component,
	CreditCard,
	FileSearch,
	FlaskConical,
	// SHIELD: model testing and oversight.
	TestTubes,
	FolderKanban,
	FolderLock,
	Footprints,
	Gavel,
	FolderSearch,
	GitCompareArrows,
	Grid3x3,
	Inbox,
	Key,
	Landmark,
	Laptop,
	LayoutDashboard,
	LayoutGrid,
	ListChecks,
	MonitorCog,
	MonitorPlay,
	Network,
	Plug,
	Radar,
	// SHIELD: security overview charts.
	BarChart3,
	// SHIELD: security journey.
	Medal,
	RadioTower,
	// SHIELD: live security views — the actor investigation.
	// SHIELD: external firewalls.
	ShieldBan,
	Route,
	ScanSearch,
	ScrollText,
	SettingsIcon,
	ShieldAlert,
	ShieldCheck,
	// SHIELD: change control.
	GitPullRequest,
	Siren,
	PhoneCall,
	Globe,
	Server,
	Bug,
	SlidersHorizontal,
	Sparkles,
	Telescope,
	User,
	Users,
	Wallet,
	UserX,
	Contact,
	Truck,
	MessagesSquare,
	// SHIELD: super admin — customer licences.
	FileKey2,
	// SHIELD: customer portal — the support inbox.
	LifeBuoy,
	// SHIELD: the AI spend & risk report.
	FileText,
	// SHIELD: compliance per app.
	AppWindow,
	// SHIELD: release tracking and user feedback.
	GitBranch,
	// SHIELD: MCP.
	Waypoints,
	MessageSquareHeart,
	// SHIELD: behavior engine.
	ScanEye,
	Gauge,
	// SHIELD: external APIs.
	Webhook,
	// SHIELD: service level objectives.
	Target,
	// SHIELD: problems.
	Share2,
	OctagonAlert,
	// SHIELD: browser monitoring.
	MonitorSmartphone,
	KeyRound,
	// SHIELD: code security.
	// SHIELD: spam filters.
	Filter,
	// SHIELD: query engine.
	SquareFunction,
	// SHIELD: security rules engine.
	ListOrdered,
	// SHIELD: migration.
	ArrowRightLeft,
	// SHIELD: cloud metrics.
	Cloud,
	// SHIELD: red team.
	Crosshair,
	// SHIELD: AI Defense — missed threats.
	// SHIELD: email safety settings.
	MailWarning,
	FileUp,
	// SHIELD: account protection and email security.
	Fingerprint,
	Mail,
} from "lucide-react";

// SHIELD: one Security command center — AI containment's address.
import { AID_ROGUE_PATH } from "@/lib/platform/rogue/shared";

const ICON = "shrink-0 size-4";

const m = getMessage();

// SHIELD: navigation v5 (2026-11-10, owner-approved) — the headings, in
// order, Dash0-style: short groups by job, shaped around Shield360's four
// pillars (telemetry, security, AI agents, cost). Overview, Monitoring and
// Security start open; Telemetry, AI agents, Cost and Governance start folded
// (defaultCollapsed) and open on the page they hold. The collapsed rail opens
// each heading as a panel. Every page of v4 is still here, as a row or a tab.
export const NAV_V2_GROUP_IDS = [
	"overview",
	"monitoring",
	"telemetry",
	"security",
	"agents",
	"cost",
	"governance",
	"settings",
] as const;

export type NavV2GroupId = (typeof NAV_V2_GROUP_IDS)[number];

export const SIDEBAR_GROUPS_V2: (SidebarSection & { id: NavV2GroupId })[] = [
	{
		id: "overview",
		title: m.NAV_GROUP_OVERVIEW,
		type: "section",
		icon: <LayoutGrid className={ICON} />,
		children: [
			// SHIELD: landing — Home is gone (its security section tops the Security command center, the main page); the executive summary, its tab, stands alone.
			{ icon: <Briefcase className={ICON} />, text: m.NAV_V2_EXECUTIVE_SUMMARY, link: "/executive", type: "action" },
			{ icon: <LayoutDashboard className={ICON} />, text: m.SIDEBAR_DASHBOARDS, link: "/dashboards", type: "action" },
			// SHIELD: the one setup page — every way to connect an app.
			{ icon: <PlugZap className={ICON} />, text: m.NAV_V2_SETUP, link: "/setup", type: "action" },
			// SHIELD: migration — Datadog and Grafana dashboards, monitors and SLOs brought across (Engineering).
			{ icon: <ArrowRightLeft className={ICON} />, text: m.MIGUI_NAV, link: "/telemetry/migrate", type: "action", workspaceOnly: true },
			// SHIELD: ingest caps — the usage meter, caps and cardinality (Engineering).
			{ icon: <Gauge className={ICON} />, text: m.INGUI_NAV, link: "/telemetry/usage", type: "action", workspaceOnly: true },
			...getEnterpriseSidebarItems("overview", ICON),
		],
	},
	{
		// Is it up and healthy: the command center, the services, the websites,
		// the checks from outside, the machines under them and what is being worked.
		id: "monitoring",
		title: m.NAV_GROUP_MONITORING,
		type: "section",
		icon: <Activity className={ICON} />,
		children: [
			// SHIELD: Command — every app and agent across the organization.
			{ icon: <Radar className={ICON} />, text: m.COMMAND_VIEW_NAV, link: "/command", type: "action" },
			// SHIELD: Services — every service's requests, errors and latency, with
			// its objectives, map, problems, issues and releases as tabs.
			{
				icon: <Gauge className={ICON} />,
				text: m.APM_SERVICES_TITLE,
				tabText: m.NAV_TAB_SERVICE_CATALOG,
				link: "/telemetry/services",
				type: "action",
				children: [
					// SHIELD: service level objectives.
					// SHIELD: external APIs — the third-party APIs services call, with cost. A
					// tab here (Monitoring's open rows are at the limit); a row of its own in
					// the Engineering workspace's menu (workspace-menus.tsx).
					{ icon: <Webhook className={ICON} />, text: m.EXTERNAL_API_TITLE, link: "/telemetry/external-apis", type: "action" },
					{ icon: <Target className={ICON} />, text: m.SLO_TITLE, link: "/telemetry/slos", type: "action" },
					// SHIELD: problems — the service map and problems grouped over it.
					{ icon: <Share2 className={ICON} />, text: m.SERVICE_MAP_TAB, link: "/telemetry/service-map", type: "action" },
					{ icon: <OctagonAlert className={ICON} />, text: m.PROBLEMS_TITLE, link: "/telemetry/problems", type: "action" },
					// SHIELD: app monitoring — errors grouped into issues.
					{ icon: <Bug className={ICON} />, text: m.ISSUES_TITLE, link: "/telemetry/issues", type: "action" },
					// SHIELD: behavior engine — what is unusual, or about to be, per app.
					{ icon: <ScanEye className={ICON} />, text: m.BEHAVIOR_TITLE, link: "/telemetry/behavior", type: "action" },
					{ icon: <MessageSquareHeart className={ICON} />, text: m.FEEDBACK_TITLE, link: "/telemetry/feedback", type: "action" },
					// SHIELD: releases and feature flags — what changed in a service.
					{ icon: <GitBranch className={ICON} />, text: m.RELEASES_TITLE, link: "/releases", type: "action" },
					{ icon: <ToggleRight className={ICON} />, text: m.SIDEBAR_FEATURE_FLAGS, link: "/feature-flags", type: "action" },
				],
			},
			// SHIELD: browser monitoring — real users' page loads, Web Vitals and JS errors.
			{
				icon: <MonitorSmartphone className={ICON} />,
				text: m.NAV_V2_WEBSITES,
				// SHIELD: web analytics — a tab of Websites, beside performance (browser monitoring).
				tabText: m.WA_NAV_TAB_PERFORMANCE,
				link: "/telemetry/browser",
				type: "action",
				children: [{ icon: <BarChart3 className={ICON} />, text: m.WA_TITLE, link: "/telemetry/web-analytics", type: "action" }],
			},
			// SHIELD: uptime — HTTP(S) checks from outside.
			{ icon: <Globe className={ICON} />, text: m.UPTIME_TITLE, link: "/telemetry/uptime", type: "action" },
			// SHIELD: infrastructure — hosts and containers, with Kubernetes as a tab.
			{
				icon: <Server className={ICON} />,
				text: m.INFRA_TITLE,
				tabText: m.NAV_TAB_HOSTS,
				link: "/telemetry/infrastructure",
				type: "action",
				children: [
					{ icon: <Boxes className={ICON} />, text: m.KUBE_TITLE, link: "/telemetry/kubernetes", type: "action" },
					// SHIELD: cloud metrics — CloudWatch, Azure Monitor and Cloud Monitoring.
					{ icon: <Cloud className={ICON} />, text: m.CLOUD_METRICS_NAV, link: "/telemetry/cloud", type: "action" },
				],
			},
			// One hub for alerts as they are worked and what raises them: incidents,
			// on-call, cases, the review queue, then the rules and where they go.
			{
				icon: <Inbox className={ICON} />,
				text: m.NAV_HUB_ALERTS_INCIDENTS,
				tabText: m.ALERTS_TAB_INBOX,
				link: "/alerts",
				type: "action",
				children: [
					// SHIELD: incidents and on-call.
					{ icon: <Siren className={ICON} />, text: m.ALERTS_TAB_INCIDENTS, link: "/alerts/incidents", type: "action" },
					{ icon: <PhoneCall className={ICON} />, text: m.ALERTS_TAB_ON_CALL, link: "/alerts/on-call", type: "action" },
					// SHIELD: managed services — what the monitoring provider reported.
					{ icon: <MessageSquareWarning className={ICON} />, text: m.ALERTS_TAB_PROVIDER_FINDINGS, link: "/alerts/findings", type: "action" },
					// SHIELD: security cases — worked cases, the reviewer queue and insider-risk templates.
					{ icon: <Briefcase className={ICON} />, text: m.SIDEBAR_CASES, link: "/cases", type: "action" },
					{ icon: <ListChecks className={ICON} />, text: m.SIDEBAR_REVIEW_QUEUE, link: "/cases/review", type: "action" },
					{ icon: <UserX className={ICON} />, text: m.SIDEBAR_INSIDER_RISK, link: "/cases/insider-risk", type: "action" },
					{ icon: <Bell className={ICON} />, text: m.NAV_V2_ALERT_RULES, link: "/alerts/rules", type: "action" },
					{ icon: <Cable className={ICON} />, text: m.NAV_V2_CHANNELS, link: "/alerts/channels", type: "action" },
					// SHIELD: alert silences.
					{ icon: <BellOff className={ICON} />, text: m.NAV_V2_ALERT_MAINTENANCE, link: "/alerts/maintenance", type: "action" },
					{ icon: <Route className={ICON} />, text: m.NAV_V2_ALERT_ROUTING, link: "/alerts/routing", type: "action" },
					// SHIELD: automation workflows.
					{ icon: <Workflow className={ICON} />, text: m.NAV_V2_ALERT_WORKFLOWS, link: "/alerts/workflows", type: "action" },
				],
			},
			// Where v1 put enterprise "monitoring" items.
			...getEnterpriseSidebarItems("monitoring", ICON),
		],
	},
	{
		// The raw signals: logs, traces, spans and the traffic as it happens.
		id: "telemetry",
		title: m.NAV_GROUP_TELEMETRY,
		defaultCollapsed: true,
		type: "section",
		icon: <ScrollText className={ICON} />,
		children: [
			// SHIELD: unified explore — logs and spans on one screen (Logs | Spans | Both);
			// the old Logs and Traces hubs redirect here. Its tabs: the other records
			// people read like logs, and the trace analyses beside the explorer.
			{
				icon: <Telescope className={ICON} />,
				text: m.NAV_EXPLORE,
				tabText: m.EXPLORE_TAB_EXPLORER,
				link: EXPLORE_PATH,
				type: "action",
				children: [
					{ icon: <Footprints className={ICON} />, text: m.NAV_V2_AGENT_ACTIVITY, link: "/activity-provenance", type: "action", hiddenInDemo: true },
					// SHIELD: interaction records — every prompt submitted to an AI site.
					{ icon: <MessagesSquare className={ICON} />, text: m.AI_INTERACTIONS_NAV, link: "/compliance/ai-interactions", type: "action" },
					{ icon: <ClipboardList className={ICON} />, text: m.SIDEBAR_AUDIT_LOG, link: "/compliance/audit-log", type: "action" },
					// SHIELD: trace funnels and trace compare — tabs of the explorer.
					{ icon: <Filter className={ICON} />, text: m.TRACE_FUNNEL_TITLE, link: EXPLORE_FUNNELS_PATH, type: "action" },
					{ icon: <GitCompare className={ICON} />, text: m.TRACE_COMPARE_TITLE, link: EXPLORE_COMPARE_PATH, type: "action" },
					{ icon: <Bug className={ICON} />, text: m.OBSERVABILITY_EXCEPTIONS, link: EXPLORE_EXCEPTIONS_PATH, type: "action" },
					{ icon: <BarChart3 className={ICON} />, text: m.OBSERVABILITY_METRICS, link: EXPLORE_METRICS_PATH, type: "action" },
					// SHIELD: query engine — Engineering's Query page, a tab of its explorer.
					{ icon: <SquareFunction className={ICON} />, text: m.QE_NAV, link: EXPLORE_QUERY_PATH, type: "action", workspaceOnly: true },
				],
			},
			// SHIELD: Investigate an issue — each workspace's own page: describe a problem, Shield360 investigates it.
			{ icon: <SearchCheck className={ICON} />, text: m.ISSUE_NAV, link: "/telemetry/investigate", type: "action", workspaceOnly: true },
			// SHIELD: query engine — each workspace's Query page (PromQL and formulas over the data the person holds); Engineering's is a tab of Explore.
			// SHIELD: query dashboards — each workspace's dashboards of query-engine panels.
			{ icon: <LayoutDashboard className={ICON} />, text: m.QD_NAV, link: "/telemetry/dashboards", type: "action", workspaceOnly: true },
			// SHIELD: one Live view — live traffic is the outbound direction of Security → Live.
			{ icon: <Network className={ICON} />, text: m.NAV_V2_LIVE_TRAFFIC, link: OUTBOUND_LIVE_HREF, type: "action" },
		],
	},
	{
		// What was caught, and what stops it: detections, the apps, the edge and the policies.
		id: "security",
		title: m.NAV_GROUP_SECURITY,
		type: "section",
		icon: <ShieldAlert className={ICON} />,
		children: [
			// SHIELD: Security's own Explore, Investigate, Query and Dashboards sit in its section, so their breadcrumb reads Security.
			{ icon: <Telescope className={ICON} />, text: m.NAV_EXPLORE, tabText: m.EXPLORE_TAB_EXPLORER, link: SECURITY_EXPLORE_PATH, type: "action", workspaceOnly: true },
			{ icon: <SearchCheck className={ICON} />, text: m.ISSUE_NAV, link: "/security/investigate", type: "action", workspaceOnly: true },
			{ icon: <SquareFunction className={ICON} />, text: m.QE_NAV, link: "/security/query", type: "action", workspaceOnly: true },
			{ icon: <LayoutDashboard className={ICON} />, text: m.QD_NAV, link: "/security/dashboards", type: "action", workspaceOnly: true },
			// SHIELD: account behavioral monitoring and compromise detection.
			{ icon: <Fingerprint className={ICON} />, text: m.ACCOUNT_PROTECTION_TITLE, link: "/account-protection", type: "action", activePaths: ["/account-protection"] },
			// SHIELD: org-wide email scanning for phishing, BEC, and social engineering.
			{ icon: <Mail className={ICON} />, text: m.EMAIL_SECURITY_TITLE, link: "/email-security", type: "action", activePaths: ["/email-security"] },
			// What Shield360 caught or worked out on its own.
			{
				icon: <Sparkles className={ICON} />,
				text: m.NAV_HUB_DETECTIONS,
				// SHIELD: All detections — every source in one list is the hub's first tab.
				tabText: m.DETECTIONS_NAV,
				link: "/detections",
				type: "action",
				settingsLink: "/settings/analyst",
				children: [
					// SHIELD: security overview — what needs attention, by kind (the Security workspace's home).
					// SHIELD: one Security command center — in the Security workspace it is a hub (AI Defense, Charts, Live map, Journey), its own tab named Overview.
					{ icon: <LayoutGrid className={ICON} />, text: m.SECURITY_OVERVIEW_TITLE, tabText: m.NAV_TAB_OVERVIEW, link: "/security", type: "action" },
					// SHIELD: AI Defense command center — AI attacking the apps and the organization's own agents, live.
					{ icon: <Bot className={ICON} />, text: m.AID_NAV, link: "/security/ai-defense", type: "action" },
					// SHIELD: one Security command center — AI containment (was Security → Rules → AI Defense), beside AI Defense.
					{ icon: <Siren className={ICON} />, text: m.AIDR_NAV, link: AID_ROGUE_PATH, type: "action" },
					// SHIELD: security overview charts — the last hour as charts that drill down.
					{ icon: <BarChart3 className={ICON} />, text: m.SOV_NAV, link: "/security/overview", type: "action" },
					// SHIELD: live security views — who is talking to what now. SHIELD: investigation —
					// the attack stream and one actor are part of Security → Investigate.
					{ icon: <Radar className={ICON} />, text: m.SLV_NAV_LIVE, link: "/security/live", type: "action" },
					// SHIELD: security journey — the maturity tier and recommendations from real gaps, a tab of the Security home.
					{ icon: <Medal className={ICON} />, text: m.SJ_NAV, link: "/security/journey", type: "action" },
					// SHIELD: security consolidation — analyst findings, missed threats, email threats, data protection, prompt injection,
					// sandbox decisions and runtime events are sources of the one list (its source chips); no tabs of their own.
					// SHIELD: SOAR playbooks, threat intel and risk scoring — how Security responds.
					{ icon: <Workflow className={ICON} />, text: m.PB_NAV, link: PLAYBOOKS_PATH, type: "action" },
					// SHIELD: threat intel in Rules — Threat intel is a tab of Rules (what gets blocked, on one screen); no entry of its own.
					{ icon: <Gauge className={ICON} />, text: m.RISK_NAV, link: RISK_PATH, type: "action" },
				],
			},
			// SHIELD: Application security — filtered views of the same data, per app.
			{
				icon: <AppWindow className={ICON} />,
				// SHIELD: security consolidation — named App protection, as the Security workspace's section.
				text: m.WORKSPACE_SECTION_APP_PROTECTION,
				tabText: m.NAV_TAB_APPS,
				link: "/application-security",
				type: "action",
				// SHIELD: security consolidation — App protection: application security, WAF and RASP as one hub.
				children: [
					// SHIELD: protection overview — how every app is protected (was WAF & RASP).
					{ icon: <ShieldCheck className={ICON} />, text: m.NAV_PROTECTION_OVERVIEW, link: WAF_RASP_PATH, type: "action" },
					// SHIELD: security consolidation — Events: WAF, RASP and host events on one page, by layer.
					{ icon: <Flame className={ICON} />, text: m.PEV_NAV, link: PROTECTION_EVENTS_PATH, type: "action" },
					// SHIELD: security consolidation — Vulnerabilities: known CVEs and virtual patches (dependencies, OS packages),
					// code security scans and passive IAST, one screen (lib/security/vulnerabilities/links.ts).
					{ icon: <Bug className={ICON} />, text: m.VULN_NAV, link: VULNERABILITIES_PATH, type: "action" },
					// SHIELD: one rules engine — every rule (every-time and triggered) and the protection settings rules override.
					// SHIELD: security consolidation — detection rules (their own pages too) and the AI usage policy are tabs of Rules.
					{ icon: <ListOrdered className={ICON} />, text: m.SR_NAV, link: SECURITY_RULES_PATH, type: "action", activePaths: ["/rule-engine"] },
					{ icon: <Server className={ICON} />, text: m.EDGE_INSTANCES_PAGE_TITLE, link: EDGE_INSTANCES_PATH, type: "action" },
					// SHIELD: identity-aware access — the providers Edge sign-in uses.
					{ icon: <KeyRound className={ICON} />, text: m.IDP_NAV, link: "/security/identity-providers", type: "action" },
					// SHIELD: uploads — blocked and flagged uploads, upload policy and deep scan.
					{ icon: <FileUp className={ICON} />, text: m.UPLOADS_NAV, link: "/security/uploads", type: "action" },
					// SHIELD: red team — simulated AI attackers against the organization's own apps.
					{ icon: <Crosshair className={ICON} />, text: m.RT_NAV, link: RED_TEAM_PATH, type: "action" },
					// SHIELD: RASP decision queue — monitor-mode reports a person decides.
					{ icon: <Gavel className={ICON} />, text: m.RASP_QUEUE_NAV, link: "/compliance/rasp-decisions", type: "action" },
				],
			},
			// SHIELD: Shield360 Bot Check — a tool of its own: analytics and sites (the CAPTCHA alternative).
			{ icon: <ScanFace className={ICON} />, text: m.NAV_BOT_CHECK, link: BOT_CHECK_PATH, type: "action" },
			// SHIELD: security consolidation — Policies, Detection rules and OpenShell are tabs of Application security → Rules (no hub of their own).
			// The old Detect slot.
			...getEnterpriseSidebarItems("detect", ICON),
		],
	},
	{
		// The AI agents and apps: who they are, what they may reach, how they are
		// tested, and the prompts and memory they run on.
		id: "agents",
		title: m.NAV_GROUP_AI_AGENTS,
		defaultCollapsed: true,
		type: "section",
		icon: <Bot className={ICON} />,
		children: [
			{
				icon: <Bot className={ICON} />,
				text: m.NAV_V2_APPS_AND_AGENTS,
				tabText: m.NAV_TAB_ALL_APPS_AGENTS,
				link: "/agents",
				type: "action",
				children: [
					{ icon: <Plug className={ICON} />, text: m.NAV_V2_AGENT_ACCESS, link: "/agent-access", type: "action" },
					// SHIELD: agent authorization — one permission model per agent.
					{ icon: <UserCog className={ICON} />, text: m.AGENT_AUTHZ_NAV, link: "/agent-authorization", type: "action" },
					// SHIELD: MCP — the servers and tools agents reach.
					{ icon: <Waypoints className={ICON} />, text: m.MCP_NAV, link: "/mcp", type: "action" },
					// SHIELD: agent data gateway.
					{ icon: <DatabaseZap className={ICON} />, text: m.DATA_GATEWAY_NAV, link: "/compliance/data-dictionary", type: "action" },
					{ icon: <FolderLock className={ICON} />, text: m.FEATURE_DOCUMENTS, link: "/documents", type: "action", hiddenInDemo: true },
					// SHIELD: GitHub Copilot usage — a tab beside the coding agents.
					{ icon: <CopilotIcon className={ICON} />, text: m.COPILOT_PAGE_TITLE, link: "/coding-agents/copilot", type: "action" },
				],
			},
			{
				icon: <MonitorCog className={ICON} />,
				text: m.NAV_HUB_TESTING,
				tabText: m.FEATURE_EVALS,
				link: "/evaluations",
				type: "action",
				settingsLink: "/settings/ai-providers",
				children: [
					{ icon: <FlaskConical className={ICON} />, text: m.FEATURE_AGENT_TESTS, link: "/agent-tests", type: "action", hiddenInDemo: true },
				],
			},
			{
				icon: <Component className={ICON} />,
				text: m.NAV_HUB_PROMPTS_MEMORY,
				tabText: m.SIDEBAR_PROMPT_HUB,
				link: "/prompt-hub",
				type: "action",
				children: [
					{ icon: <BookOpen className={ICON} />, text: m.SIDEBAR_CONTEXTS, link: "/context", type: "action" },
					// SHIELD: the playground, where prompts are tried, is a Prompts tab.
					{ icon: <MonitorPlay className={ICON} />, text: m.SIDEBAR_OPENGROUND, link: "/openground", type: "action" },
					{ icon: <BrainCircuit className={ICON} />, text: m.FEATURE_MEMORY, link: "/memory", type: "action" },
					{ icon: <BookKey className={ICON} />, text: m.SIDEBAR_VAULT, link: "/vault", type: "action", hiddenInDemo: true },
				],
			},
			...getEnterpriseSidebarItems("developer", ICON),
		],
	},
	{
		id: "cost",
		title: m.NAV_GROUP_COST,
		defaultCollapsed: true,
		type: "section",
		icon: <Wallet className={ICON} />,
		children: [
			{
				icon: <CircleDollarSign className={ICON} />,
				text: m.NAV_TAB_COSTS,
				link: "/costs",
				type: "action",
				settingsLink: "/costs?tab=configuration",
				// The Costs page has its own tabs; the command palette reaches each.
				shortcuts: [
					{ text: m.NAV_V2_COST_BY_APP, link: "/costs?tab=apps" },
					// SHIELD: cost and margin per end customer.
					{ text: m.NAV_V2_COST_BY_CUSTOMER, link: "/costs?tab=customers" },
					{ text: m.NAV_V2_BUDGETS, link: "/costs?tab=budgets" },
					// SHIELD: code cost — tabs of Costs, found from the palette.
					{ text: m.NAV_V2_COMPUTE_COST, link: "/costs?tab=compute" },
					{ text: m.COSTS_TAB_CODE, link: "/costs?tab=code" },
					{ text: m.NAV_V2_SUBSCRIPTIONS, link: "/costs?tab=subscriptions" },
					{ text: m.NAV_V2_VENDOR_KEYS, link: "/costs?tab=keys" },
					{ text: m.NAV_V2_RECONCILIATION, link: "/costs?tab=reconcile" },
					{ text: m.NAV_V2_PRICING_MODELS, link: "/costs?tab=models" },
					{ text: m.NAV_SHORTCUT_COST_CONFIGURATION, link: "/costs?tab=configuration" },
				],
			},
			// SHIELD: Finance — the CFO's overview, with what the spend buys as tabs.
			{
				icon: <Landmark className={ICON} />,
				text: m.NAV_HUB_FINANCE_ADOPTION,
				tabText: m.FINANCE_TITLE,
				link: "/finance",
				type: "action",
				children: [
					// SHIELD: adoption & ROI — what the spend buys.
					{ icon: <Users className={ICON} />, text: m.ADOPTION_TITLE, link: "/adoption", type: "action" },
					{ icon: <GitCompareArrows className={ICON} />, text: m.NAV_V2_AI_CODE, link: "/ai-code", type: "action" },
					// SHIELD: the AI spend & risk report.
					{ icon: <FileText className={ICON} />, text: m.AI_SPEND_RISK_UI_NAV, link: "/reports", type: "action" },
				],
			},
			...getEnterpriseSidebarItems("spend", ICON),
			// SHIELD: entity cost guardrails — AI Controls, Budgets and Cost drill-down as first-class pages.
			{ icon: <Gauge className={ICON} />, text: m.NAV_AI_CONTROLS, link: "/costs/ai-controls", type: "action", workspaceOnly: true },
			{ icon: <Gauge className={ICON} />, text: m.NAV_BUDGETS, link: "/costs/budgets", type: "action", workspaceOnly: true },
			{ icon: <Gauge className={ICON} />, text: m.NAV_COST_DRILL, link: "/costs/drill-down", type: "action", workspaceOnly: true },
			{ icon: <Landmark className={ICON} />, text: m.NAV_CHARGEBACK, link: "/finance/chargeback", type: "action", workspaceOnly: true },
			{ icon: <SquareFunction className={ICON} />, text: m.QE_NAV, link: "/finance/query", type: "action", workspaceOnly: true },
			{ icon: <LayoutDashboard className={ICON} />, text: m.QD_NAV, link: "/finance/dashboards", type: "action", workspaceOnly: true },
		],
	},
	{
		// What AI is in use, the frameworks and risks it is governed by, and the
		// audits and records that prove it.
		id: "governance",
		title: m.NAV_GROUP_GOVERNANCE,
		defaultCollapsed: true,
		type: "section",
		icon: <ClipboardCheck className={ICON} />,
		children: [
			{
				icon: <ClipboardList className={ICON} />,
				text: m.NAV_HUB_AI_INVENTORY_USAGE,
				// SHIELD: NAIC AI system register — the register and its risk tiering are tabs.
				tabText: m.NAV_TAB_AI_INVENTORY_REGISTER,
				link: "/compliance/ai-inventory",
				activePaths: ["/compliance/ai-inventory/asset"],
				type: "action",
				settingsLink: "/settings/collection",
				children: [
					{ icon: <Scale className={ICON} />, text: m.NAV_TAB_RISK_TIERING, link: "/compliance/ai-inventory/risk-tiering", type: "action" },
					// The Visibility page — AI in use, and what is outside the approved list.
					{ icon: <Radar className={ICON} />, text: m.NAV_HUB_AI_USAGE, link: "/visibility", type: "action" },
					{
						icon: <User className={ICON} />,
						text: m.SIDEBAR_PEOPLE,
						link: "/visibility/people",
						type: "action",
						activePaths: ["/visibility/person"],
					},
					{
						icon: <Laptop className={ICON} />,
						text: m.SIDEBAR_COMPUTERS,
						link: "/visibility/computers",
						type: "action",
						activePaths: ["/visibility/computer"],
					},
					// SHIELD: AI account identity — personal versus company AI accounts.
					{ icon: <UserX className={ICON} />, text: m.AI_ACCOUNTS_NAV, link: "/visibility/ai-accounts", type: "action" },
					// SHIELD: enforcement coverage — which enforcement points report in.
					{ icon: <ShieldCheck className={ICON} />, text: m.COVERAGE_NAV, link: "/visibility/coverage", type: "action" },
					{ icon: <FileSearch className={ICON} />, text: m.NAV_TAB_SENSITIVE_DATA, link: "/sensitive-data", type: "action" },
					{ icon: <ScanSearch className={ICON} />, text: m.NAV_V2_SCANS, link: "/scanner", type: "action", hiddenInDemo: true },
				],
			},
			// The frameworks an organization is measured against, and the risks behind them.
			{
				icon: <ClipboardCheck className={ICON} />,
				text: m.NAV_HUB_FRAMEWORKS_RISK,
				tabText: m.NAV_TAB_OVERVIEW,
				link: "/compliance",
				type: "action",
				children: [
					{ icon: <ClipboardCheck className={ICON} />, text: m.NAV_V2_FRAMEWORK_CONTROLS, link: "/compliance/controls", type: "action" },
					// SHIELD: compliance per app — each SDK app's compliance, its controls and its evidence package.
					{ icon: <AppWindow className={ICON} />, text: m.NAV_TAB_APP_COMPLIANCE, link: "/compliance/apps", type: "action" },
					// SHIELD: EU AI Act (Regulation (EU) 2024/1689) — Articles, roles, systems, incidents and literacy.
					{ icon: <Landmark className={ICON} />, text: m.SIDEBAR_EU_AI_ACT, link: "/compliance/eu-ai-act", type: "action" },
					// SHIELD: NAIC AIS Program (Exhibit B).
					{ icon: <BookOpenCheck className={ICON} />, text: m.SIDEBAR_AIS_PROGRAM, link: "/compliance/ais-program", type: "action" },
					{ icon: <Grid3x3 className={ICON} />, text: m.SIDEBAR_RISK_REGISTER, link: "/compliance/risk-register", type: "action" },
					// SHIELD: AI system impact assessments (ISO/IEC 42001 A.5.2–A.5.5).
					{ icon: <Scale className={ICON} />, text: m.SIDEBAR_IMPACT_ASSESSMENTS, link: "/compliance/impact-assessments", type: "action" },
					// SHIELD: model testing and oversight (NAIC Exhibit C 10–14, Exhibit B 3j).
					{ icon: <TestTubes className={ICON} />, text: m.SIDEBAR_MODEL_TESTING, link: "/compliance/model-testing", type: "action" },
					// SHIELD: third-party vendor oversight — due diligence, contracts and the procurement standard.
					{ icon: <Handshake className={ICON} />, text: m.VENDORS_NAV, link: "/compliance/vendors", type: "action" },
					// SHIELD: AI intake.
					{ icon: <FilePlus2 className={ICON} />, text: m.SIDEBAR_AI_REQUESTS, link: "/compliance/ai-requests", type: "action" },
				],
			},
			// Findings, the audits and reviews that raise them, approved changes, and what is held.
			{
				icon: <SearchCheck className={ICON} />,
				text: m.NAV_HUB_AUDIT_RECORDS,
				// SHIELD: findings (nonconformities) and corrective actions.
				tabText: m.SIDEBAR_FINDINGS,
				link: "/compliance/findings",
				type: "action",
				children: [
					// SHIELD: internal audits (clause 9.2) and management reviews (clause 9.3).
					{ icon: <SearchCheck className={ICON} />, text: m.SIDEBAR_INTERNAL_AUDITS, link: "/compliance/internal-audits", type: "action" },
					{ icon: <Presentation className={ICON} />, text: m.SIDEBAR_MANAGEMENT_REVIEW, link: "/compliance/management-review", type: "action" },
					// SHIELD: change control — policy changes waiting for approval.
					{ icon: <GitPullRequest className={ICON} />, text: m.CHANGE_CONTROL_NAV, link: "/compliance/change-control", type: "action" },
					// SHIELD: transports — releases of prompts, models and policy between environments.
					{ icon: <Truck className={ICON} />, text: m.SIDEBAR_TRANSPORTS, link: "/compliance/transports", type: "action" },
					{ icon: <Gavel className={ICON} />, text: m.SIDEBAR_LEGAL_HOLDS, link: "/compliance/legal-holds", type: "action", hiddenInDemo: true },
					// SHIELD: eDiscovery — cases built on legal holds.
					{ icon: <FolderSearch className={ICON} />, text: m.SIDEBAR_EDISCOVERY, link: "/compliance/ediscovery", type: "action", hiddenInDemo: true },
					// SHIELD: data lineage and the classification catalog.
					{ icon: <Workflow className={ICON} />, text: m.DATA_LINEAGE_NAV, link: "/compliance/data-lineage", type: "action" },
					// SHIELD: dataset registry.
					{ icon: <Library className={ICON} />, text: m.DATASETS_NAV, link: "/compliance/datasets", type: "action" },
				],
			},
			// The old Discover and Govern slots.
			...getEnterpriseSidebarItems("discover", ICON),
			...getEnterpriseSidebarItems("govern", ICON),
			{ icon: <SquareFunction className={ICON} />, text: m.QE_NAV, link: "/compliance/query", type: "action", workspaceOnly: true },
			{ icon: <LayoutDashboard className={ICON} />, text: m.QD_NAV, link: "/compliance/dashboards", type: "action", workspaceOnly: true },
		],
	},
	{
		// One sidebar link to /settings, under Manage; the entries below are that page's own menu.
		id: "settings",
		title: m.SIDEBAR_SETTINGS,
		heading: m.NAV_GROUP_MANAGE,
		type: "section",
		page: "/settings",
		icon: <SettingsIcon className={ICON} />,
		groups: [
			{
				title: m.NAV_SETTINGS_ORGANISATION,
				children: [
					{ icon: <Building2 className={ICON} />, text: m.ORGANISATION, link: "/organisation", type: "action" },
					{ icon: <FolderKanban className={ICON} />, text: m.SIDEBAR_PROJECTS, link: "/organisation/projects", type: "action" },
					// SHIELD: SAML single sign-on and SCIM provisioning.
					{ icon: <ShieldCheck className={ICON} />, text: m.SSO_NAV, link: "/organisation/security", type: "action", hiddenInDemo: true },
					{ icon: <Users className={ICON} />, text: m.SETTINGS_TEAM, link: "/settings/team", type: "action", cloudOnly: true, hiddenInDemo: true },
					{ icon: <CreditCard className={ICON} />, text: m.NAV_V2_BILLING, link: "/settings/billing", type: "action", cloudOnly: true, hiddenInDemo: true },
					{ icon: <BadgeCheck className={ICON} />, text: m.LICENSE_NAV, link: "/settings/license", type: "action", licenseOnly: true },
					// SHIELD: usage true-up — the numbers behind the quarterly true-up.
					{ icon: <Scale className={ICON} />, text: m.TRUE_UP_NAV, link: "/settings/true-up", type: "action", billedOnly: true, hiddenInDemo: true },
					// SHIELD: managed services — let a monitoring provider in.
					{ icon: <Handshake className={ICON} />, text: m.MANAGED_SETTINGS_NAV, link: "/settings/managed-service", type: "action", hiddenInDemo: true },
					// SHIELD: MSP partner — manage client organisations centrally.
					{ icon: <Building2 className={ICON} />, text: m.PARTNER_NAV, link: "/partner", type: "action", hiddenInDemo: true },
				],
			},
			{
				title: m.NAV_SETTINGS_DATA,
				children: [
					{ icon: <SlidersHorizontal className={ICON} />, text: m.NAV_V2_DEPLOYMENT, link: "/settings/collection", type: "action" },
					{ icon: <Archive className={ICON} />, text: m.DATA_RETENTION_NAV, link: "/settings/data-retention", type: "action" },
					// SHIELD: spam filters — drop noisy telemetry before it is stored.
					{ icon: <Filter className={ICON} />, text: m.SPAM_FILTER_NAV, link: "/settings/spam-filters", type: "action" },
					// SHIELD: AI account identity — approved organisations and email capture.
					{ icon: <Contact className={ICON} />, text: m.AI_ACCOUNTS_SETTINGS_NAV, link: "/settings/ai-accounts", type: "action" },
					// SHIELD: email safety — the Outlook add-in's checks and what each opt-in sends where.
					{ icon: <MailWarning className={ICON} />, text: m.ESS_NAV, link: "/settings/email-safety", type: "action" },
					// SHIELD: OTel collectors — collector configuration, for platform administrators.
					{ icon: <OpenTelemetrySvg className={ICON} />, text: m.NAV_V2_OTEL_COLLECTORS, link: "/fleet-hub", type: "action", hiddenInDemo: true, cloudPlatformAdminOnly: true },
				],
			},
			{
				title: m.NAV_SETTINGS_INTEGRATIONS,
				children: [
					{ icon: <Cable className={ICON} />, text: m.SIDEBAR_CONNECTORS, link: "/connectors", type: "action" },
					{ icon: <Sparkles className={ICON} />, text: m.AI_PROVIDERS_NAV, link: "/settings/ai-providers", type: "action" },
					{ icon: <RadioTower className={ICON} />, text: m.SIEM_NAV, link: "/settings/integrations/siem", type: "action", hiddenInDemo: true },
					// SHIELD: external firewalls.
					{ icon: <ShieldBan className={ICON} />, text: m.EXTFW_NAV, link: "/settings/integrations/firewalls", type: "action", hiddenInDemo: true },
					{ icon: <Sparkles className={ICON} />, text: m.SIDEBAR_ANALYST_SETTINGS, link: "/settings/analyst", type: "action" },
					// Where v1 put enterprise "configuration" items.
					...getEnterpriseSidebarItems("configuration", ICON),
				],
			},
			{
				title: m.NAV_SETTINGS_DEVELOPER,
				children: [
					{ icon: <Key className={ICON} />, text: m.NAV_V2_API_KEYS, link: "/settings/api-keys", type: "action" },
					// SHIELD: browser monitoring — public keys for the Web SDK.
					{ icon: <KeyRound className={ICON} />, text: m.BROWSER_KEYS_TITLE, link: "/settings/browser-keys", type: "action" },
					{ icon: <BookOpen className={ICON} />, text: m.NAV_V2_API_REFERENCE, link: "/openapi-spec", type: "action" },
				],
			},
			{
				title: m.NAV_SETTINGS_PERSONAL,
				children: [
					{ icon: <User className={ICON} />, text: m.NAV_V2_PROFILE, link: "/settings/profile", type: "action" },
					...getEnterpriseSidebarItems("settings", ICON),
				],
			},
			{
				// SHIELD: super admin — the hosted SaaS's own tools, for platform
				// administrators (SHIELD360_PLATFORM_ADMIN_USER_IDS) only; empty, and so
				// hidden, for everyone else. The routes enforce it.
				title: m.NAV_SETTINGS_SUPER_ADMIN,
				children: [
					{ icon: <FileKey2 className={ICON} />, text: m.LICENSE_ISSUER_NAV, link: "/settings/super-admin/licenses", type: "action", cloudOnly: true, platformAdminOnly: true },
					// SHIELD: customer portal — its customers and their support tickets.
					{ icon: <Building2 className={ICON} />, text: m.PORTAL_ADMIN_CUSTOMERS_NAV, link: "/settings/super-admin/portal-customers", type: "action", cloudOnly: true, platformAdminOnly: true },
					{ icon: <LifeBuoy className={ICON} />, text: m.PORTAL_ADMIN_SUPPORT_NAV, link: "/settings/super-admin/support", type: "action", cloudOnly: true, platformAdminOnly: true },
					// SHIELD: trust center — Shield360's own public trust page.
					{ icon: <ShieldCheck className={ICON} />, text: m.TRUST_ADMIN_NAV, link: "/settings/super-admin/trust-center", type: "action", cloudOnly: true, platformAdminOnly: true },
				],
			},
		],
	},
];

export const SIDEBAR_ITEMS_V2: SidebarItemProps[] = [
	...SIDEBAR_GROUPS_V2,
	{
		text: m.SIDEBAR_DOCUMENTATION,
		link: "https://docs.shield360.ai/",
		target: "_blank",
		icon: <BookText className={ICON} />,
		type: "action",
	},
];
