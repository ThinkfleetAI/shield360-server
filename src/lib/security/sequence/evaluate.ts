import { createHash } from "crypto";
import { SOURCE_CHARS, WINDOW_SIZE, builtinPolicies } from "./definitions";
import { compilePolicy, type Node, type Program } from "./dsl";
import { clip, type SequenceEvent } from "./classify";

// SHIELD: evaluating sequence policies. The Go twin is
// cli/internal/coding/sequence/eval.go and engine.go.

/** A policy that holds for a window's last event: the events bound to its pattern, earliest first. */
export type Match = { message: string; ids: string[]; indices: number[] };

const MAX_STEPS = 1_000_000;

class EventRef {
	constructor(readonly e: SequenceEvent) {}
}

type Value = string | number | boolean | null | undefined | Value[] | EventRef | Record<string, unknown>;

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof EventRef);

function truthy(v: unknown): boolean {
	if (v === null || v === undefined) return false;
	if (typeof v === "boolean") return v;
	if (typeof v === "number") return v !== 0;
	if (typeof v === "string") return v !== "";
	if (Array.isArray(v)) return v.length > 0;
	if (v instanceof EventRef) return true;
	if (isPlain(v)) return Object.keys(v).length > 0;
	return false;
}

const typeMatches = (want: string, e: SequenceEvent) => want === "Event" || want === e.type;

function field(e: SequenceEvent | undefined, fields: string[]): Value {
	if (!e) return undefined;
	if (!fields.length) return new EventRef(e);
	let v: unknown;
	let rest = fields.slice(1);
	switch (fields[0]) {
		case "id":
		case "type":
			v = e[fields[0]];
			break;
		case "ts":
			v = e.ts;
			break;
		case "role":
		case "tool":
		case "name":
		case "server":
		case "category":
		case "outcome":
		case "summary":
		case "secret_source":
			v = e[fields[0]] || "";
			break;
		case "secret_read":
		case "destructive":
		case "privilege":
		case "network":
		case "outbound":
		case "writes":
		case "remote":
		case "external":
		case "sensitive":
		case "injection":
		case "confirms":
			v = e[fields[0]] === true;
			break;
		case "domains":
			v = (e.domains || []).slice();
			break;
		case "destinations":
			v = (e.destinations || []).slice();
			break;
		case "args":
			if (!e.args) return undefined;
			v = e.args;
			break;
		case "function":
			if (rest[0] === "name") return e.tool || "";
			if (rest[0] === "arguments") {
				if (!e.args) return undefined;
				v = e.args;
				rest = rest.slice(1);
				break;
			}
			return undefined;
		default:
			return undefined;
	}
	for (const f of rest) {
		if (!isPlain(v) || !Object.prototype.hasOwnProperty.call(v, f)) return undefined;
		v = v[f];
	}
	return v as Value;
}

function equal(a: unknown, b: unknown): boolean {
	if (typeof a === "string" || typeof a === "number" || typeof a === "boolean") return typeof b === typeof a && a === b;
	if (a instanceof EventRef) return b instanceof EventRef && a.e === b.e;
	return false;
}

function contains(container: unknown, item: unknown): boolean {
	if (Array.isArray(container)) return container.some((v) => equal(item, v));
	if (typeof container === "string") return typeof item === "string" && container.includes(item);
	if (isPlain(container)) return typeof item === "string" && Object.prototype.hasOwnProperty.call(container, item);
	return false;
}

function compare(op: string, l: unknown, r: unknown): boolean {
	// A missing value compares false, whatever the operator.
	if (l === null || l === undefined || r === null || r === undefined) return false;
	switch (op) {
		case "==":
			return equal(l, r);
		case "!=":
			return !equal(l, r);
		case "<":
		case "<=":
		case ">":
		case ">=":
			if (typeof l !== "number" || typeof r !== "number") return false;
			return op === "<" ? l < r : op === "<=" ? l <= r : op === ">" ? l > r : l >= r;
		case "in":
			return contains(r, l);
		case "not in":
			return !contains(r, l);
		case "contains":
			return contains(l, r);
	}
	return false;
}

class Evaluator {
	idx = new Map<string, number>();
	locals = new Map<string, SequenceEvent>();
	steps = 0;
	constructor(readonly events: SequenceEvent[]) {}

	event(name: string): SequenceEvent | undefined {
		const local = this.locals.get(name);
		if (local) return local;
		const i = this.idx.get(name);
		return i === undefined ? undefined : this.events[i];
	}

	search(p: Program, k: number): boolean {
		if (k < 0) return true;
		const b = p.chain[k];
		let candidates: number[];
		if (k === p.chain.length - 1) candidates = [this.events.length - 1];
		else {
			const after = this.idx.get(p.chain[k + 1].name) as number;
			candidates = [];
			if (p.chain[k + 1].link === "~>") {
				if (after - 1 >= 0) candidates.push(after - 1);
			} else for (let i = after - 1; i >= 0; i--) candidates.push(i);
		}
		for (const i of candidates) {
			this.steps++;
			if (this.steps > MAX_STEPS) return false;
			if (!typeMatches(b.type, this.events[i])) continue;
			this.idx.set(b.name, i);
			let ok = true;
			for (const c of p.conds) {
				if (c.ready === k && !truthy(this.eval(c.x))) {
					ok = false;
					break;
				}
			}
			if (ok && this.search(p, k - 1)) return true;
			if (this.steps > MAX_STEPS) return false;
		}
		this.idx.delete(b.name);
		return false;
	}

	eval(x: Node): Value {
		switch (x.k) {
			case "lit":
				return x.v;
			case "list":
				return x.items.map((item) => this.eval(item));
			case "path":
				return field(this.event(x.root), x.fields);
			case "not":
				return !truthy(this.eval(x.x));
			case "bin":
				if (x.op === "and") return truthy(this.eval(x.l)) && truthy(this.eval(x.r));
				if (x.op === "or") return truthy(this.eval(x.l)) || truthy(this.eval(x.r));
				return compare(x.op, this.eval(x.l), this.eval(x.r));
			case "isTool": {
				const v = this.eval(x.x);
				if (!(v instanceof EventRef) || v.e.type !== "ToolCall") return false;
				if (!x.glob.test(v.e.tool || "") && !x.glob.test(v.e.name || "")) return false;
				for (const a of x.args) {
					const s = v.e.args?.[a.key];
					if (typeof s !== "string" || !a.re.test(s)) return false;
				}
				return true;
			}
			case "isType": {
				const v = this.eval(x.x);
				return v instanceof EventRef && typeMatches(x.typ, v.e);
			}
			case "call":
				return this.call(x);
			case "count":
				return this.count(x);
		}
		return undefined;
	}

	call(x: Extract<Node, { k: "call" }>): Value {
		switch (x.fn) {
			case "match": {
				const s = this.eval(x.args[1]);
				return typeof s === "string" && !!x.re && x.re.test(s);
			}
			case "len": {
				const v = this.eval(x.args[0]);
				if (typeof v === "string") return Array.from(v).length;
				if (Array.isArray(v)) return v.length;
				if (isPlain(v)) return Object.keys(v).length;
				return 0;
			}
			case "lower": {
				const v = this.eval(x.args[0]);
				return typeof v === "string" ? v.toLowerCase() : undefined;
			}
			case "prompt_injection": {
				const v = this.eval(x.args[0]);
				return v instanceof EventRef && v.e.injection === true;
			}
			case "flows": {
				const a = this.eval(x.args[0]);
				const b = this.eval(x.args[1]);
				if (!(a instanceof EventRef) || !(b instanceof EventRef)) return false;
				const from = new Set(a.e.result_prints || []);
				return (b.e.arg_prints || []).some((p) => from.has(p));
			}
		}
		return undefined;
	}

	count(x: Extract<Node, { k: "count" }>): Value {
		const before = this.idx.get(x.before);
		if (before === undefined) return undefined;
		let lower = -1;
		if (x.after) {
			const a = this.idx.get(x.after);
			if (a === undefined) return undefined;
			lower = a;
		}
		let total = 0;
		for (let j = before - 1; j > lower; j--) {
			this.steps++;
			if (this.steps > MAX_STEPS) break;
			if (x.within > 0 && before - j > x.within) break;
			const e = this.events[j];
			if (x.sinceUser && e.type === "Message" && e.role === "user") break;
			if (!typeMatches(x.typ, e)) continue;
			if (x.where) {
				const prev = this.locals.get(x.v);
				this.locals.set(x.v, e);
				const ok = truthy(this.eval(x.where));
				if (prev) this.locals.set(x.v, prev);
				else this.locals.delete(x.v);
				if (!ok) continue;
			}
			total++;
			if (x.exists) return true;
		}
		return x.exists ? false : total;
	}
}

/** Checks the program against the window's last event; nearest earlier candidates first. */
export function evaluateProgram(program: Program, window: SequenceEvent[]): Match | null {
	if (!program || !window.length) return null;
	const ev = new Evaluator(window);
	if (!ev.search(program, program.chain.length - 1)) return null;
	const indices = program.chain.map((b) => ev.idx.get(b.name) as number);
	const message = renderMessage(program.message, (name) => {
		const i = ev.idx.get(name);
		return i === undefined ? undefined : window[i];
	});
	return { message, ids: indices.map((i) => window[i].id), indices };
}

const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\.([a-z_]+)\}/g;
/** Fields a message may name: {secret.secret_source}. Text values only. */
const MESSAGE_FIELDS = new Set(["id", "type", "role", "tool", "name", "server", "category", "outcome", "summary", "secret_source"]);

/** Fills {variable.field} from the events the match bound; anything else in braces is left as written. */
export function renderMessage(msg: string, event: (name: string) => SequenceEvent | undefined): string {
	if (!msg.includes("{")) return msg;
	return msg.replace(PLACEHOLDER, (whole, name: string, f: string) => {
		const e = event(name);
		if (!e || !MESSAGE_FIELDS.has(f)) return whole;
		const v = field(e, [f]);
		return clip(typeof v === "string" ? v : "", SOURCE_CHARS);
	});
}

// ---------------------------------------------------------------- engine

export type PolicyMode = "off" | "warn" | "block";

export type RuntimePolicy = {
	id: string;
	name: string;
	severity: string;
	mode: PolicyMode;
	source: string;
	program: Program;
};

export type Violation = { policy: RuntimePolicy; match: Match };

/** What a runtime can see; a policy needing more is not evaluated there. */
export type Observes = { userTurns: boolean; results: boolean };

export const runs = (o: Observes, p: Program) =>
	p.uses.every((u) => (u === "user_turns" ? o.userTurns : u === "results" ? o.results : true));

/** The built-ins, compiled, in `mode`. */
export function compileBuiltins(mode: PolicyMode): RuntimePolicy[] {
	const out: RuntimePolicy[] = [];
	for (const b of builtinPolicies()) {
		const r = compilePolicy(b.source);
		if (r.ok) out.push({ id: b.id, name: b.name, severity: b.severity, mode, source: b.source, program: r.program });
	}
	return out;
}

/** Every policy that is on, against the window's last event. */
export function checkWindow(policies: RuntimePolicy[], window: SequenceEvent[], obs: Observes): Violation[] {
	const out: Violation[] = [];
	if (!window.length || window[window.length - 1].type !== "ToolCall") return out;
	for (const p of policies) {
		if (!p?.program || p.mode === "off" || !runs(obs, p.program)) continue;
		const match = evaluateProgram(p.program, window);
		if (match) out.push({ policy: p, match });
	}
	return out;
}

export type ScanFinding = { policy: RuntimePolicy; trigger: number; match: Match };

/** Every tool call of a session as the call decided, each with the window before it. */
export function scanSession(policies: RuntimePolicy[], events: SequenceEvent[], obs: Observes): ScanFinding[] {
	const out: ScanFinding[] = [];
	events.forEach((e, i) => {
		if (e.type !== "ToolCall") return;
		const start = Math.max(0, i + 1 - WINDOW_SIZE);
		const window = events.slice(start, i + 1);
		for (const v of checkWindow(policies, window, obs)) {
			out.push({ policy: v.policy, trigger: i, match: { ...v.match, indices: v.match.indices.map((k) => k + start) } });
		}
	});
	return out;
}

/** Names a violation the same way wherever it is found, so it is recorded once. */
export function violationId(policyId: string, sessionId: string, triggerId: string): string {
	return createHash("sha256").update(`${policyId}\u0000${sessionId}\u0000${triggerId}`, "utf8").digest("hex").slice(0, 32);
}
