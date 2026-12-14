import { BaseInspectionAdapter } from "../base-adapter";
import type { ConnectorHealthResult } from "../../types";
import type {
	InspectionCapabilities,
	InspectionFinding,
	InspectionSubject,
	SensitiveEntity,
} from "../types";

// The detector that ships with the platform.
//
// It runs here, in this process, against content this deployment already holds.
// Nothing is sent anywhere, which is why it is the default: turning on
// sensitive-data inspection should not itself be the moment sensitive data
// leaves the building.
//
// Every rule is chosen to be checkable rather than plausible. A card number is
// reported because it passes Luhn, a national id because it falls in an issued
// range, a key because its prefix and length are what the issuer mints. The
// deliberate omissions are names, addresses and medical terms: those need a
// model to do without drowning the reader, and that is what a vendor adapter
// is for.

type Rule = {
	id: string;
	entity: SensitiveEntity;
	pattern: RegExp;
	confidence: number;
	/** Rejects a syntactic match that cannot be the real thing. */
	validate?: (value: string) => boolean;
	/** Which capture group holds the value, when not the whole match. */
	group?: number;
	/**
	 * Off unless a deployment asks for it, because the pattern cannot be told
	 * apart from something harmless without context this detector does not
	 * have.
	 */
	optIn?: boolean;
};

/** Luhn, which every payment card satisfies and few random digits do. */
export function passesLuhn(value: string): boolean {
	const digits = value.replace(/\D/g, "");
	if (digits.length < 13 || digits.length > 19) return false;
	let sum = 0;
	let double = false;
	for (let i = digits.length - 1; i >= 0; i -= 1) {
		let digit = digits.charCodeAt(i) - 48;
		if (double) {
			digit *= 2;
			if (digit > 9) digit -= 9;
		}
		sum += digit;
		double = !double;
	}
	return sum % 10 === 0;
}

/** Ranges the US Social Security Administration has never issued. */
export function isIssuableSSN(value: string): boolean {
	const digits = value.replace(/\D/g, "");
	if (digits.length !== 9) return false;
	const area = digits.slice(0, 3);
	const group = digits.slice(3, 5);
	const serial = digits.slice(5);
	if (area === "000" || area === "666" || area[0] === "9") return false;
	if (group === "00" || serial === "0000") return false;
	// A run of one repeated digit is a placeholder, not a person.
	return !/^(\d)\1{8}$/.test(digits);
}

/** Excludes addresses that say nothing about a person. */
export function isRoutableIPv4(value: string): boolean {
	const parts = value.split(".").map(Number);
	if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
		return false;
	}
	const [a, b] = parts;
	if (a === 0 || a === 127 || a === 10 || a === 255) return false;
	if (a === 192 && b === 168) return false;
	if (a === 172 && b >= 16 && b <= 31) return false;
	if (a === 169 && b === 254) return false;
	// Version strings and dotted numbers are the main false positive here.
	return true;
}

// Patterns are written to scan linearly — no nested quantifiers — because the
// input is arbitrary text from an agent and a regex that backtracks is a way
// to stall the process.
const RULES: Rule[] = [
	{
		id: "builtin.private_key",
		entity: "private_key",
		pattern: /-----BEGIN (?:RSA |EC |OPENSSH |PGP |DSA )?PRIVATE KEY(?: BLOCK)?-----/g,
		confidence: 0.99,
	},
	{
		id: "builtin.aws_access_key",
		entity: "api_key",
		pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
		confidence: 0.95,
	},
	{
		id: "builtin.github_token",
		entity: "api_key",
		pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g,
		confidence: 0.95,
	},
	{
		id: "builtin.slack_token",
		entity: "api_key",
		pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
		confidence: 0.9,
	},
	{
		id: "builtin.google_api_key",
		entity: "api_key",
		pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
		confidence: 0.9,
	},
	{
		id: "builtin.openai_key",
		entity: "api_key",
		pattern: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g,
		confidence: 0.85,
	},
	{
		id: "builtin.jwt",
		entity: "jwt",
		pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
		confidence: 0.9,
	},
	{
		// An assignment is what separates a real secret from the word
		// "password" in a sentence.
		id: "builtin.assigned_secret",
		entity: "credential",
		pattern:
			/(?:password|passwd|secret|api[_-]?key|token)["'\s]{0,3}[:=]["'\s]{0,3}([^\s"',;)]{8,})/gi,
		confidence: 0.6,
		group: 1,
		validate: (value) =>
			!/^(?:\*+|x+|<[^>]+>|\$\{[^}]+\}|null|none|true|false|redacted|changeme|example)$/i.test(
				value
			),
	},
	{
		// SHIELD: a password given in a sentence, as people type it into a chat
		// ("my password is hunter22"). The word after "is" has to look like a
		// password rather than the rest of the sentence — a digit or symbol, or
		// at least ten characters — and the usual things said about passwords
		// ("is required", "is incorrect") are not taken for one.
		id: "builtin.disclosed_password",
		entity: "credential",
		pattern:
			/\b(?:password|passcode|passwd|pwd|pin(?:\s+code)?)\s+(?:is|was|will\s+be|=|:)\s*["'`]?([^\s"'`,;)]{6,})/gi,
		confidence: 0.5,
		group: 1,
		validate: (value) => {
			const word = value.replace(/[.!?]+$/, "");
			if (word.length < 6) return false;
			if (
				/^(?:required|incorrect|invalid|wrong|expired|missing|empty|correct|valid|strong|weak|reset|changed|updated|set|not|too|protected|encrypted|hidden|redacted|changeme|example|secret|stored|saved|needed|mandatory|optional|different|same|case[-\s]?sensitive)$/i.test(
					word
				)
			) {
				return false;
			}
			return /[\d\W_]/.test(word) || word.length >= 10;
		},
	},
	{
		id: "builtin.payment_card",
		entity: "payment_card",
		pattern: /\b(?:\d[ -]?){12,18}\d\b/g,
		confidence: 0.9,
		validate: passesLuhn,
	},
	{
		id: "builtin.us_ssn",
		entity: "national_id",
		pattern: /\b\d{3}-\d{2}-\d{4}\b/g,
		confidence: 0.9,
		validate: isIssuableSSN,
	},
	{
		id: "builtin.iban",
		entity: "bank_account",
		pattern: /\b[A-Z]{2}\d{2}[A-Z0-9]{11,28}\b/g,
		confidence: 0.7,
	},
	{
		id: "builtin.email",
		entity: "email",
		pattern: /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}\b/g,
		confidence: 0.9,
		validate: (value) => !/\.(?:png|jpg|svg|md|ts|tsx|go|py|json|yaml|yml)$/i.test(value),
	},
	{
		id: "builtin.phone_e164",
		entity: "phone",
		pattern: /\+\d{1,3}[\s.-]?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4}\b/g,
		confidence: 0.6,
	},
	{
		// Opt-in: "upgraded to 1.24.3.7" is a version string and a valid
		// address, and no pattern distinguishes them. An address is personal
		// data in some jurisdictions, so the rule stays available — it just
		// does not arrive switched on and crying wolf.
		id: "builtin.ipv4",
		entity: "ip_address",
		pattern: /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g,
		confidence: 0.5,
		validate: isRoutableIPv4,
		optIn: true,
	},
];

/** Characters inspected per subject, so one huge transcript cannot stall a scan. */
const MAX_TEXT = 256 * 1024;

export type BuiltinInspectionSettings = {
	/**
	 * Rule ids to switch on beyond the defaults, or `"all"`.
	 * See the `optIn` rules above for what this is for.
	 */
	enableRules?: string[] | "all";
};

export class BuiltinInspectionAdapter extends BaseInspectionAdapter {
	readonly type = "builtin-inspection";
	private readonly rules: Rule[];

	constructor(settings: BuiltinInspectionSettings = {}) {
		super();
		const requested = settings.enableRules;
		this.rules =
			requested === "all"
				? RULES
				: RULES.filter(
						(rule) =>
							!rule.optIn ||
							(Array.isArray(requested) && requested.includes(rule.id))
					);
	}

	capabilities(): InspectionCapabilities {
		return {
			entities: Array.from(new Set(this.rules.map((rule) => rule.entity))),
			sendsContentOffPremise: false,
			providesExcerpt: true,
			maxTextLength: MAX_TEXT,
		};
	}

	async healthCheck(): Promise<ConnectorHealthResult> {
		// Nothing to reach, so nothing to be unavailable.
		return { ok: true, message: "Built-in detector, running in this process." };
	}

	async inspect(subjects: InspectionSubject[]): Promise<InspectionFinding[]> {
		const findings: InspectionFinding[] = [];
		for (const subject of subjects) {
			const text = (subject.text || "").slice(0, MAX_TEXT);
			if (!text) continue;
			for (const rule of this.rules) {
				// Fresh lastIndex per subject: a shared /g regex otherwise
				// resumes mid-string and silently skips matches.
				const pattern = new RegExp(rule.pattern.source, rule.pattern.flags);
				let match: RegExpExecArray | null;
				while ((match = pattern.exec(text)) !== null) {
					const value = rule.group ? match[rule.group] : match[0];
					if (!value) continue;
					if (rule.validate && !rule.validate(value)) continue;
					findings.push(
						this.finding(
							subject,
							rule.entity,
							{
								value,
								start: match.index + (rule.group ? match[0].indexOf(value) : 0),
								confidence: rule.confidence,
								ruleId: rule.id,
							},
							{ excerpt: true }
						)
					);
					if (match[0].length === 0) break;
				}
			}
		}
		return findings;
	}
}

/** Exposed for tests and for a deployment that wants to audit the rule set. */
export const BUILTIN_RULES = RULES.map(({ id, entity, confidence }) => ({
	id,
	entity,
	confidence,
}));
