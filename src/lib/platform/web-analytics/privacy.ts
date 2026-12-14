import { contentPolicyFor, type ContentPolicy } from "@/lib/platform/retention/store";
import type { IpStorage } from "./identity";

// SHIELD: web analytics — what data retention lets it keep of a visitor's
// address, and the country a trusted proxy reports.
//
// The address is a consent-free security signal, so something is always
// kept: the network (/24 IPv4, /48 IPv6), as Edge reports it by default. The
// full address only when the environment's Data retention setting does not
// mask personal data ("Mask personal data in stored content" off, which an
// administrator chooses; it is on by default) and the setting could be read.
// Anything else keeps the network: nothing sensitive is stored unless
// someone opted in.

export function ipStorageOf(policy: Pick<ContentPolicy, "settings" | "fallback" | "organisationId">): IpStorage {
	return !policy.fallback && policy.organisationId && policy.settings.maskPii === false ? "address" : "network";
}

export async function ipStorageFor(databaseConfigId: string): Promise<IpStorage> {
	try {
		return ipStorageOf(await contentPolicyFor(databaseConfigId));
	} catch {
		return "network";
	}
}

/**
 * SHIELD360_GEO_COUNTRY_HEADER names a header that the proxy in front of the
 * app sets to the client's ISO country (CloudFront-Viewer-Country,
 * CF-IPCountry…). Unset, no country is recorded: a header a browser could
 * set itself is never believed.
 */
export function countryFrom(headers: Headers, env: Record<string, string | undefined> = process.env): string | null {
	const name = (env.SHIELD360_GEO_COUNTRY_HEADER || "").trim().toLowerCase();
	if (!name || !/^[a-z0-9-]{1,64}$/.test(name)) return null;
	const value = (headers.get(name) || "").trim().toUpperCase();
	return /^[A-Z]{2}$/.test(value) && value !== "XX" ? value : null;
}
