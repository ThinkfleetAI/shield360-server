"use client";

// How guard events are named on screen: kinds of data, tools, what was
// checked, and outcomes, in a reviewer's words.

import getMessage from "@/constants/messages";

const OUTCOME_STYLE: Record<string, string> = {
	blocked: "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	redacted: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	warned: "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
	// SHIELD: browser extension outcomes.
	"warned-sent": "bg-orange-50 text-orange-800 ring-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:ring-orange-900",
	allowed: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
};

/** SHIELD: an outcome as a reviewer reads it. */
export function outcomeLabel(outcome: string): string {
	const m = getMessage();
	const labels: Record<string, string> = {
		blocked: m.GUARD_EVENTS_OUTCOME_BLOCKED,
		redacted: m.GUARD_EVENTS_OUTCOME_REDACTED,
		warned: m.GUARD_EVENTS_OUTCOME_WARNED,
		"warned-sent": m.GUARD_EVENTS_OUTCOME_WARNED_SENT,
		allowed: m.GUARD_EVENTS_OUTCOME_ALLOWED,
	};
	return labels[outcome] || outcome;
}

/** SHIELD: where a guard decision came from, as a reviewer reads it. */
export function sourceLabel(source: string): string {
	const m = getMessage();
	if (source === "sdk") return m.GUARD_EVENTS_SOURCE_SDK;
	if (source === "extension") return m.GUARD_EVENTS_SOURCE_EXTENSION;
	if (source === "coding_agent") return m.GUARD_EVENTS_SOURCE_CODING_AGENT;
	if (source === "proxy") return m.GUARD_EVENTS_SOURCE_PROXY;
	return source || "—";
}

/** Guard kinds are identifiers; show them the way a reviewer would say them. */
const KIND_LABELS: Record<string, string> = {
	ssn: "Social Security number",
	"credit-card": "Payment card",
	payment_card: "Payment card",
	cloud_credential: "Cloud credential",
	sensitive_file: "Secret file or command",
	"env-secret": "Password or secret",
	password: "Password",
	api_key: "API key",
	private_key: "Private key",
	connection_string: "Connection string",
	"instruction-override": "Prompt injection",
	email: "Email address",
	"phone-us": "Phone number",
	"openai-api-key": "OpenAI API key",
	"anthropic-api-key": "Anthropic API key",
	"aws-access-key": "AWS access key",
	"github-token": "GitHub token",
	"private-key": "Private key",
	"connection-string": "Connection string",
	"bearer-token": "Bearer token",
};

export const kindLabel = (kind: string) => {
	// SHIELD: the AI proxy records a prompt over its scan budget as not inspected.
	if (kind === "uninspected") return getMessage().GUARD_EVENTS_KIND_UNINSPECTED;
	// SHIELD: collector protection — decoys, collector rules, and RASP detectors on agent tool calls.
	const protection = getMessage().GUARD_EVENTS_PROTECTION_KIND_LABELS[kind];
	if (protection) return protection;
	// SHIELD: custom data kinds — an organisation's own kind, from its id (made
	// from the name it was given), marked as its own.
	if (kind.startsWith("custom_") && kind.length > "custom_".length) {
		const words = kind.slice("custom_".length).replace(/_/g, " ");
		return getMessage().CUSTOM_KIND_LABEL(words.charAt(0).toUpperCase() + words.slice(1));
	}
	return KIND_LABELS[kind] || kind.replace(/[-_]/g, " ");
};

const TARGET_LABELS: Record<string, string> = {
	prompt: "Prompt",
	file: "File read",
	command: "Command",
	tool: "Tool call",
	preflight: "Request",
	postflight: "Response",
};

export const targetLabel = (target: string) =>
	// SHIELD: the browser extension checks opening an AI site too.
	target === "site" ? getMessage().GUARD_EVENTS_TARGET_SITE : TARGET_LABELS[target] || target || "—";

const CLIENT_LABELS: Record<string, string> = {
	"claude-code": "Claude Code",
	codex: "Codex",
	cursor: "Cursor",
	gemini: "Gemini CLI",
	windsurf: "Windsurf",
	copilot: "Copilot CLI",
	// SHIELD: AI sites, as the browser extension names them.
	"chatgpt-web": "ChatGPT",
	"claude-web": "Claude",
	"gemini-web": "Gemini",
	"copilot-web": "Microsoft Copilot",
	// SHIELD: interaction records — the sites added for them.
	"m365-copilot-web": "Microsoft 365 Copilot",
	"perplexity-web": "Perplexity",
	"mistral-web": "Le Chat",
	"deepseek-web": "DeepSeek",
	"grok-web": "Grok",
	"meta-ai-web": "Meta AI",
	"poe-web": "Poe",
};

// SHIELD: model APIs, as the AI proxy names the traffic it saw.
const proxyClientLabel = (client: string): string | undefined => {
	const m = getMessage();
	const labels: Record<string, string> = {
		"openai-api": m.GUARD_EVENTS_CLIENT_OPENAI_API,
		"anthropic-api": m.GUARD_EVENTS_CLIENT_ANTHROPIC_API,
		"gemini-api": m.GUARD_EVENTS_CLIENT_GEMINI_API,
	};
	return labels[client];
};

export const clientLabel = (client: string) => CLIENT_LABELS[client] || proxyClientLabel(client) || client || "—";

export function OutcomeBadge({ value }: { value: string }) {
	return (
		<span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium capitalize ring-1 ring-inset ${OUTCOME_STYLE[value] || OUTCOME_STYLE.warned}`}>
			{outcomeLabel(value)}
		</span>
	);
}

