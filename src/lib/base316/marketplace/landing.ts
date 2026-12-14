import { base316Config, callbackUrl } from "@/lib/base316/config";

// SHIELD: cloud marketplaces — the landing page a cloud sends a buyer to
// (AWS, Azure, Google Cloud), with a one-time purchase token. Pure, except
// where it says so: the routes and the page use it.
//
//   AWS    form POST, field x-amzn-marketplace-token
//   Azure  GET ?token=…   (certification requires Microsoft Entra sign-in)
//   GCP    form POST, field x-gcp-marketplace-token (a JWT signed by Google)
//
// The token rides through sign-in in a short-lived httpOnly cookie, sealed
// with the server's key (never readable by the page or stored anywhere else),
// and is spent by the claim (Base316 POST /v1/marketplace/{provider}/claim).

export const MARKETPLACE_PROVIDERS = ["aws", "azure", "gcp"] as const;
export type MarketplaceProvider = (typeof MARKETPLACE_PROVIDERS)[number];
export const isMarketplaceProvider = (v: unknown): v is MarketplaceProvider => typeof v === "string" && (MARKETPLACE_PROVIDERS as readonly string[]).includes(v);

/** Base316's name for the cloud (its MarketplaceProvider enum). */
export const BASE316_PROVIDER: Record<MarketplaceProvider, "AWS" | "AZURE" | "GCP"> = { aws: "AWS", azure: "AZURE", gcp: "GCP" };

/** What a subscription's billedThrough says, as a cloud this page knows; null for Base316 itself or anything else. */
export function cloudOfBilledThrough(v: unknown): MarketplaceProvider | null {
	if (v === "AWS") return "aws";
	if (v === "AZURE") return "azure";
	if (v === "GCP") return "gcp";
	return null;
}

/** The form field (or query parameter) each cloud sends its token in. */
export const TOKEN_FIELD: Record<MarketplaceProvider, string> = { aws: "x-amzn-marketplace-token", azure: "token", gcp: "x-gcp-marketplace-token" };

export const MARKETPLACE_COOKIE = "s360_marketplace";
export const MARKETPLACE_COOKIE_MAX_AGE = 3600;

/** A token as a cloud sends it: printable, no spaces, 8 to 8192 characters (Base316's bound). */
export function validToken(v: unknown): v is string {
	return typeof v === "string" && v.length >= 8 && v.length <= 8192 && /^[\x21-\x7e]+$/.test(v);
}

export const claimPath = (p: MarketplaceProvider) => `/marketplace/${p}/claim`;

/**
 * Where an unsigned-in buyer signs in: Base316's hosted sign-in, coming back
 * to the claim page. Azure goes straight to Microsoft Entra sign-in (the
 * hosted Microsoft start), as Azure Marketplace certification requires.
 */
export function signInUrl(p: MarketplaceProvider): string {
	const { authUrl, publishableKey } = base316Config();
	const url = new URL(p === "azure" ? `${authUrl}/hosted/oauth/microsoft/start` : `${authUrl}/hosted/sign-in`);
	url.searchParams.set("key", publishableKey);
	url.searchParams.set("redirect_uri", callbackUrl());
	url.searchParams.set("state", claimPath(p));
	return url.toString();
}

export type SealedPurchase = { p: MarketplaceProvider; t: string; at: number };

/** The sealed cookie value for a purchase token (server only). */
export async function sealPurchase(p: MarketplaceProvider, token: string, now = Date.now()): Promise<string> {
	const { encryptValue } = await import("@/utils/crypto");
	return encryptValue(JSON.stringify({ p, t: token, at: now } satisfies SealedPurchase));
}

/** The purchase in the cookie, for this cloud and still fresh; null otherwise (server only). */
export async function openPurchase(value: string | undefined, p: MarketplaceProvider, now = Date.now()): Promise<string | null> {
	// Only a value this server sealed: an unsealed one would be read back as is.
	if (!value || value.length > 20_000 || !value.startsWith("enc:v1:")) return null;
	try {
		const { decryptValue } = await import("@/utils/crypto");
		const plain = decryptValue(value, { logErrors: false });
		if (plain === value) return null;
		const raw = JSON.parse(plain) as Partial<SealedPurchase>;
		if (raw.p !== p || !validToken(raw.t) || typeof raw.at !== "number" || now - raw.at > MARKETPLACE_COOKIE_MAX_AGE * 1000 || raw.at > now + 60_000) return null;
		return raw.t;
	} catch {
		return null;
	}
}

/** The cookie's attributes: httpOnly, Lax (it must survive the redirect back from sign-in), Secure on https. */
export function cookieAttributes(secure: boolean, maxAge = MARKETPLACE_COOKIE_MAX_AGE): string {
	return `Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/** The value of one cookie in a Cookie header. */
export function cookieValue(header: string | null, name: string): string | undefined {
	for (const part of (header ?? "").split(";")) {
		const i = part.indexOf("=");
		if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
	}
	return undefined;
}
