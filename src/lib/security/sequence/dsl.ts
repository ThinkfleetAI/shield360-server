// SHIELD: the sequence-policy language — a native subset of Invariant Labs'
// guardrail rules. The Go twin is cli/internal/coding/sequence/dsl.go; both
// return the same error codes for the same policy (the parity corpus checks
// the code and the line).
//
//   from invariant.detectors import prompt_injection   # accepted, optional
//
//   raise "A secret-like file was read, then data was sent out" if:
//       (secret: ToolCall) -> (egress: ToolCall)
//       secret.secret_read
//       egress.external
//
// One rule per policy. The first clause that starts with a typed variable is
// the pattern: variables joined by -> (anywhere earlier in the session) or ~>
// (immediately before); the last is the call being decided. Every other line
// is a condition, and all must hold.

export const MAX_SOURCE_LEN = 4000;
export const MAX_BINDINGS = 4;
export const MAX_CLAUSES = 20;
export const MAX_DEPTH = 32;

export const DSL_ERROR_CODES = [
	"syntax",
	"unterminated_string",
	"no_rule",
	"multiple_rules",
	"no_pattern",
	"multiple_patterns",
	"too_many_bindings",
	"duplicate_variable",
	"unknown_type",
	"trigger_type",
	"unknown_variable",
	"unknown_field",
	"bad_function",
	"bad_arguments",
	"bad_regex",
	"unsupported",
	"too_long",
	"too_deep",
	"too_many_clauses",
] as const;
export type DslErrorCode = (typeof DSL_ERROR_CODES)[number];

export type DslError = { code: DslErrorCode; line: number; col: number; detail?: string };

class Fail extends Error {
	constructor(readonly error: DslError) {
		super(error.code);
	}
}

// ---------------------------------------------------------------- lexing

type TokKind = "eof" | "nl" | "ident" | "string" | "number" | "op" | "toolpat";
type Token = { kind: TokKind; text: string; line: number; col: number };

const isIdentStart = (c: string) => c === "_" || (c >= "a" && c <= "z") || (c >= "A" && c <= "Z");
const isIdentChar = (c: string) => isIdentStart(c) || (c >= "0" && c <= "9");
const isToolChar = (c: string) => isIdentChar(c) || c === "." || c === "*" || c === "-";
const isDigit = (c: string) => c >= "0" && c <= "9";

function lex(src: string): Token[] {
	const toks: Token[] = [];
	let line = 1;
	let lineStart = 0;
	let depth = 0;
	let i = 0;
	const emit = (kind: TokKind, text: string, at: number) => toks.push({ kind, text, line, col: at - lineStart + 1 });
	while (i < src.length) {
		const c = src[i];
		if (c === "#") {
			while (i < src.length && src[i] !== "\n") i++;
		} else if (c === "\n") {
			if (depth === 0) emit("nl", "\n", i);
			i++;
			line++;
			lineStart = i;
		} else if (c === " " || c === "\t" || c === "\r") {
			i++;
		} else if (c === '"' || c === "'" || ((c === "r" || c === "R") && i + 1 < src.length && (src[i + 1] === '"' || src[i + 1] === "'"))) {
			const start = i;
			let raw = false;
			if (c === "r" || c === "R") {
				raw = true;
				i++;
			}
			const quote = src[i];
			i++;
			let out = "";
			let closed = false;
			while (i < src.length) {
				const ch = src[i];
				if (ch === "\n") break;
				if (ch === quote) {
					closed = true;
					i++;
					break;
				}
				if (ch === "\\" && i + 1 < src.length && src[i + 1] !== "\n") {
					const next = src[i + 1];
					if (raw) out += ch + next;
					else if (next === "n") out += "\n";
					else if (next === "t") out += "\t";
					else if (next === "r") out += "\r";
					else if (next === "\\" || next === '"' || next === "'") out += next;
					else out += ch + next;
					i += 2;
					continue;
				}
				out += ch;
				i++;
			}
			if (!closed) throw new Fail({ code: "unterminated_string", line, col: start - lineStart + 1 });
			emit("string", out, start);
		} else if (isDigit(c)) {
			const start = i;
			while (i < src.length && isDigit(src[i])) i++;
			if (i + 1 < src.length && src[i] === "." && isDigit(src[i + 1])) {
				i++;
				while (i < src.length && isDigit(src[i])) i++;
			}
			emit("number", src.slice(start, i), start);
		} else if (isIdentStart(c)) {
			const start = i;
			while (i < src.length && isIdentChar(src[i])) i++;
			const word = src.slice(start, i);
			if (word === "tool" && i + 1 < src.length && src[i] === ":" && isToolChar(src[i + 1])) {
				i++;
				const nameStart = i;
				while (i < src.length && isToolChar(src[i])) i++;
				emit("toolpat", src.slice(nameStart, i), start);
				continue;
			}
			emit("ident", word, start);
		} else {
			const two = src.slice(i, i + 2);
			if (["->", "~>", "==", "!=", "<=", ">=", ":="].includes(two)) {
				emit("op", two, i);
				i += 2;
				continue;
			}
			if (c === "(" || c === "[" || c === "{") depth++;
			else if ((c === ")" || c === "]" || c === "}") && depth > 0) depth--;
			if ("()[]{},:.<>=".includes(c)) {
				emit("op", c, i);
				i++;
			} else {
				throw new Fail({ code: "syntax", line, col: i - lineStart + 1, detail: c });
			}
		}
	}
	emit("eof", "", i);
	return toks;
}

// ---------------------------------------------------------------- the tree

export type Node =
	| { k: "lit"; v: string | number | boolean }
	| { k: "list"; items: Node[] }
	| { k: "path"; root: string; fields: string[]; line: number; col: number }
	| { k: "not"; x: Node }
	| { k: "bin"; op: string; l: Node; r: Node }
	| { k: "isTool"; x: Node; glob: RegExp; args: { key: string; re: RegExp }[] }
	| { k: "isType"; x: Node; typ: string }
	| { k: "call"; fn: string; args: Node[]; re?: RegExp; line: number; col: number }
	| {
			k: "count";
			exists: boolean;
			v: string;
			typ: string;
			before: string;
			after: string;
			within: number;
			sinceUser: boolean;
			where?: Node;
			line: number;
			col: number;
	  };

export type Binding = { name: string; type: string; link?: string };

export type Program = {
	message: string;
	chain: Binding[];
	conds: { x: Node; ready: number }[];
	/** What a runtime must see: "results" (tool results), "user_turns". */
	uses: string[];
};

const CHAIN_TYPES: Record<string, string> = { ToolCall: "ToolCall", ToolOutput: "ToolCall", Message: "Message", Event: "Event" };
const ALLOWED_IMPORTS = new Set(["prompt_injection"]);
const CMP_OPS = new Set(["==", "!=", "<", "<=", ">", ">="]);

const errAt = (t: Token, code: DslErrorCode, detail?: string): Fail => new Fail({ code, line: t.line, col: t.col, ...(detail ? { detail } : {}) });

function syntaxAt(t: Token): Fail {
	const detail = t.kind === "eof" ? "end of policy" : t.kind === "nl" ? "end of line" : t.text;
	return errAt(t, "syntax", detail);
}

class Parser {
	pos = 0;
	depth = 0;
	chain: Binding[] = [];
	exprs: Node[] = [];
	pattern = false;
	pendingLink = "";
	constructor(readonly toks: Token[]) {}

	peek() {
		return this.toks[this.pos];
	}
	at(n: number) {
		return this.toks[Math.min(this.pos + n, this.toks.length - 1)];
	}
	next() {
		const t = this.toks[this.pos];
		this.pos = Math.min(this.pos + 1, this.toks.length - 1);
		return t;
	}
	isOp(s: string) {
		const t = this.peek();
		return t.kind === "op" && t.text === s;
	}
	isWord(s: string) {
		const t = this.peek();
		return t.kind === "ident" && t.text === s;
	}
	expectOp(s: string) {
		if (!this.isOp(s)) throw syntaxAt(this.peek());
		this.next();
	}
	skipNL() {
		while (this.peek().kind === "nl") this.next();
	}

	program(): string {
		this.skipNL();
		while (this.isWord("from") || this.isWord("import")) {
			this.importLine();
			this.skipNL();
		}
		const t = this.peek();
		if (t.kind === "op" && t.text === ":=") throw errAt(t, "unsupported", ":=");
		if (t.kind === "ident" && t.text === "def") throw errAt(t, "unsupported", "def");
		if (t.kind === "ident" && this.at(1).kind === "op" && this.at(1).text === ":=") throw errAt(this.at(1), "unsupported", ":=");
		if (!this.isWord("raise")) throw errAt(t, "no_rule");
		this.next();
		const mt = this.next();
		if (mt.kind === "ident") throw errAt(mt, "unsupported", `raise ${mt.text}`);
		if (mt.kind !== "string") throw syntaxAt(mt);
		if (this.isWord("if")) this.next();
		this.expectOp(":");
		let clauses = 0;
		for (;;) {
			this.skipNL();
			const c = this.peek();
			if (c.kind === "eof") break;
			if (c.kind === "ident" && c.text === "raise") throw errAt(c, "multiple_rules");
			clauses++;
			if (clauses > MAX_CLAUSES) throw errAt(c, "too_many_clauses");
			this.clause();
			const nt = this.peek();
			if (nt.kind !== "nl" && nt.kind !== "eof") {
				if (nt.kind === "op" && nt.text === ":=") throw errAt(nt, "unsupported", ":=");
				throw syntaxAt(nt);
			}
		}
		return mt.text;
	}

	importLine() {
		const first = this.next();
		if (first.text === "import") throw errAt(first, "unsupported", "import");
		for (;;) {
			const t = this.next();
			if (t.kind !== "ident") throw syntaxAt(t);
			if (this.isOp(".")) {
				this.next();
				continue;
			}
			break;
		}
		if (!this.isWord("import")) throw syntaxAt(this.peek());
		this.next();
		for (;;) {
			const t = this.next();
			if (t.kind !== "ident") throw syntaxAt(t);
			if (!ALLOWED_IMPORTS.has(t.text)) throw errAt(t, "unsupported", t.text);
			if (this.isOp(",")) {
				this.next();
				continue;
			}
			break;
		}
		const end = this.peek();
		if (end.kind !== "nl" && end.kind !== "eof") throw syntaxAt(end);
	}

	startsBinding() {
		return (
			this.isOp("(") &&
			this.at(1).kind === "ident" &&
			this.at(2).kind === "op" &&
			this.at(2).text === ":" &&
			this.at(3).kind === "ident" &&
			this.at(4).kind === "op" &&
			this.at(4).text === ")"
		);
	}

	binding(): Binding {
		this.next();
		const name = this.next();
		this.next();
		const typ = this.next();
		this.next();
		const t = CHAIN_TYPES[typ.text];
		if (!t) throw errAt(typ, "unknown_type", typ.text);
		return { name: name.text, type: t };
	}

	clause() {
		if (this.startsBinding()) {
			const start = this.peek();
			if (this.pattern) throw errAt(start, "multiple_patterns");
			this.pattern = true;
			const seen = new Set<string>();
			for (;;) {
				const nameTok = this.at(1);
				const b = this.binding();
				if (seen.has(b.name)) throw errAt(nameTok, "duplicate_variable", b.name);
				seen.add(b.name);
				if (this.chain.length > 0) b.link = this.pendingLink;
				this.chain.push(b);
				if (this.chain.length > MAX_BINDINGS) throw errAt(nameTok, "too_many_bindings");
				if (this.isOp("->") || this.isOp("~>")) {
					this.pendingLink = this.next().text;
					if (!this.startsBinding()) throw syntaxAt(this.peek());
					continue;
				}
				break;
			}
			return;
		}
		this.exprs.push(this.or());
	}

	enter() {
		this.depth++;
		if (this.depth > MAX_DEPTH) throw errAt(this.peek(), "too_deep");
	}

	or(): Node {
		this.enter();
		try {
			let l = this.and();
			while (this.isWord("or")) {
				this.next();
				l = { k: "bin", op: "or", l, r: this.and() };
			}
			return l;
		} finally {
			this.depth--;
		}
	}

	and(): Node {
		let l = this.not();
		while (this.isWord("and")) {
			this.next();
			l = { k: "bin", op: "and", l, r: this.not() };
		}
		return l;
	}

	not(): Node {
		if (this.isWord("not")) {
			this.next();
			this.enter();
			try {
				return { k: "not", x: this.not() };
			} finally {
				this.depth--;
			}
		}
		return this.cmp();
	}

	cmp(): Node {
		const l = this.primary();
		const t = this.peek();
		if (t.kind === "op" && CMP_OPS.has(t.text)) {
			this.next();
			return { k: "bin", op: t.text, l, r: this.primary() };
		}
		if (t.kind === "op" && t.text === "=") throw syntaxAt(t);
		if (this.isWord("in") || this.isWord("contains")) {
			this.next();
			return { k: "bin", op: t.text, l, r: this.primary() };
		}
		if (this.isWord("not") && this.at(1).kind === "ident" && this.at(1).text === "in") {
			this.next();
			this.next();
			return { k: "bin", op: "not in", l, r: this.primary() };
		}
		if (this.isWord("is")) {
			this.next();
			const nt = this.next();
			if (nt.kind === "toolpat") {
				const node: Node = { k: "isTool", x: l, glob: globRegExp(nt.text), args: [] };
				if (this.isOp("(")) node.args = this.toolArgs();
				return node;
			}
			if (nt.kind === "ident") {
				const typ = CHAIN_TYPES[nt.text];
				if (typ) return { k: "isType", x: l, typ };
				throw errAt(nt, "unknown_type", nt.text);
			}
			throw syntaxAt(nt);
		}
		return l;
	}

	toolArgs(): { key: string; re: RegExp }[] {
		this.next();
		this.expectOp("{");
		const out: { key: string; re: RegExp }[] = [];
		while (!this.isOp("}")) {
			const k = this.next();
			if (k.kind !== "ident" && k.kind !== "string") throw syntaxAt(k);
			this.expectOp(":");
			const v = this.next();
			if (v.kind !== "string") throw errAt(v, "bad_arguments", "tool argument patterns are strings");
			const [re, rerr] = compileUserRegex(v.text);
			if (!re) throw errAt(v, "bad_regex", rerr);
			out.push({ key: k.text, re });
			if (this.isOp(",")) {
				this.next();
				continue;
			}
			if (!this.isOp("}")) throw syntaxAt(this.peek());
		}
		this.next();
		this.expectOp(")");
		return out;
	}

	primary(): Node {
		const t = this.peek();
		switch (t.kind) {
			case "string":
				this.next();
				return { k: "lit", v: t.text };
			case "number":
				this.next();
				return { k: "lit", v: parseFloat(t.text) };
			case "toolpat":
				throw errAt(t, "syntax", `tool:${t.text}`);
			case "op":
				if (t.text === "[") {
					this.next();
					const items: Node[] = [];
					while (!this.isOp("]")) {
						items.push(this.or());
						if (this.isOp(",")) {
							this.next();
							continue;
						}
						if (!this.isOp("]")) throw syntaxAt(this.peek());
					}
					this.next();
					return { k: "list", items };
				}
				if (t.text === "(") {
					this.next();
					const x = this.or();
					this.expectOp(")");
					return x;
				}
				if (t.text === ":=") throw errAt(t, "unsupported", ":=");
				throw syntaxAt(t);
			case "ident": {
				if (t.text === "true" || t.text === "True") {
					this.next();
					return { k: "lit", v: true };
				}
				if (t.text === "false" || t.text === "False") {
					this.next();
					return { k: "lit", v: false };
				}
				if (t.text === "None" || t.text === "null") throw errAt(t, "unsupported", t.text);
				if (["and", "or", "not", "in", "is", "contains", "raise", "if"].includes(t.text)) throw syntaxAt(t);
				this.next();
				if (this.isOp("(")) {
					if (t.text === "count" || t.text === "exists") return this.count(t);
					this.next();
					const args: Node[] = [];
					while (!this.isOp(")")) {
						args.push(this.or());
						if (this.isOp(",")) {
							this.next();
							continue;
						}
						if (!this.isOp(")")) {
							if (this.isOp("=")) throw errAt(this.peek(), "unsupported", `${t.text}(name=…)`);
							throw syntaxAt(this.peek());
						}
					}
					this.next();
					return { k: "call", fn: t.text, args, line: t.line, col: t.col };
				}
				const fields: string[] = [];
				while (this.isOp(".")) {
					this.next();
					const f = this.next();
					if (f.kind !== "ident") throw syntaxAt(f);
					fields.push(f.text);
				}
				return { k: "path", root: t.text, fields, line: t.line, col: t.col };
			}
		}
		throw syntaxAt(t);
	}

	count(fn: Token): Node {
		this.next();
		if (!this.startsBinding()) throw errAt(this.peek(), "unsupported", `${fn.text}(min=, max=)`);
		const b = this.binding();
		const n: Extract<Node, { k: "count" }> = {
			k: "count",
			exists: fn.text === "exists",
			v: b.name,
			typ: b.type,
			before: "",
			after: "",
			within: 0,
			sinceUser: false,
			line: fn.line,
			col: fn.col,
		};
		while (!this.isOp(")")) {
			const t = this.next();
			if (t.kind !== "ident") throw syntaxAt(t);
			if (t.text === "before" || t.text === "after") {
				const v = this.next();
				if (v.kind !== "ident") throw syntaxAt(v);
				if (t.text === "before") n.before = v.text;
				else n.after = v.text;
			} else if (t.text === "within") {
				const v = this.next();
				if (v.kind !== "number") throw syntaxAt(v);
				const w = /^\d+$/.test(v.text) ? parseInt(v.text, 10) : NaN;
				if (!Number.isFinite(w) || w < 1) throw errAt(v, "bad_arguments", "within");
				n.within = w;
			} else if (t.text === "since") {
				const v = this.next();
				if (v.kind !== "ident" || v.text !== "user") throw syntaxAt(v);
				n.sinceUser = true;
			} else if (t.text === "where") {
				n.where = this.or();
				if (!this.isOp(")")) throw syntaxAt(this.peek());
			} else {
				throw syntaxAt(t);
			}
		}
		this.next();
		if (!n.before) throw errAt(fn, "bad_arguments", `${fn.text} needs before`);
		return n;
	}
}

/** A tool name pattern: * for any run of characters, matched whole, any case. */
export function globRegExp(glob: string): RegExp {
	const body = glob
		.split("*")
		.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
		.join(".*");
	return new RegExp(`^${body}$`, "i");
}

const UNSUPPORTED_REGEX = /\(\?[=!<P]|\\[1-9]|\\k<|\\[AzZQEpP]|\[\[:/;
const INLINE_FLAG = /\(\?[^:]/;

/**
 * Compiles a policy's regular expression, refusing what the two engines
 * would read differently: lookaround, backreferences, named groups, inline
 * flags other than a leading (?i), \A \z \p and POSIX classes.
 */
export function compileUserRegex(pattern: string): [RegExp | null, string] {
	const insensitive = pattern.startsWith("(?i)");
	const body = insensitive ? pattern.slice(4) : pattern;
	if (UNSUPPORTED_REGEX.test(body) || INLINE_FLAG.test(body)) {
		return [null, "lookaround, backreferences, named groups, inline flags, \\A \\z \\p and [[:class:]] are not supported"];
	}
	try {
		return [new RegExp(body, insensitive ? "i" : ""), ""];
	} catch {
		return [null, "invalid regular expression"];
	}
}

// ---------------------------------------------------------------- checking

const EVENT_FIELDS = new Set([
	"id",
	"ts",
	"type",
	"role",
	"tool",
	"name",
	"server",
	"category",
	"secret_read",
	"destructive",
	"privilege",
	"network",
	"outbound",
	"writes",
	"remote",
	"external",
	"sensitive",
	"injection",
	"confirms",
	"domains",
	"outcome",
	"summary",
	"args",
	"content",
	"function",
	"destinations",
	"secret_source",
]);

/**
 * A policy that reads user turns only so the developer can approve (an
 * override) says so on a comment line of its own, and still runs where turns
 * are not seen (the MCP gateway), without the override.
 */
const OPTIONAL_USER_TURNS = /^[ \t]*#[ \t]*optional:[ \t]*user_turns[ \t]*\r?$/m;

const FUNCTIONS: Record<string, number> = { match: 2, flows: 2, len: 1, lower: 1, prompt_injection: 1 };

class Checker {
	uses = new Set<string>();
	constructor(readonly chain: Map<string, number>) {}

	scoped(name: string, locals: Set<string>) {
		return this.chain.has(name) || locals.has(name);
	}

	node(x: Node, locals: Set<string>, vars: Set<string>): void {
		switch (x.k) {
			case "lit":
				return;
			case "list":
				for (const item of x.items) this.node(item, locals, vars);
				return;
			case "path": {
				if (!this.scoped(x.root, locals)) throw new Fail({ code: "unknown_variable", line: x.line, col: x.col, detail: x.root });
				if (!locals.has(x.root)) vars.add(x.root);
				if (!x.fields.length) return;
				const f = x.fields[0];
				const bad = (detail: string) => new Fail({ code: "unknown_field", line: x.line, col: x.col, detail });
				if (!EVENT_FIELDS.has(f)) throw bad(f);
				if (f === "args") return;
				if (f === "function") {
					if (x.fields.length >= 2 && x.fields[1] === "arguments") return;
					if (x.fields.length === 2 && x.fields[1] === "name") return;
					throw bad(x.fields.join("."));
				}
				if (f === "confirms" || f === "role") this.uses.add("user_turns");
				if (f === "injection") this.uses.add("results");
				if (x.fields.length > 1) throw bad(x.fields.join("."));
				return;
			}
			case "not":
				this.node(x.x, locals, vars);
				return;
			case "bin":
				this.node(x.l, locals, vars);
				this.node(x.r, locals, vars);
				return;
			case "isTool":
				this.eventArg(x.x, locals, vars);
				return;
			case "isType":
				if (x.typ === "Message") this.uses.add("user_turns");
				this.eventArg(x.x, locals, vars);
				return;
			case "call": {
				const arity = FUNCTIONS[x.fn];
				if (arity === undefined) throw new Fail({ code: "bad_function", line: x.line, col: x.col, detail: x.fn });
				if (x.args.length !== arity) throw new Fail({ code: "bad_arguments", line: x.line, col: x.col, detail: x.fn });
				if (x.fn === "match") {
					const lit = x.args[0];
					if (lit.k !== "lit" || typeof lit.v !== "string") {
						throw new Fail({ code: "bad_arguments", line: x.line, col: x.col, detail: "match needs a pattern string" });
					}
					const [re, rerr] = compileUserRegex(lit.v);
					if (!re) throw new Fail({ code: "bad_regex", line: x.line, col: x.col, detail: rerr });
					x.re = re;
					this.node(x.args[1], locals, vars);
					return;
				}
				if (x.fn === "flows") {
					this.uses.add("results");
					for (const a of x.args) {
						try {
							this.eventArg(a, locals, vars);
						} catch {
							throw new Fail({ code: "bad_arguments", line: x.line, col: x.col, detail: "flows takes two variables" });
						}
					}
					return;
				}
				if (x.fn === "prompt_injection") {
					this.uses.add("results");
					const a = x.args[0];
					if (a.k === "path" && a.fields.length === 1 && a.fields[0] === "content") {
						x.args[0] = { k: "path", root: a.root, fields: [], line: a.line, col: a.col };
					}
					try {
						this.eventArg(x.args[0], locals, vars);
					} catch {
						throw new Fail({ code: "bad_arguments", line: x.line, col: x.col, detail: "prompt_injection takes a variable" });
					}
					return;
				}
				for (const a of x.args) this.node(a, locals, vars);
				return;
			}
			case "count": {
				if (this.scoped(x.v, locals)) throw new Fail({ code: "duplicate_variable", line: x.line, col: x.col, detail: x.v });
				if (x.typ === "Message" || x.sinceUser) this.uses.add("user_turns");
				for (const ref of [x.before, x.after]) {
					if (!ref) continue;
					if (!this.chain.has(ref)) throw new Fail({ code: "unknown_variable", line: x.line, col: x.col, detail: ref });
					vars.add(ref);
				}
				if (x.where) {
					const inner = new Set<string>(Array.from(locals));
					inner.add(x.v);
					this.node(x.where, inner, vars);
				}
				return;
			}
		}
	}

	eventArg(x: Node, locals: Set<string>, vars: Set<string>) {
		if (x.k !== "path" || x.fields.length !== 0) throw new Fail({ code: "bad_arguments", line: 1, col: 1, detail: "a variable" });
		if (!this.scoped(x.root, locals)) throw new Fail({ code: "unknown_variable", line: x.line, col: x.col, detail: x.root });
		if (!locals.has(x.root)) vars.add(x.root);
	}
}

export type CompileResult = { ok: true; program: Program } | { ok: false; error: DslError };

/** Parses and checks a policy. Never throws. */
export function compilePolicy(src: string): CompileResult {
	try {
		if (typeof src !== "string") throw new Fail({ code: "syntax", line: 1, col: 1 });
		if (src.length > MAX_SOURCE_LEN) throw new Fail({ code: "too_long", line: 1, col: 1 });
		const p = new Parser(lex(src));
		const message = p.program();
		if (!p.chain.length) throw new Fail({ code: "no_pattern", line: 1, col: 1 });
		const trigger = p.chain[p.chain.length - 1];
		if (trigger.type !== "ToolCall") throw new Fail({ code: "trigger_type", line: 1, col: 1, detail: trigger.name });
		const chain = new Map<string, number>();
		const c = new Checker(chain);
		p.chain.forEach((b, i) => {
			chain.set(b.name, i);
			if (b.type === "Message") c.uses.add("user_turns");
		});
		const conds: Program["conds"] = [];
		for (const x of p.exprs) {
			const vars = new Set<string>();
			c.node(x, new Set(), vars);
			let ready = p.chain.length - 1;
			vars.forEach((v) => {
				const idx = chain.get(v) as number;
				if (idx < ready) ready = idx;
			});
			conds.push({ x, ready });
		}
		const optional = OPTIONAL_USER_TURNS.test(src);
		const uses = ["results", "user_turns"].filter((u) => c.uses.has(u) && !(optional && u === "user_turns"));
		return { ok: true, program: { message, chain: p.chain, conds, uses } };
	} catch (err) {
		if (err instanceof Fail) return { ok: false, error: err.error };
		// A stack overflow or anything unforeseen is a policy that does not compile.
		return { ok: false, error: { code: "too_deep", line: 1, col: 1 } };
	}
}
