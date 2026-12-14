import { chain } from "@/middleware/chain";
import checkAgentSignerHost from "@/middleware/check-agent-signer-host";
import checkAuth from "@/middleware/check-auth";
import checkCsrf from "@/middleware/check-csrf";
import checkDemoAccount from "@/middleware/check-demo-account";
// SHIELD: customer portal — host-based routing for portal.shield360.ai.
import checkPortalHost from "@/middleware/check-portal-host";
// SHIELD: trust center — host-based routing for trust.shield360.ai.
import checkTrustHost from "@/middleware/check-trust-host";

export const middleware = chain([
	checkCsrf,
	// SHIELD: customer portal — answers every request on the portal host itself.
	checkPortalHost,
	// SHIELD: trust center — answers every request on the trust host itself.
	checkTrustHost,
	// SHIELD: agent request signing — answers every request on a signer host itself.
	checkAgentSignerHost,
	checkDemoAccount,
	// @ts-expect-error Type 'NextMiddlewareWithAuth' is not assignable to type 'NextMiddleware'.
	checkAuth,
]);

// IMPORTANT: `config.matcher` MUST be a compile-time constant. Next.js
// statically analyzes this array at build time and silently falls back to a
// match-everything matcher (`^/.*$`) if it can't — which makes the whole
// middleware stack (CSRF, auth, rate-limit) run on every request, including
// static assets under /images and /static (those then 500 on the static-asset
// short-circuit) and public files like /robots.txt (those redirect to /login).
// Do NOT spread an imported binding (e.g. a shared/enterprise matcher array)
// in here — that is exactly what breaks the static analysis. The enterprise
// build extends the matched routes by overriding this filesystem-routed file
// with its own static literal, not by injecting values at runtime.
export const config = {
	matcher: [
		"/api/:path*",
		// SHIELD: agent request signing — the key directory on signer hosts.
		"/.well-known/http-message-signatures-directory",
		"/login",
		"/register",
		"/getting-started",
		// SHIELD: Connect an app — onboarding.
		"/connect",
		// SHIELD: the one setup page.
		"/setup",
		"/dashboard",
		"/telemetry",
		"/telemetry/:path*",
		// SHIELD: logs — the one home for application logs and traces.
		"/logs",
		"/logs/:path*",
		// SHIELD: unified explore — logs and spans on one screen.
		"/explore",
		"/explore/:path*",
		"/observability",
		"/observability/:path*",
		"/requests",
		"/openground",
		"/openground/:path*",
		"/exceptions",
		"/prompt-hub",
		"/prompt-hub/:path*",
		"/vault",
		"/vault/:path*",
		// SHIELD: feature flags.
		"/feature-flags",
		// SHIELD: release tracking and MCP — their own Development entries.
		"/releases",
		"/mcp",
		"/settings/:path*",
		"/telemetry-enabled",
		"/home",
		"/dashboards/:path*",
		"/d/:path*",
		"/fleet-hub",
		"/fleet-hub/:path*",
		"/agents",
		"/agents/:path*",
		"/traffic",
		// SHIELD: activity provenance.
		"/activity-provenance",
		"/onboarding",
		"/chat",
		"/chat/:path*",
		"/organisation",
		"/organisation/:path*",
		"/connectors",
		"/visibility",
		"/visibility/:path*",
		"/costs",
		// SHIELD: budget enforcement — the override request page.
		"/costs/:path*",
		"/compliance",
		// SHIELD: alerts inbox, rules and channels.
		"/alerts",
		"/alerts/:path*",
		// SHIELD: the AI analyst's findings.
		"/analyst/:path*",
		// SHIELD: security cases and the review queue.
		"/cases/:path*",
		"/compliance/:path*",
		"/evaluations",
		"/evaluations/:path*",
		"/pricing",
		"/manage-models",
		"/rule-engine",
		"/rule-engine/:path*",
		"/sensitive-data",
		"/ai-code",
		// SHIELD: agent tests.
		"/agent-tests",
		"/agent-tests/:path*",
		"/executive",
		// SHIELD: adoption & ROI.
		"/adoption",
		// SHIELD: Command — the command view.
		"/command",
		// SHIELD: All detections — Security → Detections' first tab.
		"/detections",
		"/detections/:path*",
		// SHIELD: code security — Security → Code security.
		"/security/:path*",
		// SHIELD: Application security — the apps list and one app.
		"/application-security",
		"/application-security/:path*",
		// SHIELD: the AI spend & risk report.
		"/reports",
		// SHIELD: Finance overview.
		"/finance",
		// SHIELD: chargeback.
		"/finance/:path*",
		"/context",
		"/context/:path*",
		"/coding-agents",
		"/coding-agents/:path*",
		// SHIELD: pages that were missing, so they skipped the login redirect.
		// matcher-coverage.test.ts fails when a page route is left out.
		"/agent-access",
		"/agent-access/:path*",
		// SHIELD: WAF & RASP.
		"/waf-rasp",
		// SHIELD: Shield360 Bot Check — analytics and sites.
		"/bot-check",
		// SHIELD: agent authorization.
		"/agent-authorization",
		"/agent-authorization/:path*",
		"/documents",
		"/documents/:path*",
		"/memory",
		"/memory/:path*",
		"/openapi-spec",
		"/openapi-spec/:path*",
		"/scanner",
		"/scanner/:path*",
		// SHIELD: customer portal — its pages on the portal host (rewritten to
		// /portal/...), and /portal itself so other hosts answer it with a 404.
		// "/home" (the portal overview there) is listed above.
		"/portal",
		"/portal/:path*",
		"/sign-in",
		"/magic-link",
		"/forgot-password",
		"/reset-password",
		"/accept-invite",
		"/request-access",
		"/downloads",
		"/deployments",
		"/support",
		"/support/:path*",
		"/team",
		// SHIELD: usage reporting — the portal's Usage page.
		"/usage",
		"/account-protection",
		"/account-protection/:path*",
		"/email-security",
		"/email-security/:path*",
	],
};
