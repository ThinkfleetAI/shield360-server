import type { ModuleId, ModuleOrCore } from "@/lib/modules/catalog";

// SHIELD: product modules — which module every page and API route belongs to.
//
// One table per kind. An entry covers its path and everything beneath it
// (`/api/visibility` covers `/api/visibility/people`, not
// `/api/visibility-x`); the longest entry that covers a path decides, so each
// path belongs to exactly one module or to core. A path no entry covers is
// unclassified: __tests__/lib/modules/route-classification.test.ts fails for
// every page and route file that resolves to nothing, so a new screen cannot
// ship without a decision about who pays for it.
//
// Pure and client-safe: the server gate (enforcement.ts), the page gate and
// the sidebar all read it.

export type ModuleRoute = { path: string; module: ModuleOrCore };

const core = (path: string): ModuleRoute => ({ path, module: "core" });
const developer = (path: string): ModuleRoute => ({ path, module: "developer" });
const observability = (path: string): ModuleRoute => ({ path, module: "observability" });
const finance = (path: string): ModuleRoute => ({ path, module: "finance" });
const compliance = (path: string): ModuleRoute => ({ path, module: "compliance" });
const security = (path: string): ModuleRoute => ({ path, module: "security" });

export const PAGE_MODULE_ROUTES: readonly ModuleRoute[] = Object.freeze([
	// Platform: signing in, the organisation, settings, Home, alerting,
	// connectors, the audit log and the AI inventory.
	core("/"),
	// SHIELD: customer portal — Shield360's own customers, outside any organisation's modules.
	core("/portal"),
	// SHIELD: operator console — the provider's own staff (MFA), outside any organisation's modules.
	core("/ops"),
	core("/login"),
	core("/register"),
	core("/auth"),
	core("/invitation"),
	core("/onboarding"),
	core("/getting-started"),
	// SHIELD: Connect an app — onboarding: a key, its configuration and the live check.
	core("/connect"),
	// SHIELD: the one setup page; /connect and /getting-started redirect to it.
	core("/setup"),
	core("/demo"),
	// SHIELD: "Secured by Shield360" badge — the public verification page, for anyone (no organisation, no module gate).
	core("/verify"),
	// SHIELD: the AI risk self-assessment — a public page; answers stay in the browser.
	core("/assess"),
	// SHIELD: trust center — Shield360's own public trust page, for anyone (no organisation, no module gate).
	core("/trust"),
	// SHIELD: cloud marketplaces — the landing page a cloud marketplace buyer arrives on (#1083).
	core("/marketplace"),
	// SHIELD: Untitled UI component gallery — dev only; 404 in production unless SHIELD360_UI_GALLERY=1.
	core("/dev/ui-gallery"),
	core("/home"),
	core("/organisation"),
	core("/settings"),
	// SHIELD: Settings by subscription — data retention is basic on every
	// plan; its EU AI Act logs preset needs Compliance, checked in
	// app/api/data-retention/log-retention (it is a value, not a path).
	core("/settings/data-retention"),
	// SHIELD: spam filters — cutting noise lowers every plan's usage, so it is core.
	core("/settings/spam-filters"),
	// SHIELD: usage true-up — the customer's own true-up numbers, whatever modules are held.
	core("/settings/true-up"),
	// SHIELD: Shield360 Bot Check — free on every plan (the old Settings page redirects to /bot-check).
	core("/bot-check"),
	core("/settings/bot-check"),
	// SHIELD: browser monitoring — public browser keys, beside API keys in Settings.
	core("/settings/browser-keys"),
	core("/connectors"),
	core("/alerts"),
	core("/chat"),
	core("/openapi-spec"),
	core("/compliance/audit-log"),
	core("/compliance/ai-inventory"),
	// Policy and detection-rule change approval governs changes in every
	// module, the way the audit log records them.
	core("/compliance/change-control"),
	// The model price catalogue prices Developer's cost meter and Finance's
	// reports alike.
	core("/pricing"),
	core("/manage-models"),

	// Observability: the AI in the organisation's own product (SDK, OpenTelemetry).
	observability("/dashboard"),
	observability("/dashboards"),
	observability("/d"),
	observability("/telemetry"),
	// SHIELD: logs — the log and trace explorers moved out of /telemetry. Their
	// data is /api/telemetry, so Observability owns them. Security reads the same
	// routes (EITHER_MODULE_API_ROUTES below) from its own copies under /security.
	observability("/logs"),
	// SHIELD: unified explore — logs and spans on one screen (the old explorers redirect here); Security's copy is /security/explore.
	observability("/explore"),
	// SHIELD: query engine — each workspace's Query page (Engineering's under /telemetry).
	observability("/telemetry/query"),
	// SHIELD: Investigate an issue — each workspace's own page (Security's is /security/investigate).
	observability("/telemetry/investigate"),
	// SHIELD: query dashboards — each workspace's dashboards of query-engine panels.
	observability("/telemetry/dashboards"),
	// SHIELD: migration (Datadog, Grafana) and the usage meter with ingest caps — Engineering's.
	observability("/telemetry/migrate"),
	observability("/telemetry/usage"),
	observability("/requests"),
	observability("/exceptions"),
	observability("/openground"),
	observability("/prompt-hub"),
	observability("/vault"),
	observability("/evaluations"),
	observability("/settings/evaluation"),
	observability("/agent-tests"),
	observability("/context"),
	observability("/memory"),
	// SHIELD: feature flags and release tracking — their own Development entries.
	observability("/feature-flags"),
	observability("/releases"),

	// Developer: the engineering workforce on its endpoints.
	developer("/coding-agents"),
	developer("/ai-code"),
	developer("/fleet-hub"),
	// The Kubernetes controller's instances (their data is /api/controller).
	developer("/agents/controller"),

	// Finance
	finance("/costs"),
	finance("/finance"),
	finance("/executive"),
	// SHIELD: adoption & ROI — the Executive page's drill-down.
	finance("/adoption"),
	// SHIELD: Command — the command view: app health on every plan; its
	// security part reads /api/command/security, which needs Security
	// (lib/modules/cross-module.ts).
	observability("/command"),
	// SHIELD: the report center — every workspace's reports (AI spend & risk is
	// Finance's, CVE impact and security posture are Security's); each type
	// checks its own module when generated (lib/reports/center/generate.ts).
	core("/reports"),
	finance("/finance/query"),
	finance("/finance/dashboards"),

	// Compliance
	compliance("/compliance"),
	compliance("/compliance/controls"),
	compliance("/compliance/query"),
	compliance("/compliance/dashboards"),
	// SHIELD: compliance per app (Business tier's compliance for SaaS builders).
	compliance("/compliance/apps"),
	compliance("/compliance/findings"),
	compliance("/compliance/internal-audits"),
	compliance("/compliance/management-review"),
	// SHIELD: NAIC AIS Program — program documents, governance, training and Exhibit B.
	compliance("/compliance/ais-program"),
	compliance("/compliance/impact-assessments"),
	// SHIELD: model testing and oversight (NAIC Exhibit C 10–14, Exhibit B 3j).
	compliance("/compliance/model-testing"),
	// SHIELD: NAIC AI system register — the risk methodology and the high-risk systems, a tab of the (core) AI inventory.
	compliance("/compliance/ai-inventory/risk-tiering"),
	compliance("/compliance/ai-requests"),
	compliance("/compliance/risk-register"),
	// SHIELD: third-party vendor oversight — vendor due diligence, contracts and the procurement standard.
	compliance("/compliance/vendors"),
	compliance("/compliance/legal-holds"),
	// SHIELD: eDiscovery — cases, search, review sets and exports over held records.
	compliance("/compliance/ediscovery"),
	// SHIELD: interaction records — every prompt submitted to an AI site (eDiscovery).
	compliance("/compliance/ai-interactions"),
	// Approved, audited releases of prompts, models and policy between environments.
	compliance("/compliance/transports"),
	compliance("/evidence"),

	// Security
	security("/visibility"),
	security("/settings/ai-accounts"),
	// SHIELD: email safety — the Outlook add-in checks' settings.
	security("/settings/email-safety"),
	security("/traffic"),
	security("/agents"),
	security("/agent-access"),
	// SHIELD: MCP — the gateway's servers and workspaces, read through /api/agent-access.
	security("/mcp"),
	// SHIELD: agent authorization.
	security("/agent-authorization"),
	security("/documents"),
	security("/activity-provenance"),
	security("/analyst"),
	security("/settings/analyst"),
	// SHIELD: security cases, the review queue and insider-risk templates.
	security("/cases"),
	security("/rule-engine"),
	security("/compliance/data-protection"),
	security("/compliance/prompt-injection"),
	// SHIELD: passive IAST — Detections → Vulnerabilities.
	security("/compliance/vulnerabilities"),
	// SHIELD: code security — Security → Code security.
	security("/security/code"),
	// SHIELD: virtual patching — Security → Application security → Known CVEs.
	security("/security/known-cves"),
	// SHIELD: security consolidation — Vulnerabilities (Known CVEs, Code security and passive IAST; their old pages redirect here).
	security("/security/vulnerabilities"),
	// SHIELD: security consolidation — App protection → Events (WAF, RASP and host events; their old pages redirect here).
	security("/security/events"),
	// SHIELD: security navigation — WAF (events, rules & setup, Edge instances) and RASP rules & setup.
	// SHIELD: security overview.
	security("/security"),
	security("/security/waf"),
	security("/security/rasp"),
	// SHIELD: security rules engine — the page and its routes.
	security("/security/rules"),
	// SHIELD: identity-aware access — Edge sign-in providers.
	security("/security/identity-providers"),
	security("/security/query"),
	// SHIELD: unified explore — Security's own copy of the Explore screen.
	security("/security/explore"),
	security("/security/investigate"),
	security("/security/dashboards"),
	// SHIELD: SOAR playbooks, threat intel and risk scoring.
	security("/security/playbooks"),
	security("/security/threat-intel"),
	security("/security/risk"),
	// SHIELD: red team — simulated attacks against the organization's own hosts.
	security("/security/red-team"),
	// SHIELD: AI Defense — what people miss: the findings page and its thresholds.
	security("/security/missed-threats"),
	// SHIELD: host agent — each machine's issues, what it can see and what it did.
	security("/security/hosts"),
	// SHIELD: Application security — each app's protection and filtered views of Detections, Vulnerabilities and Code.
	security("/application-security"),
	// SHIELD: NVIDIA OpenShell sandbox decisions.
	security("/compliance/sandbox-decisions"),
	// SHIELD: RASP decision queue.
	security("/compliance/rasp-decisions"),
	// SHIELD: WAF & RASP — manages the Edge firewall and runtime protection. /api/edge stays core: enrolled instances read it at run time.
	security("/waf-rasp"),
	// SHIELD: All detections — every Detections source in one list; each source keeps its own module gate.
	security("/detections"),
	security("/compliance/policies"),
	// SHIELD: OpenShell enforcement.
	security("/compliance/openshell"),
	security("/sensitive-data"),
	security("/scanner"),
	security("/settings/integrations/siem"),
	// SHIELD: external firewalls — Settings → Integrations → External firewalls.
	security("/settings/integrations/firewalls"),
	// SHIELD: account protection — behavioral monitoring and compromise detection.
	security("/account-protection"),
	// SHIELD: email security — org-wide inbound email scanning.
	security("/email-security"),
]);

export const API_MODULE_ROUTES: readonly ModuleRoute[] = Object.freeze([
	// Platform
	// SHIELD: Connect an app — the live check.
	core("/api/connect"),
	core("/api/auth"),
	core("/api/user"),
	core("/api/me"),
	core("/api/organisation"),
	// SHIELD: SCIM 2.0 provisioning (the organisation's identity provider).
	core("/api/scim"),
	// SHIELD: Shield360 Bot Check — free on every plan.
	core("/api/bot-check"),
	core("/api/project"),
	core("/api/db-config"),
	core("/api/api-key"),
	core("/api/license"),
	// SHIELD: licensing — the public signed licence revocation list (cloud edition).
	core("/api/licenses"),
	core("/api/billing"),
	// SHIELD: cloud marketplaces — the purchase claim (billing.manage, checked by the route).
	core("/api/marketplace"),
	// SHIELD: Settings by subscription — see /settings/data-retention above.
	core("/api/data-retention"),
	// SHIELD: spam filters — see /settings/spam-filters above.
	core("/api/spam-filters"),
	// SHIELD: usage metering — monitored people and production apps against the licence or plan, and its daily job.
	core("/api/usage"),
	// SHIELD: usage true-up — the quarterly true-up view.
	core("/api/usage/true-up"),
	core("/api/admin"),
	// SHIELD: customer portal — authenticated by the portal session, never an organisation.
	core("/api/portal"),
	// SHIELD: operator console — provider staff only (lib/ops/staff.ts), no organisation.
	core("/api/ops"),
	core("/api/tenancy"),
	core("/api/health"),
	// SHIELD: the shield360.ai assessment's report emails (no organisation).
	core("/api/assessment"),
	// SHIELD: gated demo — the public demo form.
	core("/api/demo"),
	// SHIELD: compliance toolkit — the public download form.
	core("/api/toolkit"),
	// SHIELD: trust center — the public access-request form (no organisation).
	core("/api/trust"),
	core("/api/clickhouse"),
	core("/api/home"),
	// SHIELD: app overview — like Home, it spans modules; each part checks its own tab's permission.
	core("/api/apps"),
	core("/api/connectors"),
	core("/api/connector-sync"),
	core("/api/telemetry-source"),
	core("/api/ingest"),
	// SHIELD: durable ingest — the cron-only spool drainer; telemetry delivery, no module owns it.
	core("/api/ingest-spool"),
	// SHIELD: browser monitoring — the Web SDK's entrance and its public keys.
	core("/api/browser-ingest"),
	core("/api/browser-keys"),
	core("/api/internal"),
	core("/api/collector"),
	// SHIELD: Shield360 Edge — enrollment, heartbeat and settings, as collectors.
	core("/api/edge"),
	// SHIELD: trusted device keys — the app server's device API (with the environment's key) and kiosk pairing, beside Edge's own sync.
	core("/api/devices"),
	// SHIELD: host agent — what enrolled hosts call at run time stays core; the host view is Security's.
	core("/api/host-agent/heartbeat"),
	core("/api/host-agent/decisions"),
	core("/api/host-agent/report"),
	security("/api/host-agent"),
	core("/api/cli"),
	// SHIELD: public downloads (Tetragon baseline policies): no organisation, no module gate.
	core("/api/downloads"),
	core("/api/extension"),
	// SHIELD: the editor extension package and its info, beside the browser extension.
	core("/api/ide"),
	core("/api/chat"),
	core("/api/compliance/audit"),
	core("/api/compliance/change-control"),
	core("/api/governance/inventory"),
	// SHIELD: cost behind everything — the AI inventory's cost column is Compliance's, read in Compliance's workspace only.
	compliance("/api/governance/inventory/cost"),
	core("/api/alerting"),
	// SHIELD: configuration as code — alert rules sit with alerting; SLOs and dashboards with Observability.
	core("/api/as-code/alert-rules"),
	// SHIELD: managed services — a provider's access and findings are platform.
	core("/api/managed"),
	// SHIELD: investigation detail pages — alerts, incidents and managed findings are platform; cases and detection events Security's.
	core("/api/investigation"),
	security("/api/investigation/case"),
	security("/api/investigation/detection"),
	core("/api/alerts"),
	core("/api/alert-destinations"),
	core("/api/alert-providers"),
	core("/api/pricing"),
	core("/api/telemetry-snapshot"),
	// SHIELD: long-range telemetry's scheduled jobs (cron secret only).
	core("/api/telemetry-rollups"),
	core("/api/telemetry-query-jobs"),
	// Erasure requests are a legal duty, whatever is licensed.
	core("/api/visibility/person-data"),
	// SHIELD: Copilot integration — the Shield360 Copilot agent's API. Core:
	// it answers people about policy they already have.
	core("/api/copilot"),
	// Shield360 for Microsoft 365: the Office add-in every employee uses. Each
	// route still asks for the permission of the feature it reads.
	core("/api/office-addin"),
	// SHIELD: the Shield360 MCP server for AI assistants. Core: each tool is
	// checked against the module of the screen it reads (assistant-mcp/serve.ts).
	core("/api/assistant"),
	// SHIELD: query engine — one route for every workspace's data. It is core
	// because a query may read several modules' sources: each source is
	// authorised per request against the caller's own modules, role view and
	// workspaces (lib/query/access.ts), never by this path.
	core("/api/query"),
	// SHIELD: query dashboards — core for the same reason: each request names its
	// workspace, which the caller must hold (lib/query-dashboards/server.ts), and
	// each panel's sources are authorised by the engine when it loads.
	core("/api/query-dashboards"),

	// Observability
	observability("/api/telemetry"),
	// SHIELD: migration, and ingest caps with the usage meter and cardinality.
	observability("/api/telemetry/migration"),
	observability("/api/telemetry/ingest"),
	observability("/api/metrics"),
	observability("/api/observability"),
	observability("/api/manage-dashboard"),
	observability("/api/as-code/slos"),
	observability("/api/as-code/dashboards"),
	observability("/api/openground"),
	observability("/api/prompt"),
	observability("/api/vault"),
	observability("/api/evaluation"),
	// SHIELD: user feedback from SDKs (the dashboard reads it under /api/telemetry).
	observability("/api/feedback"),
	observability("/api/agent-tests"),
	observability("/api/context"),
	observability("/api/memory"),
	// SHIELD: feature flags — management routes and the SDK rules feed.
	observability("/api/flags"),
	// SHIELD: Command — the organization-wide health summary (every plan holds Observability).
	observability("/api/command/overview"),
	// SHIELD: Engineering command center — /command's summaries and its log stream.
	observability("/api/command/engineering"),
	// SHIELD: Command — live connections and recent logs across the organization.
	observability("/api/command/access"),
	observability("/api/command/live"),
	observability("/api/command/logs"),
	// SHIELD: behavior engine — its findings on the command view (security findings filtered per project).
	observability("/api/command/behavior"),
	// SHIELD: behavior engine — the scheduled run (cron secret, every organisation).
	observability("/api/behavior"),
	// SHIELD: log-based metrics — the scheduled run (cron only).
	observability("/api/log-metrics"),

	// Developer
	developer("/api/coding-agents"),
	developer("/api/ai-code"),
	developer("/api/fleet-hub"),
	developer("/api/controller"),
	developer("/api/mcp"),

	// Finance
	finance("/api/costs"),
	finance("/api/budgets"),
	finance("/api/subscriptions"),
	finance("/api/finance"),
	finance("/api/executive"),
	finance("/api/adoption"),
	// SHIELD: the AI spend & risk report, its schedule and its monthly job.
	finance("/api/reports"),
	// SHIELD: the report center: every type checks its own module when generated.
	core("/api/reports/center"),
	// SHIELD: CVE impact reports — who the organisation tells.
	security("/api/reports/cve-impact"),
	finance("/api/visibility/spend"),
	finance("/api/visibility/spend-report"),
	finance("/api/visibility/vendor-spend"),

	// Compliance
	compliance("/api/governance"),
	// SHIELD: NAIC AI system register — registering systems, their NAIC profile, tiering and the risk methodology.
	compliance("/api/governance/ai-systems"),
	// SHIELD: compliance per app.
	compliance("/api/governance/apps"),
	compliance("/api/compliance/overview"),
	// SHIELD: business command centers — the Compliance & Risk home.
	compliance("/api/compliance/command-center"),
	compliance("/api/compliance/legal-holds"),
	compliance("/api/compliance/ediscovery"),
	// SHIELD: interaction records, their export and the audited reveal of stored text.
	compliance("/api/compliance/ai-interactions"),
	compliance("/api/governance/transports"),
	// SHIELD: third-party vendor oversight.
	compliance("/api/governance/vendors"),
	compliance("/api/evidence"),
	// The data dictionary's screens (/compliance/data-dictionary). Agents' own
	// reads go through /api/mcp, which a lapsed module never closes.
	compliance("/api/data-gateway"),

	// Security
	security("/api/visibility"),
	security("/api/traffic"),
	security("/api/agents"),
	security("/api/agent-access"),
	// SHIELD: agent authorization — its screens; agents' own checks are runtime routes (below).
	security("/api/agent-authorization"),
	// SHIELD: agent mandates — agents paying under a person's mandate; its runtime routes are below.
	security("/api/agent-mandates"),
	// SHIELD: inbound agents — the receiver policy and inbound decision log; the SDK verifiers' routes are runtime routes (below).
	security("/api/inbound-agents"),
	// SHIELD: Defend — the app-protection API.
	security("/api/defend"),
	// SHIELD: agent request signing — the console, the SDK key registration and the public key directory.
	security("/api/agent-signing"),
	// SHIELD: agent passports — all its routes are runtime routes (below).
	security("/api/agent-passports"),
	security("/api/documents"),
	security("/api/provenance"),
	security("/api/analyst"),
	// SHIELD: security cases and the review queue.
	security("/api/cases"),
	security("/api/rule-engine"),
	security("/api/sequence-policies"),
	security("/api/inspection"),
	security("/api/scanners"),
	security("/api/integrations"),
	security("/api/guard"),
	// SHIELD: security per app — an app's Security tab and the app pickers.
	security("/api/app-security"),
	// SHIELD: "Secured by Shield360" badge — its settings; the public image, page and statement are runtime routes (below).
	// SHIELD: code security — scans sent by `shield360 scan` are a runtime route (below).
	security("/api/code-security"),
	// SHIELD: Application security — the apps list.
	security("/api/application-security"),
	security("/api/app-badges"),
	security("/api/badges"),
	// SHIELD: runtime protection — the SDKs' signed config is a runtime route (below).
	security("/api/rasp"),
	// SHIELD: AI app security — per-app settings; the SDKs' routes are runtime routes (below).
	security("/api/ai-security"),
	security("/api/governance/approved-models"),
	security("/api/compliance/enforcement-policy"),
	// SHIELD: OpenShell enforcement — delivered with the enforcement policy.
	security("/api/compliance/openshell"),
	security("/api/compliance/guard-events"),
	security("/api/compliance/injection-events"),
	// SHIELD: NVIDIA OpenShell sandbox decisions.
	security("/api/openshell/decisions"),
	security("/api/compliance/violations"),
	// SHIELD: Command — the organization-wide security summary (Business on the hosted SaaS).
	security("/api/command/security"),
	// SHIELD: response rules — Security → WAF → Response rules.
	security("/api/response-rules"),
	// SHIELD: external firewalls — attached cloud firewalls and their Shield360 entries.
	security("/api/external-firewalls"),
	// SHIELD: security rules engine — Security → Application security → Rules.
	security("/api/security/rules"),
	// SHIELD: block everywhere — one block fanned out to Edge, SDKs, RASP and external firewalls.
	security("/api/blocks"),
	security("/api/security/identity-providers"),
	// SHIELD: Security command center — the Security home's one aggregate read and its actions.
	security("/api/security/command-center"),
	// SHIELD: AI Defense command center — Security → AI Defense and its drill-down.
	security("/api/security/ai-defense"),
	// SHIELD: security overview charts — Security → Overview → Charts.
	security("/api/security/overview"),
	// SHIELD: security journey — Security → Overview → Journey: the tier, recommendations, decisions and comments.
	security("/api/security/journey"),
	// SHIELD: home posture — Home's funnel, score tiles and telemetry health are Security's.
	security("/api/home/security"),
	// SHIELD: live security views — the live connection map, attack stream, node stories and actor investigation.
	security("/api/security/live"),
	// SHIELD: investigation — one subject's timeline across Edge, app, OS, sign-ins and agents.
	security("/api/security/investigation"),
	// SHIELD: our networks — the organization's named networks the live map marks as ours.
	security("/api/security/networks"),
	// SHIELD: AI Defense — the missed-threat detectors' latest findings and their per-environment thresholds (…/settings).
	security("/api/security/missed-threats"),
	// SHIELD: email safety — the Outlook add-in checks' settings.
	security("/api/security/email-safety"),
	// SHIELD: email threats — campaigns down to one email's raw record (#1060).
	security("/api/security/email-threats"),
	// SHIELD: email connectors — Microsoft 365 and Google Workspace notifications and the scheduled run.
	security("/api/security/email-connectors"),
	// SHIELD: virtual patching — known CVEs in what the apps run, protect and the scheduled retire.
	security("/api/security/virtual-patching"),
	// SHIELD: virtual patching — the scheduled pull of the platform-level CVE protection feed; no module owns it.
	core("/api/security/patch-feed"),
	// SHIELD: AI Defense — rogue scores, attack chains, containments and their settings.
	security("/api/ai-defense"),
	// SHIELD: SOAR playbooks, threat intel and risk scoring.
	security("/api/security/playbooks"),
	security("/api/security/threat-intel"),
	security("/api/security/risk"),
	// SHIELD: red team.
	security("/api/red-team"),
	// SHIELD: account protection — behavioral monitoring and compromise detection.
	security("/api/account-protection"),
	// SHIELD: email security — org-wide inbound email scanning.
	security("/api/email-security"),
]);

/**
 * Routes a module lapsing never closes, by module: evidence and enforcement
 * keep flowing so that switching the module back on shows its history, and
 * so a lapsed payment never silently switches a protection off. Only the
 * screens and the configuration are gated. Each is matched as a prefix.
 */
export const RUNTIME_API_ROUTES: Readonly<Record<string, string>> = Object.freeze({
	// SHIELD: email connectors — providers announcing new mail; the connector keeps protecting while a module lapses.
	"/api/security/email-connectors/microsoft/notifications": "Microsoft Graph mail notifications for the email connector (enforcement)",
	"/api/security/email-connectors/google/push": "Gmail push notifications for the email connector (enforcement)",
	"/api/guard": "guard checks, events and config fetched by SDKs and extensions (enforcement)",
	// SHIELD: runtime protection — SDKs fetching their app's signed RASP config.
	"/api/rasp/config": "the signed runtime protection config SDKs fetch (enforcement)",
	// SHIELD: uploads — SDKs asking about an uploaded file's hash (deep scan; enforcement).
	"/api/rasp/upload-reputation": "upload hash reputation lookups by SDKs (enforcement)",
	// SHIELD: behavior profiles — SDKs reporting the shapes their app uses at its sinks (the admin routes stay gated).
	"/api/app-security/rasp/behavior": "behavior shapes reported by RASP SDKs for their app's profile (evidence)",
	// SHIELD: code security — CI keeps sending scans while the module is off, so switching it back on shows the history.
	"/api/code-security/scans": "code and image scans sent by `shield360 scan` in CI (evidence)",
	"/api/budgets/decision": "budget enforcement decisions fetched by the AI proxy, coding-agent hooks and the extension (enforcement)",
	"/api/mcp": "MCP gateway traffic (enforcement)",
	// SHIELD: AI app security — what apps' SDKs fetch and report (policy, events, limit counters, MCP tools).
	"/api/ai-security/config": "AI security policy fetched by app SDKs (enforcement)",
	"/api/ai-security/events": "AI security events reported by app SDKs (enforcement)",
	"/api/ai-security/limits/sync": "per end-user limit counters synced by app SDKs (enforcement)",
	"/api/ai-security/mcp/observe": "MCP tools reported by app SDKs for approval (enforcement)",
	// SHIELD: agent authorization — the AI proxy's and agents' own decisions and elevation requests.
	"/api/agent-authorization/check": "agent authorization decisions for the AI proxy (enforcement)",
	"/api/agent-authorization/request-access": "agents asking for a missing scope (enforcement)",
	// SHIELD: delegation through hand-offs — an agent handing work on to another agent.
	"/api/agent-authorization/delegations": "agents handing work on with a delegation token (enforcement)",
	// SHIELD: agent mandates — agents asking before they pay, and merchants checking a proof.
	"/api/agent-mandates/authorize": "agents asking before they pay under a person's mandate (enforcement)",
	"/api/agent-mandates/keys": "public keys proofs of authority are signed with",
	"/api/agent-mandates/verify": "public verification of an agent's proof of authority",
	// SHIELD: inbound agents — SDK verifiers following the receiver policy and reporting their checks.
	"/api/inbound-agents/policy": "the receiver policy SDK verifiers follow (enforcement)",
	"/api/inbound-agents/decisions": "inbound agent checks reported by SDK verifiers (evidence)",
	// SHIELD: Defend — apps' Defend SDKs fetching their signed policy and the decisions feed, counting shared rates, reporting.
	"/api/defend/policy": "the signed Defend policy apps fetch (enforcement)",
	"/api/defend/decisions": "the Defend decisions feed apps check every few seconds (enforcement)",
	"/api/defend/decide": "shared rate-limit counts for Defend (enforcement)",
	"/api/defend/report": "Defend blocks and trap hits reported by apps (evidence)",
	// SHIELD: agent request signing — agents keep their keys published, and sites read the directory.
	"/api/agent-signing/sdk/signer": "where an agent's signing keys are published (enforcement)",
	"/api/agent-signing/sdk/keys": "agents registering and refreshing their request-signing keys (enforcement)",
	"/api/agent-signing/directory": "the public key directory websites verify agents' requests against",
	// SHIELD: agent passports — agents asking for a passport, and receivers checking one.
	"/api/agent-passports": "agents asking for a passport to show a receiver (enforcement)",
	"/api/agent-passports/keys": "public keys agent passports are signed with",
	"/api/agent-passports/verify": "public verification of an agent passport",
	"/api/rule-engine/evaluate": "SDK rule evaluation at run time",
	"/api/prompt/get": "SDK prompt fetch",
	"/api/prompt/get-compiled": "SDK prompt fetch",
	"/api/vault/get": "SDK secret fetch",
	"/api/vault/get-secrets": "SDK secret fetch",
	// SHIELD: feature flags — apps keep evaluating their flags when the module lapses.
	"/api/flags/rules": "SDK feature flag rules fetch",
	"/api/evaluation/offline": "SDK-submitted evaluation results (data)",
	"/api/feedback": "SDK-submitted user feedback (data)",
	"/api/controller/poll": "controller agents polling",
	"/api/evidence/verify": "public verification of an evidence package",
	"/api/evidence/keys": "public keys evidence packages are signed with",
	"/api/compliance/legal-holds/preserve": "scheduled preservation of held records (a legal duty)",
	// SHIELD: "Secured by Shield360" badge — answers "unavailable" itself when the module lapses.
	"/api/badges": "public badge statements and their keys (answer unavailable without the module)",
	"/api/app-badges/cron": "scheduled badge evaluation, which revokes badges whose module lapsed",
});

/**
 * Routes that reveal raw sensitive values: when the organisation's modules
 * cannot be read, these refuse rather than allow (catalog.ts, whenUnknown).
 */
export const FAIL_CLOSED_API_ROUTES: readonly string[] = Object.freeze([
	"/api/visibility/ai-accounts/reveal",
	// SHIELD: stored prompt and response text of an AI interaction.
	"/api/compliance/ai-interactions/content",
	// SHIELD: sensitive-value reveal — the value behind a finding.
	"/api/inspection/findings/reveal",
	// SHIELD: credential findings — the credential behind a finding, from the credential store.
	"/api/inspection/findings/credential/reveal",
]);

/**
 * A route matched exactly, segment by segment (`*` is any one segment), for
 * the given methods only. Unlike the module tables, an entry never covers
 * what is beneath it: a tier or an exemption opens only what it names.
 */
export type MethodRoute = { path: string; methods: readonly string[] };

/**
 * The discovery tier: the routes of a module an organisation may use without
 * holding it, when plans.ts DISCOVERY_MODULES lists the module (every hosted
 * organisation, Personal included). Read-only — the Visibility reads are
 * POSTs that change nothing. Enforcement, configuration and raw values stay
 * with the full module: policies, approved models, guard settings, agent
 * access, SIEM, detections, AI account settings and reveal are not here.
 */
export const DISCOVERY_API_ROUTES: Readonly<Partial<Record<ModuleId, readonly MethodRoute[]>>> = Object.freeze({
	security: Object.freeze([
		// Shadow AI: what is in use, where, by whom, and what is not approved.
		{ path: "/api/visibility/summary", methods: ["POST"] },
		{ path: "/api/visibility/usage", methods: ["POST"] },
		{ path: "/api/visibility/breakdown", methods: ["POST"] },
		{ path: "/api/visibility/websites", methods: ["POST"] },
		// SHIELD: AI hostnames and on-device AI in running applications.
		{ path: "/api/visibility/ai-signals", methods: ["POST"] },
		{ path: "/api/visibility/flow", methods: ["POST"] },
		{ path: "/api/visibility/week", methods: ["POST"] },
		{ path: "/api/visibility/drilldown", methods: ["POST"] },
		{ path: "/api/governance/approved-models/usage", methods: ["POST"] },
		// People and computers.
		{ path: "/api/visibility/fleet", methods: ["POST"] },
		{ path: "/api/visibility/roster", methods: ["POST"] },
		{ path: "/api/visibility/options", methods: ["POST"] },
		{ path: "/api/visibility/directory", methods: ["POST"] },
		{ path: "/api/visibility/extension", methods: ["POST"] },
		// AI accounts: personal versus company, masked as the plan masks them.
		{ path: "/api/visibility/ai-accounts", methods: ["POST"] },
	]),
});

/** The pages of the discovery tier, matched exactly (see DISCOVERY_API_ROUTES). */
export const DISCOVERY_PAGE_ROUTES: Readonly<Partial<Record<ModuleId, readonly string[]>>> = Object.freeze({
	security: Object.freeze([
		"/visibility",
		"/visibility/people",
		"/visibility/computers",
		"/visibility/person",
		"/visibility/computer",
		"/visibility/ai-accounts",
	]),
});

/**
 * SHIELD: app limits (SaaS) — routes another module opens too, with a
 * narrower view the route itself serves. Matched exactly, like the tiers
 * above; the owner's other routes stay the owner's. Hosted SaaS only: a
 * self-hosted licence decides its modules on its own.
 *
 * The applications list (/agents, GET /api/agents) is Security's: agents,
 * tools, versions, the agent graph and live traffic. An organisation that
 * holds Observability without Security — Free included — sees the
 * applications it connected, and only those: the route answers with the
 * applications-only view, capped at the plan's production apps
 * (app/api/agents/route.ts). Agent detail and live traffic stay Security's.
 *
 * SHIELD: free app protection (SaaS) — WAF & RASP for one app, the free tool
 * (plans.ts SOLD_FEATURES app_protection). An organisation holding
 * Observability without Security manages and monitors the WAF and runtime
 * protection of its plan's production apps (Free: one): the WAF & RASP page,
 * Application security's list and app page, and the RASP decision queue, with
 * the reads and writes those screens make. The narrower view is served by
 * lib/billing/app-protection.ts: RASP settings and queue decisions for an app
 * beyond the plan's count are refused with an upgrade (402), Tetragon's events
 * stay Security's, and the protection overview says what Free includes.
 * Edge enrollment and settings are core (/api/edge) and the SDKs' signed
 * config a runtime route, so neither needs an entry. Detections beyond these
 * apps' WAF and RASP events, cases, the analyst, vulnerabilities, code and AI
 * security stay Security's.
 */
const FREE_PROTECTION: readonly ModuleId[] = Object.freeze(["observability"] as ModuleId[]);

export const SHARED_API_ROUTES: readonly (MethodRoute & { modules: readonly ModuleId[] })[] = Object.freeze([
	{ path: "/api/agents", methods: ["GET"], modules: Object.freeze(["observability"] as ModuleId[]) },
	// SHIELD: free app protection — the protection overview and the apps list (and one app).
	{ path: "/api/application-security", methods: ["GET"], modules: FREE_PROTECTION },
	{ path: "/api/application-security/protection", methods: ["GET"], modules: FREE_PROTECTION },
	// One app's RASP settings; a new app beyond the plan's count is refused by the route.
	{ path: "/api/app-security/rasp", methods: ["GET", "PUT"], modules: FREE_PROTECTION },
	{ path: "/api/app-security/rasp/rules", methods: ["GET", "PUT"], modules: FREE_PROTECTION },
	{ path: "/api/app-security/rasp/report", methods: ["POST"], modules: FREE_PROTECTION },
	// SHIELD: RASP attacks — every protected app's attacks, on Security → RASP → Attacks.
	{ path: "/api/app-security/rasp/attacks", methods: ["POST"], modules: FREE_PROTECTION },
	// The RASP decision queue.
	{ path: "/api/app-security/rasp/queue", methods: ["POST"], modules: FREE_PROTECTION },
	{ path: "/api/app-security/rasp/queue/decisions", methods: ["POST"], modules: FREE_PROTECTION },
	{ path: "/api/app-security/rasp/queue/decisions/*/undo", methods: ["POST"], modules: FREE_PROTECTION },
	// SHIELD: behavior profiles — one app's profile and the changes to it (Security → Rules → RASP → Behavior).
	{ path: "/api/app-security/rasp/behavior-profile", methods: ["GET"], modules: FREE_PROTECTION },
	{ path: "/api/app-security/rasp/behavior-profile/decisions", methods: ["POST"], modules: FREE_PROTECTION },
	// WAF events (Shield360 Edge); the route refuses Tetragon's in the narrower view.
	{ path: "/api/app-security/runtime-events", methods: ["GET"], modules: FREE_PROTECTION },
]);

/** The pages of SHARED_API_ROUTES, matched segment by segment (`*` is any one segment). */
export const SHARED_PAGE_ROUTES: Readonly<Record<string, readonly ModuleId[]>> = Object.freeze({
	"/agents": Object.freeze(["observability"] as ModuleId[]),
	// SHIELD: free app protection.
	"/waf-rasp": FREE_PROTECTION,
	// The WAF and RASP pages the old WAF & RASP tabs became.
	"/security/waf": FREE_PROTECTION,
	"/security/waf/*": FREE_PROTECTION,
	"/security/rasp": FREE_PROTECTION,
	"/security/rasp/rules": FREE_PROTECTION,
	// SHIELD: security consolidation — Events, for the free tool its WAF and RASP layers (the host layer needs Security).
	"/security/events": FREE_PROTECTION,
	// SHIELD: one rules engine — WAF and RASP rules & setup are Protection settings of Security → Rules: the page opens
	// for the free tool narrowed to those two sections; the rules themselves (/api/security/rules) still need Security.
	"/security/rules": FREE_PROTECTION,
	"/application-security": FREE_PROTECTION,
	"/application-security/*": FREE_PROTECTION,
	"/compliance/rasp-decisions": FREE_PROTECTION,
});

/**
 * SHIELD: workspace detail drawers (workspace isolation, owner 2026-11-17) —
 * the reads behind the side panels a workspace shows for a record another
 * workspace owns, opened for the module of the workspace the panel is in:
 *   - Security's app page: the app's problems, SLOs and feature flags
 *     (Engineering's records, read with observability.read / flags.read);
 *   - Engineering's rule panel: one rule (Security's), from a prompt, a
 *     context, an evaluation type or a trace's governance;
 *   - Finance's session panel: the coding-agent sessions behind spend and one
 *     session's cost (Developer's, read with coding_agents.read).
 * Each is a GET or a read's POST; the route's own permission still applies.
 */
export const WORKSPACE_DETAIL_READS: readonly (MethodRoute & { modules: readonly ModuleId[]; except?: readonly string[] })[] = Object.freeze([
	// SHIELD: problem investigation — one segment only: /api/telemetry/problems/<id>/investigation stays Observability's (Engineering), like the rest of /api/telemetry.
	{ path: "/api/telemetry/problems/*", methods: ["GET"], modules: Object.freeze(["security"] as ModuleId[]) },
	{ path: "/api/telemetry/slos", methods: ["GET"], modules: Object.freeze(["security"] as ModuleId[]) },
	{ path: "/api/telemetry/slos/*", methods: ["GET"], modules: Object.freeze(["security"] as ModuleId[]), except: ["/api/telemetry/slos/suggest", "/api/telemetry/slos/openslo"] },
	{ path: "/api/telemetry/services/flags", methods: ["GET"], modules: Object.freeze(["security"] as ModuleId[]) },
	{ path: "/api/flags", methods: ["GET"], modules: Object.freeze(["security"] as ModuleId[]) },
	{
		path: "/api/flags/*",
		methods: ["GET"],
		modules: Object.freeze(["security"] as ModuleId[]),
		except: ["/api/flags/rules", "/api/flags/cron", "/api/flags/segments", "/api/flags/schedules", "/api/flags/automations", "/api/flags/experiments"],
	},
	{ path: "/api/rule-engine/rules/*", methods: ["GET"], modules: Object.freeze(["observability"] as ModuleId[]) },
	{ path: "/api/coding-agents/sessions", methods: ["POST"], modules: Object.freeze(["finance"] as ModuleId[]) },
	{ path: "/api/coding-agents/sessions/*/digest", methods: ["GET"], modules: Object.freeze(["finance"] as ModuleId[]) },
	// SHIELD: drill-down (F2) — the session's usage lines, in the same Finance panel.
	{ path: "/api/coding-agents/sessions/*/usage", methods: ["GET"], modules: Object.freeze(["finance"] as ModuleId[]) },
]);

/**
 * SHIELD: logs — routes a second module opens in full, on every channel:
 * unlike SHARED_API_ROUTES there is no narrower view and it is not hosted only.
 * Logs is included with Security or Observability, so an analyst holding only
 * Security can read logs and traces. Each entry is matched exactly and is a
 * read; a POST here changes nothing. `except` lists paths a `*` must not reach.
 *
 * Left with Observability on purpose: every write (saving a view, defining a
 * log metric, starting a background query, Explain with AI, which spends the
 * analyst's budget), the governance export, the pipeline settings, and the
 * rest of /api/telemetry, the service list behind the app picker included.
 */
export const LOGS_EITHER_API_ROUTES: readonly (MethodRoute & { modules: readonly ModuleId[]; except?: readonly string[] })[] = Object.freeze(
	(
		[
			// The log explorer.
			{ path: "/api/telemetry/logs", methods: ["POST"] },
			{ path: "/api/telemetry/logs/config", methods: ["POST"] },
			{ path: "/api/telemetry/logs/attribute-keys", methods: ["POST"] },
			{ path: "/api/telemetry/logs/facets", methods: ["POST"] },
			{ path: "/api/telemetry/logs/levels", methods: ["POST"] },
			{ path: "/api/telemetry/logs/patterns", methods: ["POST"] },
			{ path: "/api/telemetry/summary/logs", methods: ["POST"] },
			{ path: "/api/telemetry/logs/views", methods: ["GET"] },
			{ path: "/api/telemetry/logs/metrics", methods: ["GET"] },
			{ path: "/api/telemetry/logs/metrics/*/points", methods: ["GET"] },
			{ path: "/api/telemetry/logs/*", methods: ["GET"], except: ["/api/telemetry/logs/pipeline"] },
			{ path: "/api/telemetry/logs/*/context", methods: ["GET"] },
			// The trace explorer.
			{ path: "/api/telemetry/request", methods: ["POST"] },
			{ path: "/api/telemetry/request/config", methods: ["POST"] },
			{ path: "/api/telemetry/request/attribute-keys", methods: ["POST"] },
			{ path: "/api/telemetry/request/grouped", methods: ["POST"] },
			{ path: "/api/telemetry/summary/traces", methods: ["POST"] },
			{ path: "/api/telemetry/traces/facets", methods: ["POST"] },
			{ path: "/api/telemetry/llm/generation-health", methods: ["POST"] },
			{ path: "/api/telemetry/llm/agent-loop", methods: ["POST"] },
			{ path: "/api/telemetry/query-jobs", methods: ["GET"] },
			// One trace, in the explorer's side panel.
			{ path: "/api/telemetry/request/span/*", methods: ["GET"] },
			{ path: "/api/telemetry/request/span/*/heirarchy", methods: ["GET"] },
			{ path: "/api/telemetry/request/span/*/governance", methods: ["GET"] },
			{ path: "/api/telemetry/feedback/trace/*", methods: ["GET"] },
			// SHIELD: unified explore — logs and spans together, and their volume.
			{ path: "/api/telemetry/explore", methods: ["POST"] },
			{ path: "/api/telemetry/explore/histogram", methods: ["POST"] },
		] as (MethodRoute & { except?: readonly string[] })[]
	).map((route) => ({ ...route, modules: Object.freeze(["security"] as ModuleId[]) }))
);

/**
 * Every read a second module opens: Security's log and trace explorers, and
 * SHIELD: workspace detail drawers — the reads a workspace's side panels make
 * of a record another workspace owns, so the panel opens for someone holding
 * only the workspace it is shown in. Reads only; every write stays with the owner.
 */
export const EITHER_MODULE_API_ROUTES: readonly (MethodRoute & { modules: readonly ModuleId[]; except?: readonly string[] })[] = Object.freeze([
	...LOGS_EITHER_API_ROUTES,
	...WORKSPACE_DETAIL_READS,
]);

/**
 * The pages of EITHER_MODULE_API_ROUTES, matched exactly. SHIELD: workspace
 * isolation — none: /logs and /logs/traces are Engineering's alone; Security
 * reads the same routes from its own pages, /security/logs and
 * /security/traces (Security's module).
 */
export const EITHER_MODULE_PAGE_ROUTES: Readonly<Record<string, readonly ModuleId[]>> = Object.freeze({});

/**
 * Routes no module closes, whatever the organisation holds.
 *
 * Legal holds: an organisation without Compliance can still see the holds it
 * placed, export what they keep and release them — a hold it could neither
 * see nor end would keep data against its will. Placing a new hold still
 * needs Compliance.
 *
 * Model providers, read: Rex (the AI assistant) is core and lists the
 * configured model providers to chat through. Configuring providers
 * (POST, PUT, DELETE) stays Observability's (OpenGround).
 */
export const MODULE_EXEMPT_API_ROUTES: readonly MethodRoute[] = Object.freeze([
	{ path: "/api/compliance/legal-holds", methods: ["GET"] },
	{ path: "/api/compliance/legal-holds/*", methods: ["GET"] },
	{ path: "/api/compliance/legal-holds/*/release", methods: ["POST"] },
	{ path: "/api/compliance/legal-holds/*/export", methods: ["POST"] },
	{ path: "/api/openground/providers", methods: ["GET"] },
	// SHIELD: Investigate an issue — asked from Rex (core) and from Engineering's and Security's own pages.
	// Each tool is offered only when the organisation holds its module and the role holds its permission
	// (lib/platform/analyst/issue/access.ts), and asking needs Engineering or Security (server.ts).
	{ path: "/api/analyst/issues", methods: ["GET", "POST"] },
	{ path: "/api/analyst/issues/plan", methods: ["POST"] },
	{ path: "/api/analyst/issues/*", methods: ["GET", "PATCH", "DELETE"] },
	{ path: "/api/analyst/issues/*/turns", methods: ["POST"] },
]);

/** Pages no module closes (MODULE_EXEMPT_API_ROUTES backs what they show). */
export const MODULE_EXEMPT_PAGE_ROUTES: readonly string[] = Object.freeze(["/compliance/legal-holds"]);

const segmentsMatch = (pattern: string, pathname: string) => {
	const want = pattern.split("/");
	const have = pathname.split("/");
	return want.length === have.length && want.every((part, i) => part === "*" ? have[i].length > 0 : part === have[i]);
};

const methodRouteMatches = (routes: readonly MethodRoute[], pathname: string, method: string) => {
	const path = normalisePath(pathname);
	const verb = (method || "GET").toUpperCase();
	return routes.some((route) => route.methods.includes(verb) && segmentsMatch(route.path, path));
};

/** The module whose discovery tier opens this API request, else null. */
export function discoveryModuleForApi(pathname: string, method: string): ModuleId | null {
	for (const [module, routes] of Object.entries(DISCOVERY_API_ROUTES)) {
		if (routes && methodRouteMatches(routes, pathname, method)) return module as ModuleId;
	}
	return null;
}

/** The module whose discovery tier opens this page, else null. */
export function discoveryModuleForPage(pathname: string): ModuleId | null {
	const path = normalisePath(pathname);
	for (const [module, pages] of Object.entries(DISCOVERY_PAGE_ROUTES)) {
		if (pages?.includes(path)) return module as ModuleId;
	}
	return null;
}

/** SHIELD: app limits — the modules besides the owner that open this API request with a narrower view (SHARED_API_ROUTES). */
export function sharedModulesForApi(pathname: string, method: string): readonly ModuleId[] {
	const path = normalisePath(pathname);
	const verb = (method || "GET").toUpperCase();
	return SHARED_API_ROUTES.find((route) => route.methods.includes(verb) && segmentsMatch(route.path, path))?.modules ?? [];
}

/** SHIELD: app limits — the modules besides the owner that open this page with a narrower view (SHARED_PAGE_ROUTES). */
export function sharedModulesForPage(pathname: string): readonly ModuleId[] {
	const path = normalisePath(pathname);
	const entry = Object.keys(SHARED_PAGE_ROUTES).find((pattern) => segmentsMatch(pattern, path));
	return entry ? SHARED_PAGE_ROUTES[entry] : [];
}

/** SHIELD: logs — the modules besides the owner that open this API request in full (EITHER_MODULE_API_ROUTES). */
export function eitherModulesForApi(pathname: string, method: string): readonly ModuleId[] {
	const path = normalisePath(pathname);
	const verb = (method || "GET").toUpperCase();
	return EITHER_MODULE_API_ROUTES.find((route) => route.methods.includes(verb) && segmentsMatch(route.path, path) && !route.except?.includes(path))?.modules ?? [];
}

/** SHIELD: logs — the modules besides the owner that open this page in full (EITHER_MODULE_PAGE_ROUTES). */
export function eitherModulesForPage(pathname: string): readonly ModuleId[] {
	const path = normalisePath(pathname);
	return Object.prototype.hasOwnProperty.call(EITHER_MODULE_PAGE_ROUTES, path) ? EITHER_MODULE_PAGE_ROUTES[path] : [];
}

/** Whether no module closes this API request (MODULE_EXEMPT_API_ROUTES). */
export const isModuleExemptApi = (pathname: string, method: string) => methodRouteMatches(MODULE_EXEMPT_API_ROUTES, pathname, method);

/** Whether no module closes this page. */
export const isModuleExemptPage = (pathname: string) => MODULE_EXEMPT_PAGE_ROUTES.includes(normalisePath(pathname));

const covers = (entry: string, pathname: string) =>
	entry === "/" ? pathname === "/" : pathname === entry || pathname.startsWith(`${entry}/`);

function longestMatch(routes: readonly ModuleRoute[], pathname: string): ModuleRoute | null {
	let best: ModuleRoute | null = null;
	for (const route of routes) {
		if (covers(route.path, pathname) && (!best || route.path.length > best.path.length)) best = route;
	}
	return best;
}

/** Strips a query string or fragment, and a trailing slash. */
export function normalisePath(path: string): string {
	const bare = path.split(/[?#]/)[0] || "/";
	return bare.length > 1 && bare.endsWith("/") ? bare.slice(0, -1) : bare;
}

/** The module an API path belongs to; null when no entry covers it. */
export function moduleForApiPath(pathname: string): ModuleOrCore | null {
	return longestMatch(API_MODULE_ROUTES, normalisePath(pathname))?.module ?? null;
}

/** The module an app page belongs to; null when no entry covers it. */
export function moduleForPagePath(pathname: string): ModuleOrCore | null {
	return longestMatch(PAGE_MODULE_ROUTES, normalisePath(pathname))?.module ?? null;
}

/** Whether a module lapsing leaves this API path open (RUNTIME_API_ROUTES). */
export function isRuntimeApiPath(pathname: string): boolean {
	const path = normalisePath(pathname);
	return Object.keys(RUNTIME_API_ROUTES).some((entry) => covers(entry, path));
}

export function isFailClosedApiPath(pathname: string): boolean {
	const path = normalisePath(pathname);
	return FAIL_CLOSED_API_ROUTES.some((entry) => covers(entry, path));
}
