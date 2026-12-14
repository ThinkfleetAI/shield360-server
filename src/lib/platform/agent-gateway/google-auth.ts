import { createSign } from "crypto";
import { NetworkPolicy, gatewayJson } from "./http";

// A Google access token from a service account key (the JWT bearer grant),
// optionally acting as a Workspace user through domain-wide delegation.
// Shared by Google Drive (documents) and Google Workspace (directory).

export type ServiceAccount = { client_email: string; private_key: string; token_uri?: string };

export class GoogleAuthError extends Error {}

export function parseServiceAccount(json: string): ServiceAccount {
	let account: ServiceAccount;
	try {
		account = JSON.parse(json) as ServiceAccount;
	} catch {
		throw new GoogleAuthError("The service account key is not valid JSON.");
	}
	if (!account.client_email || !account.private_key) {
		throw new GoogleAuthError("The service account key has no client_email or private_key.");
	}
	return account;
}

const b64url = (input: string) => Buffer.from(input).toString("base64url");

export async function serviceAccountToken(
	account: ServiceAccount,
	scope: string,
	subject: string | undefined,
	policy: NetworkPolicy
): Promise<{ token: string; expiresIn: number }> {
	const tokenUri = account.token_uri || "https://oauth2.googleapis.com/token";
	const now = Math.floor(Date.now() / 1000);
	const claims = { iss: account.client_email, scope, aud: tokenUri, iat: now, exp: now + 3600, ...(subject ? { sub: subject } : {}) };
	const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify(claims))}`;
	let signature: string;
	try {
		signature = createSign("RSA-SHA256").update(unsigned).sign(account.private_key, "base64url");
	} catch {
		throw new GoogleAuthError("The service account's private key could not sign.");
	}
	const res = await gatewayJson<{ access_token?: string; expires_in?: number }>(
		tokenUri,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` }).toString(),
		},
		policy
	).catch((error) => {
		throw new GoogleAuthError(`Google sign-in failed: ${(error as Error).message}`);
	});
	if (!res.access_token) throw new GoogleAuthError("Google returned no access token.");
	return { token: res.access_token, expiresIn: res.expires_in || 3600 };
}
