import getMessage from "@/constants/messages";
import templatesJson from "./templates.json";
import { parseRuleInput, type DetectionRuleFields } from "./parse";

// SHIELD: ready-made detections. The library is data (templates.json): each
// entry is a rule definition, its actions, schedule and cooldown, and its
// name and description come from messages by key. A template is never on by
// itself; enabling one creates a rule from it, which is then the
// organisation's to change. Every template is parsed like a request, so one
// that no longer validates is a failing test, not a broken rule.

/**
 * What a template may need beyond its signals: an alert kind or event that
 * some producer must raise for it ever to match. Listed here while no
 * producer on this deployment raises it yet; remove the entry when one does.
 */
// SHIELD: enforcement coverage — collector.tamper is raised when coding-agent
// hooks are removed from a computer (collector/coverage-store.ts).
export const NOT_YET_EMITTED: ReadonlySet<string> = new Set<string>();

export type DetectionTemplate = DetectionRuleFields & {
	key: string;
	/** Something the template needs that this deployment does not emit yet; it cannot be enabled. */
	requires: string | null;
	available: boolean;
};

const KEY = /^[a-z0-9-]{1,64}$/;

export const isTemplateKey = (v: unknown): v is string => typeof v === "string" && KEY.test(v);

/** Every template, parsed. One that does not parse throws: templates are ours. */
export function detectionTemplates(): DetectionTemplate[] {
	const m = getMessage();
	return (templatesJson as Record<string, unknown>[]).map((raw) => {
		const key = String(raw.key);
		const text = m.DETECTION_TEMPLATE_TEXT[key];
		if (!isTemplateKey(key) || !text) throw new Error(`Detection template ${key} has no name.`);
		const [err, fields] = parseRuleInput({
			name: text.name,
			description: text.description,
			severity: raw.severity,
			enabled: false,
			definition: raw.definition,
			actions: raw.actions,
			scheduleMinutes: raw.scheduleMinutes,
			cooldownMinutes: raw.cooldownMinutes,
		});
		if (err || !fields) throw new Error(`Detection template ${key} is not valid: ${err?.code} ${err?.path || ""}`);
		const requires = typeof raw.requires === "string" ? raw.requires : null;
		return { key, ...fields, requires, available: !requires || !NOT_YET_EMITTED.has(requires) };
	});
}

export function detectionTemplate(key: string): DetectionTemplate | undefined {
	return detectionTemplates().find((t) => t.key === key);
}
