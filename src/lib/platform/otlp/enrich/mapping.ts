import mappings from "./rules/attribute-mappings.json";

// Vendor attribute names copied to OpenTelemetry GenAI names.
//
// The same rules the collector's shield360enrich processor applies, from the
// same file (assets/ingest/attribute-mappings.json; the copy beside this
// module is checked against it in CI). A group applies when the span carries
// any of its trigger keys; a target the span already has is never overwritten,
// and the source is copied rather than moved.

export type MappingRule = { from: string; to: string };

export type MappingGroup = {
	name: string;
	when_any?: string[];
	span?: MappingRule[];
	resource?: MappingRule[];
};

export const MAPPING_GROUPS: MappingGroup[] = (mappings as { groups: MappingGroup[] }).groups;

/** The attribute maps of one span, as the ClickHouse rows hold them. */
export type AttributeMaps = {
	span: Record<string, string>;
	resource: Record<string, string>;
};

function anyKeyPresent(attrs: Record<string, string>, keys: string[] | undefined): boolean {
	if (!keys || keys.length === 0) return true;
	return keys.some((key) => key in attrs);
}

function copyRules(attrs: Record<string, string>, rules: MappingRule[] | undefined): number {
	let copied = 0;
	for (const rule of rules || []) {
		if (rule.to in attrs) continue;
		if (!(rule.from in attrs)) continue;
		attrs[rule.to] = attrs[rule.from];
		copied += 1;
	}
	return copied;
}

/** Applies the mapping groups in place. Returns how many attributes were added. */
export function applyMappings(maps: AttributeMaps, groups: MappingGroup[] = MAPPING_GROUPS): number {
	let copied = 0;
	for (const group of groups) {
		if (!anyKeyPresent(maps.span, group.when_any)) continue;
		copied += copyRules(maps.span, group.span);
		if (group.resource?.length) copied += copyRules(maps.resource, group.resource);
	}
	return copied;
}

const TOTAL_TOKENS = "gen_ai.usage.total_tokens";
const INPUT_TOKENS = "gen_ai.usage.input_tokens";
const OUTPUT_TOKENS = "gen_ai.usage.output_tokens";

function intOf(value: string | undefined): number {
	const n = Number(value);
	return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

/** Fills gen_ai.usage.total_tokens from the parts when a span has the parts but not the sum. */
export function deriveTotalTokens(span: Record<string, string>): boolean {
	if (TOTAL_TOKENS in span) return false;
	if (!(INPUT_TOKENS in span) && !(OUTPUT_TOKENS in span)) return false;
	span[TOTAL_TOKENS] = String(intOf(span[INPUT_TOKENS]) + intOf(span[OUTPUT_TOKENS]));
	return true;
}
