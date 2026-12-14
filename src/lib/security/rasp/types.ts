// SHIELD: runtime protection (RASP) — the shapes the platform shares with the
// SDKs (sdk/rasp/README.md is the contract). Pure and client-safe: the
// settings form, the settings route, the signed config, event ingest and the
// report all read the same lists, so a value one accepts the others know.

/** Attack types, in the contract's order. */
export const RASP_ATTACK_TYPES = [
	"sql_injection",
	"nosql_injection",
	"command_injection",
	"shell_spawn",
	"path_traversal",
	"file_write",
	"ssrf",
	"outbound",
	"deserialization",
	"code_injection",
	"xxe",
	"xss",
	"virtual_patch",
	"baseline",
	"custom_rule",
	// Decoy paths (Shield360 Edge and the SDK middleware): a client touched one (deception.hit) or came back after one (deception.suspicious).
	"deception",
	// SHIELD: uploads — what an uploaded file is, and an uploaded file saved where it runs, loaded, run or made executable (sdk/rasp/README.md "Uploads").
	"malicious_upload",
	"upload_backdoor",
	// SHIELD: AI attack agents — autonomous pentest agents and attack tools (sdk/rasp/README.md "AI attack agents").
	"ai_attack_agent",
	// SHIELD: behavior profiles — a shape the app was never seen to use at a sink (sdk/rasp/README.md "Behavior profiles").
	"novel_behavior",
] as const;
export type RaspAttackType = (typeof RASP_ATTACK_TYPES)[number];

/**
 * SHIELD: behavior profiles — the attack types the settings forms give a mode
 * to. A novel behavior's mode is its behavior profile's (the signed config
 * pins `attacks.novel_behavior` to it), so it is set on the Behavior tab.
 */
export const RASP_MODE_ATTACK_TYPES = RASP_ATTACK_TYPES.filter((a) => a !== "novel_behavior");

export const isRaspAttackType =(value: unknown): value is RaspAttackType =>
	typeof value === "string" && (RASP_ATTACK_TYPES as readonly string[]).includes(value);

/** What a mode may be in settings and the signed config. */
export const RASP_MODES = ["off", "monitor", "block"] as const;
export type RaspMode = (typeof RASP_MODES)[number];
export const isRaspMode = (value: unknown): value is RaspMode => typeof value === "string" && (RASP_MODES as readonly string[]).includes(value);

/** The default mode may not be `off`: an app turns protection off with `enabled` or the kill switch. */
export const RASP_DEFAULT_MODES = ["monitor", "block"] as const;
export type RaspDefaultMode = (typeof RASP_DEFAULT_MODES)[number];

/** XSS and the security baseline never block (the contract treats `block` as `monitor`). */
export const NEVER_BLOCKS: ReadonlySet<RaspAttackType> = new Set<RaspAttackType>(["xss", "baseline"]);

/** Decisions and modes an event reports. `off` skips the check, so it is never reported. */
export const RASP_DECISIONS = ["blocked", "monitored"] as const;
export type RaspDecision = (typeof RASP_DECISIONS)[number];
export const RASP_EVENT_MODES = ["block", "monitor"] as const;

export const RASP_SOURCES = ["request", "model_output"] as const;
export const RASP_LANGUAGES = ["node", "python", "go", "dotnet", "java", "php", "rust"] as const;
export const RASP_ECOSYSTEMS = ["npm", "pypi", "go", "nuget", "maven", "packagist", "cargo", "runtime"] as const;
export type RaspEcosystem = (typeof RASP_ECOSYSTEMS)[number];

/**
 * The rule-id prefix of each attack type (`sqli.userinput` is a
 * sql_injection rule). An event whose rule does not belong to its attack type
 * is refused at ingest.
 */
export const RULE_PREFIX: Readonly<Record<RaspAttackType, string>> = Object.freeze({
	sql_injection: "sqli",
	nosql_injection: "nosqli",
	command_injection: "cmdi",
	shell_spawn: "shell_spawn",
	path_traversal: "path",
	file_write: "file_write",
	ssrf: "ssrf",
	outbound: "outbound",
	deserialization: "deser",
	code_injection: "code",
	xxe: "xxe",
	xss: "xss",
	virtual_patch: "vp",
	baseline: "baseline",
	custom_rule: "custom",
	deception: "deception",
	malicious_upload: "upload",
	upload_backdoor: "backdoor",
	ai_attack_agent: "attack_agent",
	novel_behavior: "behavior",
});

/** Bounds on what settings hold, so a signed config stays small. */
export const RASP_LIMITS = {
	/** Entries per allow-list. */
	allowEntries: 100,
	/** Sink rules per app, built-in ones included (the SDKs keep at most 64). */
	sinkRules: 64,
	command: 64,
	host: 253,
	fileRoot: 512,
} as const;

export type RaspAllowLists = { commands: string[]; outboundHosts: string[]; fileRoots: string[] };

/** One app's runtime protection settings in an environment. */
export type RaspSettings = {
	app: string;
	/** Off: the app's hooks stand down (the signed config carries killSwitch). */
	enabled: boolean;
	/** The emergency stop: every hook returns at once, whatever else is set. */
	killSwitch: boolean;
	/** Send a masked snippet (≤ 64 characters) of matched input, where the organisation stores content. */
	snippets: boolean;
	mode: RaspDefaultMode;
	/** Mode per attack type; an attack type left out follows `mode`. */
	attacks: Partial<Record<RaspAttackType, RaspMode>>;
	allow: RaspAllowLists;
	/** The app's own sink rules (sinks.ts), sent after the built-in ones. */
	sinks: RaspSinkRule[];
	/** SHIELD: RASP decision queue — route-scoped virtual patches a reviewer added (queue.ts), sent after the built-in ones. */
	patches?: RaspRoutePatch[];
	/** SHIELD: virtual patching — the environment's own approved SDK patches (patch-feed/org-patches.ts), set only as the config is served (rules/serve.ts); never stored. */
	envRules?: { id: string; title: string; cves: string[]; severity: string; [key: string]: unknown }[];
	/** SHIELD: CVE function guards — the app's guards in force (patch-feed/guard-delivery.ts), set only as the config is served (rules/serve.ts); never stored. */
	guards?: import("@/lib/security/patch-feed/guards").CveGuardRule[];
	/** SHIELD: passive IAST — report vulnerabilities seen in normal traffic (the signed config's `iast: "on"`). Optional for older rows: absent is off. */
	iast?: boolean;
	/** SHIELD: deception — the app's decoy paths (the signed config's `deception` block). Absent or no paths: off. */
	deception?: RaspDeception;
	/** SHIELD: RASP allow-list targets — events of the allow-list rules carry their masked destination (the signed config's `reportTargets`). Optional for older rows: absent is off. */
	reportTargets?: boolean;
	/** SHIELD: RASP environment defaults — false: the app's own mode, attack modes and IAST; absent or true: the environment's defaults (defaults.ts). */
	followDefaults?: boolean;
	/** SHIELD: AI attack agents — threshold, deter and LLM tripwire (the signed config's `attackAgents`). Absent: the SDK defaults. */
	attackAgents?: RaspAttackAgents;
};

/**
 * SHIELD: AI attack agents (sdk/rasp/README.md "AI attack agents"): the
 * behavior score that marks a client, how long a mark lasts, the Retry-After
 * a marked client gets in block mode, and the opt-in LLM tripwire.
 */
export type RaspAttackAgents = { threshold: number; markTtlSeconds: number; retryAfterSeconds: number; tripwire: boolean };

/** The SDKs' bounds and defaults for `attackAgents`; a value outside them is the default there. */
export const RASP_ATTACK_AGENT_LIMITS = {
	threshold: { min: 5, max: 1000, default: 20 },
	markTtlSeconds: { min: 60, max: 86400, default: 1800 },
	retryAfterSeconds: { min: 1, max: 86400, default: 300 },
} as const;

export const RASP_ATTACK_AGENT_DEFAULTS: RaspAttackAgents = { threshold: 20, markTtlSeconds: 1800, retryAfterSeconds: 300, tripwire: false };

/** Whether a value is the defaults (the signed config then leaves the block out, so other apps' versions do not change). */
export const isDefaultAttackAgents = (v: RaspAttackAgents | undefined): boolean =>
	!v || (v.threshold === 20 && v.markTtlSeconds === 1800 && v.retryAfterSeconds === 300 && !v.tripwire);

/**
 * Decoy paths (sdk/rasp/README.md "Deception"): a request to one never
 * reaches the app, gets its normal 404 and marks the client's address
 * suspicious for `ttlSeconds`; that address's later requests are reported,
 * and blocked when `action` is block (capped by the attack mode `deception`).
 */
export type RaspDeception = { paths: string[]; action: "monitor" | "block"; ttlSeconds: number };

export const RASP_DECEPTION_ACTIONS = ["monitor", "block"] as const;

/** Bounds on decoys; the SDKs keep at most 64 paths of 256 characters, TTL 1 s to 1 day. */
export const RASP_DECEPTION_LIMITS = { paths: 64, pathLength: 256, ttlMin: 60, ttlMax: 86400, ttlDefault: 900 } as const;

/**
 * Paths scanners probe and most apps never serve, offered in the settings as
 * suggestions. None is ever turned on without someone adding it and saving.
 */
export const RASP_DECEPTION_PRESETS = ["/wp-admin", "/wp-login.php", "/xmlrpc.php", "/.env", "/.git/config", "/phpmyadmin", "/.aws/credentials"] as const;

/** A virtual patch the decision queue scoped to one route (sdk/rasp/README.md "Virtual patches"). */
export type RaspRoutePatch = {
	id: string;
	title: string;
	cves: string[];
	severity: "high";
	example: false;
	action: "block";
	match: { target: "method" | "path" | "request"; op: "equals" | "regex" | "contains_any"; values?: string[]; value?: string; ignoreCase?: boolean }[];
};

/** What an app gets before anyone saved settings for it: the contract's defaults. */
export function defaultRaspSettings(app: string): RaspSettings {
	return { app, enabled: true, killSwitch: false, snippets: false, mode: "monitor", attacks: {}, allow: { commands: [], outboundHosts: [], fileRoots: [] }, sinks: [] };
}

/** The checks a sink rule may run (sdk/rasp/README.md "Sink rules"). */
export const RASP_SINK_CHECKS = ["sql", "nosql", "command", "path", "ssrf", "code", "deser", "xml"] as const;
export type RaspSinkCheck = (typeof RASP_SINK_CHECKS)[number];

/** A sink rule as the platform stores and signs it: data naming a function and a check, never code. */
export type RaspSinkRule = {
	id: string;
	title?: string;
	runtimes?: ("node" | "python")[];
	module: string;
	target: string;
	check: RaspSinkCheck;
	arg: number;
	field?: string;
	dialect?: "mysql" | "postgres" | "sqlite" | "mssql" | "generic";
	op?: "read" | "write" | "append" | "delete" | "rename" | "list" | "open";
	format?: "pickle" | "marshal" | "yaml" | "jsonpickle" | "node_serialize" | "funcster" | "binaryformatter" | "typename";
	resolvesExternal?: boolean;
	action: "monitor" | "block";
};
