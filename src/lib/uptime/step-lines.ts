import type { Assertion, Extraction } from "@/lib/uptime/steps";

// SHIELD: multi-step synthetics — the step editor's one-per-line text for
// headers, extractions and assertions, to and from the structured form the
// API takes. The server checks the result again (steps.ts). Pure.

export type Parsed<T> = { items: T[]; bad: string | null };

const lines = (text: string) =>
	text
		.split("\n")
		.map((l) => l.trim())
		.filter(Boolean);

export function headersFromText(text: string): Parsed<{ name: string; value: string }> {
	const items: { name: string; value: string }[] = [];
	for (const line of lines(text)) {
		const i = line.indexOf(":");
		if (i <= 0) return { items, bad: line };
		items.push({ name: line.slice(0, i).trim(), value: line.slice(i + 1).trim() });
	}
	return { items, bad: null };
}

export const headersToText = (headers: readonly { name: string; value: string }[]) => headers.map((h) => `${h.name}: ${h.value}`).join("\n");

/** `token = json $.data.token`, `id = header X-Request-Id`, `csrf = regex name="csrf" value="([^"]+)"` */
export function extractionsFromText(text: string): Parsed<Extraction> {
	const items: Extraction[] = [];
	for (const line of lines(text)) {
		const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(json|header|regex)\s+(.+)$/.exec(line);
		if (!m) return { items, bad: line };
		const [, name, from, rest] = m;
		if (from === "json") items.push({ name, from, path: rest.trim() });
		else if (from === "header") items.push({ name, from, header: rest.trim() });
		else items.push({ name, from: "regex", pattern: rest.trim(), group: /\((?!\?)/.test(rest) ? 1 : 0 });
	}
	return { items, bad: null };
}

export const extractionsToText = (extract: readonly Extraction[]) =>
	extract.map((e) => `${e.name} = ${e.from} ${e.from === "json" ? e.path : e.from === "header" ? e.header : e.pattern}`).join("\n");

/**
 * `status 200-299`, `latency < 500`, `json $.ok == true`, `json $.ok != false`,
 * `json $.name contains abc`, `json $.id exists`, `header content-type contains json`,
 * `header x-id exists`, `header x-a == b`, `body contains Welcome`, `body not contains Error`.
 */
export function assertionsFromText(text: string): Parsed<Assertion> {
	const items: Assertion[] = [];
	for (const line of lines(text)) {
		let m: RegExpExecArray | null;
		if ((m = /^status\s+(.+)$/i.exec(line))) items.push({ type: "status", value: m[1].trim() });
		else if ((m = /^latency\s*<\s*(\d+)\s*(ms)?$/i.exec(line))) items.push({ type: "latency", maxMs: Number(m[1]) });
		else if ((m = /^json\s+(\S+)\s+exists$/i.exec(line))) items.push({ type: "json", path: m[1], op: "exists", value: "" });
		else if ((m = /^json\s+(\S+)\s+(==|!=|contains)\s+(.*)$/i.exec(line))) items.push({ type: "json", path: m[1], op: m[2] === "==" ? "equals" : m[2] === "!=" ? "not_equals" : "contains", value: m[3] });
		else if ((m = /^header\s+(\S+)\s+exists$/i.exec(line))) items.push({ type: "header", name: m[1], op: "exists", value: "" });
		else if ((m = /^header\s+(\S+)\s+(==|contains)\s+(.*)$/i.exec(line))) items.push({ type: "header", name: m[1], op: m[2] === "==" ? "equals" : "contains", value: m[3] });
		else if ((m = /^body\s+(not\s+contains|contains)\s+(.+)$/i.exec(line))) items.push({ type: "body", op: /^not/i.test(m[1]) ? "not_contains" : "contains", value: m[2] });
		else return { items, bad: line };
	}
	return { items, bad: null };
}

export function assertionsToText(asserts: readonly Assertion[]): string {
	return asserts
		.map((a) => {
			switch (a.type) {
				case "status":
					return `status ${a.value}`;
				case "latency":
					return `latency < ${a.maxMs}`;
				case "json":
					return a.op === "exists" ? `json ${a.path} exists` : `json ${a.path} ${a.op === "equals" ? "==" : a.op === "not_equals" ? "!=" : "contains"} ${a.value}`;
				case "header":
					return a.op === "exists" ? `header ${a.name} exists` : `header ${a.name} ${a.op === "equals" ? "==" : "contains"} ${a.value}`;
				case "body":
					return `body ${a.op === "contains" ? "contains" : "not contains"} ${a.value}`;
			}
		})
		.join("\n");
}
