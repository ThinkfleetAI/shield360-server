// SHIELD: Wazuh — what one Shield360 event looks like on the Wazuh side, and
// the rules file that turns those events into Wazuh alerts.
//
// Pure and client-safe: the settings screen offers the rules file as a
// download, and the sender builds each event with the same field names, so
// the rules and the events cannot disagree. Written for Shield360; no Wazuh
// ruleset content is copied.
//
// Events reach analysisd through the manager API's POST /events, which files
// them under the location `API-Webhook`. Wazuh's built-in JSON decoder turns
// the object into dotted fields (`shield360.severity`), which the rules match.

import { SIEM_CATEGORIES, type SecurityEvent, type SiemSeverity } from "@/lib/platform/siem/types";

/** The location the manager API files ingested events under. */
export const WAZUH_API_LOCATION = "API-Webhook";
/** The value every Shield360 event carries in `shield360.source`, which the base rule keys on. */
export const WAZUH_SOURCE = "shield360";
/** analysisd reads events up to 64 KiB; the OCSF body is dropped from any event that would not fit. */
export const WAZUH_MAX_EVENT_BYTES = 60_000;

/** The first rule ID. Wazuh leaves 100000-120000 for local rules; the block runs to FIRST_RULE_ID + 99. */
export const WAZUH_FIRST_RULE_ID = 110300;

/** Wazuh alert levels for Shield360 severities: 3 is logged, 12 is Wazuh's usual email threshold. */
export const WAZUH_LEVELS: Record<SiemSeverity, number> = { informational: 3, low: 5, medium: 8, high: 12 };
const SEVERITY_ORDER: SiemSeverity[] = ["low", "medium", "high"];

/** One event as Wazuh receives it. */
export type WazuhEvent = {
	shield360: {
		source: typeof WAZUH_SOURCE;
		id: string;
		category: string;
		kind: string;
		severity: SiemSeverity;
		level: number;
		summary: string;
		time: string;
		organisation_id: string;
		project_id?: string;
		environment?: string;
		host?: string;
		user?: string;
		ocsf_class?: string;
		ocsf_type?: string;
	};
	ocsf?: SecurityEvent["ocsf"];
};

const byteLength = (s: string) => new TextEncoder().encode(s).length;

/** One event as the string POST /events takes. The OCSF body rides along when it fits. */
export function wazuhEventString(event: SecurityEvent): string {
	const head: WazuhEvent = {
		shield360: {
			source: WAZUH_SOURCE,
			id: event.id,
			category: event.category,
			kind: event.kind,
			severity: event.severity,
			level: WAZUH_LEVELS[event.severity] ?? WAZUH_LEVELS.informational,
			summary: event.summary,
			time: event.time,
			organisation_id: event.organisationId,
			...(event.projectId ? { project_id: event.projectId } : {}),
			...(event.environment ? { environment: event.environment } : {}),
			...(event.host ? { host: event.host } : {}),
			...(event.user ? { user: event.user } : {}),
			...(event.ocsf?.class_name ? { ocsf_class: event.ocsf.class_name } : {}),
			...(event.ocsf?.type_name ? { ocsf_type: event.ocsf.type_name } : {}),
		},
	};
	const full = JSON.stringify({ ...head, ocsf: event.ocsf });
	if (byteLength(full) <= WAZUH_MAX_EVENT_BYTES) return full;
	const bare = JSON.stringify(head);
	if (byteLength(bare) <= WAZUH_MAX_EVENT_BYTES) return bare;
	// A summary long enough to overflow on its own is cut, never the event dropped.
	return JSON.stringify({ shield360: { ...head.shield360, summary: head.shield360.summary.slice(0, 2000) } });
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const words = (category: string) => category.replace(/_/g, " ");

/** The rule ID for a category (and, below it, a severity). Stable as long as SIEM_CATEGORIES only grows at its end. */
export function wazuhRuleId(category: string, severity?: SiemSeverity): number | null {
	const index = (SIEM_CATEGORIES as readonly string[]).indexOf(category);
	if (index < 0) return null;
	const categoryId = WAZUH_FIRST_RULE_ID + 1 + index;
	if (!severity || severity === "informational") return categoryId;
	return WAZUH_FIRST_RULE_ID + 20 + index * SEVERITY_ORDER.length + SEVERITY_ORDER.indexOf(severity);
}

/**
 * The rules file: one base rule for every Shield360 event, one per category
 * (group `shield360_<category>`), and below each a rule per severity that
 * raises the level. A test event from the settings screen has its own rule.
 */
export function wazuhRulesXml(options: { generatedAt?: string } = {}): string {
	const base = WAZUH_FIRST_RULE_ID;
	const lines: string[] = [
		"<!--",
		"  Shield360 rules for Wazuh.",
		"  Copy to /var/ossec/etc/rules/shield360_rules.xml on the Wazuh manager and restart it.",
		`  Rule IDs ${base}-${base + 99}; change WAZUH_FIRST_RULE_ID in Shield360 or renumber here if they clash with your own rules.`,
		...(options.generatedAt ? [`  Generated ${xml(options.generatedAt)}.`] : []),
		"-->",
		'<group name="shield360,">',
		`  <rule id="${base}" level="${WAZUH_LEVELS.informational}">`,
		"    <decoded_as>json</decoded_as>",
		`    <location>${WAZUH_API_LOCATION}</location>`,
		`    <field name="shield360.source">^${WAZUH_SOURCE}$</field>`,
		"    <description>Shield360: $(shield360.summary)</description>",
		"    <options>no_full_log</options>",
		"  </rule>",
		"",
		`  <rule id="${base + 99}" level="${WAZUH_LEVELS.informational}">`,
		`    <if_sid>${base}</if_sid>`,
		"    <field name=\"shield360.category\">^test$</field>",
		"    <description>Shield360 test event: the connection from Shield360 works.</description>",
		"    <group>shield360_test,</group>",
		"  </rule>",
	];
	for (const category of SIEM_CATEGORIES) {
		const id = wazuhRuleId(category)!;
		lines.push(
			"",
			`  <rule id="${id}" level="${WAZUH_LEVELS.informational}">`,
			`    <if_sid>${base}</if_sid>`,
			`    <field name="shield360.category">^${category}$</field>`,
			`    <description>Shield360 ${xml(words(category))}: $(shield360.summary)</description>`,
			`    <group>shield360_${category},</group>`,
			"  </rule>",
		);
		for (const severity of SEVERITY_ORDER) {
			lines.push(
				`  <rule id="${wazuhRuleId(category, severity)}" level="${WAZUH_LEVELS[severity]}">`,
				`    <if_sid>${id}</if_sid>`,
				`    <field name="shield360.severity">^${severity}$</field>`,
				`    <description>Shield360 ${xml(words(category))} (${severity}): $(shield360.summary)</description>`,
				`    <group>shield360_${category},shield360_${severity},</group>`,
				"  </rule>",
			);
		}
	}
	lines.push("</group>", "");
	return lines.join("\n");
}
