// SHIELD: query engine — PromQL in the Monaco editor: highlighting, and
// completion of the sources, labels and functions the caller may use.
//
// The tokens are a light Monarch grammar for colors only; what a query means
// is decided by the server's parser (lib/query/promql/parse.ts), Prometheus'
// own grammar.

import { AGG_OPS, INSTANT_FUNCTIONS, RANGE_FUNCTIONS } from "@/lib/query/promql/ast";

export const PROMQL_LANGUAGE_ID = "shield360-promql";

export type CompletionSource = { name: string; labels: string[]; detail: string };

const KEYWORDS = ["by", "without", "on", "ignoring", "offset", "bool"];
const FUNCTIONS = [...RANGE_FUNCTIONS, ...INSTANT_FUNCTIONS];

/** Monarch tokens for PromQL. */
export const PROMQL_MONARCH = {
	keywords: KEYWORDS,
	aggregations: [...AGG_OPS],
	functions: FUNCTIONS,
	tokenizer: {
		root: [
			[/#.*$/, "comment"],
			[/\{/, { token: "delimiter.curly", next: "@matchers" }],
			[/\[[0-9a-z.]+\]/, "number.duration"],
			[/[a-zA-Z_:][a-zA-Z0-9_:]*/, { cases: { "@keywords": "keyword", "@aggregations": "keyword", "@functions": "predefined", "@default": "identifier" } }],
			[/\d+(\.\d+)?([eE][-+]?\d+)?(ms|s|m|h|d|w|y)?/, "number"],
			[/"([^"\\]|\\.)*"/, "string"],
			[/'([^'\\]|\\.)*'/, "string"],
			[/`[^`]*`/, "string"],
			[/(==|!=|>=|<=|=~|!~|[-+*/%^<>=])/, "operator"],
			[/[()\[\],]/, "delimiter"],
		],
		matchers: [
			[/\}/, { token: "delimiter.curly", next: "@pop" }],
			[/[a-zA-Z_][a-zA-Z0-9_]*/, "attribute.name"],
			[/"([^"\\]|\\.)*"/, "string"],
			[/'([^'\\]|\\.)*'/, "string"],
			[/(=~|!~|!=|=)/, "operator"],
			[/,/, "delimiter"],
		],
	},
};

type Monaco = {
	languages: {
		getLanguages: () => { id: string }[];
		register: (l: { id: string }) => void;
		setMonarchTokensProvider: (id: string, def: unknown) => void;
		registerCompletionItemProvider: (id: string, p: unknown) => { dispose: () => void };
		CompletionItemKind: Record<string, number>;
	};
};

/** Register the language once per Monaco instance. */
export function registerPromQl(monaco: Monaco): void {
	if (monaco.languages.getLanguages().some((l) => l.id === PROMQL_LANGUAGE_ID)) return;
	monaco.languages.register({ id: PROMQL_LANGUAGE_ID });
	monaco.languages.setMonarchTokensProvider(PROMQL_LANGUAGE_ID, PROMQL_MONARCH);
}

/** What to offer at the cursor: label names inside braces or `by (…)`, otherwise sources, functions and keywords. */
export function completionsAt(textBefore: string, sources: CompletionSource[]): { label: string; kind: "source" | "label" | "function" | "keyword"; detail?: string }[] {
	const open = textBefore.lastIndexOf("{");
	const close = textBefore.lastIndexOf("}");
	const inBraces = open > close;
	const grouping = /\b(by|without|on|ignoring)\s*\([^)]*$/.test(textBefore);
	if (inBraces || grouping) {
		const before = inBraces ? textBefore.slice(0, open) : textBefore;
		const metric = /([a-zA-Z_:][a-zA-Z0-9_:]*)\s*$/.exec(before)?.[1];
		const source = metric ? sources.find((s) => s.name === metric) : null;
		// Grouping: offer the labels of every source the query names so far.
		const named = sources.filter((s) => new RegExp(`\\b${s.name.replace(/[^a-zA-Z0-9_:]/g, "")}\\b`).test(textBefore));
		const labels = new Set((source ? [source] : named).flatMap((s) => s.labels));
		return Array.from(labels).map((label) => ({ label, kind: "label" as const }));
	}
	return [
		...sources.map((s) => ({ label: s.name, kind: "source" as const, detail: s.detail })),
		...FUNCTIONS.map((f) => ({ label: f, kind: "function" as const })),
		...AGG_OPS.map((a) => ({ label: a, kind: "function" as const })),
		...KEYWORDS.map((k) => ({ label: k, kind: "keyword" as const })),
	];
}
