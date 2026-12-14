import { withAuth } from "next-auth/middleware";
import { getToken } from "next-auth/jwt";
import {
	NextFetchEvent,
	NextMiddleware,
	NextRequest,
	NextResponse,
} from "next/server";
import {
	DEFAULT_LOGGED_IN_ROUTE,
	ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN,
	ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN,
	ALLOWED_SHIELD360_ROUTES_WITH_TOKEN,
	ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN,
	CRON_JOB_ROUTES,
	// SHIELD: span rules — the bundled collector's internal routes.
	SIGNAL_INTERNAL_ROUTES,
	SIGNAL_SECRET_HEADER,
	ONBOARDING_WHITELIST_ROUTES,
	ONBOARDING_WHITELIST_ROUTE_PREFIXES,
	ONBOARDING_WHITELIST_API_ROUTES,
	// SHIELD: agent authorization — routes agents call with their own token.
	AGENT_TOKEN_ROUTES,
	AGENT_TOKEN_BEARER_PREFIX,
	// SHIELD: third parties' own signed tokens (Pub/Sub push, Bot Framework).
	EXTERNAL_JWT_ROUTES,
} from "@/constants/route";
import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { clientAddress } from "@/lib/ratelimit/client-ip";
// SHIELD: auditor access.
import { MIDDLEWARE_REQUEST_METHOD_HEADER, MIDDLEWARE_REQUEST_PATH_HEADER } from "@/constants/shield360-context";
// SHIELD: Shield360 for Microsoft 365.
import { OFFICE_ADDIN_API_PREFIX, OFFICE_ADDIN_TOKEN_PREFIX } from "@/constants/office-addin";

const MIDDLEWARE_SUBREQUEST_HEADER = "x-middleware-subrequest";

const SDK_DATABASE_CONFIG_HEADER = "x-shield360-database-config-id";

const CLIENT_TENANT_HEADERS = [
	"x-database-config-id",
	SDK_DATABASE_CONFIG_HEADER,
] as const;

/**
 * Where this server can reach itself.
 *
 * API keys are checked by asking `/api/auth/verify-key` on this same process
 * — middleware cannot open the database. It used to ask at `request.url`,
 * which names the public origin, and inside the cluster that name did not
 * lead back here over TLS: the socket answered in plain HTTP, the handshake
 * failed ("wrong version number"), and every API key on the hosted service
 * was reported invalid. Loopback over plain HTTP is always this process;
 * `SHIELD360_INTERNAL_URL` names another address where the port differs.
 */
function selfOrigin(): string {
	return process.env.SHIELD360_INTERNAL_URL || `http://127.0.0.1:${process.env.PORT || 3000}`;
}

function stripClientTenantHeaders(headers: Headers) {
	for (const name of CLIENT_TENANT_HEADERS) {
		headers.delete(name);
	}
}

const rateLimitWindows = new Map<string, { count: number; resetAt: number }>();
// UI pages (telemetry/agents/dashboards) fire multiple parallel reads per
// navigation. 120/min was too low and 429'd normal tab switching; 10x keeps
// a abuse ceiling without breaking self-hosted browsing + auto-refresh.
const SENSITIVE_API_RATE_LIMIT = 1200;
const SENSITIVE_API_RATE_LIMIT_WINDOW_MS = 60_000;
const SENSITIVE_API_RATE_LIMIT_CLEANUP_MS = 60_000;
const RATE_LIMITED_API_PREFIXES = [
	"/api/organisation",
	"/api/metrics",
	"/api/telemetry",
	"/api/observability",
	"/api/prompt",
	"/api/evaluation",
	"/api/agents",
	"/api/alerts",
	"/api/vault",
	"/api/context",
	"/api/manage-dashboard",
	// SHIELD: evidence package verification and public keys answer without a session.
	"/api/evidence",
];
let nextRateLimitCleanupAt = 0;

function shouldRateLimitApi(pathname: string) {
	return RATE_LIMITED_API_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

// SHIELD: only the X-Forwarded-For entry the trusted proxy appended is
// believed; the leftmost entry and X-Real-IP are client-controlled behind the
// ALB and gave a fresh allowance per request. The env value is read by name so
// the edge runtime can inline it.
function getClientRateLimitKey(request: NextRequest) {
	return (
		clientAddress(request.headers, {
			SHIELD360_TRUSTED_PROXY_HOPS: process.env.SHIELD360_TRUSTED_PROXY_HOPS,
		}) || "unknown"
	);
}

function isRateLimited(request: NextRequest) {
	const now = Date.now();
	if (now >= nextRateLimitCleanupAt) {
		rateLimitWindows.forEach((window, key) => {
			if (window.resetAt <= now) rateLimitWindows.delete(key);
		});
		nextRateLimitCleanupAt = now + SENSITIVE_API_RATE_LIMIT_CLEANUP_MS;
	}

	const key = getClientRateLimitKey(request);
	const window = rateLimitWindows.get(key);

	if (!window || window.resetAt <= now) {
		rateLimitWindows.set(key, {
			count: 1,
			resetAt: now + SENSITIVE_API_RATE_LIMIT_WINDOW_MS,
		});
		return false;
	}

	window.count += 1;
	return window.count > SENSITIVE_API_RATE_LIMIT;
}



export default function checkAuth(next: NextMiddleware) {
	return withAuth(
		async function middleware(request: NextRequest, _next: NextFetchEvent) {
			const pathname = request.nextUrl.pathname;
			if (
				pathname.startsWith("/_next") ||
				pathname.startsWith("/static") ||
				pathname.startsWith("/images") ||
				pathname === "/api/auth/verify-key" ||
				// SHIELD: the probe endpoint. Probes carry no credentials and
				// must never be redirected or rate-limited; it reveals only a
				// status word (see src/app/api/health/route.ts).
				pathname === "/api/health" ||
				// SHIELD: the MCP gateway authenticates agents with their own
				// tokens in the handler; they are not API keys, and the route
				// reads no session.
				pathname === "/api/mcp" ||
				// SHIELD: gateway workspaces — /api/mcp/w/<slug>, the same gateway.
				pathname.startsWith("/api/mcp/w/") ||
				// SHIELD: SCIM 2.0. Identity providers authenticate with the
				// organisation's SCIM token, checked (hashed, constant time) and
				// rate limited in the handler; it is not an API key and the
				// route reads no session. See lib/scim/handler.ts.
				pathname === "/api/scim/v2" ||
				pathname.startsWith("/api/scim/v2/") ||
				// SHIELD: Copilot integration — the Shield360 Copilot agent API
				// authenticates agent tokens and OAuth access tokens in the
				// handler and never reads a session.
				pathname.startsWith("/api/copilot/") ||
				// SHIELD: Shield360 Bot Check — public by design. A visitor's
				// expired cookie or a stray Authorization header must not turn a
				// check into a redirect or a 401; the challenge reads a session
				// only to say whether one exists.
				pathname === "/api/bot-check/challenge" ||
				pathname === "/api/bot-check/siteverify" ||
				// SHIELD: browser monitoring — public, called by the Web SDK from
				// customers' pages. The handler refuses any Authorization header
				// (a secret key pasted into a page) with its own answer.
				pathname.startsWith("/api/browser-ingest/")
			) {
				// Static assets: skip all auth logic and let the request
				// continue to the underlying resource. We must return a
				// pass-through response directly here — this middleware is the
				// chain terminus, so its `next` is `NextResponse.next` itself,
				// and calling it as `next(request, event)` uses the request as
				// the response init and throws ("middleware accepts an async
				// API directly"), which surfaces as a 500 on every /images/*
				// (and /static) request.
				return NextResponse.next();
			}

			const requestHeaders = new Headers(request.headers);
			stripClientTenantHeaders(requestHeaders);
			// SHIELD: CVE-2025-29927. Next.js uses this header to mark its own
			// internal subrequests; one arriving from a client is never ours.
			// The edge refuses it (deploy/k8s ingress rule) and next >= 14.2.25
			// no longer honours it; this keeps it from reaching any route.
			requestHeaders.delete(MIDDLEWARE_SUBREQUEST_HEADER);
			// SHIELD: auditor access — the route asked for, for the session-only
			// check in getCurrentUser. Always ours, never the client's.
			requestHeaders.set(MIDDLEWARE_REQUEST_PATH_HEADER, pathname);
			requestHeaders.set(MIDDLEWARE_REQUEST_METHOD_HEADER, request.method.toUpperCase());
			const continueWithoutClientTenant = () =>
				NextResponse.next({
					request: { headers: requestHeaders },
				});

			const isWithTokenRoute =
				ALLOWED_SHIELD360_ROUTES_WITH_TOKEN.includes(pathname) ||
				ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN.some((prefix) =>
					pathname.startsWith(prefix)
				);

			const authHeader = request.headers.get("Authorization") || "";
			// SHIELD: security — a cron route answers to the cron secret alone,
			// whatever else the request carries. Some cron routes also sit under
			// an API-key prefix (/api/chat/, /api/evaluation/, /api/rule-engine/),
			// and a request with any valid API key used to take the key branch
			// below and reach the job without the secret.
			if (CRON_JOB_ROUTES.includes(pathname)) {
				if (!isValidCronJobRequest(request)) {
					return NextResponse.json({ error: "Forbidden" }, { status: 403 });
				}
				return continueWithoutClientTenant();
			}
			// SHIELD: Shield360 for Microsoft 365 — a person's add-in sign-in
			// token is not an API key, so /api/auth/verify-key would refuse it.
			// It is let through to the add-in's own routes alone, which look the
			// token up and act as that person (lib/platform/office-addin/access.ts).
			// No cookie rides along and no tenant header is believed.
			if (
				authHeader.startsWith(`Bearer ${OFFICE_ADDIN_TOKEN_PREFIX}`) &&
				pathname.startsWith(OFFICE_ADDIN_API_PREFIX) &&
				!pathname.includes("..")
			) {
				requestHeaders.delete("cookie");
				return continueWithoutClientTenant();
			}
			// SHIELD: agent authorization — an agent's own token on the routes
			// agents call (the AI proxy's check, request-access, payments under a
			// mandate). The handler verifies it; it is not an API key. These
			// routes used to answer 403 here for every agent token.
			if (authHeader.startsWith(`Bearer ${AGENT_TOKEN_BEARER_PREFIX}`) && AGENT_TOKEN_ROUTES.includes(pathname)) {
				requestHeaders.delete("cookie");
				return continueWithoutClientTenant();
			}
			// SHIELD: a third party's own signed JWT (Google Pub/Sub push, the Bot
			// Framework) on the exact routes that verify it in the handler. It is
			// not an API key, so the key branch below would refuse it with a 403
			// before the handler ran. No cookie or tenant header rides along.
			if (authHeader.startsWith("Bearer ") && EXTERNAL_JWT_ROUTES.includes(pathname)) {
				requestHeaders.delete("cookie");
				return continueWithoutClientTenant();
			}
			// SHIELD: span rules — the bundled collector's internal routes. The
			// secret is compared in the handler (Edge middleware has no Node
			// crypto); here a request without it is refused, and no cookie or
			// tenant header reaches the handler.
			if (SIGNAL_INTERNAL_ROUTES.includes(pathname)) {
				if (!request.headers.get(SIGNAL_SECRET_HEADER)) {
					return NextResponse.json({ error: "Forbidden" }, { status: 403 });
				}
				requestHeaders.delete("cookie");
				requestHeaders.delete("authorization");
				return continueWithoutClientTenant();
			}
			if (authHeader.startsWith("Bearer ")) {
				if (!isWithTokenRoute) {
					return NextResponse.json({ error: "Forbidden" }, { status: 403 });
				}

				const apiKey = authHeader.replace(/^Bearer /, "").trim();
				if (!apiKey) {
					return NextResponse.json({ error: "Invalid API key" }, { status: 401 });
				}

				try {
					const verifyUrl = new URL("/api/auth/verify-key", selfOrigin());
					const res = await fetch(verifyUrl, {
						headers: {
							Authorization: authHeader,
						},
					});

					if (res.ok) {
						const data = await res.json();
						if (data.valid && data.databaseConfigId) {
							requestHeaders.set("x-database-config-id", data.databaseConfigId);
							// SHIELD: an SDK may name another environment (database
							// config) of its key's project. Forwarded only on this
							// verified-key path, and only as a request: the SDK routes
							// (helpers/server/sdk-intelligence.ts) and the rule engine
							// check it against the key's project and refuse anything
							// outside it (403 on the SDK routes). Session requests
							// never carry it.
							const requestedDatabaseConfigId = request.headers
								.get(SDK_DATABASE_CONFIG_HEADER)
								?.trim();
							if (requestedDatabaseConfigId) {
								requestHeaders.set(SDK_DATABASE_CONFIG_HEADER, requestedDatabaseConfigId);
							}
							// SHIELD: an API-key request acts as the key, never as
							// whoever is also signed in: route wrappers skip RBAC for
							// a verified key, so a session cookie must not ride along.
							requestHeaders.delete("cookie");
							// SHIELD: forward the rewritten headers to the route with
							// NextResponse.next({ request }). This used to return
							// next(new NextRequest(request, { headers })), and `next`
							// here is NextResponse.next itself, so the request became
							// the *response* init: the route saw the client's own
							// headers (including a forged x-database-config-id) and
							// every request header was echoed back to the caller.
							return continueWithoutClientTenant();
						}
					}
				} catch (e) {
					console.error("Middleware API key validation error:", e);
				}

				return NextResponse.json({ error: "Invalid API key" }, { status: 401 });
			}

			try {
				const token = await getToken({ req: request });
				const isAuth = !!token;
				const isAllowedRequestWithoutToken =
					ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN.includes(pathname) ||
					ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN.some((prefix) =>
						pathname.startsWith(prefix)
					);
				const isCronJobRoute = CRON_JOB_ROUTES.includes(pathname);
				const isAuthPage =
					pathname.startsWith("/login") || pathname.startsWith("/register");
				const isApiPage = pathname.startsWith("/api");
				const isRateLimitedApi = shouldRateLimitApi(pathname);
				const method = request.method.toUpperCase();
				const isOnboardingWhitelistedPage = ONBOARDING_WHITELIST_ROUTES.includes(
					pathname
				) || ONBOARDING_WHITELIST_ROUTE_PREFIXES.some(
					(prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
				);
				const exactApiRoutes: readonly string[] =
					method in ONBOARDING_WHITELIST_API_ROUTES.exact
						? ONBOARDING_WHITELIST_API_ROUTES.exact[
								method as keyof typeof ONBOARDING_WHITELIST_API_ROUTES.exact
							]
						: [];
				const prefixApiRoutes: readonly string[] =
					method in ONBOARDING_WHITELIST_API_ROUTES.prefix
						? ONBOARDING_WHITELIST_API_ROUTES.prefix[
								method as keyof typeof ONBOARDING_WHITELIST_API_ROUTES.prefix
							]
						: [];
				const isOnboardingWhitelistedApi =
					isApiPage &&
					(exactApiRoutes.includes(pathname) ||
						prefixApiRoutes.some((route: string) =>
							pathname.startsWith(route)
						));
				const isOnboardingWhitelisted =
					isOnboardingWhitelistedPage || isOnboardingWhitelistedApi;
				if (isAuthPage) {
					if (isAuth) {
						// Check if user needs onboarding
						if (token.hasCompletedOnboarding === false) {
							return NextResponse.redirect(
								new URL("/onboarding", request.url)
							);
						}
						return NextResponse.redirect(
							new URL(DEFAULT_LOGGED_IN_ROUTE, request.url)
						);
					}

					return continueWithoutClientTenant();
				}

				if (isApiPage) {
					if (isRateLimitedApi && !isCronJobRoute && isRateLimited(request)) {
						return NextResponse.json(
							{ error: "Too many requests" },
							{ status: 429 }
						);
					}

					if (isAuth || isAllowedRequestWithoutToken || isCronJobRoute) {
						if (isCronJobRoute) {
							if (isValidCronJobRequest(request)) {
								return continueWithoutClientTenant();
							}
							return NextResponse.json(
								{ error: "Forbidden" },
								{ status: 403 }
							);
						}
					// Enforce onboarding restrictions for authenticated API calls.
					// Only explicitly whitelisted API routes should work before onboarding.
					// Routes that are allowed without token should also bypass onboarding check.
					if (
						isAuth &&
						token.hasCompletedOnboarding === false &&
						!isOnboardingWhitelisted &&
						!isAllowedRequestWithoutToken
					) {
						return NextResponse.json(
							{ error: "Please complete onboarding first" },
							{ status: 403 }
						);
					}
						return continueWithoutClientTenant();
					}
				}

				if (!isAuth) {
					if (isApiPage) {
						return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
					}
					let from = pathname;
					if (request.nextUrl.search) {
						from += request.nextUrl.search;
					}

					return NextResponse.redirect(
						new URL(`/login?callbackUrl=${encodeURIComponent(from)}`, request.url)
					);
				}

				// Check if authenticated user needs onboarding
				if (
					isAuth &&
					token.hasCompletedOnboarding === false &&
					!isOnboardingWhitelisted
				) {
					return NextResponse.redirect(
						new URL("/onboarding", request.url)
					);
				}

				return continueWithoutClientTenant();
			} catch (error) {
				// If there's an error getting the token (e.g., invalid/corrupted token),
				// treat as unauthenticated and redirect to login
				console.error("Auth middleware error:", error);
				
				const isAuthPage =
					pathname.startsWith("/login") || pathname.startsWith("/register");
				
				if (!isAuthPage) {
					let from = pathname;
					if (request.nextUrl.search) {
						from += request.nextUrl.search;
					}

					return NextResponse.redirect(
						new URL(`/login?callbackUrl=${encodeURIComponent(from)}`, request.url)
					);
				}
				
				return continueWithoutClientTenant();
			}
		},
		{
			callbacks: {
				async authorized() {
					// This is a work-around for handling redirect on auth pages.
					// We return true here so that the middleware function above
					// is always called.
					return true;
				},
			},
		}
	);
}
