import { Crumbs, fingerprint } from "@/lib/security/defend/crumb";
import { decoyCollisions, HP_STATIC_DECOYS, type HoneypotControls, type HpCollision } from "./honeypot-controls";

// SHIELD: honeypot controls — "today's decoys": what Edge places today, made
// server side with the same HMAC crumbs (agent-guides/edge-deception-spec.md,
// lib/security/defend/crumb.ts) for the reserved test identity, so the
// preview never shows a crumb any real client was served. Tokens are shown
// cut short. The decoy words are the organization's own and the app's real
// first path segments, as Edge learns them; collisions are checked against
// the real routes Edge saw the app answer.

/** The reserved test identity (TEST-NET-1, RFC 5737): never a real client. Edge's simulated hits use it too. */
export const TEST_CLIENT = { ip: "192.0.2.1", ua: "Shield360 honeypot test" } as const;

const FALLBACK = ["admin", "internal", "ops", "backup"];
const WORD = /^[a-z][a-z-]{1,23}$/;

/** The words Edge would draw decoy paths from: the organization's, then the app's learned ones (Edge's rule). */
export function decoyWords(c: HoneypotControls, realPaths: string[]): { custom: string[]; learned: string[]; used: string[] } {
	const learned = c.learnWords
		? [...new Set(realPaths.map((p) => p.replace(/^\//, "").split("/")[0].toLowerCase()).filter((w) => WORD.test(w) && !["api", "v1", "v2"].includes(w)))].slice(0, 64)
		: [];
	const used = [...new Set([...c.words, ...learned])].sort();
	return { custom: c.words, learned, used: used.length ? used : [...FALLBACK].sort() };
}

const cut = (token: string) => `${token.slice(0, 6)}…`;

export type DecoyPreview = {
	epoch: number;
	rotatesAt: string;
	crumbPath: string;
	tripwirePath: string;
	credential: string;
	header: string;
	staticDecoys: { path: string; on: boolean }[];
	words: { custom: string[]; learned: string[]; used: string[] };
	collisions: HpCollision[];
};

/** Today's decoys for the test identity. secret is the environment's 32-byte crumb secret. */
export function decoyPreview(secret: Buffer, c: HoneypotControls, realPaths: string[], now = Date.now()): DecoyPreview {
	const epochSeconds = c.epochHours * 3600;
	const crumbs = new Crumbs(secret, epochSeconds, c.grace, () => now);
	const fp = fingerprint(TEST_CLIENT.ip, TEST_CLIENT.ua);
	const words = decoyWords(c, realPaths);
	const word = words.used[fp[0] % words.used.length];
	const epoch = crumbs.epoch();
	return {
		epoch,
		rotatesAt: new Date((epoch + 1) * epochSeconds * 1000).toISOString(),
		crumbPath: `/${word}/_internal/${cut(crumbs.token("p", fp))}`,
		tripwirePath: `/${word}/_internal/${cut(crumbs.token("t", fp))}/verify`,
		credential: `key_${cut(crumbs.token("c", fp))}`,
		header: `X-Debug-Trace: ${cut(crumbs.token("h", fp))}`,
		staticDecoys: HP_STATIC_DECOYS.map((p) => ({ path: p, on: c.placements.files && !c.disabledDecoys.includes(p) && (p !== "/openapi-internal.json" || c.placements.apiDocs) })),
		words,
		collisions: decoyCollisions(c, realPaths),
	};
}
