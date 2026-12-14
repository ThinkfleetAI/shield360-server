#!/usr/bin/env node
// Signs a CVE protection feed body (lib/security/patch-feed).
//
//   node scripts/patch-feed/sign.mjs [--budget 1ms] <body.json> <private-key.pem> [out.json]
//
// <body.json> is the feed body: { version, publishedAt, advisories, edgePacks,
// sdkRules } (publishedAt defaults to now when absent). <private-key.pem> is
// an Ed25519 private key in PKCS#8 PEM, read from the path given and never
// printed. The signed document is written to [out.json], or to stdout. POST it
// to /api/internal/patch-feed, or host it at SHIELD360_PATCH_FEED_URL.
//
// The signed bytes are the format line, a newline and the body as canonical
// JSON (keys sorted, no spaces): lib/security/patch-feed/signature.ts builds
// the same bytes to verify.
//
// SHIELD: virtual patching — signing is gated (pack-gate.mjs). The body must
// pass the server's own feed validation (SDK rule shapes included), and every
// Edge pack in it must carry hits and misses that pass the Coraza pack tests
// (cli/cmd/shield360-packtest: compiled alone the way Edge loads it, hits
// match, misses do not, inspection p99 within --budget, default 1ms). Nothing
// is signed otherwise.

import { createPrivateKey, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { livePacks, runPackTests, validateBody } from "./pack-gate.mjs";

export const PATCH_FEED_FORMAT = "shield360-patch-feed/v1";

export function canonicalJson(value) {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object") {
		const entries = Object.entries(value)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
	}
	return JSON.stringify(value);
}

export function signFeedBody(body, privateKeyPem) {
	const key = createPrivateKey({ key: privateKeyPem, format: "pem" });
	if (key.asymmetricKeyType !== "ed25519") throw new Error("the private key is not an Ed25519 key");
	const full = { advisories: [], edgePacks: [], sdkRules: [], ...body, publishedAt: body.publishedAt || new Date().toISOString() };
	const bytes = Buffer.from(`${PATCH_FEED_FORMAT}\n${canonicalJson(full)}`, "utf8");
	return { format: PATCH_FEED_FORMAT, body: full, signature: sign(null, bytes, key).toString("base64") };
}

/**
 * The checks a body must pass before it is signed: the server's validation and
 * the Edge pack tests. Throws with the reason; returns the pack test report.
 */
export function gateFeedBody(body, { budget, env } = {}) {
	const full = { advisories: [], edgePacks: [], sdkRules: [], ...body, publishedAt: body.publishedAt || new Date().toISOString() };
	const checked = validateBody(full);
	if (!checked.ok) throw new Error(`the feed body is invalid: ${checked.field} ${checked.reason}`);
	const packs = livePacks(full.edgePacks);
	if (!packs.length) return null;
	const run = runPackTests(packs, { budget, env });
	if (run.output) console.error(run.output);
	if (!run.ok) throw new Error("the Edge pack tests did not pass; nothing was signed");
	return run.report;
}

function main(argv) {
	const args = [...argv];
	let budget;
	const b = args.indexOf("--budget");
	if (b >= 0) [, budget] = args.splice(b, 2);
	const [bodyPath, keyPath, outPath] = args;
	if (!bodyPath || !keyPath || (b >= 0 && !budget)) {
		console.error("usage: node scripts/patch-feed/sign.mjs [--budget 1ms] <body.json> <private-key.pem> [out.json]");
		process.exit(2);
	}
	const body = JSON.parse(readFileSync(bodyPath, "utf8"));
	if (!body.publishedAt) body.publishedAt = new Date().toISOString();
	gateFeedBody(body, { budget });
	const doc = signFeedBody(body, readFileSync(keyPath, "utf8"));
	const text = `${JSON.stringify(doc, null, 2)}\n`;
	if (outPath) {
		writeFileSync(outPath, text);
		console.error(`Signed patch feed ${doc.body.version} written to ${outPath}`);
	} else {
		process.stdout.write(text);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		main(process.argv.slice(2));
	} catch (error) {
		console.error(`Could not sign the feed: ${error instanceof Error ? error.message : error}`);
		process.exit(1);
	}
}
