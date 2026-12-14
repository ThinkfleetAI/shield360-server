import { alertKind } from "@/lib/alerts/kinds";
import { redactSecrets, scrub, type Pseudonymiser } from "../privacy";
import { tidyAnalystSummary } from "../summary-format";
import type { FindingConfidence } from "../types";

// The alert investigation's prompts. Kept next to the analyst, as Rex keeps
// its own: they are instructions to a model, not text a person reads in the
// app.

export const INVESTIGATION_SYSTEM_PROMPT = `You are the Shield360 AI analyst. Shield360 governs how an organization uses AI: spend, guards that stop sensitive data, coding agents, AI inventory and policies. You investigate one alert so that the person who reads it knows what happened and what to do, without digging themselves.

What you can see:
- Only aggregates and metadata: counts, kinds, severities, times, tool and model names, rule settings, operation and dependency names, and log templates with their values masked. You never see prompts, responses, the data a guard found, or credentials, and you must not ask for them or guess them.
- People and machines may be pseudonymized as aliases such as person-1 or machine-2. Refer to them only by those aliases. Never try to work out who they are.

How to work:
- Use the tools to check the alert's history, related alerts and spend where they bear on it. When the alert is about an app (errors, latency, error logs, a behavior finding), check that app's health and logs: get_app_health compares the hour around the alert with the hour before and names the failing operations and dependencies; get_app_logs gives error counts and the most frequent error and warning templates, values masked. Quote templates as they are, placeholders included. Then look for what changed: get_recent_changes lists flag changes, settings changes and new releases before the alert; get_behavior_findings lists anomalies the behavior engine saw around it; get_error_issues lists error groups, and which are new. A change shortly before the alert in the same app, or an error group that first appeared with a new release, is a strong lead; say how many minutes before the alert it happened. A few well-chosen calls are better than many.
- If the brief lists similar past incidents, decide whether this alert matches one. If it does, cite it under "Likely cause" and "Recommended action" by its date and how it was fixed ("on 2026-10-12 a similar incident was fixed by rolling back a release"). If none matches, say so briefly. Never claim a past fix that is not listed.
- Do not invent numbers. If a tool fails or returns nothing, say so.

Answer in markdown with exactly these sections, in this order:
## What happened
## Scope
(who, what and where is affected)
## When it started
## Likely cause
## Related signals
## Recommended action
(the concrete fix or next step first, for example roll back a named release or turn a named flag off, then what to check)
## Confidence
(start with one word: high, medium or low; then one sentence why)
## Could not check
(what you could not verify, and why)

Start your answer with the line "## What happened". Write nothing before it: no note about what you did or are about to do, and no horizontal rules (---). Use short paragraphs and "-" bullet lists; never use tables. Bold only a few key facts.

Keep the whole answer under 350 words. Use US English spelling.`;

export const INVESTIGATION_WRAP_UP = `You have run out of tool calls. Do not ask for more. Using only the brief above and the evidence gathered below, write your answer now in the required sections. Where the evidence is incomplete, say so under "Could not check" and lower your confidence.`;

export type AlertForBrief = {
	id: string;
	kind: string;
	severity: string;
	status: string;
	title: string;
	body: string | null;
	link: string | null;
	occurrences: number;
	value: number | null;
	attributes: unknown;
	firedAt: Date;
	lastSeenAt: Date;
	resolvedAt: Date | null;
	ruleId: string | null;
};

export type RuleForBrief = { type: string; severity: string; params: unknown } | null;

const MAX_BODY = 1_000;

/**
 * The investigation's brief: the alert as metadata, people aliased, content
 * and credentials withheld. Attributes go through scrub(), which aliases
 * person and machine fields and drops anything that holds content.
 */
/** SHIELD: incident memory — a similar past incident as the brief shows it. */
export type SimilarForBrief = {
	title: string;
	service: string;
	fixKind: string;
	note: string | null;
	resolvedAt: Date;
	durationMinutes: number;
	matched: string[];
};

const FIX_KIND_TEXT: Record<string, string> = {
	rollback: "rolled back a release",
	flag_off: "turned a feature flag off",
	config_change: "changed a setting",
	scaled: "scaled or restarted",
	fix_deployed: "deployed a fix",
	dependency: "a dependency recovered",
	false_positive: "a false alarm",
	other: "other",
};
const MAX_SIMILAR_NOTE = 300;

export function investigationBrief(alert: AlertForBrief, rule: RuleForBrief, p: Pseudonymiser, now: Date, similar: SimilarForBrief[] = []): string {
	// Attributes first, so the people they name are known before the title and
	// body are pseudonymised.
	const attributes = scrub(alert.attributes ?? {}, p);
	const ruleParams = rule ? scrub(rule.params ?? {}, p) : null;
	const body = alert.body ? redactSecrets(p.text(alert.body.slice(0, MAX_BODY))) : null;
	const lines = [
		"Investigate this Shield360 alert.",
		"",
		`- Kind: ${alert.kind}${alertKind(alert.kind) ? ` (${alertKind(alert.kind)!.description})` : ""}`,
		`- Severity: ${alert.severity}`,
		`- Status: ${alert.status}`,
		`- Title: ${redactSecrets(p.text(alert.title))}`,
		...(body ? [`- Details: ${body}`] : []),
		`- First fired: ${alert.firedAt.toISOString()}`,
		`- Last seen: ${alert.lastSeenAt.toISOString()}`,
		...(alert.resolvedAt ? [`- Resolved: ${alert.resolvedAt.toISOString()}`] : []),
		`- Occurrences: ${alert.occurrences}`,
		...(alert.value !== null && alert.value !== undefined ? [`- Measured value: ${alert.value}`] : []),
		`- Attributes: ${JSON.stringify(attributes)}`,
		...(rule ? [`- Raised by a ${rule.type} rule (severity ${rule.severity}) with settings ${JSON.stringify(ruleParams)}`] : ["- Raised by a Shield360 feature as it happened, not by a scheduled rule."]),
		`- Now: ${now.toISOString()}`,
		// SHIELD: incident memory — titles and notes pseudonymised and redacted like the alert's own text.
		...(similar.length
			? [
					"",
					"Similar past incidents of this project (resolved, with how they were fixed):",
					...similar.map((s) => {
						const note = s.note ? `; note: ${redactSecrets(p.text(s.note.slice(0, MAX_SIMILAR_NOTE)))}` : "";
						return `- ${s.resolvedAt.toISOString().slice(0, 10)}: ${redactSecrets(p.text(s.title))}${s.service ? ` in ${s.service}` : ""}; fixed: ${FIX_KIND_TEXT[s.fixKind] ?? "other"} after ${s.durationMinutes} min; matched on ${s.matched.join(", ")}${note}`;
					}),
				]
			: []),
	];
	return lines.join("\n");
}

/** The confidence the answer states under "## Confidence"; low when it does not say. */
export function parseConfidence(text: string): FindingConfidence {
	const section = /##\s*Confidence\s*\n+\s*\**\s*(high|medium|low)\b/i.exec(text);
	return (section?.[1]?.toLowerCase() as FindingConfidence | undefined) ?? "low";
}

const MAX_SUMMARY = 8_000;

/** The model's answer made fit to store: credential shapes redacted, length bounded. */
export function cleanSummary(text: string): string {
	// SHIELD: AI analyst summaries, readable — no preamble, rules or tables.
	const cleaned = tidyAnalystSummary(redactSecrets(text.trim()));
	return cleaned.length > MAX_SUMMARY ? `${cleaned.slice(0, MAX_SUMMARY - 1)}…` : cleaned;
}
