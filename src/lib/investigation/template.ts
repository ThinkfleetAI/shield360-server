// SHIELD: investigation template — the structured investigation every alert,
// incident, case, detection event and managed finding shows on its Details
// tab, and the edits analysts make to it.
//
// The sections are data, not one blob of text:
//
//   what     what happened, in one or two sentences
//   where    the hosts, apps, addresses, people (by pseudonym) and agents involved
//   when     first and last seen (the page shows UTC and the viewer's time)
//   why      why it matters, with a severity
//   how      how it was detected: the layer, the rule and its logic
//   next     next steps: "if this was expected" (suppress, tune) and "if not"
//            (contain: block, revoke, patch), each a real Shield360 action
//   harden   longer-term recommendations
//
// A builder per source fills them deterministically from the record's own
// metadata (lib/investigation/builders/*). Analysts may replace the text of
// what, why, how and harden, and add a note to either list of next steps;
// the generated template is kept, the edit shown in its place and marked as
// edited, until it is cleared. The actions themselves are never editable:
// they only ever point at actions that exist.
//
// Pure and client-safe.

export const INVESTIGATION_SOURCES = ["alert", "incident", "case", "detection", "managed_finding"] as const;
export type InvestigationSource = (typeof INVESTIGATION_SOURCES)[number];
export const isInvestigationSource = (v: unknown): v is InvestigationSource => typeof v === "string" && (INVESTIGATION_SOURCES as readonly string[]).includes(v);

export const TEMPLATE_SECTIONS = ["what", "where", "when", "why", "how", "next", "harden"] as const;
export type TemplateSection = (typeof TEMPLATE_SECTIONS)[number];

/** What an analyst may edit. expected / not_expected are notes shown above the generated next steps. */
export const EDITABLE_FIELDS = ["what", "why", "how", "expected", "not_expected", "harden"] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];
export const isEditableField = (v: unknown): v is EditableField => typeof v === "string" && (EDITABLE_FIELDS as readonly string[]).includes(v);

export const TEMPLATE_LIMITS = {
	/** One edited section's text. */
	value: 4000,
	/** Recommendations an edited harden section keeps (one per line). */
	hardenItems: 20,
	entities: 40,
	steps: 12,
} as const;

export const SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const isSeverity = (v: unknown): v is Severity => typeof v === "string" && (SEVERITIES as readonly string[]).includes(v);

/** The layer that detected it. */
export const DETECTION_LAYERS = ["edge", "rasp", "sdk", "collector", "detection_rule", "alert_rule", "analyst", "provider", "agent_authorization", "vulnerability", "platform", "manual"] as const;
export type DetectionLayer = (typeof DETECTION_LAYERS)[number];

export const ENTITY_KINDS = ["app", "service", "host", "ip", "network", "user", "agent", "route", "device", "package", "cve", "tool", "environment"] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];
/** Something involved. `value` is what the record holds: a pseudonym for a person, never a sealed name. */
export type Entity = { kind: EntityKind; value: string; href?: string | null };

/**
 * One next step. Every step is a real Shield360 action: `href` opens the
 * page where it is done (prefilled where that page takes a draft), and
 * `inline` asks the page to render the existing control for it in place.
 */
export const NEXT_STEP_KEYS = [
	"silence_alert",
	"tune_alert_rule",
	"maintenance_window",
	"tune_detection_rule",
	"dismiss_case",
	"review_tuning",
	"tune_rasp",
	"approve_behavior",
	"waf_exclusion",
	"ai_security_settings",
	"resolve_incident",
	"acknowledge_finding",
	"block_ip",
	"block_rule",
	"investigate_actor",
	"investigate_case",
	"revoke_agent",
	"protect_cve",
	"escalate_case",
	"approve_action",
	"on_call",
	"open_source",
	"open_related",
] as const;
export type NextStepKey = (typeof NEXT_STEP_KEYS)[number];

export type InlineAction = { kind: "block_address"; address: string } | { kind: "alert_silence" };

export type NextStep = { key: NextStepKey; label: string; detail?: string; href?: string | null; inline?: InlineAction };

export type HardenItem = { text: string; href?: string | null };

export type InvestigationTemplate = {
	what: { text: string };
	where: { entities: Entity[] };
	when: { firstSeen: string | null; lastSeen: string | null };
	why: { text: string; severity: Severity };
	how: { layer: DetectionLayer; ruleId: string | null; ruleName: string | null; ruleHref?: string | null; text: string };
	next: { expected: NextStep[]; notExpected: NextStep[] };
	harden: { items: HardenItem[] };
};

/** One saved edit, as the page shows it: the text, and who changed it when. */
export type SectionEdit = { field: EditableField; value: string; editedByUserId: string | null; editedByName: string | null; editedAt: string };
export type TemplateEdits = Partial<Record<EditableField, SectionEdit>>;

/** The template with the analysts' edits in place; `notes` are their notes on the next steps. */
export type ResolvedTemplate = InvestigationTemplate & { notes: { expected: string | null; notExpected: string | null }; edited: TemplateEdits };

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** An edit's text: control characters (other than tabs and new lines) removed, line endings normalised, trimmed. */
export function cleanEditValue(raw: string): string {
	return raw.replace(/\r\n?/g, "\n").replace(CONTROL, "").trim();
}

/** The lines of an edited harden section, one recommendation each. */
export function hardenLines(value: string): string[] {
	return value
		.split("\n")
		.map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
		.filter(Boolean)
		.slice(0, TEMPLATE_LIMITS.hardenItems);
}

export type EditInput = { field: EditableField; value: string };

/**
 * A request body as an edit, or why not. An empty value clears the edit (the
 * generated text shows again). Codes, not messages: the route words them.
 */
export function parseEditInput(body: unknown): [("body" | "field" | "value" | "too_long") | null, EditInput | null] {
	if (!body || typeof body !== "object" || Array.isArray(body)) return ["body", null];
	const { field, value } = body as Record<string, unknown>;
	if (!isEditableField(field)) return ["field", null];
	if (typeof value !== "string") return ["value", null];
	const clean = cleanEditValue(value);
	if (clean.length > TEMPLATE_LIMITS.value) return ["too_long", null];
	return [null, { field, value: clean }];
}

/** The template as the page shows it: each edited section's text replaced, the notes on the next steps added. */
export function applyEdits(template: InvestigationTemplate, edits: TemplateEdits): ResolvedTemplate {
	const text = (field: EditableField, fallback: string) => (edits[field]?.value ? edits[field]!.value : fallback);
	return {
		...template,
		what: { text: text("what", template.what.text) },
		why: { ...template.why, text: text("why", template.why.text) },
		how: { ...template.how, text: text("how", template.how.text) },
		harden: edits.harden?.value ? { items: hardenLines(edits.harden.value).map((line) => ({ text: line })) } : template.harden,
		notes: { expected: edits.expected?.value || null, notExpected: edits.not_expected?.value || null },
		edited: edits,
	};
}

/** The text an edit form starts from: the current edit, or the generated text. */
export function editStartingText(template: InvestigationTemplate, edits: TemplateEdits, field: EditableField): string {
	if (edits[field]?.value) return edits[field]!.value;
	switch (field) {
		case "what":
			return template.what.text;
		case "why":
			return template.why.text;
		case "how":
			return template.how.text;
		case "harden":
			return template.harden.items.map((item) => item.text).join("\n");
		default:
			return "";
	}
}

// ---------------------------------------------------------------- helpers the builders share

/** Entities with blanks dropped and duplicates (same kind and value) removed, capped. */
export function uniqueEntities(list: (Entity | null | undefined | false)[]): Entity[] {
	const seen = new Set<string>();
	const out: Entity[] = [];
	for (const e of list) {
		if (!e || !e.value || !String(e.value).trim()) continue;
		const value = String(e.value).trim().slice(0, 200);
		const key = `${e.kind}\u0000${value}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ ...e, value });
		if (out.length >= TEMPLATE_LIMITS.entities) break;
	}
	return out;
}

/** Steps without duplicates (by key and target), capped. */
export function uniqueSteps(list: (NextStep | null | undefined | false)[]): NextStep[] {
	const seen = new Set<string>();
	const out: NextStep[] = [];
	for (const s of list) {
		if (!s) continue;
		const key = `${s.key}\u0000${s.href ?? ""}\u0000${s.inline ? JSON.stringify(s.inline) : ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(s);
		if (out.length >= TEMPLATE_LIMITS.steps) break;
	}
	return out;
}

/** The earliest and latest of some times (ISO strings; unreadable ones ignored). */
export function timeSpan(times: (string | null | undefined)[]): { firstSeen: string | null; lastSeen: string | null } {
	let first: number | null = null;
	let last: number | null = null;
	for (const t of times) {
		if (!t) continue;
		const at = Date.parse(t);
		if (Number.isNaN(at)) continue;
		if (first === null || at < first) first = at;
		if (last === null || at > last) last = at;
	}
	return { firstSeen: first === null ? null : new Date(first).toISOString(), lastSeen: last === null ? null : new Date(last).toISOString() };
}

/** An internal path a record carries (an alert's link): only same-site paths, never another origin. */
export function internalPath(link: string | null | undefined): string | null {
	if (!link || typeof link !== "string") return null;
	if (!link.startsWith("/") || link.startsWith("//") || link.includes("\\")) return null;
	return link.slice(0, 2000);
}
