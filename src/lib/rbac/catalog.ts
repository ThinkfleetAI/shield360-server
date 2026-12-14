// What a role may allow.
//
// Every permission the application checks is declared here, with the words a
// customer's administrator reads when assembling a role. A route may only
// check a key in this catalog: an undeclared key is a permission nobody can
// grant, so the route would be unreachable rather than open.
//
// Keys are `area.action`. Some routes were written with a colon
// (`vault:read`); the colon and the dot mean the same thing and the resolver
// normalises them, so both spellings check the same permission.

export type Permission = {
	key: string;
	name: string;
	description: string;
	/** The heading a customer sees it under. */
	group: string;
	/** True when granting it exposes someone's data or a credential. */
	sensitive?: boolean;
};

export const PERMISSIONS: Permission[] = [
	// ------------------------------------------------------------- workspaces
	// SHIELD: workspaces — which workspaces a role opens (lib/workspaces/access.ts).
	// A role naming none reaches all four; naming one limits it to those named.
	{ key: "workspace.engineering", name: "Use the Engineering workspace", description: "Services, logs, traces, infrastructure, uptime, websites, releases, feature flags, AI apps and code cost. What the role may do there still depends on its other permissions.", group: "Workspaces" },
	{ key: "workspace.security", name: "Use the Security & Compliance workspace", description: "Detections, cases, live traffic, application security, WAF and RASP, Bot Check, agents, Shadow AI, sensitive data, AI inventory, frameworks, audits, legal holds and risk. What the role may do there still depends on its other permissions.", group: "Workspaces" },
	{ key: "workspace.finance", name: "Use the AI Cost & Governance workspace", description: "Spend, budgets, cost guardrails, adoption and reports. What the role may do there still depends on its other permissions.", group: "Workspaces" },
	// SHIELD: three-pillar consolidation — compliance merged into security. Kept for backward compatibility with existing role grants; silently ignored since "compliance" is no longer a WorkspaceId.
	{ key: "workspace.compliance", name: "Use the Compliance & Risk workspace (legacy)", description: "Compliance is now part of Security & Compliance. This permission is kept so existing roles do not error, but it has no effect.", group: "Workspaces" },
	{ key: "workspace.by_group", name: "Workspaces come from the person's groups", description: "Tick this, and no workspace above, to let the groups a person is in decide which workspaces they enter. Workspaces ticked above are added to their groups'.", group: "Workspaces" },

	// ---------------------------------------------------------------- reading
	{ key: "metrics.read", name: "View dashboards and reports", description: "Usage, costs and activity across the organization.", group: "Reports" },
	// SHIELD: Command — the organization-wide summary. Each part still needs its own page's permission in each project.
	{ key: "command.read", name: "View the command center", description: "The organization-wide summary of every project you can see: incidents, alerts, uptime, errors and, where your plan includes it, security. Each part shows only what your role may see in that project.", group: "Reports" },
	{ key: "observability.read", name: "View telemetry", description: "Requests, traces and exceptions from instrumented apps.", group: "Reports" },
	{ key: "traces.read", name: "View a request's contents", description: "The prompts and responses inside a request or span.", group: "Reports", sensitive: true },
	{ key: "logs.read", name: "View logs", description: "Log records sent to Shield360.", group: "Reports" },
	{ key: "costs.read", name: "View costs", description: "What AI costs, by person, team, tool and model.", group: "Reports" },
	{ key: "costs.manage", name: "Change cost settings", description: "Prices, subscriptions and how spend is attributed.", group: "Reports" },
	{ key: "coding_agents.read", name: "View coding agent activity", description: "Sessions, tools used and code written by agents.", group: "Reports" },
	{ key: "coding_agents.dispute", name: "Dispute agent attribution", description: "Challenge how work was attributed to an agent or person.", group: "Reports" },
	{ key: "ai_code.read", name: "View AI code rework", description: "Which agent-written code people later had to fix, what it cost, and the expensive patterns agents add.", group: "Reports" },
	{ key: "ai_code.run", name: "Walk repositories for AI code rework", description: "Read connected repositories now rather than waiting for the schedule.", group: "Reports" },
	{ key: "ai_code.configure", name: "Change AI code cost assumptions", description: "The hourly rate and minutes per line the rework cost is built from.", group: "Reports" },

	// SHIELD: budgets and forecasts on AI spend.
	{ key: "budgets.read", name: "View budgets", description: "Budgets on AI spend, what each has spent and where it is forecast to end the period.", group: "Reports" },
	{ key: "budgets.manage", name: "Manage budgets", description: "Create, change and remove budgets, their thresholds and owners, and the zone budget periods follow.", group: "Reports" },
	// SHIELD: the AI spend & risk report (lib/reports/ai-spend-risk).
	{ key: "reports.read", name: "Generate the AI spend and risk report", description: "Download the report for a period as PDF or HTML: spend, reconciliation, idle seats, AI tools found, personal accounts, data-protection and prompt-injection counts, budgets, coverage and recommendations. People are pseudonymized unless the reader may view the collector's people.", group: "Reports" },
	{ key: "reports.manage", name: "Schedule the AI spend and risk report", description: "Turn the monthly email of the report on or off and choose which organization members receive it, and choose who receives CVE impact reports and whether medium severity is included.", group: "Reports" },
	// SHIELD: the report center — every report type generated on demand, viewed and downloaded again.
	{ key: "report_center.read", name: "Generate reports in the report center", description: "Generate any report the organization's modules include for the current environment (AI spend and risk, CVE impact, security posture), view it, download it as PDF and see the reports generated before. People are pseudonymized unless the reader may view the collector's people.", group: "Reports" },

	// ----------------------------------------------------------------- alerts
	{ key: "alerts.read", name: "View alerts", description: "The alerts inbox, and which rules and channels exist.", group: "Alerts" },
	{ key: "alerts.manage", name: "Manage alerts", description: "Create and change alert rules and channels, send test alerts, and acknowledge alerts.", group: "Alerts" },
	// SHIELD: automation workflows — triggers, steps and runs, per environment (lib/automation).
	{ key: "automation.read", name: "View automation workflows", description: "The workflows that act when a problem, SLO burn, alert or security event happens, and each run with its steps.", group: "Alerts" },
	{ key: "automation.manage", name: "Manage automation workflows", description: "Create, change, turn off and delete workflows: their triggers, conditions, steps and hourly limits.", group: "Alerts" },
	{ key: "automation.approve", name: "Approve workflow remediations", description: "Approve or deny a workflow's remediation (stopping an agent, blocking an address at Edge), and mark remediations to run without approval. Approving one also needs the permission to take that action by hand.", group: "Alerts" },
	// SHIELD: the AI analyst — alert investigations and findings, and its settings.
	{ key: "analyst.read", name: "View AI analyst findings", description: "What the AI analyst found in this environment, including each alert's investigation.", group: "Alerts" },
	{ key: "analyst.manage", name: "Triage AI analyst findings", description: "Acknowledge, dismiss and resolve findings, mark them useful or noise, and ask for an alert to be investigated.", group: "Alerts" },
	// SHIELD: security cases and the review queue.
	{ key: "cases.read", name: "View security cases", description: "Cases opened from violations, data-protection events, detections and analyst stories: their status, assignee, due date, evidence and timeline. Who a case is about is shown as a pseudonym.", group: "Alerts" },
	{ key: "cases.manage", name: "Work security cases", description: "Open cases (one at a time or in bulk from the violations feed), assign them, change their severity and due date, comment, link evidence, escalate (and, with the permission to manage findings, raise a corrective-action finding), resolve, dismiss and reopen them.", group: "Alerts" },
	{ key: "cases.review", name: "Review sampled AI interactions", description: "Work the review queue: see sampled AI interactions and guard decisions, record whether each was compliant, a violation or a false positive, and see the tuning statistics. Reading an interaction's content also needs the permission to view a request's contents, and only where the organization stores content.", group: "Alerts", sensitive: true },
	{ key: "cases.reveal", name: "Reveal who a case is about", description: "See the name behind the pseudonym on a case or a review item. Every reveal is recorded.", group: "Alerts", sensitive: true },
	{ key: "cases.configure", name: "Configure review sampling", description: "Add, change, run and remove the policies that sample AI interactions and guard decisions into the review queue.", group: "Alerts" },
	{ key: "analyst.settings", name: "Change AI analyst settings", description: "Turn the analyst on or off for the organization, and set what it investigates, its daily budget and hourly cap, and pseudonymization.", group: "Alerts" },
	// SHIELD: managed services — a monitoring provider let in to read and report findings (src/lib/managed).
	{ key: "managed_service.read", name: "View managed service access", description: "Which monitoring providers may read this organization, their staff, and until when.", group: "Alerts" },
	{ key: "managed_service.manage", name: "Grant managed service access", description: "Let a monitoring provider's staff read alerts, cases, analyst findings, costs and inventory (never prompts, names or settings) until a date, and revoke it.", group: "Alerts", sensitive: true },
	{ key: "managed_findings.read", name: "View provider findings", description: "What the organization's monitoring provider reported: what they saw, how serious it is and what to do.", group: "Alerts" },
	{ key: "managed_findings.create", name: "Report findings as a provider", description: "Held only by a monitoring provider's staff: write a finding for the organization to act on.", group: "Alerts" },
	{ key: "managed_findings.manage", name: "Act on provider findings", description: "Acknowledge, resolve or dismiss what the monitoring provider reported, with a note.", group: "Alerts" },
	// SHIELD: managed tiers — actions the provider proposes and the organization approves, and pre-approved playbooks.
	{ key: "managed_actions.read", name: "View provider action requests", description: "The actions the monitoring provider asked to take or took under a playbook, what each did and how to undo it, and the playbooks the organization pre-approved.", group: "Alerts" },
	{ key: "managed_actions.propose", name: "Propose actions as a provider", description: "Held only by a monitoring provider's staff: ask the organization to approve an action, or trigger a playbook it pre-approved. Never runs anything directly.", group: "Alerts" },
	{ key: "managed_actions.approve", name: "Approve provider actions and playbooks", description: "Approve or decline what the monitoring provider asks to do (approving runs it as you), undo what it did, and pre-approve or revoke playbooks.", group: "Alerts", sensitive: true },

	// ------------------------------------------------------------- compliance
	{ key: "compliance.read", name: "View the compliance overview", description: "Whether the controls are on, what was stopped, and how long data is kept.", group: "Compliance" },
	// SHIELD: Statement of Applicability.
	{ key: "compliance.soa.manage", name: "Maintain the Statement of Applicability", description: "Record whether each framework control applies, why not, its owner, where its evidence is and when it was last reviewed.", group: "Compliance" },
	// SHIELD: findings (nonconformities) and corrective actions.
	{ key: "compliance.findings.manage", name: "Manage findings and corrective actions", description: "Raise findings, change their details, and record containment, root cause, corrective action, effectiveness review, closure or acceptance as a risk.", group: "Compliance" },
	// SHIELD: internal audits (ISO/IEC 42001 clause 9.2) and management reviews (clause 9.3).
	{ key: "compliance.reviews.manage", name: "Manage internal audits and management reviews", description: "Plan internal audits and record their conclusions, raise findings from nonconformities, hold and sign off management reviews and record their decisions and actions, and set how often each falls due.", group: "Compliance" },
	// SHIELD: AI system impact assessments (ISO/IEC 42001 A.5.2–A.5.5).
	{ key: "compliance.impact.manage", name: "Manage AI impact assessments", description: "Start impact assessments of AI systems, record their purpose, affected groups, harms, mitigations, oversight and decision, submit them, and approve those somebody else wrote, which records the asset's risk rating and can open risks.", group: "Compliance" },
	// SHIELD: evidence packages.
	{ key: "compliance.evidence.export", name: "Generate evidence packages", description: "Download a signed package of one environment's compliance evidence for a framework and period: the Statement of Applicability, control status and history, risk register, AI inventory summary, audit-log counts and policy settings.", group: "Compliance", sensitive: true },
	{ key: "compliance.dataprotection.view", name: "View data protection events", description: "Every time a guard stopped or removed sensitive data, and whose it was.", group: "Compliance" },
	{ key: "compliance.dataprotection.export", name: "Export data protection evidence", description: "Download those events as evidence.", group: "Compliance", sensitive: true },
	// SHIELD: prompt-injection detections from coding agents and the MCP gateway.
	{ key: "compliance.injection.view", name: "View prompt-injection detections", description: "Prompt injection found in what coding agents and gateway agents read or sent, and what was done about it.", group: "Compliance" },
	{ key: "compliance.injection.export", name: "Export prompt-injection evidence", description: "Download those detections as evidence.", group: "Compliance", sensitive: true },
	// SHIELD: AI app security — per-app checks run by the SDKs.
	{ key: "ai_security.read", name: "View AI app security", description: "Each app's AI security settings and what its checks found: injected content, jailbreaks, leaks in answers, refused tools, limits reached, and MCP tools waiting for approval.", group: "Compliance" },
	{ key: "ai_security.manage", name: "Manage AI app security", description: "Choose what each app's AI security checks enforce, set allow-lists, tool permissions and limits, and approve or reject MCP tools.", group: "Compliance" },
	// SHIELD: sequence policies — rules over the order of agents' actions, and their violations.
	{ key: "policies.read", name: "View agent policies", description: "Which sequence policies are on and in which mode, and the violations they found.", group: "Compliance" },
	{ key: "policies.manage", name: "Manage agent policies", description: "Turn policies on and off, choose warn or block, allow destinations, and write the organization's own policies.", group: "Compliance" },
	// SHIELD: change control — the second person on a policy or detection-rule change.
	{ key: "policies.approve", name: "Approve policy changes", description: "Approve or reject changes to the enforcement policy, detection rules and feature flags that wait for a second person. Nobody can approve their own change.", group: "Compliance" },
	{ key: "compliance.audit.view", name: "Read the audit log", description: "Who changed what, who read which data, and who signed in.", group: "Compliance", sensitive: true },
	{ key: "compliance.audit.export", name: "Export the audit log", description: "Download audit records.", group: "Compliance", sensitive: true },
	{ key: "compliance.legalhold.view", name: "View legal holds", description: "Which matters are holding data, and what each one keeps.", group: "Compliance" },
	{ key: "compliance.legalhold.create", name: "Place legal holds", description: "Put a hold on the data about named people and computers.", group: "Compliance", sensitive: true },
	{ key: "compliance.legalhold.release", name: "Release legal holds", description: "End a hold, which removes its preserved copies. Cannot be undone.", group: "Compliance", sensitive: true },
	{ key: "compliance.legalhold.export", name: "Export a legal hold", description: "Download everything a hold preserves.", group: "Compliance", sensitive: true },
	// SHIELD: eDiscovery — cases, search, review sets and exports over held records.
	{ key: "ediscovery.view", name: "Open eDiscovery cases", description: "Open the cases you are a member of, search their held records and read the review sets. Every search and view is recorded.", group: "Compliance", sensitive: true },
	{ key: "ediscovery.review", name: "Review eDiscovery items", description: "Tag held records in a case's review sets as responsive, not responsive or privileged, and add notes.", group: "Compliance", sensitive: true },
	{ key: "ediscovery.manage", name: "Manage eDiscovery cases", description: "Open and close cases, give them legal holds and members, and build review sets from searches. Sees every case in the environment.", group: "Compliance", sensitive: true },
	{ key: "ediscovery.export", name: "Export eDiscovery review sets", description: "Download a review set with its manifest and chain of custody.", group: "Compliance", sensitive: true },
	// SHIELD: the AI inventory.
	{ key: "inventory.read", name: "View the AI inventory", description: "Every AI tool, model, agent, vendor and key in use, who uses it, and its owner, risk rating and approval.", group: "Compliance" },
	{ key: "inventory.manage", name: "Maintain the AI inventory", description: "Set an asset's owner, risk rating, notes, review date and status.", group: "Compliance" },
	// SHIELD: AI intake — asking to use an AI tool, model, agent or vendor, and deciding.
	{ key: "intake.read", name: "View AI requests", description: "Requests to use an AI tool, model, agent or vendor, and their decisions. Without the permission to review them, only one's own requests.", group: "Compliance" },
	{ key: "intake.submit", name: "Request AI tools", description: "Ask to use an AI tool, model, MCP server, agent or vendor, answer a reviewer's questions and withdraw one's own requests.", group: "Compliance" },
	{ key: "intake.manage", name: "Review AI requests", description: "Review requests to use AI: ask for more information, approve with conditions and an expiry, or reject with a reason. Approving records the inventory decision and, for a model, adds it to the approved list. Nobody may decide their own request.", group: "Compliance" },
	// SHIELD: transports — approved releases of prompts, the approved-model list and policy between environments.
	{ key: "transports.read", name: "View transports", description: "Transports of prompts, the approved-model list and policy settings between environments: what each changes, its diff and impact, who approved and released it, and its history.", group: "Compliance" },
	{ key: "transports.request", name: "Request transports", description: "Put together a transport of changes from one environment to another and submit it for approval, or withdraw one's own.", group: "Compliance" },
	{ key: "transports.manage", name: "Approve and release transports", description: "Approve or reject transports, release approved ones into their target environment and roll released ones back. Nobody can approve or reject their own transport.", group: "Compliance" },
	// SHIELD: the AI risk register.
	{ key: "risk.read", name: "View the AI risk register", description: "Risks raised from what was observed and entered by hand, their scores, owners, treatment and evidence, and each AI asset's risk score.", group: "Compliance" },
	{ key: "risk.manage", name: "Maintain the AI risk register", description: "Add risks, change their likelihood, impact, owner, treatment and status, accept them with a rationale and expiry, and set the score threshold.", group: "Compliance" },
	// SHIELD: activity provenance — one record per action an AI agent took.
	{ key: "provenance.read", name: "View activity provenance", description: "What each AI agent did, through which model, on what system, under whose authority, at what cost and with what result. Credentials appear only as tokens.", group: "Compliance" },
	{ key: "provenance.export", name: "Export activity provenance", description: "Download activity provenance records as evidence, and read them with an API key.", group: "Compliance", sensitive: true },
	{ key: "compliance.reveal", name: "Reveal sensitive values", description: "See the full value of data a guard stopped, not only the masked form. Every reveal is recorded.", group: "Compliance", sensitive: true },
	// SHIELD: sensitive-value reveal — card numbers need more than personal data. Owner-only by default.
	{ key: "compliance.reveal.secrets", name: "Reveal card numbers", description: "See the full payment card numbers the organization chose to keep. Every reveal is recorded.", group: "Compliance", sensitive: true },
	// SHIELD: content capture — captured credentials are live secrets. Owner-only by default.
	{ key: "compliance.reveal.credentials", name: "View captured credentials", description: "See a credential Shield360 Edge captured (an Authorization or Cookie value, an API key, a password, a token) where the organization stores them, not only its token. Every reveal needs a reason and is recorded.", group: "Compliance", sensitive: true },
	// SHIELD: AI account identity — personal versus company AI accounts.
	{ key: "ai_accounts.manage", name: "Manage AI account identity", description: "Which Anthropic organizations, ChatGPT workspaces, Cursor teams and email domains are the company's, and whether AI account emails are captured.", group: "Compliance", sensitive: true },
	// SHIELD: interaction records — the stored prompt and response of an AI interaction.
	{ key: "compliance.interactions.content", name: "Read stored AI interaction text", description: "Open or export the prompt and response text stored with an AI interaction, where the organization keeps it. Every opening and export is recorded.", group: "Compliance", sensitive: true },
	{ key: "ai_accounts.reveal", name: "Reveal personal AI account emails", description: "See the full email of a personal AI account, where the organization keeps it, not only the masked form. Every reveal is recorded.", group: "Compliance", sensitive: true },
	{ key: "inspection.view", name: "View sensitive-data findings", description: "What scanning found in stored content.", group: "Compliance", sensitive: true },
	{ key: "inspection.run", name: "Run sensitive-data scans", description: "Start a scan of connected content.", group: "Compliance" },
	// SHIELD: scanner connectors — repository scans (the Scanner page and Rex get_scanner_findings).
	{ key: "scanner.read", name: "View code scans", description: "Scanner connectors, their scan jobs and what each scan found in a repository.", group: "Compliance" },
	{ key: "scanner.manage", name: "Run code scans", description: "Run repository scans and install or upgrade the scanner on the server.", group: "Compliance", sensitive: true },

	// --------------------------------------------------------------- the fleet
	{ key: "collector.read", name: "View computers and people", description: "Which machines report, and what they are doing.", group: "Fleet" },
	{ key: "collector.enroll", name: "Enroll computers", description: "Install keys and enrollment, so a machine can report.", group: "Fleet", sensitive: true },
	{ key: "collector.policy", name: "Change what is collected", description: "What the collector may collect, and whether coding agents are blocked from sending sensitive data.", group: "Fleet" },
	{ key: "fleet_hub.read", name: "View the fleet", description: "Agents and SDKs reporting to Shield360.", group: "Fleet" },
	{ key: "fleet_hub.configure", name: "Configure the fleet", description: "Change what the fleet reports and how.", group: "Fleet" },
	{ key: "controller.read", name: "View controllers", description: "Controller instances and their state.", group: "Fleet" },
	{ key: "controller.operate", name: "Operate controllers", description: "Start, stop and act on controllers.", group: "Fleet" },
	{ key: "controller.configure", name: "Configure controllers", description: "Change controller configuration.", group: "Fleet" },
	// SHIELD: red team — simulated attacks against the organization's own, verified hosts (lib/red-team).
	{ key: "red_team.read", name: "View red team runs", description: "The organization's verified hosts, red team runs and what each attack found: caught, reported only or missed, and the fixes proposed.", group: "Fleet" },
	{ key: "red_team.manage", name: "Manage red teaming", description: "Turn red teaming on or off for the organization, pull its kill switch, and add, verify and remove the hosts runs may target.", group: "Fleet" },
	{ key: "red_team.run", name: "Run red team attacks", description: "Create and stop runs against verified hosts within a written scope, and run them with the CLI using an API key. Runs send safe canary attacks only.", group: "Fleet", sensitive: true },

	// ------------------------------------------------------------- building it
	{ key: "prompt.read", name: "View prompts", description: "Prompts in the prompt hub.", group: "Build" },
	{ key: "prompt.create", name: "Create prompts", description: "Add prompts to the hub.", group: "Build" },
	{ key: "prompt.update", name: "Change prompts", description: "Edit prompts and publish versions.", group: "Build" },
	{ key: "prompt.delete", name: "Delete prompts", description: "Remove prompts from the hub.", group: "Build" },
	{ key: "context.read", name: "View contexts", description: "Shared context documents.", group: "Build" },
	{ key: "context.create", name: "Create contexts", description: "Add a context document.", group: "Build" },
	{ key: "context.update", name: "Change contexts", description: "Edit context documents.", group: "Build" },
	{ key: "context.delete", name: "Delete contexts", description: "Remove context documents.", group: "Build" },
	// SHIELD: memory connectors — what agents remember (the Memory page and Rex memory tools).
	{ key: "memory.read", name: "View memories", description: "Browse and search what agents remember through the project's memory connectors.", group: "Build", sensitive: true },
	{ key: "memory.feedback", name: "Rate memories", description: "Mark a memory useful or wrong, with a reason, where the memory connector supports it.", group: "Build" },
	{ key: "memory.manage", name: "Manage memories", description: "Add, change, copy and delete memories in the project's memory connectors.", group: "Build", sensitive: true },
	{ key: "dashboard.read", name: "View dashboards", description: "Dashboards people have built.", group: "Build" },
	{ key: "dashboard.create", name: "Create dashboards", description: "Build a dashboard.", group: "Build" },
	{ key: "dashboard.update", name: "Change dashboards", description: "Edit dashboards and their widgets.", group: "Build" },
	{ key: "dashboard.delete", name: "Delete dashboards", description: "Remove dashboards.", group: "Build" },
	{ key: "openground.read", name: "View Openground", description: "Model comparisons.", group: "Build" },
	{ key: "openground.configure", name: "Run Openground", description: "Compare models and change its settings.", group: "Build" },
	{ key: "evaluation.read", name: "View evaluations", description: "Evaluation results.", group: "Build" },
	{ key: "evaluation.run", name: "Run evaluations", description: "Evaluate responses.", group: "Build" },
	{ key: "evaluation.feedback", name: "Give evaluation feedback", description: "Score and comment on responses.", group: "Build" },
	{ key: "evaluation.configure", name: "Configure evaluations", description: "Change how evaluation runs.", group: "Build" },
	{ key: "agent_tests.read", name: "View agent tests", description: "Test suites, their targets, and each run's results and transcripts.", group: "Build" },
	{ key: "agent_tests.manage", name: "Manage agent tests", description: "Create and change test suites, targets and schedules. Pointing a target at vault secrets also needs the permission to use stored secrets.", group: "Build", sensitive: true },
	{ key: "agent_tests.run", name: "Run agent tests", description: "Run a suite now, by hand or from CI with an API key. Runs call models with the organization's own provider keys.", group: "Build" },
	{ key: "rule_engine.configure", name: "Configure the rule engine", description: "Rules applied to requests.", group: "Build" },
	// SHIELD: feature flags — each environment's flags, read by SDKs with its API key.
	{ key: "flags.read", name: "View feature flags", description: "Each environment's feature flags: their variations, targeting rules, rollouts, whether they are on, and their history.", group: "Build" },
	{ key: "flags.manage", name: "Manage feature flags", description: "Create, change, switch on or off, archive and revert feature flags. Changes follow the organization's change control.", group: "Build" },
	{ key: "pricing.read", name: "View model pricing", description: "The price table used to value usage.", group: "Build" },
	{ key: "pricing.configure", name: "Change model pricing", description: "Edit prices used to value usage.", group: "Build" },
	{ key: "pricing.export", name: "Export pricing", description: "Download the price table.", group: "Build" },

	// --------------------------------------------------- account protection
	{ key: "account_protection.read", name: "View account protection", description: "Sign-in baselines, anomalies and threats.", group: "Security" },
	{ key: "account_protection.configure", name: "Configure account protection", description: "Learning windows, thresholds and notification targets.", group: "Security" },
	{ key: "account_protection.resolve", name: "Resolve account anomalies", description: "Acknowledge or close detected anomalies.", group: "Security" },

	// ------------------------------------------------------------- credentials
	{ key: "vault.read", name: "Use stored secrets", description: "Read secrets the vault holds, including through an API key.", group: "Credentials", sensitive: true },
	{ key: "vault.write", name: "Store secrets", description: "Add and change vault secrets.", group: "Credentials", sensitive: true },
	{ key: "vault.delete", name: "Delete secrets", description: "Remove vault secrets.", group: "Credentials", sensitive: true },
	{ key: "api_key.read", name: "View API keys", description: "See which keys exist and when they were last used.", group: "Credentials" },
	{ key: "api_key.create", name: "Create API keys", description: "Issue keys that act with this organization's access.", group: "Credentials", sensitive: true },
	{ key: "api_key.delete", name: "Revoke API keys", description: "Revoke issued keys.", group: "Credentials" },
	{ key: "agent_access.read", name: "View agent access", description: "What agents may reach through the gateway.", group: "Credentials" },
	{ key: "agent_access.write", name: "Grant agent access", description: "Give an agent access to tools and documents.", group: "Credentials", sensitive: true },
	{ key: "agent_access.delete", name: "Revoke agent access", description: "Remove an agent's access.", group: "Credentials" },
	// SHIELD: agent data gateway.
	{ key: "data_gateway.read", name: "View the data dictionary", description: "The data dictionary, data authorizations and access records, and running a governed test query as an agent (masked; recorded).", group: "Credentials" },
	{ key: "data_gateway.manage", name: "Manage the data dictionary", description: "Import tables from the connected database, set data classes, decide which agent may read which data, and register and approve the datasets AI systems use.", group: "Credentials", sensitive: true },
	// SHIELD: agent authorization — one permission model per agent.
	{ key: "agent_authorization.read", name: "View agent authorization", description: "Each agent's owner, purpose and effective permissions, its decision log, elevation requests and access reviews, and simulating what it could do.", group: "Credentials" },
	{ key: "agent_authorization.manage", name: "Manage agent authorization", description: "Enroll agents with an owner and purpose, set their tool scopes, models, destinations, spend limits and run contexts, and pull an agent's kill switch.", group: "Credentials", sensitive: true },
	{ key: "agent_authorization.review", name: "Attest agent access reviews", description: "Review an agent's permissions against its use, remove what it does not need and attest the rest. An agent's owner may always review their own agent.", group: "Credentials" },
	{ key: "agent_authorization.approve", name: "Approve agent elevations", description: "Approve or reject an agent's request for a scope it lacks, for a limited time. Never a request one asked for, acts in, or owns the agent of.", group: "Credentials", sensitive: true },
	// SHIELD: agent authorization — on-behalf-of access: what an agent acting for this person may do at most.
	{ key: "agent_delegation.read", name: "Let agents read for me", description: "An agent acting on this person's behalf may use read scopes (within its own grants).", group: "Credentials" },
	{ key: "agent_delegation.write", name: "Let agents change things for me", description: "An agent acting on this person's behalf may use write scopes (within its own grants).", group: "Credentials" },
	{ key: "agent_delegation.delete", name: "Let agents delete for me", description: "An agent acting on this person's behalf may use delete scopes (within its own grants).", group: "Credentials", sensitive: true },

	// ------------------------------------------------------------ the platform
	{ key: "connector.read", name: "View connectors", description: "Connected accounts and their state.", group: "Platform" },
	{ key: "connector.manage", name: "Manage connectors", description: "Connect and configure vendor accounts.", group: "Platform", sensitive: true },
	{ key: "integrations.siem.read", name: "View SIEM exports", description: "Where security events are sent, which kinds, and whether delivery is healthy.", group: "Platform" },
	{ key: "integrations.siem.manage", name: "Manage SIEM exports", description: "Add, change, test, pause and remove the SIEM and security tools security events are sent to, including their credentials.", group: "Platform", sensitive: true },
	{ key: "db_config.read", name: "View data sources", description: "Where telemetry is read from.", group: "Platform" },
	{ key: "db_config.manage", name: "Manage data sources", description: "Add, change and remove data sources.", group: "Platform", sensitive: true },
	{ key: "organisation.read", name: "View the organization", description: "Members, projects and settings.", group: "Platform" },
	{ key: "organisation.manage", name: "Manage the organization", description: "Rename it, manage projects and settings.", group: "Platform" },
	// SHIELD: data retention — what telemetry content the organisation stores.
	{ key: "data_retention.manage", name: "Change what is stored", description: "Whether prompts, responses, tool content, sensitive values and people's reasons are stored, and whether personal data in them is masked.", group: "Platform", sensitive: true },
	// SHIELD: spam filters — rules that drop noisy telemetry before it is stored. Administrators by default.
	{ key: "spam_filters.manage", name: "Manage spam filters", description: "Add, change, turn on and remove the rules that drop noisy spans, logs and metrics before they are stored.", group: "Platform", sensitive: true },
	// SHIELD: sensitive-value reveal — keeping card numbers needs more than the storage setting. Owner-only by default.
	{ key: "data_retention.keep_secrets", name: "Keep card numbers", description: "Choose to keep full payment card numbers in stored content so they can be revealed.", group: "Platform", sensitive: true },
	// SHIELD: content capture — keeping captured credentials needs more than the storage setting. Owner-only by default.
	{ key: "data_retention.keep_credentials", name: "Store captured credentials", description: "Choose to keep the credentials in captured request and response contents in Shield360's encrypted credential store, or keep them longer or from more requests.", group: "Platform", sensitive: true },
	{ key: "organisation.members", name: "Manage members", description: "Invite people, remove them and change what they may do.", group: "Platform", sensitive: true },
	{ key: "organisation.roles", name: "Manage roles", description: "Create roles and choose what each one allows.", group: "Platform", sensitive: true },
	{ key: "billing.read", name: "View the subscription", description: "Plan, usage against it, and invoices.", group: "Platform" },
	{ key: "billing.manage", name: "Manage the subscription", description: "Change plan, seats and payment details.", group: "Platform" },
	// SHIELD: MSP partner — manage and view client organisations from the partner dashboard.
	{ key: "partner.manage", name: "Manage partner clients", description: "Provision, suspend and reactivate client organizations, and enter them.", group: "Partner", sensitive: true },
	{ key: "partner.view", name: "View partner dashboard", description: "See the partner dashboard and client organization metrics.", group: "Partner" },
	{ key: "partner.clients.read", name: "List partner clients", description: "List client organizations and their status, members and projects.", group: "Partner" },
	{ key: "partner.clients.create", name: "Provision partner clients", description: "Create new client organizations under this partner.", group: "Partner", sensitive: true },
	{ key: "partner.clients.suspend", name: "Suspend partner clients", description: "Suspend and reactivate client organizations.", group: "Partner", sensitive: true },
	{ key: "partner.clients.delete", name: "Remove partner clients", description: "Permanently delete a client organization and its data.", group: "Partner", sensitive: true },
	{ key: "partner.dashboard.read", name: "View partner roll-up metrics", description: "Aggregate security posture, alerts and cost across client organizations.", group: "Partner" },
	{ key: "partner.settings.manage", name: "Manage partner settings", description: "Change white-label branding and provisioning limits.", group: "Partner", sensitive: true },
];

/** `vault:read` and `vault.read` are the same permission. */
export const normalisePermission = (key: string) => key.trim().replace(/:/g, ".");

const BY_KEY = new Map(PERMISSIONS.map((p) => [p.key, p]));

/**
 * Permissions that were once coarser. A role granted one of these before the
 * split still allows everything it allowed then: nobody loses access because
 * the catalog grew a finer grain, and the role converges on explicit
 * permissions as it is edited.
 */
export const PERMISSION_ALIASES: Record<string, string[]> = {
	"compliance.audit.read": ["compliance.audit.view", "compliance.audit.export"],
	"compliance.export": ["compliance.dataprotection.export", "compliance.audit.export", "compliance.legalhold.export"],
	"compliance.holds.manage": [
		"compliance.legalhold.view",
		"compliance.legalhold.create",
		"compliance.legalhold.release",
		"compliance.legalhold.export",
	],
	"inspection.read": ["inspection.view"],
	"collector.manage": ["collector.enroll", "collector.policy"],
	"partner.manage": ["partner.clients.read", "partner.clients.create", "partner.clients.suspend", "partner.clients.delete", "partner.settings.manage", "partner.dashboard.read"],
	"partner.view": ["partner.clients.read", "partner.dashboard.read"],
};

/** What a grant covers: itself, and anything it stood for before a split. */
export function grantCovers(grant: string): string[] {
	const key = normalisePermission(grant);
	return [key, ...(PERMISSION_ALIASES[key] || [])];
}

export const isDeclared = (key: string) => {
	const normalised = normalisePermission(key);
	return BY_KEY.has(normalised) || normalised in PERMISSION_ALIASES;
};

export const permission = (key: string) => BY_KEY.get(normalisePermission(key));

/**
 * SHIELD: project roles. Permissions whose every route reaches data or
 * settings of the organisation as a whole: its settings, members and roles;
 * the subscription and licence; the organisation-wide audit log; alerting
 * (channels and chat connections belong to the organisation, and rules and
 * the inbox are listed across its projects); and integrations (SIEM
 * destinations are the organisation's). These always come from the
 * organisation role. A project role can neither grant nor remove them.
 *
 * A permission that is project-scoped on most routes but reaches the whole
 * organisation on a few (the organisation enforcement policy, the budget time
 * zone, a person's data across every database) stays project-level; those
 * routes check it against the organisation role alone, with
 * `withRouteAccess(key, handler, { organisationWide: true })` or
 * `allowsOrganisationWide`.
 */
export const ORGANISATION_LEVEL_PERMISSIONS = [
	"organisation.*",
	"billing.*",
	"compliance.audit.*",
	"alerts.*",
	"integrations.*",
	// SHIELD: managed services — a provider's access and its findings are the organisation's.
	"managed_service.*",
	"managed_findings.*",
	// SHIELD: managed tiers — action requests and playbooks are the organisation's.
	"managed_actions.*",
	// SHIELD: the AI analyst's settings and budgets are the organisation's; its findings are per environment.
	"analyst.settings",
	// SHIELD: data retention is the organisation's (an environment may only store less).
	"data_retention.*",
	// SHIELD: Command — the organization-wide summary reads across projects.
	"command.*",
	// SHIELD: AI account identity — the approved organisations and the email setting are the organisation's.
	"ai_accounts.manage",
	// SHIELD: MSP partner — partner operations are always the organisation's.
	"partner.*",
	// SHIELD: workspaces — which workspaces a person enters follows their organisation role, never a project role.
	"workspace.*",
];

export function isOrganisationLevel(key: string): boolean {
	const wanted = normalisePermission(key);
	return ORGANISATION_LEVEL_PERMISSIONS.some((grant) =>
		grant.endsWith(".*") ? wanted.startsWith(grant.slice(0, -1)) : wanted === grant
	);
}

export const PERMISSION_GROUPS = Array.from(new Set(PERMISSIONS.map((p) => p.group)));

/**
 * The roles Shield360 ships. Every organisation has them; an organisation may
 * add its own beside them. "owner" and "admin" keep the meaning the old
 * membership column gave them, so nobody's access changes when roles arrive.
 */
export type SystemRole = { key: string; name: string; description: string; permissions: string[] };

/**
 * SHIELD: auditor access — the role an external auditor holds. It reads one
 * environment's compliance evidence and changes nothing. It cannot be given
 * from the roles screen: an Auditor is invited with an environment and an
 * expiry (src/lib/auditor), and the resolver gives an auditor membership
 * exactly these grants whatever else it carries. It is a system role so code
 * that resolves a membership by its role name reads it as read-only rather
 * than falling back to Member. Every key here only reads (isReadAccessKey).
 */
export const AUDITOR_ROLE_KEY = "auditor";
/** SHIELD: role views — finance staff: spend only, never Security or Compliance (lib/modules/role-views.ts). */
export const FINANCE_ROLE_KEY = "finance";
export const AUDITOR_PERMISSIONS = [
	"compliance.read",
	"compliance.evidence.export",
	"risk.read",
	"inventory.read",
	// SHIELD: AI intake — requests and decisions, read only (lib/auditor/policy.ts).
	"intake.read",
	// SHIELD: transports — what moved between environments, read only (lib/auditor/policy.ts).
	"transports.read",
	"compliance.audit.view",
	"compliance.audit.export",
	// The app shell lists the environment to read from. For an Auditor that
	// list is their one environment with its connection details left out
	// (db-config.ts); no other route needing it is open to them (policy.ts).
	"db_config.read",
];

/**
 * SHIELD: managed services — the role a monitoring provider's staff member
 * holds in an organisation that granted their provider access
 * (src/lib/managed). Fixed like the Auditor's: it cannot be given from the
 * roles screen, SSO or SCIM, only by a grant, and the resolver gives a
 * provider membership exactly these grants, none once the grant has been
 * revoked or has expired.
 *
 * An explicit list, never derived from the catalog, so a permission added
 * later is not given to an outsider by accident. Each one only reads
 * (isReadAccessKey) and none is sensitive, except managed_findings.create,
 * the one thing a provider writes. Left out on purpose because they can
 * carry content or credentials, or change something: request contents,
 * telemetry and logs, coding agent and AI code activity, prompts and
 * context, evaluations and agent tests, data-protection, injection and
 * provenance detail, legal holds, keys, vault, connectors, SIEM and billing.
 * The request guard (src/lib/managed/access.ts) also refuses every change
 * route and every export, download and reveal path.
 */
export const PROVIDER_ROLE_KEY = "provider";
export const PROVIDER_PERMISSIONS = [
	"metrics.read",
	"costs.read",
	"budgets.read",
	"alerts.read",
	"analyst.read",
	// Who a case is about stays a pseudonym: cases.reveal is not here.
	"cases.read",
	"compliance.read",
	"policies.read",
	"inventory.read",
	"intake.read",
	"risk.read",
	"collector.read",
	"agent_authorization.read",
	"dashboard.read",
	"pricing.read",
	// The app shell lists the environments; for a provider their connection
	// details are left out (db-config.ts), as for an Auditor.
	"db_config.read",
	"organisation.read",
	"managed_findings.read",
	"managed_findings.create",
	// SHIELD: managed tiers — reading action requests, and proposing one (never running it).
	"managed_actions.read",
	"managed_actions.propose",
	// SHIELD: the report center — generating a report only reads; people stay
	// pseudonymized for a provider and PDF downloads stay refused (access.ts).
	"report_center.read",
];

/**
 * SHIELD: roles only ever given with an expiry by their own invitation path —
 * an Auditor's or a provider's. They hold no seat, cannot be assigned or
 * changed from the roles screen, SSO or SCIM, and an API key made by one of
 * them is worth nothing.
 */
export const FIXED_ACCESS_ROLE_KEYS = [AUDITOR_ROLE_KEY, PROVIDER_ROLE_KEY];
export const isFixedAccessRole = (key: string | null | undefined) => !!key && FIXED_ACCESS_ROLE_KEYS.includes(key);

const everythingExcept = (...excluded: string[]) =>
	PERMISSIONS.map((p) => p.key).filter((key) => !excluded.includes(key));

export const SYSTEM_ROLES: SystemRole[] = [
	{
		key: "owner",
		name: "Owner",
		description: "Everything, including billing and removing the organization.",
		permissions: ["*"],
	},
	{
		key: "admin",
		name: "Administrator",
		description: "Everything except billing, card numbers and captured credentials.",
		// SHIELD: managed services — only a provider's staff report findings.
		// SHIELD: sensitive-value reveal — card numbers stay with the owner unless a role is given them.
		// SHIELD: content capture — so do captured credentials.
		permissions: everythingExcept(
			"billing.manage",
			"managed_findings.create",
			// SHIELD: managed tiers — only a provider's staff propose actions.
			"managed_actions.propose",
			"compliance.reveal.secrets",
			"data_retention.keep_secrets",
			"compliance.reveal.credentials",
			"data_retention.keep_credentials"
		),
	},
	{
		key: "compliance",
		name: "Compliance officer",
		description: "The compliance reports, the audit log and legal holds — and nothing that changes how the platform runs.",
		permissions: [
			"alerts.read",
			"command.read",
			// SHIELD: managed services — what the monitoring provider reported.
			"managed_findings.read",
			"managed_actions.read",
			"managed_findings.manage",
			"inventory.read",
			"inventory.manage",
			// SHIELD: AI intake — asking, and reviewing.
			"intake.read",
			"intake.submit",
			"intake.manage",
			// SHIELD: transports — approving and releasing them.
			"transports.read",
			"transports.manage",
			"risk.read",
			"risk.manage",
			"analyst.read",
			"analyst.manage",
			// SHIELD: security cases and the review queue.
			"cases.read",
			"cases.manage",
			"cases.review",
			"cases.reveal",
			"cases.configure",
			"compliance.read",
			// SHIELD: Statement of Applicability.
			"compliance.soa.manage",
			// SHIELD: findings and corrective actions.
			"compliance.findings.manage",
			// SHIELD: internal audits and management reviews.
			"compliance.reviews.manage",
			// SHIELD: AI system impact assessments.
			"compliance.impact.manage",
			// SHIELD: evidence packages.
			"compliance.evidence.export",
			"compliance.dataprotection.view",
			"compliance.dataprotection.export",
			"compliance.injection.view",
			"compliance.injection.export",
			// SHIELD: activity provenance.
			"provenance.read",
			"provenance.export",
			"policies.read",
			"compliance.audit.view",
			"compliance.audit.export",
			"compliance.legalhold.view",
			"compliance.legalhold.create",
			"compliance.legalhold.release",
			"compliance.legalhold.export",
			// SHIELD: eDiscovery.
			"ediscovery.view",
			"ediscovery.review",
			"ediscovery.manage",
			"ediscovery.export",
			"compliance.reveal",
			// SHIELD: interaction records — stored prompt and response text.
			"compliance.interactions.content",
			// SHIELD: AI account identity.
			"ai_accounts.manage",
			"ai_accounts.reveal",
			// SHIELD: agent data gateway.
			"data_gateway.read",
			"data_gateway.manage",
			// SHIELD: agent authorization — reviewing agents' access and approving elevations; agents may only read for them.
			"agent_authorization.read",
			"agent_authorization.review",
			"agent_authorization.approve",
			"agent_delegation.read",
			"inspection.view",
			"account_protection.read",
			"collector.read",
			"metrics.read",
			"costs.read",
			"budgets.read",
			// SHIELD: the AI spend & risk report.
			"reports.read",
			"ai_code.read",
			"agent_tests.read",
			"organisation.read",
			"db_config.read",
			"integrations.siem.read",
		],
	},
	{
		key: "analyst",
		name: "Analyst",
		description: "Reads everything reported, and builds dashboards, prompts and evaluations.",
		permissions: [
			"alerts.read",
			"automation.read",
			"command.read",
			// SHIELD: managed services — what the monitoring provider reported.
			"managed_findings.read",
			"managed_actions.read",
			"managed_findings.manage",
			"analyst.read",
			"analyst.manage",
			// SHIELD: security cases — analysts work cases and the review queue; revealing people stays with compliance.
			"cases.read",
			"cases.manage",
			"cases.review",
			"inventory.read",
			// SHIELD: AI intake — every member may ask for an AI tool.
			"intake.read",
			"intake.submit",
			// SHIELD: transports — analysts build prompts, so they put transports together.
			"transports.read",
			"transports.request",
			// SHIELD: agent authorization — reading agents' permissions; agents may read and change things for an analyst.
			"agent_authorization.read",
			"agent_delegation.read",
			"agent_delegation.write",
			"risk.read",
			"metrics.read",
			"observability.read",
			// SHIELD: feature flags.
			"flags.read",
			"logs.read",
			"costs.read",
			"budgets.read",
			// SHIELD: the AI spend & risk report.
			"reports.read",
			"coding_agents.read",
			"ai_code.read",
			"collector.read",
			"fleet_hub.read",
			"compliance.read",
			"compliance.dataprotection.view",
			"compliance.injection.view",
			// SHIELD: AI app security.
			"ai_security.read",
			// SHIELD: activity provenance.
			"provenance.read",
			"policies.read",
			"inspection.view",
			"account_protection.read",
			"pricing.read",
			"prompt.read",
			"prompt.create",
			"prompt.update",
			"context.read",
			"context.create",
			"context.update",
			// SHIELD: memory and scanner connectors.
			"memory.read",
			"memory.feedback",
			"scanner.read",
			"dashboard.read",
			"dashboard.create",
			"dashboard.update",
			"openground.read",
			"openground.configure",
			"evaluation.read",
			"evaluation.run",
			"evaluation.feedback",
			"agent_tests.read",
			"agent_tests.manage",
			"agent_tests.run",
			"connector.read",
			"organisation.read",
			"db_config.read",
		],
	},
	// SHIELD: functional roles — a security team and a finance team, each given only its own tools.
	{
		key: "security",
		name: "Security",
		description:
			"Alerts, security cases, detections, agent policies and the agent kill switch, the fleet's collection policy and SIEM exports. No costs, budgets, billing, prompts, request contents or secrets.",
		permissions: [
			"alerts.read",
			"command.read",
			"alerts.manage",
			// SHIELD: the report center — CVE impact and security posture reports on demand.
			"report_center.read",
			// SHIELD: automation workflows — including approving remediations (each still needs its own permission).
			"automation.read",
			"automation.manage",
			"automation.approve",
			"managed_findings.read",
			"managed_actions.read",
			"managed_actions.approve",
			"managed_findings.manage",
			"analyst.read",
			"analyst.manage",
			// Cases and the review queue; who a case is about stays a pseudonym (cases.reveal stays with compliance).
			"cases.read",
			"cases.manage",
			"cases.review",
			"cases.configure",
			"compliance.read",
			"compliance.dataprotection.view",
			"compliance.injection.view",
			// SHIELD: AI app security.
			"ai_security.read",
			"ai_security.manage",
			"compliance.audit.view",
			"inspection.view",
			"inspection.run",
			"policies.read",
			"policies.manage",
			"provenance.read",
			"inventory.read",
			"intake.read",
			"intake.submit",
			"risk.read",
			"collector.read",
			"collector.policy",
			"fleet_hub.read",
			// SHIELD: red team — runs against the organization's own hosts.
			"red_team.read",
			"red_team.manage",
			"red_team.run",
			// SHIELD: scanner connectors — what repository scans found.
			"scanner.read",
			// Agents: what they may reach, reviewing it, and pulling the kill switch; elevations are approved elsewhere.
			"agent_access.read",
			"agent_access.delete",
			"agent_authorization.read",
			"agent_authorization.manage",
			"agent_authorization.review",
			"agent_delegation.read",
			"integrations.siem.read",
			"integrations.siem.manage",
			"metrics.read",
			"observability.read",
			// SHIELD: feature flags.
			"flags.read",
			"logs.read",
			"dashboard.read",
			"dashboard.create",
			"dashboard.update",
			"connector.read",
			"organisation.read",
			"db_config.read",
		],
	},
	{
		key: FINANCE_ROLE_KEY,
		name: "Finance",
		description:
			"AI spend, budgets and overrides, model prices, the spend and risk report and the subscription. No Security or Compliance: no alerts, findings, cases, policies, AI inventory, risk register, prompts, request contents or secrets, and cannot change the plan.",
		permissions: [
			"metrics.read",
			"costs.read",
			"costs.manage",
			"budgets.read",
			"budgets.manage",
			"reports.read",
			"reports.manage",
			"pricing.read",
			"pricing.configure",
			"pricing.export",
			"coding_agents.read",
			"ai_code.read",
			"ai_code.configure",
			"agent_delegation.read",
			"dashboard.read",
			"dashboard.create",
			"dashboard.update",
			"connector.read",
			// The subscription and invoices; changing plan, seats and payment stays with the owner.
			"billing.read",
			"organisation.read",
			"db_config.read",
		],
	},
	{
		key: "member",
		name: "Member",
		description: "Sees the reports and builds their own dashboards and prompts.",
		permissions: [
			"alerts.read",
			"automation.read",
			"command.read",
			// SHIELD: managed services.
			"managed_findings.read",
			"managed_actions.read",
			"analyst.read",
			"inventory.read",
			// SHIELD: AI intake — every member may ask for an AI tool.
			"intake.read",
			"intake.submit",
			"transports.read",
			// SHIELD: agent authorization — what an agent acting for a member may do.
			"agent_delegation.read",
			"agent_delegation.write",
			"risk.read",
			"metrics.read",
			"observability.read",
			// SHIELD: feature flags.
			"flags.read",
			"costs.read",
			"budgets.read",
			// SHIELD: the AI spend & risk report.
			"reports.read",
			"coding_agents.read",
			"ai_code.read",
			"collector.read",
			"policies.read",
			"pricing.read",
			"prompt.read",
			"prompt.create",
			"prompt.update",
			"context.read",
			// SHIELD: memory connectors — reading and rating; changing memories stays with administrators.
			"memory.read",
			"memory.feedback",
			"dashboard.read",
			"dashboard.create",
			"dashboard.update",
			"evaluation.read",
			"agent_tests.read",
			"organisation.read",
			"db_config.read",
		],
	},
	{
		key: "viewer",
		name: "Viewer",
		description: "Reads the reports and changes nothing. No prompts, no request contents, no secrets.",
		permissions: [
			"alerts.read",
			"automation.read",
			"command.read",
			// SHIELD: managed services.
			"managed_findings.read",
			"managed_actions.read",
			"analyst.read",
			"inventory.read",
			// SHIELD: AI intake — every member may ask for an AI tool.
			"intake.read",
			"intake.submit",
			"transports.read",
			// SHIELD: agent authorization — an agent acting for a viewer may only read.
			"agent_delegation.read",
			"risk.read",
			"metrics.read",
			"observability.read",
			// SHIELD: feature flags.
			"flags.read",
			"costs.read",
			"budgets.read",
			// SHIELD: the AI spend & risk report.
			"reports.read",
			"coding_agents.read",
			"ai_code.read",
			"collector.read",
			"compliance.read",
			"compliance.dataprotection.view",
			"compliance.injection.view",
			"policies.read",
			"dashboard.read",
			"prompt.read",
			"context.read",
			"organisation.read",
			"db_config.read",
		],
	},
	// SHIELD: auditor access (see AUDITOR_ROLE_KEY above).
	{
		key: AUDITOR_ROLE_KEY,
		name: "Auditor",
		description:
			"An external auditor: reads one environment's controls, Statement of Applicability, risk register, AI inventory, audit log and evidence packages until their access expires. Changes nothing; no costs, telemetry, prompts, keys, billing, members or settings.",
		permissions: AUDITOR_PERMISSIONS,
	},
	// SHIELD: managed services (see PROVIDER_ROLE_KEY above).
	{
		key: PROVIDER_ROLE_KEY,
		name: "Managed service provider",
		description:
			"A monitoring provider's staff member, let in by a grant until it expires or is revoked: reads alerts, cases (pseudonymized), analyst findings, costs, budgets, inventory and compliance status, and reports findings. Changes nothing; no prompts, request contents, names, keys, exports or settings.",
		permissions: PROVIDER_PERMISSIONS,
	},
];

export const systemRole = (key: string) => SYSTEM_ROLES.find((r) => r.key === key);
