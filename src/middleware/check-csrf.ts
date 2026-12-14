import { NextFetchEvent, NextMiddleware, NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
	ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN,
	ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN,
	CRON_JOB_ROUTES,
	// SHIELD: span rules — the collector posts matches with the signal secret, never a cookie.
	SIGNAL_INTERNAL_ROUTES,
} from "@/constants/route";

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// SHIELD: customer portal SSO — a customer's identity provider posts the SAML
// response to this exact path cross-site; the response's signature, audience,
// recipient, InResponseTo and browser binding protect it (lib/portal/sso).
const PORTAL_SAML_ACS = /^\/api\/portal\/sso\/[A-Za-z0-9_-]{1,64}\/saml\/acs$/;

function isExemptPath(pathname: string) {
	return (
		pathname.startsWith("/api/auth/") ||
		PORTAL_SAML_ACS.test(pathname) ||
		ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN.includes(pathname) ||
		ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN.some((prefix) =>
			pathname.startsWith(prefix)
		) ||
		CRON_JOB_ROUTES.includes(pathname) ||
		SIGNAL_INTERNAL_ROUTES.includes(pathname)
	);
}

function isSameOrigin(request: NextRequest) {
	const origin = request.headers.get("origin");
	const host = request.headers.get("host");

	if (!origin || !host) return false;

	try {
		return new URL(origin).host === host;
	} catch {
		return false;
	}
}

export default function checkCsrf(next: NextMiddleware) {
	return async (request: NextRequest, event: NextFetchEvent) => {
		const { pathname } = request.nextUrl;
		const authHeader = request.headers.get("Authorization") || "";
		const hasBearerToken = authHeader.startsWith("Bearer ");

		if (
			STATE_CHANGING_METHODS.has(request.method.toUpperCase()) &&
			pathname.startsWith("/api/") &&
			!isExemptPath(pathname) &&
			!hasBearerToken &&
			!isSameOrigin(request)
		) {
			return NextResponse.json("Forbidden", { status: 403 });
		}

		return next(request, event);
	};
}
