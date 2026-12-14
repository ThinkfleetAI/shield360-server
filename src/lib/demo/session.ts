import { isDemoUserId } from "@/lib/demo/config";
import { DEMO_PROVIDER_ID } from "@/lib/demo/provider";

// SHIELD: demo — a demo session lasts only as long as the demo it came from.
//
// Read-only enforcement recognises the shared demo user by the configured id.
// Turn the demo off (or move it to new ids) and that id no longer names the
// demo, so a session signed in through "Try the demo" would otherwise carry on
// for the rest of its 24 hours as an ordinary, writable admin of the demo
// organisation. The token is therefore marked at sign-in, and a marked token
// whose user is no longer the configured demo user is ended on its next use.
//
// No imports beyond the demo config: this runs in the auth callbacks.

type Env = Record<string, string | undefined>;
type Token = Record<string, unknown> | null | undefined;

export const DEMO_TOKEN_CLAIM = "demo";

/** Marks a token issued by the demo sign-in. */
export function markDemoSignIn(token: Token, provider: string | undefined): void {
	if (token && provider === DEMO_PROVIDER_ID) token[DEMO_TOKEN_CLAIM] = true;
}

/** True for a demo session whose demo has been turned off or re-pointed at another user. */
export function isRetiredDemoToken(token: Token, env: Env = process.env): boolean {
	return Boolean(token && token[DEMO_TOKEN_CLAIM] === true && !isDemoUserId(token.id, env));
}
