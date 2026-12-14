// SHIELD: agent request signing (Web Bot Auth, RFC 9421) — the signer side.
//
// An environment's agents sign their outgoing requests with Ed25519 keys they
// generate and keep on their own hosts. Shield360 publishes the public keys in
// the environment's key directory, served on its own host
// (`<name>.<signer domain>`, e.g. acme.agents.shield360.ai) at
// /.well-known/http-message-signatures-directory, so a website, or Cloudflare,
// can check who signed. Shield360 never holds a private key: each agent signs
// the directory response itself (that signature covers the directory host
// only), and Shield360 serves the signatures it was given.
// Nothing here reads a database.

export const DIRECTORY_PATH = "/.well-known/http-message-signatures-directory";
export const DIRECTORY_MEDIA_TYPE = "application/http-message-signatures-directory+json";
/** The tag a directory response's signatures carry. */
export const DIRECTORY_TAG = "http-message-signatures-directory";

export const SIGNING_LIMITS = {
	/** Keys a directory lists: each adds a signature to the response headers, which proxies cap. */
	directoryKeys: 32,
	/** Keys an environment may have that are not revoked. */
	activeKeys: 200,
	/** The longest an agent's directory signature may be valid. */
	directorySignatureMaxSeconds: 7 * 24 * 60 * 60,
	/** The shortest it may have left when it is registered. */
	directorySignatureMinRemainingSeconds: 60 * 60,
	/** How far ahead of the server's clock a signature may say it was made. */
	futureSkewSeconds: 60,
	/** When an SDK should refresh its directory signature. */
	refreshAfterSeconds: 6 * 60 * 60,
	/** How long a directory response may be cached. */
	directoryMaxAgeSeconds: 300,
	label: 100,
	nameMin: 3,
	nameMax: 40,
} as const;

/** A signer name: a DNS label, lower case. */
export const SIGNER_NAME = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
/** Names that would read as Shield360's own, or a platform's. */
export const RESERVED_SIGNER_NAMES: ReadonlySet<string> = new Set([
	"www", "api", "app", "admin", "mail", "status", "docs", "portal", "auth", "login", "shield360", "thinkfleet", "cloudflare", "agents", "agent", "test", "example", "directory", "keys",
]);

/** The domain signer hosts live under, or null when request signing is not set up on this server. */
export function signerDomain(env: Record<string, string | undefined> = process.env): string | null {
	const d = (env.SHIELD360_AGENT_SIGNER_DOMAIN || "").trim().toLowerCase().replace(/^\.+|\.+$/g, "");
	return /^(?=.{3,200}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d) ? d : null;
}

export type SignerAddress = { name: string; authority: string; directoryUrl: string; signatureAgent: string };

/** Where a signer's directory is. The Signature-Agent is the directory's full URL, which every verifier can fetch directly. */
export function signerAddress(name: string, domain: string): SignerAddress {
	const authority = `${name}.${domain}`;
	const directoryUrl = `https://${authority}${DIRECTORY_PATH}`;
	return { name, authority, directoryUrl, signatureAgent: directoryUrl };
}

/** The signer name a request's host names, when it is a signer host under the domain. */
export function signerNameFromHost(host: string | null | undefined, domain: string): string | null {
	const h = (host || "").trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
	if (!h.endsWith(`.${domain}`)) return null;
	const name = h.slice(0, -domain.length - 1);
	return SIGNER_NAME.test(name) ? name : null;
}

export type SigningKeyRow = {
	id: string;
	keyId: string;
	label: string;
	signatureExpires: string;
	lastSeenAt: string;
	createdAt: string;
	revokedAt: string | null;
	/** Listed in the directory now: not revoked and its directory signature still valid. */
	published: boolean;
};
