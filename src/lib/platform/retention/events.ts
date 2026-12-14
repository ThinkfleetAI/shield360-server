import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";
import { type DataRetentionSettings, FREE_TEXT_WITHHELD } from "@/lib/platform/retention/model";
import { type CredentialContext, NO_CREDENTIALS } from "@/lib/platform/retention/credentials";
import { dropPartialSecrets, maskPersonalData, maskText, tokenFor } from "@/lib/platform/retention/sensitive";

// SHIELD: data retention — what a guard decision, a prompt-injection
// detection or a sequence violation keeps, whoever reported it.
//
// These records are compliance evidence and kept for years, so nothing in
// them is taken on trust from the client: the kinds found and how many are
// always kept; tokens and fingerprints only when the organisation stores
// sensitive values, and then the token is rebuilt here from the kind and the
// fingerprint — never any character of the value, whatever an older client
// sent — with a reference to the vault entry the fingerprint matches; the file or command a guard
// stopped, an injection's snippet and a sequence's event summaries only when
// the matching content is stored, and then masked; and the reason someone
// gave for sending anyway only when free text is stored — otherwise a fixed
// marker records that a reason was given.
//
// Applied at the one place every such record passes (ingestCollectorEvents)
// and to the same events arriving as OTLP log records.

type Attrs = Record<string, unknown>;

export const GUARD_ATTRS = {
	findings: "shield360.guard.findings",
	fingerprints: "shield360.guard.fingerprints",
	subject: "shield360.guard.subject",
	overrideReason: "shield360.guard.override_reason",
} as const;
export const INJECTION_ATTRS = {
	findings: "shield360.injection.findings",
	fingerprints: "shield360.injection.fingerprints",
	subject: "shield360.injection.subject",
} as const;
export const SEQUENCE_MATCHED = "shield360.sequence.matched";
/** SHIELD: interaction records — the text an interaction may carry, and its kinds. */
export const INTERACTION_ATTRS = {
	prompt: "shield360.interaction.prompt",
	response: "shield360.interaction.response",
	kinds: "shield360.interaction.kinds",
	attachmentTypes: "shield360.interaction.attachment_types",
} as const;
export const MAX_INTERACTION_CONTENT_LENGTH = 32_000;

/** Bounds on what is kept of each. */
export const MAX_FINDINGS_KEPT = 50;
export const MAX_SUBJECT_LENGTH = 512;
export const MAX_SNIPPET_LENGTH = 200;
export const MAX_SUMMARY_LENGTH = 200;
export const MAX_REASON_LENGTH = 500;
/** SHIELD: runtime protection — the snippet attribute and the most of it kept (sdk/rasp/README.md). */
export const RASP_SNIPPET_ATTR = "shield360.rasp.snippet";
export const MAX_RASP_SNIPPET_LENGTH = 64;
/**
 * SHIELD: attack evidence — the attacker's input and the operation it reached
 * (sdk/rasp/README.md "Attack evidence"): content, kept as a snippet is.
 */
export const RASP_PAYLOAD_ATTR = "shield360.rasp.payload";
export const RASP_OPERATION_ATTR = "shield360.rasp.operation";
export const MAX_RASP_PAYLOAD_LENGTH = 2048;
export const MAX_RASP_OPERATION_LENGTH = 4096;
/** What a value cut to its bound ends with. */
export const TRUNCATED_MARKER = " [truncated]";

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/**
 * SHIELD: attack evidence — reported content as it may be kept: control
 * characters other than tab and line breaks shown as `\xNN` (a NUL byte in a
 * path is evidence, not something to render), credentials as their kind and
 * keyed fingerprint, personal data masked as the tenant chose, at most `max`
 * characters with the marker when it was cut. Machine text, so older clients'
 * partial secrets are replaced whole.
 */
export function cleanEvidenceText(text: string, settings: Pick<DataRetentionSettings, "maskPii">, max: number, credentials: CredentialContext = NO_CREDENTIALS): string {
	const visible = text.replace(CONTROL_CHARS, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
	const cleaned = cleanMachineText(visible, settings, max + 1, credentials);
	return cleaned.length <= max ? cleaned : cleaned.slice(0, max - TRUNCATED_MARKER.length) + TRUNCATED_MARKER;
}

const KIND = /^[a-z0-9][a-z0-9_:.-]{0,63}$/;
const FINGERPRINT = /^[0-9a-f]{16,64}$/;
const RULE = /^[A-Za-z0-9_.:-]{1,128}$/;

function parseList(raw: unknown): unknown[] | null {
	if (typeof raw !== "string" || !raw.trim()) return null;
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

const obj = (value: unknown): Attrs => (value && typeof value === "object" && !Array.isArray(value) ? (value as Attrs) : {});
const kindOf = (value: unknown) => (typeof value === "string" && KIND.test(value) ? value : "unknown");

/** Free text as it may be kept: secrets always tokenised, personal data when asked, bounded. */
export function cleanFreeText(text: string, settings: Pick<DataRetentionSettings, "maskPii">, max: number, credentials: CredentialContext = NO_CREDENTIALS): string {
	const masked = maskText(text, credentials.fingerprintKey);
	return (settings.maskPii ? maskPersonalData(masked, credentials.fingerprintKey) : masked).slice(0, max);
}

/** Machine-made text (a stopped command, a snippet, a summary): free text, and older clients' partial secrets replaced whole. */
export function cleanMachineText(text: string, settings: Pick<DataRetentionSettings, "maskPii">, max: number, credentials: CredentialContext = NO_CREDENTIALS): string {
	return dropPartialSecrets(cleanFreeText(text, settings, max, credentials)).slice(0, max);
}

/**
 * A guard's findings: kinds always; with sensitive values stored, the
 * fingerprint, a token rebuilt from kind and fingerprint, and the vault entry
 * the fingerprint matches. The reported masked form is never kept.
 */
export function retainGuardFindings(raw: unknown, settings: DataRetentionSettings, credentials: CredentialContext = NO_CREDENTIALS): string {
	const list = parseList(raw);
	if (!list) return "[]";
	return JSON.stringify(
		list.slice(0, MAX_FINDINGS_KEPT).map((item) => {
			const f = obj(item);
			const kind = kindOf(f.kind);
			if (!settings.storeSensitiveValues) return { kind };
			const fingerprint = typeof f.fingerprint === "string" && FINGERPRINT.test(f.fingerprint) ? f.fingerprint : "";
			const out: Attrs = { kind, masked: tokenFor(kind, fingerprint) };
			if (fingerprint) {
				out.fingerprint = fingerprint;
				const ref = credentials.vault?.get(fingerprint);
				if (ref) out.vaultRef = { id: ref.id, name: ref.name.slice(0, 256) };
			}
			return out;
		})
	);
}

/** Fingerprints alone: kept only when sensitive values are, and only when every one is a fingerprint. */
export function retainFingerprints(raw: unknown, settings: DataRetentionSettings): string | undefined {
	if (!settings.storeSensitiveValues || typeof raw !== "string") return undefined;
	const tokens = raw.split(/[\s,[\]"]+/).filter(Boolean);
	return tokens.length && tokens.every((t) => FINGERPRINT.test(t)) ? raw.slice(0, 4096) : undefined;
}

/** An injection's findings: rule and category always; the snippet with prompt content; the fingerprint with sensitive values. */
export function retainInjectionFindings(raw: unknown, settings: DataRetentionSettings, credentials: CredentialContext = NO_CREDENTIALS): string {
	const list = parseList(raw);
	if (!list) return "[]";
	return JSON.stringify(
		list.slice(0, MAX_FINDINGS_KEPT).map((item) => {
			const f = obj(item);
			const out: Attrs = {};
			if (typeof f.rule === "string" && RULE.test(f.rule)) out.rule = f.rule;
			if (typeof f.category === "string" && RULE.test(f.category)) out.category = f.category;
			if (settings.storeContent && typeof f.snippet === "string" && f.snippet) out.snippet = cleanMachineText(f.snippet, settings, MAX_SNIPPET_LENGTH, credentials);
			if (settings.storeSensitiveValues && typeof f.fingerprint === "string" && FINGERPRINT.test(f.fingerprint)) out.fingerprint = f.fingerprint;
			return out;
		})
	);
}

/** A sequence's matched events: each summary with tool content, otherwise the tool's name. */
export function retainSequenceMatched(raw: unknown, settings: DataRetentionSettings, credentials: CredentialContext = NO_CREDENTIALS): string {
	const list = parseList(raw);
	if (!list) return "[]";
	return JSON.stringify(
		list.slice(0, MAX_FINDINGS_KEPT).map((item) => {
			const e = obj(item);
			const tool = typeof e.tool === "string" ? e.tool.slice(0, 128) : "";
			const summary =
				settings.storeToolContent && typeof e.summary === "string"
					? cleanMachineText(e.summary, settings, MAX_SUMMARY_LENGTH, credentials)
					: e.type === "Message"
						? "user"
						: tool;
			return { ...e, summary };
		})
	);
}

/**
 * What one reported record keeps under `settings`. Returns the attributes to
 * write (a copy when anything changed). Records other than guard decisions,
 * injection detections and sequence violations are returned as they came.
 */
export function retainEventAttrs(name: unknown, attrs: Attrs, settings: DataRetentionSettings, credentials: CredentialContext = NO_CREDENTIALS): Attrs {
	if (name === COLLECTOR_EVENTS.guardDecision) {
		const out = { ...attrs };
		if (GUARD_ATTRS.findings in out) out[GUARD_ATTRS.findings] = retainGuardFindings(out[GUARD_ATTRS.findings], settings, credentials);
		setOrDelete(out, GUARD_ATTRS.fingerprints, retainFingerprints(out[GUARD_ATTRS.fingerprints], settings));
		setOrDelete(out, GUARD_ATTRS.subject, retainSubject(out[GUARD_ATTRS.subject], settings, credentials));
		const reason = out[GUARD_ATTRS.overrideReason];
		if (typeof reason === "string" && reason.trim()) {
			out[GUARD_ATTRS.overrideReason] = settings.storeFreeText ? cleanFreeText(reason, settings, MAX_REASON_LENGTH, credentials) : FREE_TEXT_WITHHELD;
		} else {
			delete out[GUARD_ATTRS.overrideReason];
		}
		return out;
	}
	if (name === COLLECTOR_EVENTS.injectionDetection) {
		const out = { ...attrs };
		if (INJECTION_ATTRS.findings in out) out[INJECTION_ATTRS.findings] = retainInjectionFindings(out[INJECTION_ATTRS.findings], settings, credentials);
		setOrDelete(out, INJECTION_ATTRS.fingerprints, retainFingerprints(out[INJECTION_ATTRS.fingerprints], settings));
		setOrDelete(out, INJECTION_ATTRS.subject, retainSubject(out[INJECTION_ATTRS.subject], settings, credentials));
		return out;
	}
	if (name === COLLECTOR_EVENTS.aiInteraction) return retainInteractionAttrs(attrs, settings, credentials);
	// SHIELD: runtime protection — a matched-input snippet only where content is stored, masked again.
	// SHIELD: attack evidence — the input and the operation it reached likewise, bounded and marked when cut.
	if (name === COLLECTOR_EVENTS.raspEvent) {
		const out = { ...attrs };
		const snippet = out[RASP_SNIPPET_ATTR];
		if (settings.storeContent && typeof snippet === "string" && snippet) out[RASP_SNIPPET_ATTR] = cleanMachineText(snippet, settings, MAX_RASP_SNIPPET_LENGTH, credentials);
		else delete out[RASP_SNIPPET_ATTR];
		for (const [key, max] of [
			[RASP_PAYLOAD_ATTR, MAX_RASP_PAYLOAD_LENGTH],
			[RASP_OPERATION_ATTR, MAX_RASP_OPERATION_LENGTH],
		] as const) {
			const value = out[key];
			if (settings.storeContent && typeof value === "string" && value.trim()) out[key] = cleanEvidenceText(value, settings, max, credentials);
			else delete out[key];
		}
		return out;
	}
	// SHIELD: AI app security — findings re-masked like guard (or, for injection checks, injection) findings.
	if (name === COLLECTOR_EVENTS.aiSecurity) {
		const out = { ...attrs };
		const check = out["shield360.ai_security.check"];
		const findings = "shield360.ai_security.findings";
		if (findings in out) {
			out[findings] =
				check === "indirect_injection" || check === "jailbreak"
					? retainInjectionFindings(out[findings], settings, credentials)
					: retainGuardFindings(out[findings], settings, credentials);
		}
		setOrDelete(out, "shield360.ai_security.fingerprints", retainFingerprints(out["shield360.ai_security.fingerprints"], settings));
		return out;
	}
	if (name === COLLECTOR_EVENTS.sequenceViolation) {
		if (!(SEQUENCE_MATCHED in attrs)) return attrs;
		return { ...attrs, [SEQUENCE_MATCHED]: retainSequenceMatched(attrs[SEQUENCE_MATCHED], settings, credentials) };
	}
	return attrs;
}

/**
 * SHIELD: interaction records — the record itself is metadata and always
 * kept; the kinds and file types are reduced to well-formed names. Prompt and
 * response text are kept only when the organisation stores prompts and
 * responses, and then with secrets tokenised and (with maskPii) personal data
 * masked here, whatever the browser already replaced.
 */
export function retainInteractionAttrs(attrs: Attrs, settings: DataRetentionSettings, credentials: CredentialContext = NO_CREDENTIALS): Attrs {
	const out = { ...attrs };
	for (const key of [INTERACTION_ATTRS.prompt, INTERACTION_ATTRS.response]) {
		const text = out[key];
		if (settings.storeContent && typeof text === "string" && text) {
			out[key] = cleanFreeText(text.slice(0, MAX_INTERACTION_CONTENT_LENGTH), settings, MAX_INTERACTION_CONTENT_LENGTH, credentials);
		} else {
			delete out[key];
		}
	}
	out[INTERACTION_ATTRS.kinds] = nameList(out[INTERACTION_ATTRS.kinds], KIND, 50);
	out[INTERACTION_ATTRS.attachmentTypes] = nameList(out[INTERACTION_ATTRS.attachmentTypes], /^[a-z0-9]{1,10}$/, 20);
	return out;
}

/** A comma list keeping only the names that match, deduplicated and bounded. */
function nameList(raw: unknown, pattern: RegExp, max: number): string {
	if (typeof raw !== "string") return "";
	return Array.from(new Set(raw.split(",").map((s) => s.trim()).filter((s) => pattern.test(s))))
		.slice(0, max)
		.join(",");
}

/** The file or command a guard stopped: with tool content only, tokenised and bounded. */
function retainSubject(raw: unknown, settings: DataRetentionSettings, credentials: CredentialContext): string | undefined {
	if (!settings.storeToolContent || typeof raw !== "string" || !raw) return undefined;
	return cleanMachineText(raw, settings, MAX_SUBJECT_LENGTH, credentials);
}

function setOrDelete(attrs: Attrs, key: string, value: string | undefined) {
	if (value === undefined) delete attrs[key];
	else attrs[key] = value;
}
