import { createHash } from "crypto";
import type { EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { compileEdge, type EdgeAuthRule } from "./compile";
import { isSignInRule } from "./model";
import { getRuleSet, type StoredRuleSet } from "./store";

// SHIELD: identity-aware access — the platform policy's edgeAuth section,
// served to Edge instances only (GET /api/collector/device/policy, read with
// the instance's collector token over TLS). It carries the compiled sign-in
// rules, the enabled identity providers the rules name, the public assertion
// keys, and under `secrets` what Edge needs to run sign-in: each provider's
// client secret, the session key (Edge derives one key per route from it),
// the pseudonym key and the assertion signing key. Edge never writes
// `secrets` to its policy cache (cli/internal/edge/auth.go).
//
// The wire shape is checked again by Edge (cli/ee/edgeauth/config.go); a
// section that does not validate there applies nothing and the routes it
// covers are refused. Absent while the environment has no sign-in rule.

export type EdgeAuthProvider = { id: string; name: string; issuer: string; clientId: string; scopes: string[]; groupsClaim: string };

export type EdgeAuthSection = {
	version: string;
	/** How telemetry names a signed-in person: their email where the organization keeps emails, else a pseudonym. */
	identity: "email" | "pseudonym";
	rules: EdgeAuthRule[];
	providers: EdgeAuthProvider[];
	assertion: { issuer: string; keys: unknown[] };
	secrets: {
		sessionKey: string;
		pseudonymKey: string;
		assertionKey: { kid: string; d: string };
		providers: Record<string, string>;
	};
};

export const ASSERTION_ISSUER = "shield360-edge";

type ProviderSource = { slug: string; name: string; issuer: string; clientId: string; scopes: string[]; groupsClaim: string; enabled: boolean; secret: string | null };

export type SectionParts = {
	stored: StoredRuleSet;
	waf: EdgeWafSettings;
	providers: ProviderSource[];
	keys: { sessionKey: string; pseudonymKey: string; assertionKid: string; assertionKey: string; publicKeys: unknown[]; rotatedAt: string };
	emails: boolean;
};

/** The section from its parts. Pure: the tests build it without a database. */
export function buildEdgeAuthSection(p: SectionParts): EdgeAuthSection | undefined {
	const enabled = p.providers.filter((x) => x.enabled);
	const { edge } = compileEdge(p.stored.set, { settings: p.waf, appRoutes: p.stored.appRoutes, ourPeople: [], providers: enabled.map((x) => x.slug) });
	if (!edge.auth.some((r) => r.action === "require" || r.action === "block" || r.action === "allow")) return undefined;
	const named = new Set(edge.auth.flatMap((r) => [...(r.signIn?.providers ?? []), ...(r.identity?.providers ?? [])]));
	const providers = enabled.filter((x) => named.has(x.slug) || edge.auth.some((r) => r.identity && !r.identity.providers.length));
	const publicPart = {
		identity: p.emails ? ("email" as const) : ("pseudonym" as const),
		rules: edge.auth,
		providers: providers.map((x) => ({ id: x.slug, name: x.name, issuer: x.issuer, clientId: x.clientId, scopes: x.scopes, groupsClaim: x.groupsClaim })),
		assertion: { issuer: ASSERTION_ISSUER, keys: p.keys.publicKeys },
	};
	// The version changes with the rules, the providers and every key (never shows one).
	const keyDigest = createHash("sha256").update(`${p.keys.sessionKey}\u0000${p.keys.assertionKid}\u0000${providers.map((x) => `${x.slug}:${x.secret ?? ""}`).join(",")}`).digest("hex");
	const version = createHash("sha256").update(JSON.stringify(publicPart)).update(keyDigest).digest("hex").slice(0, 24);
	const secrets: Record<string, string> = {};
	for (const x of providers) if (x.secret) secrets[x.slug] = x.secret;
	return {
		version,
		...publicPart,
		secrets: { sessionKey: p.keys.sessionKey, pseudonymKey: p.keys.pseudonymKey, assertionKey: { kid: p.keys.assertionKid, d: p.keys.assertionKey }, providers: secrets },
	};
}

/**
 * The section for an environment, or undefined when it has no sign-in rule.
 * Throws when a part cannot be read: the policy route then fails and Edge
 * keeps the policy it last had rather than lose a sign-in rule.
 */
export async function edgeAuthPolicy(databaseConfigId: string, waf: EdgeWafSettings | null, stored?: StoredRuleSet): Promise<EdgeAuthSection | undefined> {
	const current = stored ?? (await getRuleSet(databaseConfigId));
	if (current.version === 0 || !current.set.rules.some((r) => r.enabled && isSignInRule(r))) return undefined;
	const [{ listProviders, clientSecretOf, ensureKeys }, { contentPolicyFor }, { keptKinds }] = await Promise.all([
		import("@/lib/security/identity-providers/store"),
		import("@/lib/platform/retention/store"),
		import("@/lib/platform/retention/model"),
	]);
	const [rows, keys, retention] = await Promise.all([listProviders(databaseConfigId), ensureKeys(databaseConfigId), contentPolicyFor(databaseConfigId)]);
	const providers = rows.map((r) => ({ slug: r.slug, name: r.name, issuer: r.issuer, clientId: r.clientId, scopes: r.scopes, groupsClaim: r.groupsClaim, enabled: r.enabled, secret: clientSecretOf(r) }));
	return buildEdgeAuthSection({ stored: current, waf: waf ?? emptyEdgeWaf(), providers, keys, emails: keptKinds(retention.settings).includes("email") });
}
