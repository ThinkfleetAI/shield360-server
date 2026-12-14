import getMessage from "@/constants/messages";
import { type AiGuardAction, type AiGuardKinds, DEFAULT_AI_GUARD, isAiGuardKind } from "@/lib/platform/collector/ai-guard";
import { type CustomDataKind, customKindCell, findCustomKinds } from "@/lib/platform/collector/custom-data-kinds";
import { type AgentGuardLevel, DEFAULT_INJECTION_MODE } from "@/lib/platform/collector/policy-model";
import { findSensitiveValues, maskValue, type SensitiveKind } from "@/lib/platform/retention/sensitive";
import { INJECTION_SOURCES, scanForInjection, type InjectionSource } from "@/lib/security/injection/detector";

// SHIELD: guard check API — one piece of text checked against an environment's
// policy before an app sends it to a model (POST /api/guard/check).
//
// Nothing new is detected here. Prompt injection is the shared rule set
// (security/injection/detector.ts, the coding-agent hooks' and the MCP
// gateway's); sensitive data and credentials are the guards' shared patterns
// (retention/sensitive.ts), masked with the same keyed token every guard
// writes. Policy decides what each finding does:
//
//   prompt injection   gatewayInjectionMode: the platform's own checks
//   sensitive data     the AI proxy channel of the central policy
//                      (proxyGuard / proxyGuardKinds), falling back to the
//                      browser's aiGuard / aiGuardKinds where not computed
//   custom data kinds  the organisation's own kinds, each by its AI proxy
//                      action, matched as the Go guard and the extension do
//
// Every finding is reported whatever the policy; the verdict is the strictest
// action any finding takes. The text is never kept: what this returns goes
// back to the caller, and what is recorded (check-events.ts) is counts, kinds
// and rule ids.

export type GuardVerdict = "allow" | "warn" | "block";
export type GuardCategory = "prompt_injection" | "secret" | "personal_data" | "confidential";
export type GuardSeverity = "low" | "medium" | "high";
/** What a finding does under the policy: mask is a warn whose value is replaced in `redacted`. */
export type GuardFindingAction = "allow" | "warn" | "mask" | "block";

export type GuardFinding = {
	/** The injection rule id (e.g. `override.ignore_previous`) or the sensitive-data kind (e.g. `api_key`). */
	type: string;
	category: GuardCategory;
	severity: GuardSeverity;
	action: GuardFindingAction;
	/** UTF-16 offsets into `input` (JavaScript string indexes), end exclusive. */
	span?: [number, number];
};

export type GuardCheckPolicy = {
	injection: AgentGuardLevel;
	sensitive: AiGuardAction;
	sensitiveKinds: AiGuardKinds;
	/** The organisation's own kinds of data, each with its AI proxy action. */
	customKinds: GuardCustomKind[];
	/** The organisation's guard key, so tokens in `redacted` match every other guard's. */
	fingerprintKey: string;
};

export type GuardCustomKind = CustomDataKind & { action: AiGuardAction };

export type GuardCheckResult = {
	verdict: GuardVerdict;
	categories: GuardCategory[];
	findings: GuardFinding[];
	/** The input with every sensitive value replaced by its token. Present only when something was found. */
	redacted?: string;
	/** Rule set the injection check used, for support. */
	rulesVersion: string;
	/** Detection score of the injection rule set (0 to 1). */
	injectionScore: number;
};

/** The longest text one request may check. Below both scanners' limits, so nothing is ever left unscanned. */
export const GUARD_CHECK_MAX_CHARS = 64 * 1024;

const SECRET_KINDS: ReadonlySet<SensitiveKind> = new Set<SensitiveKind>(["api_key", "private_key", "password", "connection_string", "token", "cloud_credential"]);
const HIGH_PERSONAL: ReadonlySet<SensitiveKind> = new Set<SensitiveKind>(["ssn", "payment_card", "iban"]);

const RANK: Record<GuardFindingAction, number> = { allow: 0, warn: 1, mask: 1, block: 2 };

export function isInjectionSource(value: unknown): value is InjectionSource {
	return typeof value === "string" && (INJECTION_SOURCES as readonly string[]).includes(value);
}

/** The policy as the check reads it, from an environment's collector policy. */
export function guardCheckPolicyOf(
	policy: {
		gatewayInjectionMode?: AgentGuardLevel;
		aiGuard?: AiGuardAction;
		aiGuardKinds?: AiGuardKinds;
		proxyGuard?: AiGuardAction;
		proxyGuardKinds?: AiGuardKinds;
		customDataKinds?: Array<CustomDataKind & { actions?: Partial<Record<string, AiGuardAction>> }>;
	},
	fingerprintKey: string
): GuardCheckPolicy {
	return {
		injection: policy.gatewayInjectionMode ?? DEFAULT_INJECTION_MODE,
		sensitive: policy.proxyGuard ?? policy.aiGuard ?? DEFAULT_AI_GUARD,
		sensitiveKinds: policy.proxyGuardKinds ?? policy.aiGuardKinds ?? {},
		// As the proxy reads them: a kind with no proxy action blocks, so a
		// damaged policy never loosens.
		customKinds: (policy.customDataKinds ?? []).map(({ id, name, match, actions }) => ({
			id,
			name,
			match,
			action: actions?.proxy ?? "block",
		})),
		fingerprintKey,
	};
}

function sensitiveAction(policy: GuardCheckPolicy, kind: SensitiveKind): GuardFindingAction {
	const action = (isAiGuardKind(kind) ? policy.sensitiveKinds[kind] : undefined) ?? policy.sensitive;
	return action === "off" ? "allow" : action;
}

function injectionAction(mode: AgentGuardLevel): GuardFindingAction {
	return mode === "block" ? "block" : mode === "warn" ? "warn" : "allow";
}

const injectionSeverity = (weight: number): GuardSeverity => (weight >= 0.6 ? "high" : weight >= 0.4 ? "medium" : "low");

function sensitiveCategory(kind: SensitiveKind): GuardCategory {
	return SECRET_KINDS.has(kind) ? "secret" : "personal_data";
}

function sensitiveSeverity(kind: SensitiveKind): GuardSeverity {
	return SECRET_KINDS.has(kind) || HIGH_PERSONAL.has(kind) ? "high" : "low";
}

/** Code-point offsets (the injection detector's) as UTF-16 offsets. */
function utf16Offsets(text: string): (cp: number) => number {
	const units: number[] = [];
	let u = 0;
	for (const ch of text) {
		units.push(u);
		u += ch.length;
	}
	units.push(u);
	return (cp) => units[Math.max(0, Math.min(cp, units.length - 1))];
}

/** Checks `text` against `policy`. Pure: nothing is recorded or kept. */
export function checkText(text: string, policy: GuardCheckPolicy, source: InjectionSource = "prompt"): GuardCheckResult {
	const findings: GuardFinding[] = [];

	const injection = scanForInjection(text, { source });
	if (injection.detected) {
		const toUnits = utf16Offsets(text);
		const action = injectionAction(policy.injection);
		for (const match of injection.matches) {
			const first = match.spans[0];
			findings.push({
				type: match.rule,
				category: "prompt_injection",
				severity: injectionSeverity(match.weight),
				action,
				...(first ? { span: [toUnits(first[0]), toUnits(first[1])] as [number, number] } : {}),
			});
		}
	}

	type Found = { kind: string; finding: GuardFinding };
	const found: Found[] = findSensitiveValues(text).map((v) => ({
		kind: v.kind,
		finding: {
			type: v.kind,
			category: sensitiveCategory(v.kind),
			severity: sensitiveSeverity(v.kind),
			action: sensitiveAction(policy, v.kind),
			span: [v.start, v.end],
		},
	}));
	const customs = new Map(policy.customKinds.map((k) => [k.id, k]));
	for (const c of findCustomKinds(text, policy.customKinds)) {
		const kind = customs.get(c.id)!;
		const action = kind.action === "off" ? "allow" : kind.action;
		found.push({
			kind: customKindCell(c.id),
			finding: { type: customKindCell(c.id), category: "confidential", severity: "high", action, span: [c.start, c.end] },
		});
	}

	let redacted: string | undefined;
	if (found.length) {
		// Earliest first; where two overlap, the first one found keeps the text.
		found.sort((a, b) => a.finding.span![0] - b.finding.span![0] || b.finding.span![1] - a.finding.span![1]);
		let out = "";
		let pos = 0;
		for (const { kind, finding } of found) {
			findings.push(finding);
			const [start, end] = finding.span!;
			if (start < pos) continue;
			out += text.slice(pos, start) + maskValue(kind, text.slice(start, end), { key: policy.fingerprintKey || null });
			pos = end;
		}
		redacted = out + text.slice(pos);
	}

	const strictest = findings.reduce((n, f) => Math.max(n, RANK[f.action]), 0);
	const verdict: GuardVerdict = strictest === 2 ? "block" : strictest === 1 ? "warn" : "allow";
	const categories = Array.from(new Set(findings.map((f) => f.category))).sort() as GuardCategory[];
	return {
		verdict,
		categories,
		findings,
		...(redacted !== undefined ? { redacted } : {}),
		rulesVersion: injection.version,
		injectionScore: injection.score,
	};
}

/**
 * The fields of the earlier, simpler contract some callers read (the
 * marketing site's chat): `action` allow | redact | block, `text` to send
 * instead when redact, and `reason` when block. Redact only when the policy
 * masks something; a warning alone sends the input as it was.
 */
export function compatFields(result: GuardCheckResult): { action: "allow" | "redact" | "block"; text?: string; reason?: string } {
	if (result.verdict === "block") {
		const m = getMessage();
		const blocking = Array.from(new Set(result.findings.filter((f) => f.action === "block").map((f) => f.category)));
		return { action: "block", reason: m.GUARD_CHECK_BLOCKED_REASON(blocking.map((c) => m.GUARD_CHECK_CATEGORY_LABELS[c] || c).join(", ")) };
	}
	if (result.redacted !== undefined && result.findings.some((f) => f.action === "mask")) {
		return { action: "redact", text: result.redacted };
	}
	return { action: "allow" };
}
