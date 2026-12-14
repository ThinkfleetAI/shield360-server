// SHIELD: a violation step's recorded call, laid out for reading. Agents
// record a tool's arguments and result as JSON (Claude Code's Bash:
// {"command", "description"} in, {"stdout", "stderr"} out); a reviewer wants
// the command and its output, not the envelope. Anything else is shown as
// recorded, pretty-printed when it is JSON. Client-safe: no server imports.

export type StepPart = { kind: "command" | "arguments" | "output" | "errors"; text: string };

/** Bodies at least this long were cut when the span was recorded. */
export const RECORDED_BODY_CHARS = 8192;

function parse(raw: string): unknown {
	try {
		return JSON.parse(raw);
	} catch {
		return undefined;
	}
}

const pretty = (v: unknown) => JSON.stringify(v, null, 2);

export function argumentParts(raw: string): StepPart[] {
	if (!raw) return [];
	const v = parse(raw);
	if (v && typeof v === "object" && !Array.isArray(v)) {
		const o = v as Record<string, unknown>;
		const command = typeof o.command === "string" ? o.command : Array.isArray(o.command) ? o.command.filter((x) => typeof x === "string").join(" ") : "";
		if (command) {
			const rest = Object.fromEntries(Object.entries(o).filter(([k]) => k !== "command"));
			return Object.keys(rest).length ? [{ kind: "command", text: command }, { kind: "arguments", text: pretty(rest) }] : [{ kind: "command", text: command }];
		}
		return [{ kind: "arguments", text: pretty(v) }];
	}
	return [{ kind: "arguments", text: typeof v === "string" ? v : raw }];
}

export function resultParts(raw: string): StepPart[] {
	if (!raw) return [];
	const v = parse(raw);
	if (typeof v === "string") return v ? [{ kind: "output", text: v }] : [];
	if (v && typeof v === "object" && !Array.isArray(v)) {
		const o = v as Record<string, unknown>;
		if (typeof o.stdout === "string" || typeof o.stderr === "string") {
			const parts: StepPart[] = [];
			if (typeof o.stdout === "string" && o.stdout) parts.push({ kind: "output", text: o.stdout });
			if (typeof o.stderr === "string" && o.stderr) parts.push({ kind: "errors", text: o.stderr });
			return parts;
		}
		return [{ kind: "output", text: pretty(v) }];
	}
	return [{ kind: "output", text: v === undefined ? raw : pretty(v) }];
}
