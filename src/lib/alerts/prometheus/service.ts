import getMessage from "@/constants/messages";
import { AlertError, type AlertScope } from "@/lib/alerts/scope";
import { createRule, listRules } from "@/lib/alerts/service";
import { PROM_FILE_MAX_RULES, previewRuleFile, toPreview, toPromRuleFile } from "./rule-file";
import type { PromImportResult, PromPreview } from "./shared";

// SHIELD: alerts as code — Prometheus rule files for the caller's project.
// Import re-reads the file on the server and creates only the rules the
// caller picked that map; it never trusts a mapping sent by the browser. Each
// rule goes through createRule, so the same checks, limits and scope apply as
// to a rule added in the form.

export function previewPrometheusRules(text: unknown): PromPreview {
	const [err, entries] = previewRuleFile(text);
	if (err || !entries) throw new AlertError(err || getMessage().PROM_FILE_INVALID(getMessage().PROM_FILE_EMPTY), 400);
	return toPreview(entries);
}

/** { yaml, indexes } from the import request, or a 400. */
export function parseImportBody(body: unknown): { yaml: string; indexes: number[] } {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new AlertError(m.PROM_IMPORT_INVALID_BODY, 400);
	const { yaml, indexes } = body as Record<string, unknown>;
	if (typeof yaml !== "string" || !Array.isArray(indexes) || !indexes.length || indexes.length > PROM_FILE_MAX_RULES) throw new AlertError(m.PROM_IMPORT_INVALID_BODY, 400);
	if (!indexes.every((i) => typeof i === "number" && Number.isInteger(i) && i >= 0 && i < PROM_FILE_MAX_RULES)) throw new AlertError(m.PROM_IMPORT_INVALID_BODY, 400);
	return { yaml, indexes: Array.from(new Set(indexes as number[])).sort((a, b) => a - b) };
}

export async function importPrometheusRules(scope: AlertScope, body: unknown): Promise<PromImportResult> {
	const m = getMessage();
	const { yaml, indexes } = parseImportBody(body);
	const [err, entries] = previewRuleFile(yaml);
	if (err || !entries) throw new AlertError(err || m.PROM_IMPORT_INVALID_BODY, 400);
	const result: PromImportResult = { created: [], failed: [] };
	for (const index of indexes) {
		const entry = entries[index];
		if (!entry) {
			result.failed.push({ index, alert: "", reason: m.PROM_IMPORT_NO_SUCH_RULE });
			continue;
		}
		if (!entry.ok || !entry.body) {
			result.failed.push({ index, alert: entry.alert, reason: entry.reason || m.PROM_REASON_SHAPE });
			continue;
		}
		try {
			const rule = await createRule(scope, { ...entry.body, channelIds: [] });
			result.created.push({ index, id: rule.id, name: rule.name });
		} catch (e) {
			// A limit or check on save (the span rule cap, say) fails this rule only; anything else stops the import.
			if (!(e instanceof AlertError) || e.status !== 400) throw e;
			result.failed.push({ index, alert: entry.alert, reason: e.message });
		}
	}
	return result;
}

/** The project's rules as a Prometheus rule file, and a file name for it. */
export async function exportPrometheusRules(scope: AlertScope, now = new Date()): Promise<{ filename: string; yaml: string }> {
	const rules = await listRules(scope);
	const { yaml } = toPromRuleFile(rules, "shield360", now);
	return { filename: `shield360-alert-rules-${now.toISOString().slice(0, 10)}.yaml`, yaml };
}
