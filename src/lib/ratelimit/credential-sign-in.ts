// SHIELD: security — a ceiling on email-and-password sign-in attempts.
//
// The credentials provider (app/auth.ts) is offered only where a deployment
// owns its own users (no Base316, no SSO). It had no limit, so a password could
// be guessed as fast as the server answered. Attempts are counted per caller
// address (only the address the trusted proxy vouches for, see client-ip.ts)
// and per account, before the password is checked; a limited attempt is
// refused like a wrong password. Both ceilings can be tuned by environment.

import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";

const WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_PER_ADDRESS = 50;
const DEFAULT_PER_ACCOUNT = 10;

function ceiling(name: string, fallback: number): number {
	const parsed = Number(process.env[name]);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

type SignInRequest = { headers?: Record<string, unknown> | Headers } | undefined | null;

/** Whether this attempt is over a limit. Never throws: a limiter fault lets the attempt through. */
export async function credentialSignInLimited(email: unknown, request: SignInRequest): Promise<boolean> {
	try {
		const limiter = getLimiter();
		const address = clientAddress(request?.headers ?? null) ?? "unknown";
		const perAddress = await limiter.consume(
			`sign-in:address:${address}`,
			ceiling("SHIELD360_SIGNIN_ATTEMPTS_PER_ADDRESS", DEFAULT_PER_ADDRESS),
			WINDOW_MS
		);
		if (!perAddress.allowed) return true;
		const account = typeof email === "string" ? email.trim().toLowerCase().slice(0, 256) : "";
		if (!account) return false;
		const perAccount = await limiter.consume(
			`sign-in:account:${account}`,
			ceiling("SHIELD360_SIGNIN_ATTEMPTS_PER_ACCOUNT", DEFAULT_PER_ACCOUNT),
			WINDOW_MS
		);
		return !perAccount.allowed;
	} catch {
		return false;
	}
}
