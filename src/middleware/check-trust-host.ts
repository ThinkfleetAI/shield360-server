import { NextFetchEvent, NextMiddleware, NextRequest, NextResponse } from "next/server";
import { isTrustHostRequest, trustHostDecision } from "@/lib/trust/host";

// SHIELD: trust center — host-based routing for trust.shield360.ai
// (lib/trust/host.ts). On the trust host it answers every request the
// middleware sees itself, and nothing the console reads rides along: no
// cookie, no authorization header, no tenant header. On any other host it
// does nothing.

const STRIPPED = ["x-middleware-subrequest", "x-database-config-id", "x-shield360-database-config-id", "authorization", "cookie"];

const notFound = () => new NextResponse("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });

export default function checkTrustHost(next: NextMiddleware) {
	return async (request: NextRequest, event: NextFetchEvent) => {
		const env = { SHIELD360_TRUST_HOST: process.env.SHIELD360_TRUST_HOST };
		if (!isTrustHostRequest(request.headers, env)) return next(request, event);

		const decision = trustHostDecision(request.nextUrl.pathname);
		if (decision.kind === "not_found") return notFound();
		const headers = new Headers(request.headers);
		for (const name of STRIPPED) headers.delete(name);
		if (decision.kind === "rewrite") {
			const url = request.nextUrl.clone();
			url.pathname = decision.pathname;
			return NextResponse.rewrite(url, { request: { headers } });
		}
		return NextResponse.next({ request: { headers } });
	};
}
