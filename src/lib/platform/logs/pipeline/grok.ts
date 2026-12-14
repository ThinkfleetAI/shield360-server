// SHIELD: log pipelines — grok-lite. `%{NAME}` and `%{NAME:field}` are
// replaced by RE2 from a fixed library; everything else in the pattern is RE2
// as written. Each `%{NAME:field}` becomes a numbered capture group, because
// RE2 group names cannot hold the dots attribute names use. Pure and
// client-safe.

export const GROK_PATTERNS: Record<string, string> = {
	WORD: "\\b\\w+\\b",
	NOTSPACE: "\\S+",
	SPACE: "\\s*",
	DATA: ".*?",
	GREEDYDATA: ".*",
	INT: "[+-]?\\d+",
	NUMBER: "[+-]?\\d+(?:\\.\\d+)?",
	BASE16NUM: "(?:0[xX])?[0-9A-Fa-f]+",
	IPV4: "(?:\\d{1,3}\\.){3}\\d{1,3}",
	IPV6: "[0-9A-Fa-f:]*:[0-9A-Fa-f:.]+",
	IP: "(?:(?:\\d{1,3}\\.){3}\\d{1,3}|[0-9A-Fa-f:]*:[0-9A-Fa-f:.]+)",
	HOSTNAME: "\\b[0-9A-Za-z][0-9A-Za-z-]{0,62}(?:\\.[0-9A-Za-z][0-9A-Za-z-]{0,62})*\\.?\\b",
	IPORHOST: "(?:(?:\\d{1,3}\\.){3}\\d{1,3}|\\b[0-9A-Za-z][0-9A-Za-z-]{0,62}(?:\\.[0-9A-Za-z][0-9A-Za-z-]{0,62})*\\.?\\b)",
	USER: "[A-Za-z0-9._@-]+",
	EMAILADDRESS: "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}",
	UUID: "[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}",
	URIPATH: "(?:/[A-Za-z0-9$.+!*'(){},~:;=@#%&_\\-]*)+",
	URIPARAM: "\\?[A-Za-z0-9$.+!*'|(){},~@#%&/=:;_?\\-\\[\\]<>]*",
	URIPATHPARAM: "(?:/[A-Za-z0-9$.+!*'(){},~:;=@#%&_\\-]*)+(?:\\?[A-Za-z0-9$.+!*'|(){},~@#%&/=:;_?\\-\\[\\]<>]*)?",
	HTTPDATE: "\\d{2}/[A-Za-z]{3}/\\d{4}:\\d{2}:\\d{2}:\\d{2} [+-]\\d{4}",
	TIMESTAMP_ISO8601: "\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}(?::\\d{2}(?:[.,]\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})?",
	LOGLEVEL: "(?i:trace|debug|info|notice|warn(?:ing)?|error|err|crit(?:ical)?|fatal|severe|emerg(?:ency)?|alert|panic)",
	QUOTEDSTRING: "\"(?:[^\"\\\\]|\\\\.)*\"",
	METHOD: "(?:GET|HEAD|POST|PUT|DELETE|CONNECT|OPTIONS|TRACE|PATCH)",
	STATUS: "[1-5]\\d{2}",
};

const REFERENCE = /%\{([A-Z0-9_]+)(?::([A-Za-z0-9_.:@/-]+))?\}/g;

export type GrokExpansion = { ok: true; regex: string; fields: string[] } | { ok: false; unknown: string };

export function expandGrok(pattern: string): GrokExpansion {
	const fields: string[] = [];
	let unknown: string | null = null;
	// Groups the author wrote themselves would shift the numbering, so they
	// become non-capturing first; the library's own groups already are.
	const regex = nonCapturing(pattern).replace(REFERENCE, (_whole, name: string, field?: string) => {
		const body = GROK_PATTERNS[name];
		if (!body) {
			unknown ??= name;
			return "";
		}
		if (!field) return `(?:${body})`;
		fields.push(field);
		return `(${body})`;
	});
	if (unknown) return { ok: false, unknown };
	return { ok: true, regex, fields };
}

/** `(` that opens a capturing group becomes `(?:`; escapes and character classes are left alone. */
export function nonCapturing(text: string): string {
	let out = "";
	let inClass = false;
	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i];
		if (ch === "\\") {
			out += ch + (text[i + 1] ?? "");
			i += 1;
			continue;
		}
		if (inClass) {
			if (ch === "]") inClass = false;
			out += ch;
			continue;
		}
		if (ch === "[") {
			inClass = true;
			out += ch;
			continue;
		}
		if (ch === "(" && text[i + 1] !== "?") {
			out += "(?:";
			continue;
		}
		const named = ch === "(" ? /^\(\?P?<[A-Za-z_][A-Za-z0-9_]*>/.exec(text.slice(i, i + 72)) : null;
		if (named) {
			out += "(?:";
			i += named[0].length - 1;
			continue;
		}
		out += ch;
	}
	return out;
}
