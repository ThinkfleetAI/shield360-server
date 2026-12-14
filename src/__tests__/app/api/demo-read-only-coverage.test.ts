/**
 * SHIELD: demo — which change routes the read-only demo reaches.
 *
 * The demo organisation refuses changes at three choke points: withAudit and
 * the permission/access wrappers for keys that are not reads (both through
 * lib/licensing/enforcement.ts -> lib/demo/read-only.ts), and withDemoReadOnly
 * for routes outside them. This test reads every route file and fails when a
 * POST/PUT/PATCH/DELETE handler reaches none of them and is not listed in
 * DEMO_OPEN with the reason it may stay open. An entry that is now covered, or
 * no longer exists, fails too, so the list stays honest.
 *
 * A change route guarded only by a "read" access key passes the permission
 * wrappers untouched (POST queries must keep working in the demo), so every
 * one is listed in DEMO_READ_KEYED with why it only reads. A read-keyed route
 * that writes (it once let the demo run agent materialisation and connector
 * syncs) must be wrapped in withDemoReadOnly instead.
 *
 * Outside the choke points entirely: GET/HEAD/OPTIONS. Every choke point lets
 * reads through, so a GET handler that changes something is not stopped by
 * any of them. Those found (by searching GET handlers for writes, syncs and
 * OAuth flows — best effort, not a proof) are listed in DEMO_GETS_THAT_CHANGE
 * and must be wrapped in withDemoReadOnly(handler, { allMethods: true }).
 * Reviewed and left open: compliance/enforcement-policy GETs create the
 * organisation's default policy row on first read (idempotent, defaults only);
 * organisation/export/[id]/download records a download of an export the demo
 * cannot create; connectors/types probes the scanner runtime (reads).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { join, relative } from "path";
import { isReadAccessKey } from "@/lib/licensing/enforcement";

const SRC = join(__dirname, "../../..");
const API_ROOT = join(SRC, "app/api");
const MUTATIONS = ["POST", "PUT", "PATCH", "DELETE"] as const;

type Coverage = "audit" | "permission" | "demo" | "read" | "none";
const ALL_METHODS = [...MUTATIONS, "GET"] as const;

function routeFiles(dir: string, acc: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const full = join(dir, name);
		if (statSync(full).isDirectory()) routeFiles(full, acc);
		else if (name === "route.ts") acc.push(full);
	}
	return acc;
}

/** The source text a handler export is built from, or null when the file does not export it. */
function exportExpression(source: string, method: string, depth = 0): string | null {
	const constant = source.match(new RegExp(`export const ${method}\\s*=([\\s\\S]*?)(?:;\\s*\\n|\\n\\s*\\n|$)`));
	if (constant) {
		let expr = constant[1];
		const alias = expr.trim();
		if (/^[A-Za-z_]\w*$/.test(alias)) {
			const decl = source.match(new RegExp(`const ${alias}\\s*=([\\s\\S]*?)(?:;\\s*\\n|\\n\\s*\\n)`));
			if (decl) expr = decl[1];
		}
		return expr;
	}
	if (new RegExp(`export (async )?function ${method}\\b`).test(source)) return "";
	const reexport = source.match(new RegExp(`export \\{[^}]*\\b${method}\\b[^}]*\\} from ["']@/([^"']+)["']`));
	if (reexport && depth < 3) {
		const target = [join(SRC, `${reexport[1]}.ts`), join(SRC, reexport[1], "route.ts")].find((p) => existsSync(p));
		return target ? exportExpression(readFileSync(target, "utf8"), method, depth + 1) ?? "" : "";
	}
	return null;
}

function accessKeys(expr: string): string[] {
	const keys: string[] = [];
	for (const m of Array.from(expr.matchAll(/with(?:Permission|CurrentOrganisationPermission|RouteAccess)\(\s*["']([^"']+)["']/g))) keys.push(m[1]);
	for (const m of Array.from(expr.matchAll(/withEntitledPermission\(\s*["'][^"']+["']\s*,\s*["']([^"']+)["']/g))) keys.push(m[1]);
	// SHIELD: withAddinAccess — Shield360 for Microsoft 365 (lib/platform/office-addin/access.ts).
	for (const m of Array.from(expr.matchAll(/with(?:Connector|Memory|Scanner|Addin)Access\(\s*["']([^"']+)["']/g))) keys.push(m[1]);
	return keys;
}

function coverageOf(expr: string): Coverage {
	if (/\bwithDemoReadOnly\(/.test(expr)) return "demo";
	if (/\bwithAudit\(/.test(expr)) return "audit";
	if (/\bwithLicensedChange\(/.test(expr)) return "permission";
	const keys = accessKeys(expr);
	if (keys.some((key) => !isReadAccessKey(key))) return "permission";
	if (keys.length) return "read";
	return "none";
}

function scan() {
	const result = new Map<string, Coverage>();
	const expressions = new Map<string, string>();
	for (const file of routeFiles(API_ROOT)) {
		const source = readFileSync(file, "utf8");
		const route = `/api/${relative(API_ROOT, file).replace(/\/?route\.ts$/, "")}`;
		for (const method of ALL_METHODS) {
			const expr = exportExpression(source, method);
			if (expr === null) continue;
			expressions.set(`${method} ${route}`, expr);
			if (method !== "GET") result.set(`${method} ${route}`, coverageOf(expr));
		}
	}
	return { coverage: result, expressions };
}

/**
 * Open in the demo. None of these is reachable as the demo user to change
 * anything a visitor could see: they authenticate with a secret the demo never
 * holds (cron, collector, API key, webhook signature), only read, or are the
 * sign-in itself.
 */
const DEMO_OPEN: Record<string, string> = {
	// Secret-authenticated (cron, collector, API key, webhook): the demo holds none of these secrets
	"POST /api/ingest/otlp/v1/[signal]": "ingest (API key)",
	// SHIELD: browser monitoring — the Web SDK's telemetry (public browser key; demo keys are never in a real page).
	"POST /api/browser-ingest/v1/[signal]": "browser telemetry (public browser key)",
	"POST /api/collector/device/events": "collector events (device credential)",
	"POST /api/collector/device/memory-context": "collector memory read (device credential, changes nothing)",
	// SHIELD: OpenShell enforcement — a collector reporting what it applied (device credential).
	"POST /api/collector/device/openshell/status": "collector delivery report (device credential)",
	"POST /api/collector/device/otlp/v1/[signal]": "collector telemetry (device credential)",
	"POST /api/collector/enroll": "enrollment (install key; creating one is refused)",
	"POST /api/edge/enroll": "Edge enrollment (enrollment token; creating one is refused)",
	"POST /api/edge/heartbeat": "Edge heartbeat (device credential)",
	// SHIELD: host agent — what an enrolled host reports (device credential).
	"POST /api/host-agent/heartbeat": "Host agent heartbeat (device credential)",
	"POST /api/host-agent/report": "Host agent report (device credential)",
	"POST /api/edge/flagged-clients": "Edge decoy marks (device credential)",
	"POST /api/edge/agent-keys": "Edge reports agent model keys used (device credential)",
	"POST /api/collector/connect": "enrollment (connection code; creating one is refused)",
	// SHIELD: Shield360 for Microsoft 365 — signing in is refused in the demo; signing out only revokes the caller's own token.
	"DELETE /api/office-addin/connect": "add-in sign-out (the add-in token itself)",
	// SHIELD: evidence packages.
	"POST /api/evidence/verify": "public check of a manifest and signature; writes nothing",
	"POST /api/internal/hosted-proxy/resolve": "service secret",
	"POST /api/internal/hosted-proxy/events": "service secret",
	// SHIELD: virtual patching — the platform-level CVE protection feed.
	"POST /api/internal/patch-feed": "publish secret + Ed25519 signature",
	"POST /api/security/patch-feed/refresh": "scheduled job",
	// SHIELD: span rules — the bundled collector reports matches.
	"POST /api/internal/alerts/span-matches": "signal secret",
	// SHIELD: AI app security — what apps' SDKs report (API key); the settings routes go through withAudit.
	"POST /api/ai-security/events": "AI security events (API key)",
	"POST /api/ai-security/limits/sync": "per end-user limit counters (API key)",
	"POST /api/ai-security/mcp/observe": "MCP tools reported for approval (API key)",
	"POST /api/guard/events": "guard events (API key)",
	"POST /api/guard/check": "guard check (API key; changes nothing)",
	"POST /api/mcp": "MCP gateway traffic (API key)",
	"POST /api/mcp/w/[workspace]": "MCP gateway traffic through a workspace (API key)",
	// SHIELD: the Shield360 MCP server for AI assistants — read-only tools (API key).
	"POST /api/assistant/mcp": "assistant MCP tool calls (API key; reads only)",
	// SHIELD: agent authorization — agents' own decisions and requests, authenticated by an agent token (demo agents hold no usable token).
	"POST /api/agent-authorization/check": "AI proxy enforcement decision (agent token)",
	"POST /api/agent-authorization/request-access": "an agent asking for a missing scope (agent token)",
	"POST /api/agent-authorization/delegations": "an agent handing work on with a delegation token (agent token)",
	"POST /api/agent-mandates/authorize": "an agent asking before it pays under a mandate (agent token)",
	"POST /api/agent-mandates/verify": "a merchant checking a proof of authority (public; changes nothing)",
	// SHIELD: inbound agents — SDK verifiers reporting their checks (API key; demo keys report nothing).
	"POST /api/inbound-agents/decisions": "inbound agent checks reported by SDK verifiers (API key)",
	// SHIELD: Defend — runtime routes of the app-protection SDK.
	"POST /api/defend/report": "Defend events reported by apps (API key)",
	"POST /api/rasp/upload-reputation": "SDK deep scan hash lookups (API key)",
	"POST /api/defend/decide": "Defend shared rate-limit counts (API key)",
	// SHIELD: agent request signing — agents register their public keys (API key).
	"POST /api/agent-signing/sdk/keys": "agent signing keys registered by SDKs (API key)",
	// SHIELD: trusted device keys — an app's server registers and revokes its users' devices (API key).
	"POST /api/devices": "trusted devices registered by an app's server (API key)",
	"DELETE /api/devices": "an app's server revoking a user's devices (API key)",
	"DELETE /api/devices/[kid]": "an app's server revoking one device (API key)",
	"POST /api/devices/pairings": "a kiosk asking to be paired (public browser key; no session)",
	"POST /api/devices/pairings/confirm": "an app's server confirming a kiosk's code (API key)",
	// SHIELD: user feedback — end users' ratings reported by SDKs (API key; demo keys report nothing).
	"POST /api/feedback": "user feedback reported by SDKs (API key)",
	"POST /api/agent-passports": "an agent asking for a passport to show a receiver (agent token)",
	"POST /api/agent-passports/verify": "a receiver checking an agent passport (public; changes nothing)",
	"POST /api/bot-check/siteverify": "a site checking a visitor's token (public; authenticated by the site secret)",
	"POST /api/mcp/oauth/token": "OAuth tokens for gateway agents (agent credentials, no session)",
	"POST /api/mcp/oauth/authorize": "OAuth consent for gateway agents (issues a code, changes nothing shown in the demo)",
	"POST /api/copilot/v1/check-answer": "Copilot agent: groundedness check (agent token; stores nothing)",
	"POST /api/copilot/v1/answer-reports": "Copilot agent: wrong-answer report (agent or OAuth token, never a demo session)",
	"POST /api/copilot/v1/access-requests": "Copilot agent (agent or OAuth token, never a demo session)",
	"POST /api/alerting/incident-action": "Incident links (HMAC-signed, single-use, no session; the demo organization never sends notifications)",
	"POST /api/alerting/slack/interactions": "Slack approval buttons (Slack-signed, no session)",
	"DELETE /api/mcp": "MCP gateway session end",
	"DELETE /api/mcp/w/[workspace]": "MCP gateway session end (workspace)",
	"DELETE /api/assistant/mcp": "assistant MCP session end (answers 405; stateless)",
	"POST /api/rule-engine/evaluate": "SDK rule evaluation (API key)",
	"POST /api/prompt/get": "SDK prompt fetch (a read)",
	"POST /api/prompt/get-compiled": "SDK prompt fetch (a read)",
	"POST /api/vault/get": "SDK secret fetch (a read)",
	"POST /api/vault/get-secrets": "SDK secret fetch (a read)",
	"POST /api/controller/poll": "controller agents (API key)",
	"POST /api/alerting/teams/messages": "Teams bot webhook (signed)",
	"POST /api/billing/base316/webhook": "payment-provider webhook (signed)",
	// SHIELD: gated demo — the public form; it keeps a lead, not a change to any organisation.
	"POST /api/demo/leads": "public demo form (no session; limited per address)",
	"POST /api/demo/video": "a demo pass exchanged for tour links (a read; no session)",
	// SHIELD: compliance toolkit — the public download form; it keeps a lead.
	"POST /api/toolkit/leads": "public toolkit download form (no session; limited per address)",
	// SHIELD: trust center.
	"POST /api/trust/access-requests": "public trust page access-request form (no session; limited per address, Bot Check)",
	"POST /api/assessment/report": "website visitors asking for their assessment report (no session)",
	"POST /api/assessment/unsubscribe": "a website visitor's unsubscribe link (no session)",
	// SHIELD: customer portal — portal session only (lib/portal/access.ts), on
	// the portal host only; a SaaS session, the demo's included, is refused.
	"POST /api/portal/auth/login": "customer portal (no SaaS session)",
	"POST /api/portal/auth/magic-link": "customer portal (no SaaS session)",
	"POST /api/portal/auth/forgot-password": "customer portal (no SaaS session)",
	"POST /api/portal/auth/redeem": "customer portal (no SaaS session)",
	"POST /api/portal/auth/request-access": "customer portal (no SaaS session)",
	"POST /api/portal/auth/logout": "customer portal (no SaaS session)",
	"POST /api/portal/sso/discover": "customer portal SSO discovery (no SaaS session)",
	"POST /api/portal/sso/[customerId]/saml/acs": "customer portal SSO sign-in (no SaaS session)",
	// SHIELD: usage reporting.
	"POST /api/portal/usage": "customer portal (no SaaS session; signed usage report)",
	"POST /api/portal/usage/statements": "customer portal (no SaaS session)",
	// SHIELD: operator console — a 404 unless SHIELD360_OPS_CONSOLE is on, which the demo never is; staff need provider SSO with MFA.
	"POST /api/ops/ingest": "operator console (no session; signed relay batch)",
	"POST /api/ops/customers": "operator console (provider staff with MFA only)",
	"PATCH /api/ops/customers/[id]": "operator console (provider staff with MFA only)",
	"POST /api/ops/customers/[id]/outbound": "operator console (provider staff with MFA only)",
	"PATCH /api/ops/items/[id]": "operator console (provider staff with MFA only)",
	"POST /api/portal/registry-login": "customer portal (portal session only)",
	"POST /api/portal/deployments": "customer portal (portal session only)",
	"POST /api/portal/deployments/[id]/archive": "customer portal (portal session only)",
	"POST /api/portal/deployments/[id]/licenses": "customer portal (portal session only)",
	"POST /api/portal/tickets": "customer portal (portal session only)",
	"PATCH /api/portal/tickets/[id]": "customer portal (portal session only)",
	"POST /api/portal/tickets/[id]/messages": "customer portal (portal session only)",
	"POST /api/portal/team": "customer portal (portal session only)",
	"PATCH /api/portal/team/[id]": "customer portal (portal session only)",
	// Scheduled and internal jobs (cron secret)
	"POST /api/agent-tests/cron": "scheduled job",
	"POST /api/evaluation/auto": "scheduled job",
	"POST /api/agents/materialize": "scheduled job",
	"POST /api/ai-code/cron": "scheduled job",
	// SHIELD: behavior engine.
	"POST /api/behavior/cron": "scheduled job",
	"POST /api/log-metrics/cron": "scheduled job",
	"POST /api/alerting/cron/deliver": "scheduled job",
	"POST /api/alerting/cron/evaluate": "scheduled job",
	"POST /api/alerting/cron/retention": "scheduled job",
	"POST /api/budgets/cron": "scheduled job",
	// SHIELD: data retention — queued purges of AI security findings.
	"POST /api/data-retention/purge/cron": "scheduled job",
	// SHIELD: feature flags — scheduled rollout steps.
	"POST /api/flags/cron": "scheduled job",
	"POST /api/reports/ai-spend-risk/cron": "scheduled job",
	// SHIELD: usage metering.
	"POST /api/usage/cron": "scheduled job",
	// SHIELD: marketplace metering — the hourly usage report (cron key only).
	"POST /api/edge/metering/cron": "scheduled job",
	// SHIELD: usage reporting.
	"POST /api/usage/report/cron": "scheduled job",
	"POST /api/governance/inventory/cron": "scheduled job",
	"POST /api/governance/risks/cron": "scheduled job",
	"POST /api/app-security/rasp/learning/cron": "scheduled job",
	"POST /api/app-security/rasp/behavior-profile/cron": "scheduled job",
	// SHIELD: account protection and email security.
	"POST /api/account-protection/cron": "scheduled job",
	"POST /api/email-security/cron": "scheduled job",
	"POST /api/ingest-spool/cron": "scheduled job",
	"POST /api/app-security/rasp/behavior": "behavior observations (API key)",
	// SHIELD: virtual patching — the scheduled auto-retire of Known CVEs protections.
	"POST /api/security/virtual-patching/retire": "scheduled job",
	// SHIELD: virtual patching — the daily public advisory import behind Known CVEs.
	"POST /api/security/virtual-patching/import": "scheduled job",
	"POST /api/code-security/cron": "scheduled job",
	"POST /api/governance/controls/history/cron": "scheduled job",
	"POST /api/analyst/cron": "scheduled job",
	"POST /api/analyst/checks/cron": "scheduled job",
	// SHIELD: AI Defense — the missed-threat detectors.
	"POST /api/analyst/missed-threats/cron": "scheduled job",
	// SHIELD: AI Defense — the log pattern miner.
	"POST /api/analyst/log-patterns/cron": "scheduled job",
	"POST /api/inspection/cron/scan": "scheduled job",
	"POST /api/sequence-policies/cron/scan": "scheduled job",
	"POST /api/provenance/cron/checkpoint": "scheduled job",
	"POST /api/rule-engine/detections/cron": "scheduled job",
	// SHIELD: "Secured by Shield360" badge — the scheduled evaluation.
	"POST /api/app-badges/cron": "scheduled job",
	"POST /api/pricing/cron-analytics": "scheduled job",
	"POST /api/pricing/catalog-refresh": "scheduled job",
	"POST /api/telemetry-snapshot": "scheduled job",
	"POST /api/connector-sync": "scheduled job",
	"POST /api/integrations/siem/run": "scheduled SIEM delivery",
	"POST /api/organisation/closure/run": "scheduled deletion",
	"POST /api/billing/plans/run": "scheduled plans job (cron secret)",
	// SHIELD: hosted fair use.
	"POST /api/billing/fair-use/run": "scheduled fair-use meter (cron secret)",
	// SHIELD: email connectors — the providers' notifications (verified in the handler) and the scheduled run.
	"POST /api/security/email-connectors/microsoft/notifications": "Microsoft Graph mail notifications (clientState, constant time)",
	"POST /api/security/email-connectors/google/push": "Gmail Pub/Sub push (Google OIDC token)",
	"POST /api/security/email-connectors/cron": "scheduled email connector run (cron secret)",
	"POST /api/organisation/export/process": "scheduled export build",
	"POST /api/telemetry-rollups/backfill": "scheduled span rollup backfill (cron secret)",
	"POST /api/telemetry-rollups/reset": "operator reset of rollup coverage (cron secret)",
	"POST /api/telemetry-query-jobs/process": "scheduled background telemetry queries (cron secret)",
	"POST /api/clickhouse/migrate": "schema migration (the seeder calls it)",
	"POST /api/openground/migrate": "schema migration",
	// Signing in, and switching organisation (the demo user belongs to one)
	"POST /api/auth/[...nextauth]": "sign-in and sign-out",
	// SHIELD: SAML sign-in — the IdP's response and email-domain discovery.
	"POST /api/auth/saml/[organisationId]/acs": "sign-in (SAML ACS)",
	"POST /api/auth/saml/discover": "sign-in (finds the organization's SAML provider; writes nothing)",
	"POST /api/organisation/current/[id]": "switching organization",
	// Queries that only read
	"POST /api/clickhouse": "connectivity ping",
	"POST /api/compliance/audit": "audit log query",
	// SHIELD: query engine — PromQL and formulas; reads only (lib/query/server.ts).
	"POST /api/query": "query engine (reads only)",
	"POST /api/compliance/audit/export": "audit log export",
	"POST /api/compliance/legal-holds/[id]/export": "legal hold export (a read)",
	"POST /api/evaluation/analytics": "query",
	"POST /api/evaluation/analytics/[evaluatorId]": "query",
	"POST /api/evaluation/llm/[evalType]": "query (no model call)",
	"POST /api/manage-dashboard/query/run": "query; in the demo saved widgets only (lib/demo/dashboard-query.ts)",
	"POST /api/rule-engine/rules/[id]/preview": "dry-run preview",
	// CE stubs that refuse on their own
	"POST /api/alerts": "CE stub: unavailable",
	"PATCH /api/alerts/[id]": "CE stub: unavailable",
	"DELETE /api/alerts/[id]": "CE stub: unavailable",
	"POST /api/alerts/[id]/test": "CE stub: unavailable",
	"POST /api/alert-destinations": "CE stub: unavailable",
	"PATCH /api/alert-destinations/[id]": "CE stub: unavailable",
	"DELETE /api/alert-destinations/[id]": "CE stub: unavailable",
	"POST /api/alert-destinations/[id]/test": "CE stub: unavailable",
};

/**
 * Change routes guarded only by a "read" access key, each with why it changes
 * nothing. A new one fails the test until it is listed here (it only reads) or
 * wrapped in withDemoReadOnly (it writes).
 */
const DEMO_READ_KEYED: Record<string, string> = {
	// SHIELD: attack range (#1022) — evidence and host detections for a range run, read by trace ids and a window; saves nothing.
	"POST /api/red-team/range/evidence": "reads what each layer recorded for given trace ids; writes nothing",
	"POST /api/red-team/range/host-issues": "reads the host agent's detections in a window; writes nothing",
	"POST /api/red-team/range/defend-events": "reads Defend's events for the range target in a window; writes nothing",
	// SHIELD: security rules engine — compiles a draft rule set and counts its matches in the last day; saves nothing.
	"POST /api/security/rules/test": "compiles a draft and reads recent traffic; writes nothing",
	// SHIELD: AI Defense — replays a draft rule over recent traffic; writes nothing.
	"POST /api/security/rules/replay": "replays a draft rule over recent traffic; writes nothing",
	// SHIELD: threat intel — says what the environment's indicators know about some values; saves nothing.
	"POST /api/security/threat-intel/lookup": "looks values up in the environment's indicators; writes nothing",
	// SHIELD: migration — translating an export (or a Datadog account's export) for a preview saves nothing.
	"POST /api/telemetry/migration/preview": "translates an uploaded export for a preview; saves nothing",
	"POST /api/telemetry/migration/datadog": "reads a Datadog account's dashboards with keys used once; saves nothing",
	// SHIELD: trace funnels — runs a funnel over the environment's spans and answers counts; saving one is a separate, guarded route.
	"POST /api/telemetry/traces/funnels/run": "runs a funnel (one bounded ClickHouse read); writes nothing",
	// SHIELD: dashboard variables — lists a saved board's variable values: the built-in queries, the saved query or the saved list, run read-only.
	"POST /api/manage-dashboard/board/[id]/variables/options": "reads the values a saved board's variables can take; writes nothing",
	// SHIELD: eDiscovery — each acts on a case, and the demo cannot open one (opening a case is refused), so it answers 404 and writes nothing.
	// SHIELD: drill-down (C8) — one held record behind a search hit, read for a case member; writes nothing but the access record.
	"POST /api/compliance/ediscovery/cases/[id]/record": "reads one record a case's holds keep; writes nothing but the access log",
	"POST /api/compliance/ediscovery/cases/[id]/search": "searches a case's held records; records the search with the case, which the demo cannot have",
	"POST /api/compliance/ediscovery/cases/[id]/review-sets/[setId]/export": "exports a review set; records the export with the case, which the demo cannot have",
	// SHIELD: agent data gateway — a governed read of the demo's own seeded tables; its access record is reset nightly (DEMO_TABLES).
	// SHIELD: agent authorization — runs the decision function on the agent's state; writes nothing, not even the decision log.
	"POST /api/agent-authorization/agents/[id]/simulate": "simulates a decision; reads only, nothing is logged",
	"POST /api/data-gateway/try": "governed read-only query; writes only its access record (names and counts), cleared by the nightly reset",
	// SHIELD: adoption & ROI — the report for a window, posted as the dashboards post their filters.
	// SHIELD: account protection — POST queries that filter ClickHouse; write nothing.
	"POST /api/account-protection/anomalies": "query (reads only)",
	"POST /api/account-protection/baselines": "query (reads only)",
	"POST /api/account-protection/sign-ins": "query (reads only)",
	"POST /api/account-protection/summary": "query (reads only)",
	"POST /api/adoption/summary": "query (reads only)",
	"POST /api/ai-code/attestations": "query (reads only)",
	"POST /api/ai-code/findings": "query (reads only)",
	"POST /api/ai-code/rework": "query (reads only)",
	"POST /api/ai-code/scorecard": "query (reads only)",
	"POST /api/ai-code/summary": "query (reads only)",
	"POST /api/ai-code/value": "query (reads only)",
	"POST /api/pricing/guidance": "query (reads only)",
	"POST /api/alerting/explain": "routing explain (reads rules, channels and windows; sends nothing)",
	"POST /api/coding-agents/copilot": "query (reads only)",
	"POST /api/coding-agents/sessions": "query (reads only)",
	"POST /api/coding-agents/sessions/summary": "query (reads only)",
	"POST /api/coding-agents/users": "query (reads only)",
	"POST /api/coding-agents/users/summary": "query (reads only)",
	"POST /api/compliance/guard-events": "query (reads only)",
	"POST /api/compliance/guard-events/detail": "query (reads only)",
	"POST /api/compliance/guard-events/export": "export (a read, access-logged)",
	// SHIELD: interaction records.
	"POST /api/compliance/ai-interactions": "query (reads only)",
	"POST /api/compliance/ai-interactions/export": "export (a read, access-logged)",
	"POST /api/compliance/injection-events": "query (reads only)",
	"POST /api/compliance/injection-events/export": "export (a read, access-logged)",
	"POST /api/compliance/overview": "query (reads only)",
	"POST /api/compliance/violations": "query (reads only)",
	"POST /api/costs/cloud": "query (reads only)",
	"POST /api/costs/keys": "query (reads only)",
	"POST /api/costs/keys/hygiene": "query (reads only)",
	"POST /api/costs/applications": "query (reads only)",
	"POST /api/costs/applications/total": "query (reads only)",
	"POST /api/costs/compute": "query (reads only)",
	"POST /api/costs/repositories": "query (reads only)",
	"POST /api/costs/compute/peak": "query (reads only)",
	// SHIELD: Connect an app — the live check.
	"POST /api/connect/status": "query (reads only)",
	"POST /api/costs/customers": "query (reads only)",
	"POST /api/costs/customers/detail": "query (reads only)",
	"POST /api/costs/code": "query (reads only)",
	"POST /api/costs/reconcile": "query (reads only)",
	// SHIELD: email security — POST query that filters ClickHouse; writes nothing.
	"POST /api/email-security/threats": "query (reads only)",
	"POST /api/evaluation/in-flight": "query (reads only)",
	"POST /api/executive/summary": "query (reads only)",
	"POST /api/finance/ledger": "query (reads only)",
	"POST /api/governance/approved-models/usage": "query (reads only)",
	"POST /api/inspection/findings": "query (reads only)",
	// SHIELD: security per app — an app's Security tab and the app pickers.
	"POST /api/app-security": "query (reads only)",
	"POST /api/app-security/apps": "query (reads only)",
	// SHIELD: runtime protection — an app's exploit attempts and components.
	"POST /api/app-security/rasp/report": "query (reads only)",
	// SHIELD: RASP attacks — every app's attacks, grouped.
	"POST /api/app-security/rasp/attacks": "query (reads only)",
	"POST /api/app-security/uploads/events": "query (reads only)",
	// SHIELD: RASP decision queue — the groups and decisions in force.
	"POST /api/app-security/rasp/queue": "query (reads only)",
	"POST /api/evaluation/apps": "query (reads only)",
	"POST /api/inspection/findings/context": "query (reads only)",
	"POST /api/inspection/findings/detail": "query (reads only)",
	// SHIELD: sensitive-value reveal — refuses the demo itself (isDemoRequest) before reading.
	"POST /api/inspection/findings/reveal": "reveal (a read, access-logged; refuses the demo itself)",
	"POST /api/metrics/cost/summary": "query (reads only)",
	"POST /api/metrics/exception": "query (reads only)",
	"POST /api/metrics/exception/grouped": "query (reads only)",
	"POST /api/metrics/gpu/fanspeed/time": "query (reads only)",
	"POST /api/metrics/gpu/memory/average": "query (reads only)",
	"POST /api/metrics/gpu/memory/time": "query (reads only)",
	"POST /api/metrics/gpu/power/average": "query (reads only)",
	"POST /api/metrics/gpu/power/time": "query (reads only)",
	"POST /api/metrics/gpu/temperature/average": "query (reads only)",
	"POST /api/metrics/gpu/temperature/time": "query (reads only)",
	"POST /api/metrics/gpu/utilization/average": "query (reads only)",
	"POST /api/metrics/gpu/utilization/time": "query (reads only)",
	"POST /api/metrics/llm/agent-loop": "query (reads only)",
	"POST /api/metrics/llm/category": "query (reads only)",
	"POST /api/metrics/llm/cost/application": "query (reads only)",
	"POST /api/metrics/llm/cost/environment": "query (reads only)",
	"POST /api/metrics/llm/cost/model": "query (reads only)",
	"POST /api/metrics/llm/cost/provider": "query (reads only)",
	"POST /api/metrics/llm/cost/request/average": "query (reads only)",
	"POST /api/metrics/llm/cost/time": "query (reads only)",
	"POST /api/metrics/llm/cost/total": "query (reads only)",
	"POST /api/metrics/llm/endpoint": "query (reads only)",
	"POST /api/metrics/llm/generation-health": "query (reads only)",
	"POST /api/metrics/llm/model/time": "query (reads only)",
	"POST /api/metrics/llm/model/top": "query (reads only)",
	"POST /api/metrics/llm/token/request/average": "query (reads only)",
	"POST /api/metrics/llm/token/time": "query (reads only)",
	"POST /api/metrics/openground/cost": "query (reads only)",
	"POST /api/metrics/openground/cost/provider": "query (reads only)",
	"POST /api/metrics/request": "query (reads only)",
	"POST /api/telemetry/query-jobs": "runs a telemetry search in the background (reads only; records the caller's own job)",
	"DELETE /api/telemetry/query-jobs/[id]": "cancels the caller's own background search",
	"POST /api/metrics/request/attribute-keys": "filter options (reads only)",
	"POST /api/metrics/request/config": "filter options (reads only)",
	"POST /api/metrics/request/duration/average": "query (reads only)",
	"POST /api/metrics/request/exist": "query (reads only)",
	"POST /api/metrics/request/grouped": "query (reads only)",
	"POST /api/metrics/request/time": "query (reads only)",
	"POST /api/metrics/request/total": "query (reads only)",
	"POST /api/metrics/vector/application": "query (reads only)",
	"POST /api/metrics/vector/environment": "query (reads only)",
	"POST /api/metrics/vector/operation": "query (reads only)",
	"POST /api/metrics/vector/system": "query (reads only)",
	"POST /api/observability/metrics": "query (reads only)",
	"POST /api/observability/metrics/[name]": "query (reads only)",
	"POST /api/observability/metrics/attribute-keys": "filter options (reads only)",
	"POST /api/observability/metrics/config": "filter options (reads only)",
	"POST /api/observability/summary/[signal]": "query (reads only)",
	"POST /api/rule-engine/detections/preview": "dry-run preview (reads only)",
	"POST /api/sequence-policies/violations": "query (reads only)",
	// SHIELD: spam filters — counts what a rule would match in the last hour; nothing is stored.
	"POST /api/spam-filters/preview": "rule preview (reads only)",
	"POST /api/telemetry/[...segments]": "dispatches to the read-only metric routes",
	"POST /api/telemetry/exception": "query (reads only)",
	"POST /api/telemetry/field-values": "filter options (reads only)",
	// SHIELD: shared filter bar — field and value counts for the key picker.
	"POST /api/telemetry/filter-fields": "filter field and value counts (reads only)",
	// SHIELD: log triage — the Triage comparison (logs and spans), sampled and bounded.
	"POST /api/telemetry/triage": "triage comparison counts (reads only)",
	"POST /api/telemetry/logs": "query (reads only)",
	// SHIELD: unified explore — logs and spans together, and their volume.
	"POST /api/telemetry/explore": "query (reads only)",
	"POST /api/telemetry/explore/histogram": "query (reads only)",
	// SHIELD: log pipelines — runs steps on pasted lines; nothing is stored.
	"POST /api/telemetry/logs/pipeline/preview": "pipeline preview on pasted lines (stores nothing)",
	"POST /api/telemetry/logs/attribute-keys": "filter options (reads only)",
	"POST /api/telemetry/logs/config": "filter options (reads only)",
	"POST /api/telemetry/logs/facets": "facet counts (reads only)",
	"POST /api/telemetry/logs/levels": "volume by level (reads only)",
	"POST /api/telemetry/logs/patterns": "message patterns (reads only)",
	"POST /api/telemetry/logs/groups": "log group counts (reads only)",
	"POST /api/telemetry/traces/facets": "trace facets (reads only)",
	"POST /api/telemetry/metrics": "query (reads only)",
	"POST /api/telemetry/metrics/[name]": "query (reads only)",
	"POST /api/telemetry/metrics/attribute-keys": "filter options (reads only)",
	"POST /api/telemetry/metrics/config": "filter options (reads only)",
	"POST /api/telemetry/summary/[signal]": "query (reads only)",
	"POST /api/telemetry/trace": "query (reads only)",
	// SHIELD: AI account identity.
	"POST /api/visibility/ai-accounts": "query (reads only)",
	"POST /api/visibility/ai-accounts/reveal": "reveal (a read, access-logged)",
	// SHIELD: security cases — the write is the case timeline's record of the reveal, as the audit log's.
	"POST /api/cases/reveal": "reveal (a read, access-logged; the case timeline records it)",
	"POST /api/visibility/breakdown": "query (reads only)",
	"POST /api/visibility/directory": "query (reads only)",
	"POST /api/visibility/drilldown": "query (reads only)",
	"POST /api/visibility/extension": "query (reads only)",
	"POST /api/visibility/fleet": "query (reads only)",
	"POST /api/visibility/flow": "query (reads only)",
	"POST /api/visibility/options": "filter options (reads only)",
	"POST /api/visibility/roster": "query (reads only)",
	"POST /api/visibility/spend": "query (reads only)",
	"POST /api/visibility/spend-report": "query (reads only)",
	"POST /api/visibility/spend-report/export": "export (a read, access-logged)",
	"POST /api/visibility/summary": "query (reads only)",
	"POST /api/visibility/usage": "query (reads only)",
	"POST /api/visibility/vendor-spend": "query (reads only)",
	"POST /api/visibility/websites": "query (reads only)",
	"POST /api/visibility/ai-signals": "query (reads only)",
	"POST /api/visibility/week": "query (reads only)",
};

/** GET handlers that change something: refused in the demo, reads included. */
const DEMO_GETS_THAT_CHANGE: Record<string, string> = {
	"GET /api/alerting/slack/install": "starts a Slack install for the organization",
	"GET /api/alerting/slack/callback": "stores the Slack connection",
	"GET /api/documents/[id]/oauth/start": "starts a OneNote sign-in for a connector",
	"GET /api/documents/oauth/callback": "stores the OneNote connector's tokens",
};

describe("read-only demo coverage of change routes", () => {
	const { coverage, expressions } = scan();

	it("finds the route handlers", () => {
		expect(coverage.size).toBeGreaterThan(250);
	});

	it("reaches every non-read change route, apart from the listed ones", () => {
		const uncovered = Array.from(coverage.entries())
			.filter(([, c]) => c === "none")
			.map(([route]) => route)
			.filter((route) => !(route in DEMO_OPEN))
			.sort();
		expect(uncovered).toEqual([]);
	});

	it("keeps the list honest: every entry exists and is still uncovered", () => {
		const stale = Object.keys(DEMO_OPEN).filter((route) => coverage.get(route) !== "none").sort();
		expect(stale).toEqual([]);
	});

	it("lists every change route guarded only by a read key, with why it only reads", () => {
		const unlisted = Array.from(coverage.entries())
			.filter(([, c]) => c === "read")
			.map(([route]) => route)
			.filter((route) => !(route in DEMO_READ_KEYED))
			.sort();
		expect(unlisted).toEqual([]);
		const stale = Object.keys(DEMO_READ_KEYED).filter((route) => coverage.get(route) !== "read").sort();
		expect(stale).toEqual([]);
	});

	it("refuses the read-keyed routes that write", () => {
		expect(coverage.get("POST /api/agents/[agentKey]/refresh")).toBe("demo");
		expect(coverage.get("POST /api/connectors/[id]/health")).toBe("demo");
	});

	// SHIELD: ISO/IEC 42001 — the demo shows a full management system (scripts/demo/lib/compliance.js);
	// every change to it, and inviting an Auditor, is refused at the permission wrappers.
	it("refuses every ISO/IEC 42001 and Auditor change route", () => {
		const routes = [
			"PATCH /api/governance/controls/soa",
			"POST /api/governance/findings",
			"PATCH /api/governance/findings/[id]",
			"POST /api/governance/internal-audits",
			"PATCH /api/governance/internal-audits/[id]",
			"POST /api/governance/management-reviews",
			"PATCH /api/governance/management-reviews/[id]",
			"PUT /api/governance/management-system/settings",
			"POST /api/organisation/auditors",
			// SHIELD: AI intake — submitting, the requester's steps and every review step.
			"POST /api/governance/intake",
			"PATCH /api/governance/intake/[id]",
			"POST /api/governance/intake/[id]/review",
			// SHIELD: transports — creating, the requester's steps and every manager step.
			"POST /api/governance/transports",
			"PATCH /api/governance/transports/[id]",
			"POST /api/governance/transports/[id]/review",
		];
		expect(routes.map((r) => [r, coverage.get(r)])).toEqual(routes.map((r) => [r, "permission"]));
	});

	// SHIELD: evidence packages are a download (GET): a demo visitor may take the package or its PDF,
	// signed with the deployment's key when one is set. Generating one records the package (id, period,
	// manifest hash) so the verify page knows it; those rows are cleared by the nightly reset.
	it("leaves the evidence package download open to the demo", () => {
		for (const route of ["GET /api/governance/evidence-package", "GET /api/governance/evidence-package/history"]) {
			const expr = expressions.get(route);
			expect([route, expr !== undefined && !/\bwithDemoReadOnly\(/.test(expr)]).toEqual([route, true]);
		}
	});

	it("refuses every GET handler known to change something, reads included", () => {
		const unguarded = Object.keys(DEMO_GETS_THAT_CHANGE)
			.filter((route) => {
				const expr = expressions.get(route);
				return expr === undefined || !/\bwithDemoReadOnly\([\s\S]*allMethods:\s*true/.test(expr);
			})
			.sort();
		expect(unguarded).toEqual([]);
	});
});
