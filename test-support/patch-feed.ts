import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { signedBytes } from "@/lib/security/patch-feed/signature";
import { PATCH_FEED_FORMAT, type PatchFeedBody } from "@/lib/security/patch-feed/types";

// SHIELD: virtual patching — test helpers: throwaway Ed25519 keys, feed bodies and an in-memory patch_feed_versions.

export type TestKey = { publicPem: string; privatePem: string; privateKey: KeyObject };

export function newKey(): TestKey {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return {
		publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
		privatePem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
		privateKey,
	};
}

export function signDoc<T>(body: T, key: TestKey): { format: string; body: T; signature: string } {
	return { format: PATCH_FEED_FORMAT, body, signature: sign(null, signedBytes(body), key.privateKey).toString("base64") };
}

export const FEED_PACK = {
	id: "acme-cms-rce",
	cve: "CVE-2026-12345",
	title: "Acme CMS template injection",
	rules: [
		"SecRule ARGS:template \"@rx (?i)\\{\\{.*\\}\\}\" \"id:88000901,phase:2,deny,status:403,log,t:none,msg:'CVE-2026-12345 Acme CMS template injection',tag:'attack-rce',tag:'shield360-pack/acme-cms-rce'\"",
	],
	hits: [{ path: "/render?template=%7B%7B7*7%7D%7D" }],
	misses: [{ path: "/render?template=home" }],
};

export const FEED_RULE = {
	id: "vp.acme-cms-rce",
	title: "Acme CMS template injection",
	cves: ["CVE-2026-12345"],
	references: ["https://example.com/advisories/acme-cms"],
	severity: "critical",
	example: false,
	runtimes: ["node"],
	action: "block",
	match: [
		{ target: "path", op: "regex", value: "^/render" },
		{ target: "query", op: "contains_any", values: ["{{", "%7B%7B"] },
	],
};

export const FEED_ADVISORY = {
	id: "CVE-2026-12345",
	aliases: ["GHSA-abcd-efgh-ijkl"],
	ecosystem: "npm",
	packages: ["acme-cms"],
	severity: "critical",
	title: "Acme CMS template injection",
	ranges: [["1.0.0", "1.4.2"]],
	references: ["https://example.com/advisories/acme-cms"],
	virtualPatch: "vp.acme-cms-rce",
};

export function feedBody(over: Partial<Record<keyof PatchFeedBody, unknown>> = {}): PatchFeedBody {
	return {
		version: "2026-11-21.1",
		publishedAt: "2026-11-21T10:00:00.000Z",
		advisories: [FEED_ADVISORY],
		edgePacks: [FEED_PACK],
		sdkRules: [FEED_RULE],
		...over,
	} as PatchFeedBody;
}

type Row = { id: string; version: string; publishedAt: Date; document: string; source: string; receivedAt: Date };

/** patch_feed_versions in memory: just what store.ts uses. */
export function feedDb() {
	const rows: Row[] = [];
	let n = 0;
	const sorted = () => [...rows].sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime() || b.receivedAt.getTime() - a.receivedAt.getTime());
	return {
		rows,
		patchFeedVersion: {
			findMany: jest.fn(async (args: { take?: number; skip?: number }) => sorted().slice(args.skip ?? 0, args.take === undefined ? undefined : (args.skip ?? 0) + args.take)),
			count: jest.fn(async (args: { where: { version: string } }) => rows.filter((r) => r.version === args.where.version).length),
			create: jest.fn(async (args: { data: Omit<Row, "id" | "receivedAt"> }) => {
				if (rows.some((r) => r.version === args.data.version)) throw Object.assign(new Error("unique"), { code: "P2002" });
				const row = { ...args.data, id: `feed_${++n}`, receivedAt: new Date(Date.now() + n) };
				rows.push(row);
				return row;
			}),
			deleteMany: jest.fn(async (args: { where: { id: { in: string[] } } }) => {
				for (const id of args.where.id.in) rows.splice(rows.findIndex((r) => r.id === id), 1);
				return { count: args.where.id.in.length };
			}),
		},
	};
}
