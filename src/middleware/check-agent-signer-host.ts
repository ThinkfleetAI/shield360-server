import { NextFetchEvent, NextMiddleware, NextRequest, NextResponse } from "next/server";
import { DIRECTORY_PATH, signerDomain, signerNameFromHost } from "@/lib/platform/agent-signing/types";

// SHIELD: agent request signing — host-based routing for signer hosts
// (<name>.<SHIELD360_AGENT_SIGNER_DOMAIN>, e.g. acme.agents.shield360.ai).
//
// On a signer host only GET/HEAD of the key directory path is answered: it is
// rewritten to /api/agent-signing/directory/<name>, with every header the app
// believes from its own middleware or a session removed. Everything else on a
// signer host is a 404, so no SaaS page, API or session is reachable from it.
// On every other host the directory route itself is a 404: a directory is
// only valid at its own host, which its signatures cover.

const STRIPPED = ["x-middleware-subrequest", "x-database-config-id", "x-shield360-database-config-id", "authorization", "cookie"];
const DIRECTORY_ROUTE = "/api/agent-signing/directory";

const notFound = () => new NextResponse("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });

function requestHost(request: NextRequest): string {
	// The first forwarded host is the one the client asked for (the load balancer sets it); otherwise Host.
	const forwarded = (request.headers.get("x-forwarded-host") || "").split(",")[0].trim();
	return forwarded || request.headers.get("host") || "";
}

export default function checkAgentSignerHost(next: NextMiddleware) {
	return async (request: NextRequest, event: NextFetchEvent) => {
		const { pathname } = request.nextUrl;
		const domain = signerDomain();
		const name = domain ? signerNameFromHost(requestHost(request), domain) : null;
		if (!name) {
			const path = pathname.toLowerCase();
			if (path === DIRECTORY_ROUTE || path.startsWith(`${DIRECTORY_ROUTE}/`)) return notFound();
			return next(request, event);
		}
		if (pathname !== DIRECTORY_PATH || (request.method !== "GET" && request.method !== "HEAD")) return notFound();
		const headers = new Headers(request.headers);
		for (const h of STRIPPED) headers.delete(h);
		const url = request.nextUrl.clone();
		url.pathname = `${DIRECTORY_ROUTE}/${name}`;
		url.search = "";
		return NextResponse.rewrite(url, { request: { headers } });
	};
}
