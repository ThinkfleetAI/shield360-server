import { createHash } from "crypto";

// SHIELD: error tracking — what makes two errors "the same issue". Pure.
//
//   fingerprint = sha256(exception type, normalised message, top 3 frames)
//
// The message is normalised so the same failure with different values groups
// together, and so what is kept carries no values: UUIDs, hex ids, emails,
// URLs' query strings, quoted strings and numbers become placeholders. Frames
// lose line and column numbers and addresses, so a deploy that moves a line
// keeps its issues. An error with neither a type nor frames groups by its
// normalised message and its logger (scope) alone.

const MAX_MESSAGE = 500;
const MAX_FRAME = 200;
const MAX_FRAMES = 3;

const RULES: [RegExp, string][] = [
	[/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>"],
	[/[^\s@'"<>()]+@[^\s@'"<>()]+\.[a-z]{2,}/gi, "<email>"],
	[/(https?:\/\/[^\s?#'"]+)\?[^\s'"]*/gi, "$1?<query>"],
	[/"[^"\n]{0,200}"/g, '"<str>"'],
	[/'[^'\n]{0,200}'/g, "'<str>'"],
	[/\b0x[0-9a-f]+\b/gi, "<hex>"],
	[/\b[0-9a-f]{16,}\b/gi, "<hex>"],
	[/\b\d+(\.\d+)?\b/g, "<n>"],
];

/** The message with values replaced, on one line, at most 500 characters. */
export function normaliseMessage(message: string): string {
	let out = (message || "").replace(/\s+/g, " ").trim();
	for (const [re, to] of RULES) out = out.replace(re, to);
	return out.length > MAX_MESSAGE ? `${out.slice(0, MAX_MESSAGE - 1)}…` : out;
}

/** A frame line from a JavaScript, Python, Java/.NET or Go stack, or null when the line is not a frame. */
function frameOf(line: string): string | null {
	const t = line.trim();
	// JavaScript: "at fn (file:line:col)" or "at file:line:col"
	let m = /^at (?:async )?(.+?) \((.+?)(?::\d+){0,2}\)$/.exec(t);
	if (m) return `${m[1]} (${m[2]})`;
	m = /^at (?:async )?(.+?)(?::\d+){1,2}$/.exec(t);
	if (m) return m[1];
	// Python: 'File "path", line 12, in fn'
	m = /^File "(.+?)", line \d+, in (.+)$/.exec(t);
	if (m) return `${m[2]} (${m[1]})`;
	// Java / .NET: "at pkg.Class.method(File.java:12)" / "at Ns.Class.Method() in file:line 12"
	m = /^at ([\w$.<>`[\],]+)\(([^)]*?)(?::\d+)?\)(?: in (.+?)(?::line \d+)?)?$/.exec(t);
	if (m) return m[3] ? `${m[1]} (${m[3]})` : `${m[1]} (${m[2]})`;
	// Go: "pkg.fn(...)" followed by "\tfile.go:12 +0x1d" — keep the function lines.
	m = /^([\w./-]+\.[\w$.*()]+)\(.*\)$/.exec(t);
	if (m && !t.startsWith("goroutine")) return m[1];
	return null;
}

/** The top frames of a stack trace, normalised. */
export function topFrames(stack: string, max = MAX_FRAMES): string[] {
	const frames: string[] = [];
	for (const line of (stack || "").split("\n")) {
		const frame = frameOf(line);
		if (!frame) continue;
		const clean = frame.replace(/0x[0-9a-f]+/gi, "").replace(/\s+/g, " ").trim();
		frames.push(clean.length > MAX_FRAME ? clean.slice(0, MAX_FRAME) : clean);
		if (frames.length >= max) break;
	}
	// Python prints the innermost frame last.
	if (/^Traceback \(most recent call last\)/m.test(stack || "")) {
		const all: string[] = [];
		for (const line of stack.split("\n")) {
			const f = frameOf(line);
			if (f) all.push(f.length > MAX_FRAME ? f.slice(0, MAX_FRAME) : f);
		}
		return all.slice(-max).reverse();
	}
	return frames;
}

export type ErrorSample = { type: string; message: string; stack: string; scope?: string };

export type Fingerprinted = { fingerprint: string; exceptionType: string; message: string; culprit: string; frames: string };

export function fingerprintOf(sample: ErrorSample): Fingerprinted {
	const exceptionType = (sample.type || "").trim().slice(0, 200);
	const message = normaliseMessage(sample.message || "");
	const frames = topFrames(sample.stack || "");
	const basis = [exceptionType, frames.length || exceptionType ? message : `${sample.scope || ""}\u0000${message}`, frames.join("\n")].join("\u0000");
	return {
		fingerprint: createHash("sha256").update(basis).digest("hex").slice(0, 32),
		exceptionType,
		message,
		culprit: frames[0] || "",
		frames: frames.join(" | "),
	};
}

/** An issue's title: "Type: message", or the message alone. */
export function issueTitle(issue: { exceptionType: string; message: string }): string {
	const t = issue.exceptionType ? `${issue.exceptionType}${issue.message ? `: ${issue.message}` : ""}` : issue.message;
	return t.length > 200 ? `${t.slice(0, 199)}…` : t || "Error";
}
