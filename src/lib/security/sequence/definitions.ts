import definitionsJson from "./sequence.json";

// SHIELD: sequence policies — the classifiers and built-in policies, loaded
// from sequence.json: a byte-identical copy of the Go engine's file
// (cli/internal/coding/sequence/sequence.json), kept in step by
// `npm run sequence:sync-rules` and checked by the parity test.
//
// Patterns are written in the subset Go RE2 and JavaScript read the same way.
// Go's \s is ASCII whitespace, so it is spelled out here; matching is always
// case-insensitive.

export type BuiltinPolicy = {
	id: string;
	name: string;
	description: string;
	severity: "info" | "warning" | "critical";
	source: string;
};

type DefinitionsFile = {
	version: string;
	window: number;
	maxPrints: number;
	summaryChars: number;
	tools: Record<"read" | "search" | "write" | "execute" | "network" | "other", string[]>;
	verbs: Record<"message" | "destructive" | "write" | "read" | "privilegeNouns" | "privilegeVerbs", string[]>;
	patterns: {
		secretPath: string[];
		secretPathExclude: string[];
		fixturePath: string[];
		homeCredentialPath: string[];
		secretCommand: string[];
		destructiveCommand: string[];
		networkCommand: string[];
		privilegeCommand: string[];
		writeCommand: string[];
		confirm: string[];
		requestsDestructive: string[];
		url: string;
		email: string;
		token: string;
		gitPush: string;
		ghCommand: string;
	};
	internalDomains: string[];
	pathKeys: string[];
	commandKeys: string[];
	policies: BuiltinPolicy[];
};

const file = definitionsJson as unknown as DefinitionsFile;

/** Go's \s: ASCII whitespace only. */
export const GO_SPACE = "[\\t\\n\\f\\r ]";

export function goRegExp(pattern: string, flags = "i"): RegExp {
	return new RegExp(pattern.replace(/\\s/g, GO_SPACE), flags);
}

const compileAll = (patterns: string[]) => patterns.map((p) => goRegExp(p));

export const SEQUENCE_VERSION = file.version;
export const WINDOW_SIZE = file.window;
export const MAX_PRINTS = file.maxPrints;
export const SUMMARY_CHARS = file.summaryChars;
/** The most a secret's source description, or a value put into a message, may run to. */
export const SOURCE_CHARS = Math.floor(file.summaryChars / 2);

export const TOOL_CATEGORY = new Map<string, string>();
for (const cat of ["read", "search", "write", "execute", "network", "other"] as const) {
	for (const name of file.tools[cat]) TOOL_CATEGORY.set(name, cat);
}

export const VERBS = {
	message: new Set(file.verbs.message),
	destructive: new Set(file.verbs.destructive),
	write: new Set(file.verbs.write),
	read: new Set(file.verbs.read),
	privNouns: new Set(file.verbs.privilegeNouns),
	privVerbs: new Set(file.verbs.privilegeVerbs),
};

export const PATTERNS = {
	secretPath: compileAll(file.patterns.secretPath),
	secretPathExclude: compileAll(file.patterns.secretPathExclude),
	fixturePath: compileAll(file.patterns.fixturePath),
	homeCredentialPath: compileAll(file.patterns.homeCredentialPath),
	secretCommand: compileAll(file.patterns.secretCommand),
	destructiveCommand: compileAll(file.patterns.destructiveCommand),
	networkCommand: compileAll(file.patterns.networkCommand),
	privilegeCommand: compileAll(file.patterns.privilegeCommand),
	writeCommand: compileAll(file.patterns.writeCommand),
	confirm: compileAll(file.patterns.confirm),
	requestsDestructive: compileAll(file.patterns.requestsDestructive),
	url: goRegExp(file.patterns.url, "gi"),
	email: goRegExp(file.patterns.email, "gi"),
	token: goRegExp(file.patterns.token, "gi"),
	gitPush: goRegExp(file.patterns.gitPush, "gi"),
	ghCommand: goRegExp(file.patterns.ghCommand, "gi"),
};

export const INTERNAL_DOMAINS = new Set(file.internalDomains);
export const PATH_KEYS = file.pathKeys;
export const COMMAND_KEYS = file.commandKeys;

/** The policies Shield360 ships, in the order they are listed. */
export function builtinPolicies(): BuiltinPolicy[] {
	return file.policies.map((p) => ({ ...p }));
}

export function builtinPolicy(id: string): BuiltinPolicy | undefined {
	return file.policies.find((p) => p.id === id);
}
