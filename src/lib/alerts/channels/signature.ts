import { createHmac, timingSafeEqual } from "crypto";

// Signing generic webhook deliveries.
//
// Every delivery carries two headers:
//
//   X-Shield360-Timestamp: 1790000000                 (Unix seconds)
//   X-Shield360-Signature: v1=<hex HMAC-SHA256>
//
// The HMAC is computed with the channel's signing secret over
// `${timestamp}.${rawBody}` — the timestamp, a full stop, and the request body
// exactly as received (before any JSON parsing). A receiver recomputes it,
// compares in constant time, and rejects a timestamp more than five minutes
// from its own clock so a captured delivery cannot be replayed later.
// docs/latest/shield360/alerts.mdx shows receivers in Node.js and Python.

export const SIGNATURE_HEADER = "X-Shield360-Signature";
export const TIMESTAMP_HEADER = "X-Shield360-Timestamp";
export const SIGNATURE_VERSION = "v1";
export const DEFAULT_TOLERANCE_SECONDS = 300;

export function signWebhookBody(secret: string, timestamp: number, body: string): string {
	const digest = createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex");
	return `${SIGNATURE_VERSION}=${digest}`;
}

export type VerifyInput = {
	secret: string;
	/** The X-Shield360-Timestamp header. */
	timestamp: string | number | null | undefined;
	/** The X-Shield360-Signature header. */
	signature: string | null | undefined;
	/** The raw request body. */
	body: string;
	toleranceSeconds?: number;
	now?: number;
};

/** What a receiver does; exported so the documented algorithm is the tested one. */
export function verifyWebhookSignature(input: VerifyInput): boolean {
	const ts = Number(input.timestamp);
	if (!Number.isInteger(ts) || !input.signature) return false;
	const now = Math.floor((input.now ?? Date.now()) / 1000);
	if (Math.abs(now - ts) > (input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS)) return false;
	const expected = Buffer.from(signWebhookBody(input.secret, ts, input.body), "utf8");
	const given = Buffer.from(String(input.signature).trim(), "utf8");
	if (expected.length !== given.length) return false;
	return timingSafeEqual(new Uint8Array(expected), new Uint8Array(given));
}
