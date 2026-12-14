import { checkText, GUARD_CHECK_MAX_CHARS, type GuardCheckPolicy, type GuardFinding } from "@/lib/security/guard/check";
import { maskValue } from "@/lib/platform/retention/sensitive";

// SHIELD: gateway data protection — the organisation's sensitive-data policy
// (built-in kinds and its own custom data kinds, each with its action, as the
// AI proxy reads them) applied at the MCP gateway, when the environment turns
// it on (protect/mode.ts).
//
//   arguments  what an agent sends out to a service. Only findings the policy
//              blocks count: a secret or confidential data leaving through a
//              tool. Arguments are never masked — the service needs the real
//              value, and a masked one would quietly do the wrong thing.
//   results    what a service sends back into the agent's model context.
//              Findings the policy masks are masked; findings it blocks
//              withhold the result in enforced mode and are masked otherwise.
//
// Nothing new is detected here: the guard check (security/guard/check.ts) is
// the shared detector. Prompt injection is left out — the gateway's own
// injection checks handle it. The text is never kept; what is recorded is
// the kinds found and how many values were masked.

export type SensitiveScan = {
	/** Kinds the policy blocks, found in the text (`api_key`, `custom_codename`). */
	blocked: string[];
	/** Kinds the policy masks, found in the text. */
	masked: string[];
};

const relevant = (f: GuardFinding) => f.category !== "prompt_injection" && (f.action === "block" || f.action === "mask") && !!f.span;

const kinds = (findings: GuardFinding[], action: "block" | "mask") => [...new Set(findings.filter((f) => f.action === action).map((f) => f.type))].sort();

/** What the policy says about this text: the kinds it would block or mask. */
export function scanSensitive(text: string, policy: GuardCheckPolicy): SensitiveScan & { findings: GuardFinding[] } {
	if (!text) return { blocked: [], masked: [], findings: [] };
	// The detectors scan a bounded prefix; the rest is checked in further pieces so nothing is let through unread.
	const findings: GuardFinding[] = [];
	for (let offset = 0; offset < text.length; offset += GUARD_CHECK_MAX_CHARS) {
		const piece = text.slice(offset, offset + GUARD_CHECK_MAX_CHARS);
		for (const f of checkText(piece, policy, "tool_result").findings) {
			if (!relevant(f)) continue;
			findings.push({ ...f, span: [f.span![0] + offset, f.span![1] + offset] });
		}
	}
	return { blocked: kinds(findings, "block"), masked: kinds(findings, "mask"), findings };
}

/** `text` with every value the policy masks or blocks replaced by its token. */
export function maskSensitive(text: string, findings: GuardFinding[], fingerprintKey: string | null): { text: string; count: number } {
	if (!findings.length) return { text, count: 0 };
	// Earliest first; where two overlap, the first one keeps the text.
	const ordered = [...findings].sort((a, b) => a.span![0] - b.span![0] || b.span![1] - a.span![1]);
	let out = "";
	let pos = 0;
	let count = 0;
	for (const f of ordered) {
		const [start, end] = f.span!;
		if (start < pos) continue;
		out += text.slice(pos, start) + maskValue(f.type, text.slice(start, end), { key: fingerprintKey });
		pos = end;
		count++;
	}
	return { text: out + text.slice(pos), count };
}

export type ResultProtection = {
	content: unknown[];
	/** Values masked in the result. */
	masked: number;
	/** Kinds the policy blocks, found in the result. */
	blocked: string[];
	/** Kinds the policy masks, found in the result. */
	maskedKinds: string[];
};

/**
 * A tool result's text parts checked against the policy. `apply` false (observe
 * mode) reports what was found and leaves the result as it came.
 */
export function protectResult(content: unknown[], policy: GuardCheckPolicy, apply: boolean): ResultProtection {
	const blocked = new Set<string>();
	const maskedKinds = new Set<string>();
	let masked = 0;
	const out = content.map((part) => {
		const item = part as { type?: string; text?: unknown };
		if (item?.type !== "text" || typeof item.text !== "string") return part;
		const scan = scanSensitive(item.text, policy);
		scan.blocked.forEach((k) => blocked.add(k));
		scan.masked.forEach((k) => maskedKinds.add(k));
		if (!apply || !scan.findings.length) return part;
		const result = maskSensitive(item.text, scan.findings, policy.fingerprintKey || null);
		masked += result.count;
		return { ...item, text: result.text };
	});
	return { content: out, masked, blocked: [...blocked].sort(), maskedKinds: [...maskedKinds].sort() };
}
