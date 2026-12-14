// SHIELD: uploads — imports YARA text into Shield360's signature format
// (sdk/rasp/README.md "Signatures"). A subset on purpose: what every SDK can
// run in bounded, linear time. Supported: text strings (nocase, ascii, wide
// without nocase), hex strings of plain byte pairs, regex strings (no `i`
// flag) with a plain-text anchor derived from the pattern, and conditions
// `any of them`, `all of them`, `N of them` or `$a and ($b or not $c)`.
// Anything else (jumps, wildcards, filesize, offsets, loops, modules) is
// refused with the rule's name, never silently dropped. Pure and client-safe:
// the console runs it in the browser and the server checks the result again.

import { compileSignature } from "@/lib/security/rasp/upload-signatures";

export type YaraImport = { ok: true; rules: Record<string, unknown>[] } | { ok: false; code: "yara" | "yara_unsupported" | string; detail?: string };

const MAX_TEXT = 256 * 1024;

/** The longest run of plain characters in a regex that every match contains (3+), or null. */
export function regexAnchor(pattern: string): string | null {
	if (pattern.includes("|")) return null;
	let best = "";
	let run = "";
	let depth = 0;
	const flush = () => {
		if (run.length > best.length) best = run;
		run = "";
	};
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		const next = pattern[i + 1];
		const quantified = next === "*" || next === "?" || next === "{" || next === "+";
		if (c === "\\") {
			const e = pattern[i + 1];
			i++;
			if (e && /[\\.^$|?*+()[\]{}/-]/.test(e) && depth === 0 && !(pattern[i + 1] === "*" || pattern[i + 1] === "?" || pattern[i + 1] === "{")) run += e;
			else flush();
			continue;
		}
		if (c === "(" || c === "[") {
			flush();
			depth++;
			if (c === "[") {
				const end = pattern.indexOf("]", i + 2);
				if (end < 0) return null;
				i = end;
				depth--;
			}
			continue;
		}
		if (c === ")") {
			depth = Math.max(0, depth - 1);
			flush();
			continue;
		}
		if (depth > 0 || /[.^$*+?{}]/.test(c)) {
			flush();
			continue;
		}
		if (quantified) {
			flush();
			continue;
		}
		run += c;
	}
	flush();
	return best.length >= 3 ? best.slice(0, 64) : null;
}

const ruleId = (name: string) => {
	const id = name.toLowerCase().replace(/[^a-z0-9_.-]/g, "_").replace(/^[^a-z0-9]+/, "");
	return (id || "rule").slice(0, 48);
};

function unescapeText(s: string): string {
	return s.replace(/\\(x[0-9a-fA-F]{2}|n|t|r|\\|")/g, (_, e: string) => (e[0] === "x" ? String.fromCharCode(parseInt(e.slice(1), 16)) : e === "n" ? "\n" : e === "t" ? "\t" : e === "r" ? "\r" : e));
}

function hexOfUtf16(s: string): string {
	return Array.from(s)
		.flatMap((ch) => {
			const c = ch.charCodeAt(0);
			return [c & 0xff, c >> 8];
		})
		.map((b) => b.toString(16).padStart(2, "0"))
		.join(" ");
}

/** One string definition: `$id = "text" mods`, `$id = { hex }` or `$id = /regex/flags mods`. */
const STRING_DEF = /\$[A-Za-z0-9_]*\s*=\s*(?:"(?:[^"\\]|\\.)*"[^\n$]*|\{[^}]*\}|\/(?:[^/\\\n]|\\.)*\/[a-z]*[^\n$]*)/g;

/** Each rule's name and body, braces matched (quoted text and hex strings skipped). */
function ruleBodies(src: string): { name: string; body: string }[] {
	const out: { name: string; body: string }[] = [];
	const head = /(?:private\s+|global\s+)*rule\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?::[^{]*)?\{/g;
	let m: RegExpExecArray | null;
	while ((m = head.exec(src))) {
		let depth = 1;
		let i = head.lastIndex;
		for (; i < src.length && depth > 0; i++) {
			const c = src[i];
			if (c === '"') {
				for (i++; i < src.length && src[i] !== '"'; i++) if (src[i] === "\\") i++;
			} else if (c === "/" && /=\s*$/.test(src.slice(Math.max(0, i - 8), i))) {
				for (i++; i < src.length && src[i] !== "/" && src[i] !== "\n"; i++) if (src[i] === "\\") i++;
			} else if (c === "{") depth++;
			else if (c === "}") depth--;
		}
		if (depth !== 0) break;
		out.push({ name: m[1], body: src.slice(head.lastIndex, i - 1) });
		head.lastIndex = i;
	}
	return out;
}

/** Converts YARA rules to Shield360 signatures; every result is checked by the SDKs' own compiler. */
export function importYara(text: string): YaraImport {
	if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT) return { ok: false, code: "yara" };
	const src = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"\\])\/\/[^\n]*/g, "$1");
	if (/^\s*import\s+"/m.test(src) || /^\s*include\s+"/m.test(src)) return { ok: false, code: "yara_unsupported", detail: "import" };
	const rules: Record<string, unknown>[] = [];
	for (const { name, body } of ruleBodies(src)) {
		const meta = /meta\s*:([\s\S]*?)(?=strings\s*:|condition\s*:|$)/.exec(body)?.[1] ?? "";
		const description = /description\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(meta)?.[1];
		const stringsPart = /strings\s*:([\s\S]*?)(?=condition\s*:)/.exec(body)?.[1] ?? "";
		const condition = /condition\s*:([\s\S]*)$/.exec(body)?.[1]?.trim() ?? "";
		const strings: Record<string, unknown>[] = [];
		const defs = stringsPart.match(STRING_DEF) ?? [];
		if (stringsPart.trim() && !defs.length) return { ok: false, code: "yara", detail: name };
		for (const def of defs) {
			const sm = /^\$([A-Za-z0-9_]*)\s*=\s*([\s\S]+)$/.exec(def.trim());
			if (!sm) return { ok: false, code: "yara", detail: name };
			const id = (sm[1] || `s${strings.length}`).toLowerCase();
			const value = sm[2].trim();
			if (value.startsWith('"')) {
				const tm = /^"((?:[^"\\]|\\.)*)"\s*(.*)$/.exec(value);
				if (!tm) return { ok: false, code: "yara", detail: name };
				const mods = tm[2].split(/\s+/).filter(Boolean);
				if (mods.some((x) => !["nocase", "ascii", "wide", "fullword"].includes(x))) return { ok: false, code: "yara_unsupported", detail: `${name}: ${mods.join(" ")}` };
				const str = unescapeText(tm[1]);
				if (mods.includes("wide")) {
					if (mods.includes("nocase") || mods.includes("ascii")) return { ok: false, code: "yara_unsupported", detail: `${name}: wide` };
					strings.push({ id, hex: hexOfUtf16(str) });
				} else strings.push({ id, text: str, ...(mods.includes("nocase") ? { nocase: true } : {}) });
			} else if (value.startsWith("{")) {
				const hm = /^\{([^}]*)\}\s*$/.exec(value);
				if (!hm || /[?\[\]()|~]/.test(hm[1])) return { ok: false, code: "yara_unsupported", detail: `${name}: hex jumps or wildcards` };
				strings.push({ id, hex: hm[1].trim().replace(/\s+/g, " ").replace(/([0-9a-fA-F]{2})(?=[0-9a-fA-F])/g, "$1 ") });
			} else if (value.startsWith("/")) {
				const rm = /^\/((?:[^/\\]|\\.)*)\/([a-z]*)\s*(.*)$/.exec(value);
				if (!rm || rm[2].includes("i") || rm[3]) return { ok: false, code: "yara_unsupported", detail: `${name}: regex flags or modifiers` };
				const anchor = regexAnchor(rm[1]);
				if (!anchor) return { ok: false, code: "signature_anchor", detail: name };
				strings.push({ id, regex: rm[1], anchor });
			} else return { ok: false, code: "yara", detail: name };
		}
		let cond: string;
		const c = condition.replace(/\s+/g, " ");
		if (/^any of them$/.test(c) || /^any of \(\$\*\)$/.test(c)) cond = "any";
		else if (/^all of them$/.test(c) || /^all of \(\$\*\)$/.test(c)) cond = "all";
		else if (/^\d{1,2} of them$/.test(c)) cond = c.split(" ")[0];
		else if (/^[$A-Za-z0-9_()\s]+$/.test(c) && /\$/.test(c) && !/\b(filesize|uint\d+|int\d+|at|in|for|of|entrypoint)\b/.test(c)) cond = c.replace(/\$([A-Za-z0-9_]+)/g, (_, x: string) => x.toLowerCase());
		else return { ok: false, code: "yara_unsupported", detail: `${name}: condition` };
		const rule = { id: ruleId(name), title: (description || name).slice(0, 120), strings, condition: cond };
		const checked = compileSignature(rule);
		if (!checked.ok) return { ok: false, code: `signature_${checked.error.code}`, detail: name };
		rules.push(rule);
	}
	if (!rules.length) return { ok: false, code: "yara" };
	return { ok: true, rules };
}
