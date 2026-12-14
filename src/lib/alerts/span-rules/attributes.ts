import { SPAN_NUMERIC_FIELDS, SPAN_STRING_FIELDS } from "./fields";
import { OPENSHELL_RULE_FIELDS } from "@/lib/platform/openshell/attributes";

// SHIELD: which span attributes a span rule may match or group by.
//
// Adapted from upstream OpenLIT 89aaf4f3e (src/client/src/lib/platform/
// realtime/attributes.ts), renamed. The collector's processor applies the same
// rules (alerts_fields.go) and refuses a rule naming a banned key whatever the
// platform sent.
//
// Prompt, completion, message, content and secret attributes are never
// accepted, including when SHIELD360_SIGNAL_ATTRIBUTES names them: a rule
// must never become a way to read or exfiltrate what a person typed. Personal
// keys (user, session and conversation ids, email, phone, IP, URL paths,
// server addresses) are usable only when SHIELD360_SIGNAL_ATTRIBUTES lists
// them.

/** Common keys suggested in the rule form. */
export const SPAN_ATTRIBUTE_SUGGESTIONS = [
	"gen_ai.tool.name",
	"gen_ai.tool.type",
	"gen_ai.response.finish_reasons",
	"gen_ai.request.temperature",
	"gen_ai.request.max_tokens",
	"http.request.method",
	"http.route",
	"db.system",
	"db.operation.name",
	"service.version",
	"coding_agent.client",
	"error.type",
	// SHIELD: NVIDIA OpenShell sandbox decisions (lib/platform/openshell/attributes.ts).
	...OPENSHELL_RULE_FIELDS,
] as const;

const SENSITIVE_ATTRIBUTE = /prompt|completion|messages?|content|secret|password|passwd|token|authorization|api[_-]?key|credential|cookie|bearer|instruction|private[_-]?key|signature|session[_-]?key/i;

const ATTRIBUTE_KEY = /^[A-Za-z][A-Za-z0-9._-]{0,127}$/;

/** Token counts (gen_ai.usage.*_tokens) are numbers, not secrets; every other "token" key is refused. */
export function isSensitiveAttributeKey(key: string): boolean {
	if (/^gen_ai\.usage\.[a-z_.]*tokens?$/.test(key)) return false;
	return SENSITIVE_ATTRIBUTE.test(key);
}

const BUILTIN_FIELDS = new Set<string>([...SPAN_STRING_FIELDS, ...SPAN_NUMERIC_FIELDS]);

const PERSONAL_SEGMENTS = new Set(["user", "enduser", "session", "conversation", "email", "phone", "ip", "address", "path"]);

/** Keys that identify people or private locations; usable only when configured. */
export function isPersonalAttributeKey(key: string): boolean {
	const lower = key.toLowerCase();
	if (lower.includes("email") || lower.includes("phone")) return true;
	return key
		.replace(/([a-z0-9])([A-Z])/g, "$1.$2")
		.toLowerCase()
		.split(/[._-]/)
		.some((segment) => PERSONAL_SEGMENTS.has(segment));
}

export function isWellFormedAttributeKey(key: string): boolean {
	return ATTRIBUTE_KEY.test(key) && !isSensitiveAttributeKey(key);
}

/** The personal keys this deployment allows, from SHIELD360_SIGNAL_ATTRIBUTES (at most 32). */
export function allowedPersonalAttributes(env: Record<string, string | undefined> = process.env): Set<string> {
	const extra = new Set<string>();
	for (const part of (env.SHIELD360_SIGNAL_ATTRIBUTES || "").split(/[,\s]+/)) {
		const key = part.trim();
		if (!isWellFormedAttributeKey(key) || extra.size >= 32) continue;
		extra.add(key);
	}
	return extra;
}

/** Any well-formed, non-sensitive span attribute; personal keys only when SHIELD360_SIGNAL_ATTRIBUTES lists them. */
export function isSpanAttributeField(field: string, env: Record<string, string | undefined> = process.env): boolean {
	// Built-in field names always mean the built-in field.
	if (!isWellFormedAttributeKey(field) || BUILTIN_FIELDS.has(field)) return false;
	if (!isPersonalAttributeKey(field)) return true;
	return allowedPersonalAttributes(env).has(field);
}

/** A field a rule may name: a built-in one, or an allowed span attribute. */
export function isSpanRuleField(field: unknown, env: Record<string, string | undefined> = process.env): field is string {
	return typeof field === "string" && (BUILTIN_FIELDS.has(field) || isSpanAttributeField(field, env));
}
