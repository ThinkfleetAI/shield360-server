/**
 * SHIELD: licensing — which change routes the read-only licence reaches.
 *
 * An unlicensed self-hosted deployment refuses changes at two choke points:
 * withAudit, and the permission/access wrappers when the route's access key
 * is not a read (lib/licensing/enforcement.ts). This test reads every route
 * file and fails when a POST/PUT/PATCH/DELETE handler reaches neither, unless
 * it is listed below — as deliberately open (EXEMPT) or as a known gap still
 * to close (KNOWN_GAPS). Both lists must stay accurate: an entry that is now
 * covered, or no longer exists, fails too.
 *
 * Handlers guarded only by a read key (POST queries: metrics, reports,
 * exports) are reads and are never refused.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { join, relative } from "path";
import { isReadAccessKey } from "@/lib/licensing/enforcement";

const SRC = join(__dirname, "../../..");
const API_ROOT = join(SRC, "app/api");
const MUTATIONS = ["POST", "PUT", "PATCH", "DELETE"] as const;

type Coverage = "audit" | "permission" | "read" | "none";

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
	if (/\bwithAudit\(/.test(expr)) return "audit";
	if (/\bwithLicensedChange\(/.test(expr)) return "permission";
	const keys = accessKeys(expr);
	if (keys.some((key) => !isReadAccessKey(key))) return "permission";
	if (keys.length) return "read";
	return "none";
}

function scan() {
	const result = new Map<string, Coverage>();
	for (const file of routeFiles(API_ROOT)) {
		const source = readFileSync(file, "utf8");
		const route = `/api/${relative(API_ROOT, file).replace(/\/?route\.ts$/, "")}`;
		for (const method of MUTATIONS) {
			const expr = exportExpression(source, method);
			if (expr !== null) result.set(`${method} ${route}`, coverageOf(expr));
		}
	}
	return result;
}

/** Deliberately open while read-only: evidence keeps flowing, jobs keep running, people keep their own accounts. */
const EXEMPT: Record<string, string> = {
	// Ingest, collection and enforcement
	"POST /api/ingest/otlp/v1/[signal]": "ingest",
	// SHIELD: browser monitoring — the Web SDK's telemetry (public browser key, origin-checked).
	"POST /api/browser-ingest/v1/[signal]": "browser telemetry",
	"POST /api/collector/device/events": "collector events",
	"POST /api/collector/device/otlp/v1/[signal]": "collector telemetry",
	"POST /api/collector/device/memory-context": "collector read: returns memory for the machine, changes nothing",
	// SHIELD: OpenShell enforcement — a collector reporting what it applied; changes no policy.
	"POST /api/collector/device/openshell/status": "collector delivery report",
	"POST /api/collector/enroll": "has its own enrollment check",
	"POST /api/edge/enroll": "has its own enrollment check",
	"POST /api/edge/heartbeat": "Edge heartbeat (device credential)",
	// SHIELD: host agent — what an enrolled host reports (device credential).
	"POST /api/host-agent/heartbeat": "Host agent heartbeat (device credential)",
	"POST /api/host-agent/report": "Host agent report (device credential)",
	"POST /api/edge/flagged-clients": "Edge decoy marks (device credential)",
	"POST /api/edge/agent-keys": "Edge reports agent model keys used (device credential)",
	"POST /api/collector/connect": "has its own enrollment check (connection codes)",
	// SHIELD: Shield360 for Microsoft 365 — signing out only takes access away.
	"DELETE /api/office-addin/connect": "add-in sign-out: revokes the caller's own token",
	// SHIELD: evidence packages.
	"POST /api/evidence/verify": "public check of a manifest and signature; writes nothing",
	"POST /api/internal/hosted-proxy/resolve": "hosted AI proxy key lookups (enforcement; service secret)",
	"POST /api/internal/hosted-proxy/events": "hosted AI proxy decisions (evidence; service secret)",
	// SHIELD: virtual patching — platform-level CVE protection feed, signed; keeps protections current on a read-only install.
	"POST /api/internal/patch-feed": "signed CVE protection feed publish (enforcement; publish secret + Ed25519 signature)",
	"POST /api/security/patch-feed/refresh": "scheduled job",
	// SHIELD: span rules — the bundled collector reports matches.
	"POST /api/internal/alerts/span-matches": "span rule matches from the bundled collector (alerting; signal secret)",
	// SHIELD: AI app security — what apps' SDKs report (API key); the settings routes go through withAudit.
	"POST /api/ai-security/events": "AI security events",
	"POST /api/ai-security/limits/sync": "per end-user limit counters",
	"POST /api/ai-security/mcp/observe": "MCP tools reported for approval",
	"POST /api/guard/events": "guard events",
	"POST /api/guard/check": "guard check API (enforcement; changes nothing)",
	"POST /api/mcp": "MCP gateway traffic (enforcement)",
	"POST /api/mcp/w/[workspace]": "MCP gateway traffic through a workspace (enforcement)",
	// SHIELD: the Shield360 MCP server for AI assistants — read-only tools, each checked as the screen it reads.
	"POST /api/assistant/mcp": "assistant MCP tool calls (reads only; changes no configuration)",
	// SHIELD: agent authorization — enforcement decisions and elevation requests from agents.
	"POST /api/agent-authorization/check": "AI proxy enforcement decision (enforcement)",
	"POST /api/agent-authorization/request-access": "an agent asking for a missing scope (enforcement)",
	"POST /api/agent-authorization/delegations": "an agent handing work on with a delegation token (enforcement)",
	"POST /api/agent-mandates/authorize": "an agent asking before it pays under a mandate (enforcement)",
	"POST /api/agent-mandates/verify": "a merchant checking a proof of authority (public; changes nothing)",
	// SHIELD: inbound agents — SDK verifiers reporting their checks (evidence, not configuration).
	"POST /api/inbound-agents/decisions": "inbound agent checks reported by SDK verifiers (evidence)",
	// SHIELD: Defend — runtime routes of the app-protection SDK.
	"POST /api/defend/report": "Defend events reported by apps (runtime evidence; trap hits must still block while read-only)",
	"POST /api/rasp/upload-reputation": "SDK deep scan asks about an uploaded file's hash (runtime enforcement; reads only, writes nothing)",
	"POST /api/defend/decide": "Defend shared rate-limit counts (runtime, no stored change)",
	// SHIELD: agent request signing — agents keep their signing keys published (enforcement, not configuration).
	"POST /api/agent-signing/sdk/keys": "an agent registering or refreshing its request-signing key (enforcement)",
	// SHIELD: trusted device keys — an app's users signing in and out keep working (enforcement, not configuration).
	"POST /api/devices": "an app registering a user's device at sign-in (enforcement)",
	"DELETE /api/devices": "an app revoking a user's devices at sign-out (enforcement; revoking must never be blocked)",
	"DELETE /api/devices/[kid]": "an app revoking one device (enforcement; revoking must never be blocked)",
	"POST /api/devices/pairings": "a kiosk asking to be paired (public; only a 10-minute pending request)",
	"POST /api/devices/pairings/confirm": "an app confirming a kiosk's pairing code (enforcement)",
	// SHIELD: user feedback — end users' ratings reported by SDKs (telemetry, not configuration).
	"POST /api/feedback": "user feedback reported by SDKs (data)",
	"POST /api/agent-passports": "an agent asking for a passport to show a receiver (enforcement)",
	"POST /api/agent-passports/verify": "a receiver checking an agent passport (public; changes nothing)",
	// SHIELD: Shield360 Bot Check — a customer's server checking a visitor's token (public, must keep working).
	"POST /api/bot-check/siteverify": "a site checking a visitor's token (public; records the check)",
	"POST /api/mcp/oauth/token": "OAuth tokens for gateway agents (credential exchange, changes no configuration)",
	"POST /api/mcp/oauth/authorize": "OAuth consent for gateway agents (issues a code, changes no configuration)",
	"POST /api/copilot/v1/check-answer": "Copilot agent: groundedness check (a read; stores nothing)",
	"POST /api/copilot/v1/answer-reports": "Copilot agent: a person reports a wrong answer (an audit record, not an admin change)",
	"POST /api/copilot/v1/access-requests": "Copilot agent: a person files an AI request, as the intake form does (not an admin change)",
	"POST /api/alerting/incident-action": "Incident acknowledge/resolve links: a responder acting on a page (HMAC-signed, single-use; not an admin change)",
	"POST /api/alerting/slack/interactions": "Slack approval buttons: a decision on a gateway call (Slack-signed, not an admin change)",
	"DELETE /api/mcp": "MCP gateway session end",
	"DELETE /api/mcp/w/[workspace]": "MCP gateway session end (workspace)",
	"DELETE /api/assistant/mcp": "assistant MCP session end (answers 405; stateless)",
	"POST /api/rule-engine/evaluate": "SDK rule evaluation at run time",
	"POST /api/prompt/get": "SDK prompt fetch (a read)",
	"POST /api/prompt/get-compiled": "SDK prompt fetch (a read)",
	"POST /api/vault/get": "SDK secret fetch (a read)",
	"POST /api/vault/get-secrets": "SDK secret fetch (a read)",
	"POST /api/controller/poll": "controller agents polling",
	"POST /api/alerting/teams/messages": "Teams bot webhook",
	"POST /api/billing/base316/webhook": "payment-provider webhook (SaaS)",
	"POST /api/assessment/report": "website visitors asking for their assessment report (hosted only; no organization)",
	"POST /api/assessment/unsubscribe": "a website visitor's unsubscribe link (no organization)",
	// SHIELD: gated demo.
	"POST /api/demo/leads": "website visitors asking for a demo link (no organization)",
	"POST /api/demo/video": "website visitors with a demo pass fetching a tour (no organization)",
	// SHIELD: compliance toolkit.
	"POST /api/toolkit/leads": "website visitors downloading a compliance toolkit (no organization)",
	// SHIELD: trust center (cloud only).
	"POST /api/trust/access-requests": "trust page visitors asking to read a request-only policy (no organization)",
	// SHIELD: customer portal (cloud only, portal session only): customers acting
	// on their own Shield360 account, never an admin change to this deployment.
	"POST /api/portal/auth/login": "customer portal sign-in",
	"POST /api/portal/auth/magic-link": "customer portal sign-in link request",
	"POST /api/portal/auth/forgot-password": "customer portal password reset request",
	"POST /api/portal/auth/redeem": "customer portal sign-in (emailed link)",
	"POST /api/portal/auth/request-access": "customer portal: a visitor asks for portal access (no session, no account created)",
	"POST /api/portal/auth/logout": "customer portal sign-out",
	"POST /api/portal/registry-login": "customer portal registry credential (a read of access, audited)",
	"POST /api/portal/deployments": "customer portal: a customer registers its own install",
	"POST /api/portal/deployments/[id]/archive": "customer portal: a customer archives its own install",
	"POST /api/portal/deployments/[id]/licenses": "customer portal: a customer generates a license for its own install",
	"POST /api/portal/tickets": "customer portal support ticket",
	"PATCH /api/portal/tickets/[id]": "customer portal support ticket",
	"POST /api/portal/tickets/[id]/messages": "customer portal support reply",
	"POST /api/portal/team": "customer portal: an owner invites someone at their company",
	"PATCH /api/portal/team/[id]": "customer portal: an owner manages someone at their company",
	"POST /api/portal/sso/discover": "customer portal: which company identity provider signs an email in",
	"POST /api/portal/sso/[customerId]/saml/acs": "customer portal: a customer's identity provider posts its SAML response (sign-in)",
	// SHIELD: usage reporting.
	"POST /api/portal/usage": "customer portal: a self-hosted install's signed usage report (no session; the pinned key is the authentication)",
	"POST /api/portal/usage/statements": "customer portal: a customer uploads its own install's signed usage statement",
	// SHIELD: operator console — the provider's own deployment, never a customer's install (lib/ops).
	"POST /api/ops/ingest": "operator console: a customer relay's signed batch (no session; the pinned key is the authentication)",
	"POST /api/ops/customers": "operator console: provider admins add a customer (provider staff with MFA only)",
	"PATCH /api/ops/customers/[id]": "operator console: provider admins disable a customer or issue a connection string",
	"POST /api/ops/customers/[id]/outbound": "operator console: provider staff send a finding, proposal or reply back to a customer",
	"PATCH /api/ops/items/[id]": "operator console: provider staff take or release a queue item",
	// Scheduled and internal jobs
	"POST /api/agent-tests/cron": "scheduled job",
	"POST /api/evaluation/auto": "scheduled job",
	"POST /api/agents/materialize": "scheduled job",
	"POST /api/ai-code/cron": "scheduled job",
	"POST /api/alerting/cron/deliver": "scheduled job",
	"POST /api/alerting/cron/evaluate": "scheduled job",
	"POST /api/alerting/cron/retention": "scheduled job",
	"POST /api/budgets/cron": "scheduled job",
	// SHIELD: behavior engine.
	"POST /api/behavior/cron": "scheduled job",
	"POST /api/log-metrics/cron": "scheduled job",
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
	"POST /api/clickhouse/migrate": "schema migration at start-up",
	"POST /api/openground/migrate": "schema migration at start-up",
	"POST /api/tenancy/provision": "SaaS provisioning (internal key)",
	// A person's own account and session, licence installation, legal duties
	"POST /api/auth/[...nextauth]": "sign-in",
	// SHIELD: SAML sign-in — the IdP's response and email-domain discovery.
	"POST /api/auth/saml/[organisationId]/acs": "sign-in (SAML ACS)",
	"POST /api/auth/saml/discover": "sign-in (finds the organization's SAML provider; writes nothing)",
	"POST /api/user/profile": "own profile",
	"POST /api/user/complete-onboarding": "own onboarding",
	"POST /api/organisation/current/[id]": "switching organization",
	"POST /api/organisation/invitation/[id]": "accepting an invitation",
	// SHIELD: plans — the person's own Base316 memberships, joined when the webhook did not.
	"POST /api/organisation/base316-sync": "accepting an invitation made in Base316",
	"DELETE /api/organisation/invitation/[id]": "declining an invitation",
	"POST /api/organisation/export": "exporting an organization",
	"PUT /api/license": "installing a licence",
	"DELETE /api/license": "removing a licence",
	// SHIELD: a revocation list only ever refuses more licences; read-only must not block it.
	"PUT /api/license/revocations": "installing a license revocation list",
	"POST /api/visibility/person-data": "erasure requests",
	"POST /api/compliance/legal-holds/preserve": "legal holds",
	"POST /api/compliance/legal-holds/[id]/export": "legal hold export (a read)",
	"POST /api/compliance/audit": "audit log query (a read)",
	// SHIELD: query engine — PromQL and formulas; each source is authorised inside (lib/query/access.ts).
	"POST /api/query": "query engine (a read; changes nothing)",
	"POST /api/compliance/audit/export": "audit log export (a read)",
	// Queries and assistants that only read
	"POST /api/evaluation/analytics": "query",
	"POST /api/evaluation/analytics/[evaluatorId]": "query",
	"POST /api/manage-dashboard/query/run": "query",
	"POST /api/rule-engine/rules/[id]/preview": "dry-run preview",
	"POST /api/clickhouse": "connectivity ping",
	"POST /api/evaluation/llm/[evalType]": "query",
	"POST /api/evaluation/offline": "SDK-submitted evaluation run (data, not configuration)",
	"POST /api/prompt/improve": "AI suggestion (read)",
	"POST /api/chat/health": "health check",
	"POST /api/chat/message": "the assistant reads data",
	"POST /api/chat/message/execute": "the assistant runs read queries",
	"POST /api/chat/conversation": "a person's own conversation",
	"DELETE /api/chat/conversation/[id]": "a person's own conversation",
	"POST /api/chat/improvement/[spanId]": "suggestion for a span (read)",
	// CE stubs that refuse on their own (alerting v1 lives elsewhere)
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
 * Change routes that no choke point reaches yet. Empty, and meant to stay so:
 * cover a new change route with withAudit, a non-read permission wrapper, or
 * (when neither fits) withLicensedChange.
 */
const KNOWN_GAPS = new Set<string>([]);

describe("read-only license coverage of change routes", () => {
	const coverage = scan();

	it("finds the route handlers", () => {
		expect(coverage.size).toBeGreaterThan(250);
	});

	it("reaches every non-read change route, apart from the listed ones", () => {
		const uncovered = Array.from(coverage.entries())
			.filter(([, c]) => c === "none")
			.map(([route]) => route)
			.filter((route) => !(route in EXEMPT) && !KNOWN_GAPS.has(route))
			.sort();
		expect(uncovered).toEqual([]);
	});

	it("keeps the lists honest: every entry exists and is still uncovered", () => {
		const stale = [...Object.keys(EXEMPT), ...Array.from(KNOWN_GAPS)].filter((route) => coverage.get(route) !== "none").sort();
		expect(stale).toEqual([]);
	});

	it("treats POST queries guarded by a read key as reads, never refused", () => {
		expect(coverage.get("POST /api/metrics/llm/cost/total")).toBe("read");
		expect(coverage.get("POST /api/telemetry/logs")).toBe("read");
		expect(coverage.get("POST /api/compliance/guard-events/export")).toBe("read");
	});

	it("classifies access keys", () => {
		for (const key of ["metrics.read", "vault:read", "compliance.dataprotection.view", "pricing.export", "compliance.reveal", "read", "test"]) {
			expect([key, isReadAccessKey(key)]).toEqual([key, true]);
		}
		for (const key of ["organisation.manage", "vault:write", "collector.policy", "evaluation.run", "create", "bind", "readme.manage"]) {
			expect([key, isReadAccessKey(key)]).toEqual([key, false]);
		}
	});
});
