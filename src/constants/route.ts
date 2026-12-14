// SHIELD: landing — /home holds no page any more: it sends the person to the
// Security command center, or to their own workspace home (lib/workspaces/landing.ts).
// "/" leads there too (app/page.tsx), which the portal and trust hosts rely on.
export const DEFAULT_LOGGED_IN_ROUTE = "/home";
export const ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN = [
	// SHIELD: operator console — a customer relay's signed batch (the customer's
	// pinned key is the authentication; a 404 unless SHIELD360_OPS_CONSOLE is on).
	"/api/ops/ingest",
	// SHIELD: usage reporting — a self-hosted install's signed usage report
	// (portal host only; the install's pinned key is the authentication).
	"/api/portal/usage",
	"/api/prompt/get-compiled",
	"/api/vault/get-secrets",
	"/api/rule-engine/evaluate",
	"/api/evaluation/offline",
	// SHIELD: collectors authenticate with an install key or their own token,
	// checked in the handler. These routes read no session cookie.
	"/api/collector/enroll",
	// SHIELD: Shield360 Edge enrolls with an Edge enrollment token and reports
	// its heartbeat with its own collector token, both checked in the handler.
	"/api/edge/enroll",
	"/api/edge/heartbeat",
	"/api/edge/flagged-clients",
	// SHIELD: fast delivery — the version of an Edge instance's access lists (device credential).
	"/api/edge/decisions",
	// SHIELD: host agent — heartbeat, decisions and reports with its own collector token, checked in the handler.
	"/api/host-agent/heartbeat",
	"/api/host-agent/decisions",
	"/api/host-agent/report",
	// SHIELD: agent model keys an Edge instance accepts (device credential).
	"/api/edge/agent-keys",
	// SHIELD: trusted device keys an Edge instance accepts (device credential).
	// Missing from #1145, so the middleware answered Edge's sync before the handler ran.
	"/api/edge/devices",
	// SHIELD: Shield360 Edge downloads — the platforms and checksums served
	// and the installers, fetched before a machine has any credential. They
	// carry no secrets; enrolling still needs an Edge enrollment token. The
	// rest of /api/edge (tokens, instances, settings) still needs a session.
	"/api/edge/targets",
	"/api/edge/install-edge.sh",
	"/api/edge/install-edge.ps1",
	// SHIELD: a browser extension installed by hand redeems a one-time
	// connection code here; the code is the credential, checked in the handler.
	"/api/collector/connect",
	// SHIELD: budget enforcement — the AI proxy, coding-agent hooks and the
	// browser extension ask for a spend decision with their collector token,
	// checked in the handler. Without this entry the middleware answered 401
	// before the handler ran, every enforcement point failed open, and no
	// budget was ever enforced.
	"/api/budgets/decision",
	// SHIELD: the MCP gateway; agents authenticate with their own tokens.
	"/api/mcp",
	// SHIELD: Copilot integration — the OAuth token endpoint (the client
	// authenticates with its agent id and token, checked in the handler) and
	// the authorization endpoint, which reads the session itself and sends a
	// signed-out person to sign in; its consent form carries a signed token
	// and is checked against the deployment's own origin.
	"/api/mcp/oauth/token",
	"/api/mcp/oauth/authorize",
	// SHIELD: the Slack app's interactivity URL (approval buttons). The
	// handler verifies Slack's signature before reading the body.
	"/api/alerting/slack/interactions",
	// SHIELD: incidents — signed, single-use acknowledge/resolve links in
	// notifications. The handler checks the HMAC token before reading
	// anything; GET only shows a confirmation, POST acts once.
	"/api/alerting/incident-action",
	// SHIELD: gated demo — the form on shield360.ai. Public by design: it
	// keeps a lead and returns a demo link; limited per address in the handler.
	"/api/demo/leads",
	// SHIELD: gated demo — fresh signed links to a tour, for a valid demo pass only.
	"/api/demo/video",
	// SHIELD: compliance toolkit — the download form on shield360.ai. Public by
	// design: it keeps a lead and returns signed links; limited per address in the handler.
	"/api/toolkit/leads",
	// SHIELD: trust center — the access-request form on the public trust page.
	// Public by design: the handler checks the origin, rate limits by address
	// and needs a Shield360 Bot Check pass; it reads no session.
	"/api/trust/access-requests",
	// SHIELD: Base316 billing events. The handler verifies the delivery's
	// HMAC signature before reading it; there is no session to check.
	"/api/billing/base316/webhook",
	// SHIELD: the Teams bot's messaging endpoint. The handler accepts only a
	// Bot Framework token for this bot, verified against Microsoft's keys.
	"/api/alerting/teams/messages",
	// SHIELD: the browser extension's update manifest. Chrome and Edge fetch
	// it without cookies; it names a version and a download link, no secrets.
	"/api/extension/updates.xml",
	// SHIELD: evidence packages — the public keys and the verify endpoint a
	// third-party auditor uses without an account. Public keys and a
	// signature/record check only; neither reads a session or changes anything.
	"/api/evidence/keys",
	"/api/evidence/verify",
	// SHIELD: the shield360.ai assessment asks for a report by email. No
	// session is read; the handler allows only the configured site's origin,
	// rate limits by caller, address and deployment, and answers 404 unless
	// SHIELD360_ASSESSMENT_ORIGINS is set. Unsubscribe checks an HMAC token.
	"/api/assessment/report",
	"/api/assessment/unsubscribe",
	// SHIELD: licensing — the signed licence revocation list (licence ids
	// only), fetched by release builds and by self-hosted installs that opt in.
	// GET only, reads no session; 404 outside the cloud edition.
	"/api/licenses/revocations",
	// SHIELD: runtime security — Shield360's baseline Tetragon TracingPolicies,
	// for `kubectl apply -f <server>/api/downloads/tetragon-policies`. Static
	// text embedded at build time; GET only, reads no session.
	"/api/downloads/tetragon-policies",
	// SHIELD: agent mandates — the public key a proof of authority names and
	// the verify endpoint a merchant asks without an account. One key by its
	// id, and the state of the one payment a proof is for; nothing is listed
	// or changed.
	"/api/agent-mandates/keys",
	"/api/agent-mandates/verify",
	// SHIELD: agent passports — the public key a passport names and the
	// verify endpoint a receiver asks without an account. One key by its id,
	// and whether one passport is valid; nothing is listed or changed.
	"/api/agent-passports/keys",
	"/api/agent-passports/verify",
	// SHIELD: "Secured by Shield360" badge — the public key a badge statement
	// names. One key by its id; nothing is listed or changed.
	"/api/badges/keys",
	// SHIELD: Shield360 Bot Check — called from customers' pages and servers.
	// The challenge is signed and rate limited in the handler; siteverify's
	// credential is the site secret in its body, checked in the handler. The
	// console's routes under /api/bot-check/sites are not on this list.
	"/api/bot-check/challenge",
	"/api/bot-check/siteverify",
	// SHIELD: email connectors — Microsoft Graph's change and lifecycle
	// notifications (the handler echoes Graph's validation token, and checks
	// each item's clientState in constant time and its tenant), and Pub/Sub's
	// push for Gmail (the handler verifies Google's OIDC token first). Neither
	// reads a session.
	"/api/security/email-connectors/microsoft/notifications",
	"/api/security/email-connectors/google/push",
	// SHIELD: trusted device keys — a kiosk asks to be paired with the app's
	// public browser key (query string); the handler refuses any secret key or
	// Authorization header, checks the Origin against the key's allow-list
	// when one is sent, and needs the kiosk's own signature. No session.
	"/api/devices/pairings",
];

/**
 * SHIELD: routes a third party calls with its OWN signed JWT as a Bearer
 * token (not a Shield360 API key), verified in the handler against that
 * party's published keys: Google Pub/Sub push (OIDC) for the Gmail connector,
 * and the Bot Framework for the Teams bot. Middleware lets the Bearer header
 * through to these exact paths only, drops any cookie, and never asks
 * /api/auth/verify-key about it. Each must also be in
 * ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN.
 */
export const EXTERNAL_JWT_ROUTES = ["/api/security/email-connectors/google/push", "/api/alerting/teams/messages"];

/**
 * SHIELD: routes an agent calls with its own token (Bearer s360a_…), checked
 * in the handler (agent-authorization/principal.ts). The token is not an API
 * key, so /api/auth/verify-key would refuse it; no cookie or tenant
 * header reaches these routes.
 */
export const AGENT_TOKEN_ROUTES = ["/api/agent-authorization/check", "/api/agent-authorization/request-access", "/api/agent-mandates/authorize", "/api/agent-passports", "/api/agent-authorization/delegations"];
/** Keep in step with AGENT_TOKEN_PREFIX (agent-gateway/identity.ts), which the middleware cannot import. */
export const AGENT_TOKEN_BEARER_PREFIX = "s360a_";

/** Routes that don't require auth, matched by prefix (for dynamic segments). */
export const ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN = [
	"/api/evaluation/offline/",
	// SHIELD: gateway workspaces — /api/mcp/w/<slug>, the MCP gateway narrowed
	// to a workspace. Agent tokens and OAuth access tokens only, checked in the
	// handler, exactly as on /api/mcp.
	"/api/mcp/w/",
	"/api/collector/device/",
	// SHIELD: browser monitoring — the Web SDK sends from customers' pages with
	// a public browser key in the query string; the handler checks the key, the
	// Origin against its allow-list and refuses secret API keys. No session.
	"/api/browser-ingest/",
	// SHIELD: the hosted AI proxy's service routes. The handler accepts only
	// the service secret (X-Shield360-Hosted-Proxy-Secret), never a session,
	// and answers 404 where no secret is configured.
	"/api/internal/hosted-proxy/",
	// SHIELD: virtual patching — the CVE protection feed's publish route. The
	// handler accepts only the publish secret (constant time), answers 404
	// where none is configured, and stores only a document whose Ed25519
	// signature verifies.
	"/api/internal/patch-feed",
	// SHIELD: the CLI binaries and install scripts a machine fetches before it
	// has any credential. They carry no secrets; enrolling still needs the
	// organisation's install key.
	"/api/cli/",
	// SHIELD: the Shield360 Edge binaries (see /api/edge/targets above).
	"/api/edge/download/",
	// SHIELD: the browser extension package, fetched by managed browsers from
	// the update manifest. It contains no secrets; its configuration comes
	// from device policy. /api/extension/info still needs a session.
	"/api/extension/download/",
	// SHIELD: the VS Code / Cursor / Windsurf extension package (.vsix). Same for
	// everyone, no secrets; /api/ide/info still needs a session.
	"/api/ide/download/",
	// SHIELD: Copilot integration — the Shield360 Copilot agent API. Agent
	// tokens and OAuth access tokens only, checked in the handler; a session
	// cookie is never read, so there is nothing for CSRF to ride on.
	"/api/copilot/",
	// SHIELD: "Secured by Shield360" badge — a badge's public statement
	// (GET /api/badges/<public id>), read by anyone a site's visitors send. It
	// reads no session and changes nothing; the settings live under
	// /api/app-badges/, which this prefix does not cover.
	"/api/badges/",
	// SHIELD: trusted device keys — the kiosk polls its pairing
	// (/api/devices/pairings/<128-bit id>?key=<public browser key>). The
	// confirm route under this prefix accepts only a verified API key in the
	// handler, never a session.
	"/api/devices/pairings/",
];

export const ALLOWED_SHIELD360_ROUTES_WITH_TOKEN = [
	"/api/prompt/get-compiled",
	"/api/vault/get-secrets",
	"/api/rule-engine/evaluate",
	"/api/controller/poll",
	// SHIELD: no "/api/api-key" here. A key must never list, create or revoke
	// keys, so those routes answer a Bearer request with 403 in middleware.
	"/api/db-config",
	// SHIELD: apps using the SDK report what their guards stopped.
	"/api/guard/events",
	"/api/guard/config",
	// SHIELD: apps check text before sending it to a model (guard check API).
	"/api/guard/check",
	// SHIELD: AI app security — the SDK's signed policy, its events, its limit
	// counter sync and the MCP tools it saw, with the environment's API key.
	"/api/ai-security/config",
	"/api/ai-security/events",
	"/api/ai-security/limits/sync",
	"/api/ai-security/mcp/observe",
	// SHIELD: cost per app — the SDK asks for its app's budget decision with
	// the environment's API key (collector tokens keep the no-token entry).
	"/api/budgets/decision",
	// SHIELD: runtime protection — SDKs fetch their app's signed RASP config.
	"/api/rasp/config",
	// SHIELD: behavior profiles — SDKs report the shapes their app uses at its sinks.
	"/api/app-security/rasp/behavior",
	// SHIELD: auditors' scripts download the AI inventory with a project API
	// key. Read-only; the route checks inventory.read for the key's creator.
	"/api/governance/inventory/export",
	// SHIELD: and the control status and its evidence export, the same way:
	// the routes check compliance.read for the key's creator, and the key's
	// own database config is the tenant.
	"/api/governance/controls",
	"/api/governance/controls/export",
	// SHIELD: control status history, the same way.
	"/api/governance/controls/history",
	// SHIELD: and the AI risk register, the same way; the route checks risk.read.
	"/api/governance/risks/export",
	// SHIELD: activity provenance, the same way: the routes check
	// provenance.read (provenance.export for the export) for the key's creator,
	// and the key's own database config is the tenant.
	"/api/provenance",
	"/api/provenance/record",
	"/api/provenance/session",
	"/api/provenance/cost",
	"/api/provenance/export",
	// SHIELD: activity provenance integrity — checking the hash chain (provenance.read).
	"/api/provenance/verify",
	// SHIELD: NVIDIA OpenShell sandbox decisions — the route checks
	// provenance.read for the key's creator and reads the key's own database.
	"/api/openshell/decisions",
	// SHIELD: inbound agents — the SDK verifiers read the receiver policy and
	// report their checks with the environment's API key. The handlers accept
	// only a verified key and act on its own database config.
	"/api/inbound-agents/policy",
	"/api/inbound-agents/decisions",
	// SHIELD: agent request signing — an agent's SDK reads its signer and
	// registers its public key with the environment's API key. The handlers
	// accept only a verified key and act on its own database config.
	"/api/agent-signing/sdk/signer",
	"/api/agent-signing/sdk/keys",
	// SHIELD: user feedback — the SDKs report end users' ratings with the
	// environment's API key; the handler acts on the key's own database config.
	"/api/feedback",
	// SHIELD: feature flags — SDKs poll the environment's flags with its API
	// key. The handler accepts only a verified key and reads its own database
	// config; GET only, answered 304 when nothing changed.
	"/api/flags/rules",
	// SHIELD: the Shield360 MCP server for AI assistants — a person's API key.
	// The handler accepts only a verified key, acts as its creator on the key's
	// own database config, and checks each tool as the screen it reads.
	"/api/assistant/mcp",
	// SHIELD: code security — `shield360 scan` (and the GitHub action) uploads
	// a scan with the environment's API key. The handler resolves the key's own
	// database config and checks ai_security.manage for its creator. Exact
	// path only: findings, components and history stay signed-in reads.
	"/api/code-security/scans",
	// SHIELD: trusted device keys — the app's server registers, lists and
	// revokes its users' devices with the environment's API key. The handler
	// accepts only a verified key and acts on its own database config.
	"/api/devices",
];

export const ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN = [
	"/api/telemetry/",
	// SHIELD: the OTLP entrance for SDKs. The middleware verifies the bearer
	// key here and the handler decides whether that key's project is one the
	// bundled collector can serve. Without this entry the middleware's own
	// "not a token route" 403 answered every SDK before the handler ran.
	"/api/ingest/",
	"/api/rule-engine/",
	"/api/evaluation/",
	"/api/prompt/",
	"/api/vault/",
	"/api/metrics/",
	"/api/chat/",
	"/api/pricing/export/",
	// SHIELD: CI starts agent-test runs with a project API key.
	"/api/agent-tests/ci/",
	// SHIELD: configuration as code — the Terraform provider manages alert
	// rules, SLOs and dashboards with a project API key. Each route checks the
	// key creator's permission (alerts.*, observability.read, dashboard.*) and
	// acts on the key's own project and database config.
	"/api/as-code/",
	// SHIELD: Shield360 for Microsoft 365 — the Office add-in, connected with a
	// project API key (pilots) or a person's own add-in sign-in. Every route
	// checks the caller's permission (lib/platform/office-addin/access.ts).
	"/api/office-addin/",
	// SHIELD: red team — the customer's runner (shield360 redteam run) claims a
	// run, reports what each step got back and checks the kill switch with a
	// project API key. Each route checks red_team.run and acts on the key's own
	// project and database config; the console's red team routes stay session-only.
	"/api/red-team/runner/",
	// SHIELD: attack range — the range orchestrator (examples/attack-range) sets
	// the layers, starts runs and reads evidence with the range environment's
	// API key. Every route refuses an environment the platform operator did not
	// list in SHIELD360_ATTACK_RANGE_ENVIRONMENTS (lib/red-team/range.ts).
	"/api/red-team/range/",
	// SHIELD: trusted device keys — /api/devices/<kid> (revoke) and
	// /api/devices/pairings/confirm, with the environment's API key; each
	// handler acts on the key's own database config.
	"/api/devices/",
];

export const CRON_JOB_ROUTES = [
	"/api/clickhouse/migrate",
	// SHIELD: marketplace metering — Edge marketplace usage to Base316, hourly.
	"/api/edge/metering/cron",
	"/api/evaluation/auto",
	"/api/pricing/auto",
	"/api/pricing/catalog-refresh",
	// SHIELD: virtual patching — the scheduled pull of the CVE protection feed.
	"/api/security/patch-feed/refresh",
	// SHIELD: virtual patching — the scheduled auto-retire of Known CVEs protections.
	"/api/security/virtual-patching/retire",
	// SHIELD: virtual patching — the daily public advisory import behind Known CVEs.
	"/api/security/virtual-patching/import",
	"/api/agents/materialize",
	"/api/telemetry-snapshot",
	"/api/chat/health",
	"/api/connector-sync",
	"/api/compliance/legal-holds/preserve",
	// SHIELD: organisation offboarding jobs.
	"/api/organisation/export/process",
	"/api/organisation/closure/run",
	// SHIELD: plans (hosted SaaS) — idle free organisations, receipts, retired databases.
	"/api/billing/plans/run",
	// SHIELD: alerts — rule evaluation, delivery and retention.
	"/api/alerting/cron/evaluate",
	"/api/alerting/cron/deliver",
	"/api/alerting/cron/retention",
	// SHIELD: budgets — measure, forecast and alert.
	"/api/budgets/cron",
	// SHIELD: behavior engine — the 10-minute run.
	"/api/behavior/cron",
	// SHIELD: log-based metrics — the scheduled run.
	"/api/log-metrics/cron",
	// SHIELD: data retention — purges a shortened retention period queued.
	"/api/data-retention/purge/cron",
	// SHIELD: SIEM and security-tool export.
	"/api/integrations/siem/run",
	// SHIELD: agent tests — scheduled runs and the run queue.
	"/api/agent-tests/cron",
	// SHIELD: AI inventory — the new-asset scan.
	"/api/governance/inventory/cron",
	// SHIELD: AI risk register — the risk scan.
	"/api/governance/risks/cron",
	// SHIELD: RASP learning mode — the daily learning run.
	"/api/app-security/rasp/learning/cron",
	// SHIELD: behavior profiles — the scheduled learning run.
	"/api/app-security/rasp/behavior-profile/cron",
	// SHIELD: durable ingest — the spool drainer.
	"/api/ingest-spool/cron",
	// SHIELD: code security — the daily dependency match.
	"/api/code-security/cron",
	// SHIELD: control status history — the daily snapshot.
	"/api/governance/controls/history/cron",
	// SHIELD: long-range telemetry — the rollup backfill and background queries.
	"/api/telemetry-rollups/backfill",
	"/api/telemetry-rollups/reset",
	"/api/telemetry-query-jobs/process",
	// SHIELD: the AI analyst — queued alert investigations.
	"/api/analyst/cron",
	// SHIELD: the AI analyst's own checks — the daily auditor and cost scan.
	"/api/analyst/checks/cron",
	// SHIELD: AI Defense — the missed-threat detectors.
	"/api/analyst/missed-threats/cron",
	// SHIELD: AI Defense — the log pattern miner.
	"/api/analyst/log-patterns/cron",
	// SHIELD: sequence policies — the after-the-fact scan.
	"/api/sequence-policies/cron/scan",
	// SHIELD: detection rules — the scan of rules that are due.
	"/api/rule-engine/detections/cron",
	// SHIELD: sensitive-data inspection on a schedule.
	"/api/inspection/cron/scan",
	// SHIELD: activity provenance integrity — signing checkpoints.
	"/api/provenance/cron/checkpoint",
	// SHIELD: the AI spend & risk report — the monthly email.
	"/api/reports/ai-spend-risk/cron",
	// SHIELD: usage metering — the daily recount and threshold alerts.
	"/api/usage/cron",
	// SHIELD: usage reporting — a self-hosted install's daily usage report.
	"/api/usage/report/cron",
	// SHIELD: "Secured by Shield360" badge — evaluate and revoke badges.
	"/api/app-badges/cron",
	// SHIELD: feature flags — scheduled rollout steps.
	"/api/flags/cron",
	// SHIELD: AI code — the repository walk.
	"/api/ai-code/cron",
	// SHIELD: billing — the fair-use meter.
	"/api/billing/fair-use/run",
	// SHIELD: email connectors — subscriptions, watches, the fallback read and the queue.
	"/api/security/email-connectors/cron",
];

// SHIELD: span rules — the bundled collector's callbacks. Middleware only
// checks the signal secret header is present (and drops cookies); the route
// handlers verify it against SHIELD360_SIGNAL_SECRET in constant time.
export const SIGNAL_INTERNAL_ROUTES = [
	"/api/internal/alerts/span-rules",
	"/api/internal/alerts/span-matches",
];
export const SIGNAL_SECRET_HEADER = "x-shield360-signal-secret";

// Non-API routes that are accessible without completing onboarding
export const ONBOARDING_WHITELIST_ROUTES = ["/onboarding"];
export const ONBOARDING_WHITELIST_ROUTE_PREFIXES = [
	"/organisation",
	// SHIELD: operator console — provider staff on the console deployment belong to no organisation.
	"/ops",
];

// API routes that are accessible without completing onboarding.
// Prefix entries must include a trailing slash to avoid overmatching sibling routes.
export const ONBOARDING_WHITELIST_API_ROUTES = {
	exact: {
		GET: [
			"/api/organisation",
			"/api/organisation/invitation",
			"/api/user/profile",
			"/api/auth/session",
			"/api/db-config",
			"/api/project/environment",
		],
		POST: [
			"/api/organisation",
			// SHIELD: plans — joins the organisations Base316 says the person belongs to.
			"/api/organisation/base316-sync",
			"/api/user/complete-onboarding",
			"/api/auth/session",
			"/api/db-config",
			"/api/clickhouse",
			"/api/project/environment",
			// Provisioning a cloud tenant's database is one of the steps that
			// completes onboarding, so it has to be reachable before onboarding
			// is complete — otherwise the step can never be satisfied.
			"/api/tenancy/provision",
		],
	},
	prefix: {
		// SHIELD: operator console — /api/ops/ (every route checks staff, MFA and that the console is on).
		GET: ["/api/organisation/", "/api/db-config/", "/api/ops/"],
		POST: [
			"/api/ops/",
			"/api/organisation/current/",
			"/api/organisation/invitation/",
			"/api/organisation/",
			"/api/db-config/",
		],
		PUT: ["/api/organisation/", "/api/db-config/"],
		PATCH: ["/api/organisation/", "/api/ops/"],
		DELETE: ["/api/organisation/invitation/", "/api/organisation/", "/api/db-config/"],
	},
} as const;

// Route format is methodtype: routepathregex[]
export const RESTRICTED_DEMO_ACCOUNT_ROUTES: Record<string, string[]> = {
	POST: ["/api/db-config", "/api/user/profile"],
	PUT: ["/api/db-config", "/api/vault"],
	DELETE: ["/api/db-config", "/api/api-key", "/api/vault", "/api/prompt-hub"],
};
