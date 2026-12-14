import { usesBase316 } from "@/lib/base316/config";
import { claimPath, cookieAttributes, isMarketplaceProvider, MARKETPLACE_COOKIE, sealPurchase, TOKEN_FIELD, validToken } from "@/lib/base316/marketplace/landing";

export const dynamic = "force-dynamic";

// SHIELD: cloud marketplaces — the landing URL set on each listing:
// /marketplace/aws, /marketplace/azure, /marketplace/gcp. The cloud sends the
// buyer here with a one-time purchase token (AWS and Google Cloud as a form
// POST, Azure as ?token=). Nothing is claimed and nobody is trusted here: the
// token is sealed into a short-lived httpOnly cookie and the buyer goes on to
// the claim page, which signs them in first (lib/base316/marketplace/landing.ts).

const page = (status: number) => new Response(null, { status });

async function tokenOf(request: Request, provider: keyof typeof TOKEN_FIELD): Promise<string | null> {
	const field = TOKEN_FIELD[provider];
	if (request.method === "GET") return new URL(request.url).searchParams.get(field);
	if (Number(request.headers.get("content-length") || 0) > 16_384) return null;
	try {
		const form = await request.formData();
		const v = form.get(field);
		return typeof v === "string" ? v : null;
	} catch {
		return null;
	}
}

async function land(request: Request, context: { params: Promise<{ provider: string }> }) {
	if (!usesBase316()) return page(404);
	const { provider } = await context.params;
	if (!isMarketplaceProvider(provider)) return page(404);
	const token = await tokenOf(request, provider);
	const target = new URL(claimPath(provider), request.url);
	if (!validToken(token)) {
		// No token (a bookmark, a reload): the claim page says what to do.
		target.searchParams.set("missing", "1");
		return new Response(null, { status: 303, headers: { Location: target.toString(), "Cache-Control": "no-store" } });
	}
	const sealed = await sealPurchase(provider, token);
	const secure = new URL(request.url).protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
	return new Response(null, {
		status: 303,
		headers: {
			Location: target.toString(),
			"Set-Cookie": `${MARKETPLACE_COOKIE}=${encodeURIComponent(sealed)}; ${cookieAttributes(secure)}`,
			"Cache-Control": "no-store",
			"Referrer-Policy": "no-referrer",
		},
	});
}

export const GET = land;
export const POST = land;
