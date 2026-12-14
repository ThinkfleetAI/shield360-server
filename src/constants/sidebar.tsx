import OpenTelemetrySvg from "@/components/svg/opentelemetry";
import { CopilotIcon } from "@/components/svg/coding-agents";
import { getEnterpriseSidebarItems } from "@/features/sidebar";
import getMessage from "@/constants/messages";
import { SidebarItemProps } from "@/types/sidebar";
import {
	// SHIELD: feature flags.
	ToggleRight,
	Boxes,
	Plug,
	Activity,
	Bell,
	BookKey,
	BookOpen,
	// SHIELD: NAIC AIS Program.
	BookOpenCheck,
	FolderLock,
	BookText,
	Bot,
	// SHIELD: NVIDIA OpenShell sandbox decisions.
	CodeXml,
	Gauge,
	BrainCircuit,
	Building2,
	Handshake,
	Cable,
	CircleDollarSign,
	Component,
	FolderKanban,
	Gavel,
	FolderSearch,
	Key,
	Laptop,
	LayoutDashboard,
	MonitorCog,
	MonitorPlay,
	FileSearch,
	Radar,
	ScanSearch,
	ScrollText,
	SettingsIcon,
	ShieldCheck,
	ShieldAlert,
	ListChecks,
	// SHIELD: change control.
	GitPullRequest,
	SlidersHorizontal,
	User,
	Users,
	CreditCard,
	GitCompareArrows,
	BadgeCheck,
	Briefcase,
	Landmark,
	RadioTower,
	// SHIELD: external firewalls.
	ShieldBan,
	FlaskConical,
	// SHIELD: model testing and oversight.
	TestTubes,
	ClipboardList,
	ClipboardCheck,
	ClipboardX,
	// SHIELD: AI intake.
	FilePlus2,
	// SHIELD: impact assessments.
	Scale,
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
	Grid3x3,
	Network,
	Sparkles,
	Archive,
	Footprints,
	UserX,
	Contact,
	Truck,
	MessagesSquare,
	// SHIELD: the AI spend & risk report.
	FileText,
	// SHIELD: compliance per app.
	AppWindow,
	Fingerprint,
	Mail,
} from "lucide-react";

export const ICON_CLASSES = "shrink-0 size-4";

const m = getMessage();

export const SIDEBAR_ITEMS: SidebarItemProps[] = [
	// SHIELD: landing — no Home entry: Home is gone; "/" opens the Security command center.
	{
		icon: <LayoutDashboard className={ICON_CLASSES} />,
		text: m.SIDEBAR_DASHBOARDS,
		link: "/dashboards",
		type: "action",
	},
	// SHIELD: Monitor and Develop are top-level sections rather than groups in one "Apps" panel.
	{
		title: m.SIDEBAR_MONITOR,
		type: "section",
		icon: <Gauge className={ICON_CLASSES} />,
		children: [
			{
				icon: <Activity className={ICON_CLASSES} />,
				text: m.SIDEBAR_TELEMETRY,
				// SHIELD: unified explore — /telemetry redirects here.
				link: "/explore",
				type: "action",
			},
			// SHIELD: feature flags.
			{
				icon: <ToggleRight className={ICON_CLASSES} />,
				text: m.SIDEBAR_FEATURE_FLAGS,
				link: "/feature-flags",
				type: "action",
			},
			...getEnterpriseSidebarItems("monitoring", ICON_CLASSES),
			{
				icon: <Radar className={ICON_CLASSES} />,
				text: m.VISIBILITY_TITLE,
				link: "/visibility",
				type: "action",
				children: [
					{
						icon: <User className={ICON_CLASSES} />,
						text: m.SIDEBAR_PEOPLE,
						link: "/visibility/people",
						type: "action",
						activePaths: ["/visibility/person"],
					},
					{
						icon: <Laptop className={ICON_CLASSES} />,
						text: m.SIDEBAR_COMPUTERS,
						link: "/visibility/computers",
						type: "action",
						activePaths: ["/visibility/computer"],
					},
					// SHIELD: AI account identity — personal versus company AI accounts.
					{
						icon: <UserX className={ICON_CLASSES} />,
						text: m.AI_ACCOUNTS_NAV,
						link: "/visibility/ai-accounts",
						type: "action",
					},
					// SHIELD: enforcement coverage — which enforcement points report in.
					{
						icon: <ShieldCheck className={ICON_CLASSES} />,
						text: m.COVERAGE_NAV,
						link: "/visibility/coverage",
						type: "action",
					},
				],
			},
			{
				icon: <Bot className={ICON_CLASSES} />,
				text: m.SIDEBAR_AGENTS,
				link: "/agents",
				type: "action",
			},
			// SHIELD: GitHub Copilot usage — beside the agents, with the other coding-agent pages.
			{
				icon: <CopilotIcon className={ICON_CLASSES} />,
				text: m.COPILOT_PAGE_TITLE,
				link: "/coding-agents/copilot",
				type: "action",
			},
			// SHIELD: activity provenance — one record per action an AI agent took.
			{
				icon: <Footprints className={ICON_CLASSES} />,
				text: m.PROVENANCE_NAV,
				link: "/activity-provenance",
				hiddenInDemo: true,
				type: "action",
			},
			// SHIELD: every agent in the organisation and what it is talking to, live.
			{
				icon: <Network className={ICON_CLASSES} />,
				text: m.LIVE_TRAFFIC_TITLE,
				link: "/traffic",
				type: "action",
			},
			{
				icon: <MonitorCog className={ICON_CLASSES} />,
				text: m.FEATURE_EVALS,
				link: "/evaluations",
				type: "action",
			},
			{
				icon: <FlaskConical className={ICON_CLASSES} />,
				text: m.FEATURE_AGENT_TESTS,
				link: "/agent-tests",
				hiddenInDemo: true,
				type: "action",
			},
			{
				icon: <CircleDollarSign className={ICON_CLASSES} />,
				text: m.COSTS_TITLE,
				link: "/costs",
				type: "action",
			},
			// SHIELD: Finance — the CFO's overview of AI spend.
			{
				icon: <Landmark className={ICON_CLASSES} />,
				text: m.FINANCE_TITLE,
				link: "/finance",
				type: "action",
			},
			{
				icon: <Briefcase className={ICON_CLASSES} />,
				text: m.EXECUTIVE_TITLE,
				link: "/executive",
				type: "action",
			},
			// SHIELD: adoption & ROI — drilled into from Executive.
			{
				icon: <Users className={ICON_CLASSES} />,
				text: m.ADOPTION_TITLE,
				link: "/adoption",
				type: "action",
			},
			// SHIELD: the AI spend & risk report.
			{
				icon: <FileText className={ICON_CLASSES} />,
				text: m.AI_SPEND_RISK_UI_NAV,
				link: "/reports",
				type: "action",
			},
			{
				icon: <OpenTelemetrySvg className={ICON_CLASSES} />,
				text: m.SIDEBAR_FLEET_HUB,
				link: "/fleet-hub",
				type: "action",
				// SHIELD: demo — no live collectors to list.
				hiddenInDemo: true,
				// SHIELD: security — in the cloud these are Shield360's own collectors.
				cloudPlatformAdminOnly: true,
			},
			// SHIELD: alerts inbox, with its rules and channels.
			{
				icon: <Bell className={ICON_CLASSES} />,
				text: m.ALERTS_TITLE,
				link: "/alerts",
				type: "action",
				children: [
					{
						icon: <SlidersHorizontal className={ICON_CLASSES} />,
						text: m.ALERTS_TAB_RULES,
						link: "/alerts/rules",
						type: "action",
					},
					{
						icon: <Cable className={ICON_CLASSES} />,
						text: m.ALERTS_TAB_CHANNELS,
						link: "/alerts/channels",
						type: "action",
					},
				],
			},
			// SHIELD: the AI analyst's findings — alert investigations and, later, its own checks.
			{
				icon: <Sparkles className={ICON_CLASSES} />,
				text: m.SIDEBAR_ANALYST_FINDINGS,
				link: "/analyst/findings",
				type: "action",
			},
			// SHIELD: account behavioral monitoring and compromise detection.
			{
				icon: <Fingerprint className={ICON_CLASSES} />,
				text: m.ACCOUNT_PROTECTION_TITLE,
				link: "/account-protection",
				type: "action",
				activePaths: ["/account-protection"],
			},
			// SHIELD: org-wide email scanning for phishing, BEC, and social engineering.
			{
				icon: <Mail className={ICON_CLASSES} />,
				text: m.EMAIL_SECURITY_TITLE,
				link: "/email-security",
				type: "action",
				activePaths: ["/email-security"],
			},
			// SHIELD: security cases — worked cases, the reviewer queue and insider-risk templates.
			{
				icon: <Briefcase className={ICON_CLASSES} />,
				text: m.SIDEBAR_CASES,
				link: "/cases",
				type: "action",
				children: [
					{
						icon: <ListChecks className={ICON_CLASSES} />,
						text: m.SIDEBAR_REVIEW_QUEUE,
						link: "/cases/review",
						type: "action",
					},
					{
						icon: <UserX className={ICON_CLASSES} />,
						text: m.SIDEBAR_INSIDER_RISK,
						link: "/cases/insider-risk",
						type: "action",
					},
				],
			},
		],
	},
	{
		title: m.SIDEBAR_DEVELOP,
		type: "section",
		icon: <CodeXml className={ICON_CLASSES} />,
		children: [
			{
				icon: <Component className={ICON_CLASSES} />,
				text: m.SIDEBAR_PROMPT_HUB,
				link: "/prompt-hub",
				type: "action",
			},
			{
				icon: <BookKey className={ICON_CLASSES} />,
				text: m.SIDEBAR_VAULT,
				link: "/vault",
				hiddenInDemo: true,
				type: "action",
			},
			{
				icon: <BookOpen className={ICON_CLASSES} />,
				text: m.SIDEBAR_CONTEXTS,
				link: "/context",
				type: "action",
			},
			{
				icon: <FolderLock className={ICON_CLASSES} />,
				text: m.FEATURE_DOCUMENTS,
				link: "/documents",
				hiddenInDemo: true,
				type: "action",
			},
			{
				icon: <Plug className={ICON_CLASSES} />,
				text: m.FEATURE_AGENT_ACCESS,
				link: "/agent-access",
				type: "action",
			},
			{
				// SHIELD: agent authorization — one permission model per agent.
				icon: <UserCog className={ICON_CLASSES} />,
				text: m.AGENT_AUTHZ_NAV,
				link: "/agent-authorization",
				type: "action",
			},
			{
				icon: <BrainCircuit className={ICON_CLASSES} />,
				text: m.FEATURE_MEMORY,
				link: "/memory",
				type: "action",
			},
			{
				icon: <ScanSearch className={ICON_CLASSES} />,
				text: m.FEATURE_SCANNER,
				link: "/scanner",
				hiddenInDemo: true,
				type: "action",
			},
			{
				icon: <FileSearch className={ICON_CLASSES} />,
				text: m.FEATURE_SENSITIVE_DATA,
				link: "/sensitive-data",
				type: "action",
			},
			{
				icon: <GitCompareArrows className={ICON_CLASSES} />,
				text: m.FEATURE_AI_CODE,
				link: "/ai-code",
				type: "action",
			},
			{
				icon: <SlidersHorizontal className={ICON_CLASSES} />,
				text: m.SIDEBAR_RULE_ENGINE,
				link: "/rule-engine",
				hiddenInDemo: true,
				type: "action",
			},
			{
				icon: <MonitorPlay className={ICON_CLASSES} />,
				text: m.SIDEBAR_OPENGROUND,
				link: "/openground",
				type: "action",
			},
		],
	},
	{
		title: m.SIDEBAR_COMPLIANCE,
		type: "section",
		collapsible: true,
		icon: <ShieldCheck className={ICON_CLASSES} />,
		children: [
			{
				icon: <LayoutDashboard className={ICON_CLASSES} />,
				text: m.SIDEBAR_COMPLIANCE_OVERVIEW,
				link: "/compliance",
				type: "action",
			},
			{
				// SHIELD: the AI inventory — every AI tool, model, agent, vendor and key in use.
				icon: <ClipboardList className={ICON_CLASSES} />,
				text: m.SIDEBAR_AI_INVENTORY,
				link: "/compliance/ai-inventory",
				activePaths: ["/compliance/ai-inventory/asset"],
				type: "action",
			},
			{
				// SHIELD: control status by framework, backed by observed evidence.
				icon: <ClipboardCheck className={ICON_CLASSES} />,
				text: m.SIDEBAR_CONTROLS,
				link: "/compliance/controls",
				type: "action",
			},
			{
				// SHIELD: compliance per app — each SDK app's compliance, its controls and its evidence package.
				icon: <AppWindow className={ICON_CLASSES} />,
				text: m.NAV_TAB_APP_COMPLIANCE,
				link: "/compliance/apps",
				type: "action",
			},
			{
				// SHIELD: EU AI Act (Regulation (EU) 2024/1689) — Articles, roles, systems, incidents and literacy.
				icon: <Landmark className={ICON_CLASSES} />,
				text: m.SIDEBAR_EU_AI_ACT,
				link: "/compliance/eu-ai-act",
				type: "action",
			},
			{
				// SHIELD: AI system impact assessments (ISO/IEC 42001 A.5.2–A.5.5).
				icon: <Scale className={ICON_CLASSES} />,
				text: m.SIDEBAR_IMPACT_ASSESSMENTS,
				link: "/compliance/impact-assessments",
				type: "action",
			},
			{
				// SHIELD: third-party vendor oversight — due diligence, contracts and the procurement standard.
				icon: <Handshake className={ICON_CLASSES} />,
				text: m.VENDORS_NAV,
				link: "/compliance/vendors",
				type: "action",
			},
			{
				// SHIELD: model testing and oversight (NAIC Exhibit C 10–14, Exhibit B 3j).
				icon: <TestTubes className={ICON_CLASSES} />,
				text: m.SIDEBAR_MODEL_TESTING,
				link: "/compliance/model-testing",
				type: "action",
			},
			{
				// SHIELD: agent data gateway — data dictionary and authorizations.
				icon: <DatabaseZap className={ICON_CLASSES} />,
				text: m.DATA_GATEWAY_NAV,
				link: "/compliance/data-dictionary",
				type: "action",
			},
			{
				// SHIELD: data lineage and the classification catalog.
				icon: <Workflow className={ICON_CLASSES} />,
				text: m.DATA_LINEAGE_NAV,
				link: "/compliance/data-lineage",
				type: "action",
			},
			{
				// SHIELD: dataset registry — the datasets that train, evaluate or ground AI systems.
				icon: <Library className={ICON_CLASSES} />,
				text: m.DATASETS_NAV,
				link: "/compliance/datasets",
				type: "action",
			},
			{
				// SHIELD: findings (nonconformities) and corrective actions.
				icon: <ClipboardX className={ICON_CLASSES} />,
				text: m.SIDEBAR_FINDINGS,
				link: "/compliance/findings",
				type: "action",
			},
			{
				// SHIELD: AI intake.
				icon: <FilePlus2 className={ICON_CLASSES} />,
				text: m.SIDEBAR_AI_REQUESTS,
				link: "/compliance/ai-requests",
				type: "action",
			},
			{
				// SHIELD: transports — releases of prompts, models and policy between environments.
				icon: <Truck className={ICON_CLASSES} />,
				text: m.SIDEBAR_TRANSPORTS,
				link: "/compliance/transports",
				type: "action",
			},
			{
				// SHIELD: internal audits (ISO/IEC 42001 clause 9.2).
				icon: <SearchCheck className={ICON_CLASSES} />,
				text: m.SIDEBAR_INTERNAL_AUDITS,
				link: "/compliance/internal-audits",
				type: "action",
			},
			{
				// SHIELD: management reviews (ISO/IEC 42001 clause 9.3).
				icon: <Presentation className={ICON_CLASSES} />,
				text: m.SIDEBAR_MANAGEMENT_REVIEW,
				link: "/compliance/management-review",
				type: "action",
			},
			{
				// SHIELD: NAIC AIS Program (Exhibit B).
				icon: <BookOpenCheck className={ICON_CLASSES} />,
				text: m.SIDEBAR_AIS_PROGRAM,
				link: "/compliance/ais-program",
				type: "action",
			},
			{
				// SHIELD: the AI risk register — risks raised from what was observed, and their treatment.
				icon: <Grid3x3 className={ICON_CLASSES} />,
				text: m.SIDEBAR_RISK_REGISTER,
				link: "/compliance/risk-register",
				type: "action",
			},
			{
				icon: <ShieldCheck className={ICON_CLASSES} />,
				text: m.SIDEBAR_DATA_PROTECTION,
				link: "/compliance/data-protection",
				type: "action",
			},
			{
				// SHIELD: prompt-injection detections.
				icon: <ShieldAlert className={ICON_CLASSES} />,
				text: getMessage().SIDEBAR_PROMPT_INJECTION,
				link: "/compliance/prompt-injection",
				type: "action",
			},
			{
				// SHIELD: NVIDIA OpenShell — agent sandboxes' policy decisions.
				icon: <Boxes className={ICON_CLASSES} />,
				text: getMessage().NAV_V2_SANDBOX_DECISIONS,
				link: "/compliance/sandbox-decisions",
				type: "action",
			},
			{
				// SHIELD: sequence policies and their violations.
				icon: <ListChecks className={ICON_CLASSES} />,
				text: getMessage().SIDEBAR_SEQUENCE_POLICIES,
				link: "/compliance/policies",
				type: "action",
			},
			{
				// SHIELD: change control — policy changes waiting for approval.
				icon: <GitPullRequest className={ICON_CLASSES} />,
				text: getMessage().CHANGE_CONTROL_NAV,
				link: "/compliance/change-control",
				type: "action",
			},
			{
				// SHIELD: OpenShell enforcement — this environment's policy enforced in OpenShell sandboxes.
				icon: <Boxes className={ICON_CLASSES} />,
				text: getMessage().OPENSHELL_NAV,
				link: "/compliance/openshell",
				type: "action",
			},
			{
				icon: <ScrollText className={ICON_CLASSES} />,
				text: m.SIDEBAR_AUDIT_LOG,
				link: "/compliance/audit-log",
				type: "action",
			},
			{
				// SHIELD: interaction records — every prompt submitted to an AI site.
				icon: <MessagesSquare className={ICON_CLASSES} />,
				text: m.AI_INTERACTIONS_NAV,
				link: "/compliance/ai-interactions",
				type: "action",
			},
			{
				icon: <Gavel className={ICON_CLASSES} />,
				text: m.SIDEBAR_LEGAL_HOLDS,
				link: "/compliance/legal-holds",
				hiddenInDemo: true,
				type: "action",
			},
			{
				// SHIELD: eDiscovery — cases built on legal holds.
				icon: <FolderSearch className={ICON_CLASSES} />,
				text: m.SIDEBAR_EDISCOVERY,
				link: "/compliance/ediscovery",
				hiddenInDemo: true,
				type: "action",
			},
		],
	},
	{
		title: m.SIDEBAR_SETTINGS,
		type: "section",
		collapsible: true,
		icon: <SettingsIcon className={ICON_CLASSES} />,
		children: [
			{
				icon: <Building2 className={ICON_CLASSES} />,
				text: m.ORGANISATION,
				link: "/organisation",
				type: "action",
			},
			{
				icon: <FolderKanban className={ICON_CLASSES} />,
				text: m.SIDEBAR_PROJECTS,
				link: "/organisation/projects",
				type: "action",
			},
			// SHIELD: SAML single sign-on and SCIM provisioning.
			{
				icon: <ShieldCheck className={ICON_CLASSES} />,
				text: m.SSO_NAV,
				link: "/organisation/security",
				type: "action",
				hiddenInDemo: true,
			},
			{
				icon: <User className={ICON_CLASSES} />,
				text: m.USER_PROFILE,
				link: "/settings/profile",
				type: "action",
			},
			{
				icon: <Key className={ICON_CLASSES} />,
				text: m.API_KEYS,
				link: "/settings/api-keys",
				type: "action",
			},
			// SHIELD: install keys, the browser extension and collection policy.
			{
				icon: <SlidersHorizontal className={ICON_CLASSES} />,
				text: m.SETTINGS_COLLECTION_NAV,
				link: "/settings/collection",
				type: "action",
			},
			// SHIELD: data retention — what telemetry content is stored.
			{
				icon: <Archive className={ICON_CLASSES} />,
				text: m.DATA_RETENTION_NAV,
				link: "/settings/data-retention",
				type: "action",
			},
			// SHIELD: AI account identity — approved organisations and email capture.
			{
				icon: <Contact className={ICON_CLASSES} />,
				text: m.AI_ACCOUNTS_SETTINGS_NAV,
				link: "/settings/ai-accounts",
				type: "action",
			},
			// SHIELD: was the Configuration group of the old Apps panel.
			{
				icon: <Cable className={ICON_CLASSES} />,
				text: m.SIDEBAR_CONNECTORS,
				link: "/connectors",
				type: "action",
			},
			...getEnterpriseSidebarItems("configuration", ICON_CLASSES),
			// SHIELD: licensing — self-hosted installs only.
			{
				icon: <BadgeCheck className={ICON_CLASSES} />,
				text: m.LICENSE_NAV,
				link: "/settings/license",
				type: "action",
				licenseOnly: true,
			},
			// SHIELD: the AI analyst — on or off, what it investigates, budgets and pseudonymisation.
			{
				icon: <Sparkles className={ICON_CLASSES} />,
				text: m.SIDEBAR_ANALYST_SETTINGS,
				link: "/settings/analyst",
				type: "action",
			},
			// SHIELD: SIEM and security-tool export.
			{
				icon: <RadioTower className={ICON_CLASSES} />,
				text: m.SIEM_NAV,
				link: "/settings/integrations/siem",
				hiddenInDemo: true,
				type: "action",
			},
			// SHIELD: external firewalls — the cloud firewalls Shield360 writes its blocks to.
			{
				icon: <ShieldBan className={ICON_CLASSES} />,
				text: m.EXTFW_NAV,
				link: "/settings/integrations/firewalls",
				hiddenInDemo: true,
				type: "action",
			},
			{
				icon: <Users className={ICON_CLASSES} />,
				text: m.SETTINGS_TEAM,
				link: "/settings/team",
				type: "action",
				cloudOnly: true,
				// SHIELD: demo — Base316's, and the demo user has no Base316 session.
				hiddenInDemo: true,
			},
			{
				icon: <CreditCard className={ICON_CLASSES} />,
				text: m.SETTINGS_BILLING,
				link: "/settings/billing",
				type: "action",
				cloudOnly: true,
				// SHIELD: demo — Base316's, and the demo user has no Base316 session.
				hiddenInDemo: true,
			},
			{
				icon: <BookOpen className={ICON_CLASSES} />,
				text: m.OPENAPI_SPEC_NAV,
				link: "/openapi-spec",
				type: "action",
			},
		],
	},
	{
		text: m.SIDEBAR_DOCUMENTATION,
		link: "https://docs.shield360.ai/",
		target: "_blank",
		icon: <BookText className={ICON_CLASSES} />,
		type: "action",
	},
];
