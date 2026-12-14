import { NEVER_BLOCKS, type RaspAttackType } from "@/lib/security/rasp/types";
// SHIELD: per-route request limits.
import { EDGE_LIMIT_KEYS, type EdgeLimitKey } from "@/lib/platform/edge/request-limits";

// SHIELD: virtual patching — generic protection. Most CVEs are a known attack
// class (SQL injection, path traversal, …) that the SDK's runtime protection
// or Edge's OWASP Core Rule Set already detects, whatever the package. This
// maps an advisory's CWE ids to those classes. Pure and browser-safe.
//
// A class is claimed only where the layer really enforces it for a CVE in a
// third-party package:
//
//   SDK   the RASP attack type (sdk/rasp/README.md), and only in ecosystems
//         whose SDK hooks the sink by itself (Node, Python, the Java agent).
//         Go and Rust have no runtime patching and PHP and .NET reach most
//         sinks through checked helpers the app calls; a vulnerable library
//         never calls them, so nothing is claimed there. Uploads are the
//         exception: every SDK inspects them at the request, before any
//         library sees the file.
//   Edge  a CRS rule group (942 SQL injection, …) and the paranoia level 1
//         rules in it that match the class (crs-rules.json). CRS runs every
//         group together on a route whose WAF is on, so Edge cannot switch
//         one class on for one app: the class is on where the app's routes'
//         WAF is (monitor or block) and its rules are not excluded there.
//
// SHIELD: per-route request limits — denial of service at Edge. ReDoS and
// resource exhaustion (CWE-1333, 400, 770; 1284 when the advisory is about
// a size), decompression bombs (409) and entity expansion (776) need one
// crafted request, which a per-client rate limit never sees. Edge's request
// limits (cli/internal/edge/request_limits.go) bound each request's shape
// before the app reads it, so these classes are claimed at Edge for an app
// ONLY while every one of the class's limits (LIMIT_MAPPINGS) is on, in
// monitor or block, on every Edge route of the app, and every Edge instance
// of the environment reads limits. Not otherwise: the coverage stays
// "upgrade" (exposure.ts withLayerState). Virtual patching switches them on
// in monitor (protect.ts planEdgeLimits, layer edge_limits); promotion to
// block never does (promote.ts promotes rule packs only).
//
// Not claimed, on purpose (they stay "upgrade needed"):
//   - ReDoS and resource exhaustion without the route limits above: Edge's
//     rate limit counts requests per client, and one crafted request is
//     enough.
//   - Memory safety (119, 120, 125, 416, 476, 787, …), authentication and
//     authorization logic (287, 285, 639, 862, 863), cryptography (326, 327,
//     347), information exposure (200, 209, 532), CSRF (352), open redirect
//     (601): an attack class no request pattern or sink check covers.
//   - Broad parents (20, 74, 707) and argument injection (88): too wide to
//     say the specific check catches the flaw.
//   - NoSQL injection, XXE and deserialization at Edge: CRS has no group for
//     them (Java serialization is the exception, in 944).
//   - SSTI (1336) at Edge: CRS's only SSTI rule (934180) is paranoia level 2.

/** Ecosystems whose SDK hooks sinks on its own (no app code calls a helper). */
export const SDK_HOOKED_ECOSYSTEMS = ["npm", "pypi", "maven"] as const;
/** Every language ecosystem an SDK runs in. */
export const SDK_ALL_ECOSYSTEMS = ["npm", "pypi", "maven", "nuget", "packagist", "go", "cargo"] as const;

/** The CRS rule groups a class may name (REQUEST-9xx files). */
export const CRS_GROUPS = ["921", "930", "931", "932", "933", "934", "941", "942", "944"] as const;
export type CrsGroup = (typeof CRS_GROUPS)[number];

/** One Edge class: a CRS group and the paranoia level 1 rules in it that catch the attack (empty: every PL1 rule of the group). */
export type EdgeClass = { group: CrsGroup; rules: number[] };

type SdkSide = { types: RaspAttackType[]; ecosystems: readonly string[] };
type EdgeSide = { group: CrsGroup; rules?: number[]; ecosystems?: readonly string[] };

export type GenericMapping = {
	cwe: number[];
	sdk?: SdkSide;
	edge?: EdgeSide[];
	/** Why, for the docs and reviewers. */
	why: string;
};

const HOOKED = SDK_HOOKED_ECOSYSTEMS;

/** CWE → protection class. The tests check every rule id is a PL1 rule of its group in crs-rules.json. */
export const GENERIC_MAPPINGS: readonly GenericMapping[] = [
	{ cwe: [89], sdk: { types: ["sql_injection"], ecosystems: HOOKED }, edge: [{ group: "942" }], why: "SQL injection: the SDK's SQL check at the driver; CRS 942." },
	{ cwe: [943], sdk: { types: ["nosql_injection"], ecosystems: ["npm", "pypi"] }, why: "NoSQL injection: the SDK's MongoDB operator check (Node, Python). CRS has no NoSQL group." },
	{ cwe: [77, 78], sdk: { types: ["command_injection"], ecosystems: HOOKED }, edge: [{ group: "932" }], why: "OS command injection: the SDK's command check; CRS 932 (Unix and Windows shell payloads)." },
	{ cwe: [22, 23, 35, 73], sdk: { types: ["path_traversal"], ecosystems: HOOKED }, edge: [{ group: "930" }], why: "Path traversal: the SDK's path check at file APIs; CRS 930." },
	{ cwe: [918], sdk: { types: ["ssrf"], ecosystems: HOOKED }, edge: [{ group: "934", rules: [934110, 934190] }], why: "SSRF: the SDK's outbound check; CRS 934110 (cloud metadata URLs) and 934190 (internal host names)." },
	{
		cwe: [502],
		sdk: { types: ["deserialization"], ecosystems: HOOKED },
		edge: [{ group: "944", rules: [944100, 944110, 944120, 944130], ecosystems: ["maven"] }],
		why: "Deserialization: the SDK's deserializer check (node-serialize, funcster, js-yaml; pickle, yaml, jsonpickle; Java object streams, SnakeYAML); CRS 944 Java serialization rules for Java only.",
	},
	{
		cwe: [94, 95],
		sdk: { types: ["code_injection"], ecosystems: ["npm", "pypi"] },
		edge: [
			{ group: "934", rules: [934100], ecosystems: ["npm"] },
			{ group: "933", ecosystems: ["packagist"] },
		],
		why: "Code injection: the SDK's eval/Function/vm and exec check (Node, Python); CRS 934100 Node.js injection, CRS 933 PHP injection.",
	},
	{ cwe: [1336], sdk: { types: ["code_injection"], ecosystems: HOOKED }, why: "Template injection: the SDK's template source check. CRS's SSTI rule is paranoia level 2, so Edge is not claimed." },
	{ cwe: [1321], edge: [{ group: "934", rules: [934130], ecosystems: ["npm"] }], why: "Prototype pollution: CRS 934130 (JavaScript prototype pollution). The SDK has no prototype pollution check." },
	{ cwe: [611, 776], sdk: { types: ["xxe"], ecosystems: ["npm", "pypi"] }, why: "XXE and entity expansion: the SDK's XML check (libxmljs, xml2js/sax, lxml). CRS has no XXE group." },
	{ cwe: [79, 80], sdk: { types: ["xss"], ecosystems: HOOKED }, edge: [{ group: "941" }], why: "XSS: the SDK's reflected XSS check (monitor only, never blocks); CRS 941." },
	{ cwe: [434], sdk: { types: ["malicious_upload", "upload_backdoor"], ecosystems: SDK_ALL_ECOSYSTEMS }, why: "Unrestricted upload: every SDK inspects uploaded files at the request and catches a saved upload that runs." },
	{ cwe: [93, 113], edge: [{ group: "921", rules: [921120, 921130, 921140, 921150, 921160, 921190] }], why: "CRLF and HTTP header injection: CRS 921 response splitting and header injection rules." },
	{ cwe: [444], edge: [{ group: "921", rules: [921110] }], why: "Request smuggling: CRS 921110." },
	{ cwe: [98], edge: [{ group: "931" }, { group: "930" }], why: "PHP file inclusion: CRS 931 remote and 930 local file inclusion." },
	{ cwe: [917], edge: [{ group: "944", rules: [944150], ecosystems: ["maven"] }], why: "Expression language injection (Log4Shell-style lookups): CRS 944150, Java only." },
];

/** SHIELD: per-route request limits — a denial-of-service class and the Edge limits that must all be on to claim it. */
export type LimitMapping = { cwe: number[]; limits: EdgeLimitKey[]; /** Only when the advisory's title is about a size (CWE-1284 covers any quantity). */ sizeOnly?: boolean; why: string };

const EXHAUSTION: EdgeLimitKey[] = ["bodyBytes", "jsonDepth", "jsonElements", "params", "multipartParts"];

export const LIMIT_MAPPINGS: readonly LimitMapping[] = [
	{ cwe: [1333], limits: ["fieldBytes"], why: "ReDoS: a regular expression's time grows with the value it reads; field_bytes caps the longest query, form, JSON or multipart value." },
	{ cwe: [400, 770], limits: EXHAUSTION, why: "Resource exhaustion: body size, JSON nesting and members, parameter and multipart part counts bound what one request makes the app allocate." },
	{ cwe: [1284], limits: EXHAUSTION, sizeOnly: true, why: "A size or count the app trusts: the same bounds as resource exhaustion, only when the advisory is about a size." },
	{ cwe: [409], limits: ["decompressRatio", "bodyBytes"], why: "Decompression bomb: the decoded-to-sent ratio and the decoded size." },
	{ cwe: [776], limits: ["xmlEntities"], why: "Entity expansion (billion laughs): entity declarations in an XML body; a kilobyte document expands to gigabytes, so size limits alone do not help." },
];

/** An advisory title about a size (for CWE-1284). */
export const SIZE_TITLE = /(size|length|large|huge|memory|allocat|exhaust|denial[- ]of[- ]service|\bdos\b|out[- ]of[- ]memory|unbounded|too many)/i;

/** SHIELD: per-route request limits — the Edge limits an advisory's CWE ids need on, any ecosystem (Edge is in front of the app). */
export function limitKeysOf(cwe: string[] | undefined, title = ""): EdgeLimitKey[] {
	const nums = new Set((cwe ?? []).map(cweNumber).filter((n): n is number => n !== null));
	const out = new Set<EdgeLimitKey>();
	for (const m of LIMIT_MAPPINGS) {
		if (!m.cwe.some((c) => nums.has(c))) continue;
		if (m.sizeOnly && !SIZE_TITLE.test(title)) continue;
		m.limits.forEach((k) => out.add(k));
	}
	return EDGE_LIMIT_KEYS.filter((k) => out.has(k));
}

/** "CWE-89" → 89; null for anything else. */
export function cweNumber(id: string): number | null {
	const m = /^CWE-(\d{1,5})$/i.exec(String(id).trim());
	return m ? Number(m[1]) : null;
}

/**
 * The generic classes of an advisory: SDK attack types and Edge CRS classes,
 * for its ecosystem. SHIELD: per-route request limits — `limits`: the Edge
 * request limits its denial-of-service class needs (absent: none; and in
 * records stored before it existed).
 */
export type GenericClasses = { sdk: RaspAttackType[]; edge: EdgeClass[]; limits?: EdgeLimitKey[] };

export const NO_CLASSES: GenericClasses = { sdk: [], edge: [] };

/** The classes an advisory's CWE ids map to in its ecosystem. SHIELD: `title` decides CWE-1284 (limitKeysOf). */
export function genericClassesOf(cwe: string[] | undefined, ecosystem: string, title = ""): GenericClasses {
	const base = genericCrsAndSdk(cwe, ecosystem);
	const limits = limitKeysOf(cwe, title);
	return limits.length ? { ...base, limits } : base;
}

function genericCrsAndSdk(cwe: string[] | undefined, ecosystem: string): GenericClasses {
	const nums = new Set((cwe ?? []).map(cweNumber).filter((n): n is number => n !== null));
	if (!nums.size || !(SDK_ALL_ECOSYSTEMS as readonly string[]).includes(ecosystem)) return NO_CLASSES;
	const sdk = new Set<RaspAttackType>();
	const edge = new Map<CrsGroup, Set<number> | "all">();
	for (const m of GENERIC_MAPPINGS) {
		if (!m.cwe.some((c) => nums.has(c))) continue;
		if (m.sdk && m.sdk.ecosystems.includes(ecosystem)) m.sdk.types.forEach((t) => sdk.add(t));
		for (const e of m.edge ?? []) {
			if (e.ecosystems && !e.ecosystems.includes(ecosystem)) continue;
			const held = edge.get(e.group);
			if (!e.rules || held === "all") edge.set(e.group, "all");
			else edge.set(e.group, new Set([...(held ?? []), ...e.rules]));
		}
	}
	return {
		sdk: Array.from(sdk).sort(),
		edge: Array.from(edge.entries())
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([group, rules]) => ({ group, rules: rules === "all" ? [] : Array.from(rules).sort((a, b) => a - b) })),
	};
}

export const hasClasses = (c: GenericClasses) => c.sdk.length > 0 || c.edge.length > 0;

/** The mode this screen writes for a class: XSS never blocks (the SDKs treat block as monitor, and settings refuse it). */
export const classModeFor = (type: RaspAttackType, mode: "monitor" | "block"): "monitor" | "block" => (NEVER_BLOCKS.has(type) ? "monitor" : mode);

/** Whether any of these classes can block. */
export const classesCanBlock = (types: RaspAttackType[]) => types.some((t) => !NEVER_BLOCKS.has(t));
