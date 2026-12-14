import "server-only";

import { base316Config, callbackUrl } from "./config";

/**
 * The Base316 calls that need the secret key, and therefore a server.
 *
 * The authorization code arrives in the user's browser. Redeeming it needs the
 * secret key, which is what makes a stolen code worthless to whoever took it —
 * so this file must never be imported from a client component.
 */

export type Base316Session = {
	token: string;
	userId: string;
	expiresAt: string | null;
};

export type Base316User = {
	id: string;
	email: string | null;
	emailVerified: boolean;
	name: string | null;
	image: string | null;
	/** Set when a support operator is acting as this person. */
	impersonatedBy: string | null;
};

async function call<T>(
	path: string,
	init: RequestInit & { sessionToken?: string } = {}
): Promise<T> {
	const { apiUrl, secretKey } = base316Config();
	const { sessionToken, ...rest } = init;

	const response = await fetch(`${apiUrl}${path}`, {
		...rest,
		headers: {
			"content-type": "application/json",
			// Both, when acting for somebody. The key says which application and
			// environment is asking — every endpoint wants it — and the session
			// header says who it is asking as. Sending only the session token
			// reads as an anonymous request and is refused.
			Authorization: `Bearer ${secretKey}`,
			...(sessionToken ? { "x-base316-session": sessionToken } : {}),
			...rest.headers,
		},
		cache: "no-store",
	});

	if (!response.ok) {
		const body = await response.text().catch(() => "");
		throw new Error(`Base316 ${path} failed: ${response.status} ${body.slice(0, 200)}`);
	}

	return (await response.json()) as T;
}

/**
 * Trade the code from the hosted page for a session.
 *
 * The redirect URI goes back with it and must match the one the code was
 * issued for, so a code cannot be replayed against a different callback.
 */
export async function exchangeAuthCode(code: string): Promise<Base316Session> {
	const result = await call<{ token: string; userId: string; expiresAt?: string }>(
		"/v1/auth/code/exchange",
		{ method: "POST", body: JSON.stringify({ code, redirectUri: callbackUrl() }) }
	);

	return {
		token: result.token,
		userId: result.userId,
		expiresAt: result.expiresAt ?? null,
	};
}

/** Who a session token belongs to. */
export async function resolveSession(token: string): Promise<Base316User> {
	const session = await call<{
		userId: string;
		impersonatedBy: string | null;
		user: {
			id: string;
			email: string | null;
			emailVerified: boolean;
			name: string | null;
			image: string | null;
		};
	}>("/v1/auth/session", { sessionToken: token });

	return {
		id: session.user?.id ?? session.userId,
		email: session.user?.email ?? null,
		emailVerified: Boolean(session.user?.emailVerified),
		name: session.user?.name ?? null,
		image: session.user?.image ?? null,
		impersonatedBy: session.impersonatedBy ?? null,
	};
}

/**
 * End the Base316 session too.
 *
 * Signing out of Shield360 while the Base316 session survives means the next
 * visit to the hosted page signs straight back in without asking, which does
 * not look like signing out to the person who clicked it.
 */
export async function endSession(token: string): Promise<void> {
	await call("/v1/auth/signout", { method: "POST", sessionToken: token }).catch(() => {
		// Best effort: a Shield360 sign-out must not fail because Base316 is
		// briefly unreachable.
	});
}
