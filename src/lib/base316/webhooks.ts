import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { base316Config, usesBase316 } from "@/lib/base316/config";

// Base316 telling us a subscription changed.
//
// Deliveries are signed `base316-signature: t=<unix seconds>,v1=<hex
// hmac-sha256>` over `"<timestamp>.<raw body>"` with the endpoint's signing
// secret (BASE316_WEBHOOK_SECRET). Two rules, both from Base316's own SDKs:
// compare in constant time, and refuse a timestamp outside the tolerance so a
// captured delivery cannot be replayed. Verify the raw body; re-serialising
// parsed JSON changes the bytes.
//
// What each event does is in webhook-events.ts; this file is the delivery's
// authenticity and the organisation it concerns.

export const SIGNATURE_HEADER = "base316-signature";
export const TOLERANCE_SECONDS = 300;

export function webhookSecret(): string | null {
	return process.env.BASE316_WEBHOOK_SECRET || null;
}

/** Whether this deployment accepts Base316 events at all. */
export function acceptsBase316Webhooks(): boolean {
	return usesBase316() && Boolean(webhookSecret());
}

function parseHeader(header: string): { timestamp: number; signatures: string[] } | null {
	let timestamp = NaN;
	const signatures: string[] = [];
	for (const piece of header.split(",")) {
		const at = piece.indexOf("=");
		if (at < 0) continue;
		const name = piece.slice(0, at).trim();
		const value = piece.slice(at + 1).trim();
		if (name === "t") timestamp = Number(value);
		if (name === "v1" && value) signatures.push(value);
	}
	if (!Number.isInteger(timestamp) || !signatures.length) return null;
	return { timestamp, signatures };
}

/** Whether a delivery is genuine, recent and unaltered. */
export function verifySignature(
	payload: string,
	header: string | null | undefined,
	secret: string,
	nowSeconds = Math.floor(Date.now() / 1000),
	toleranceSeconds = TOLERANCE_SECONDS
): boolean {
	if (!header || !secret) return false;
	const parsed = parseHeader(header);
	if (!parsed) return false;
	if (Math.abs(nowSeconds - parsed.timestamp) > toleranceSeconds) return false;
	const expected = Buffer.from(
		createHmac("sha256", secret).update(`${parsed.timestamp}.${payload}`, "utf8").digest("hex"),
		"utf8"
	);
	return parsed.signatures.some((candidate) => {
		const provided = Buffer.from(candidate, "utf8");
		return provided.length === expected.length && timingSafeEqual(provided, expected);
	});
}

export type Base316Event = {
	id?: string;
	type?: string;
	createdAt?: string;
	data?: Record<string, unknown>;
};

/**
 * The Shield360 organisation the event concerns. Base316 files our
 * organisation id as the customer's `externalId`; the event names the
 * customer by Base316's own id, so the customer is looked up.
 */
export async function organisationForEvent(event: Base316Event): Promise<string | null> {
	const data = event.data || {};
	const direct = (data.externalId ?? (data.customer as { externalId?: unknown } | undefined)?.externalId) as unknown;
	if (typeof direct === "string" && direct) return direct;
	const customerId = data.customerId;
	if (typeof customerId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(customerId)) return null;
	const { apiUrl, secretKey } = base316Config();
	const response = await fetch(`${apiUrl}/v1/customers/${encodeURIComponent(customerId)}`, {
		headers: { authorization: `Bearer ${secretKey}` },
		cache: "no-store",
		signal: AbortSignal.timeout(5_000),
	});
	if (!response.ok) throw new Error(`Base316 customer lookup failed: HTTP ${response.status}`);
	const customer = (await response.json()) as { externalId?: string | null };
	return customer.externalId || null;
}
