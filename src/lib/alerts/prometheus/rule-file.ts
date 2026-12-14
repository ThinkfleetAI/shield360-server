import { parseAllDocuments, stringify } from "yaml";
import getMessage from "@/constants/messages";
import { parseRuleInput } from "@/lib/alerts/rules/types";
import type { RuleView } from "@/lib/alerts/shared";
import { mapPromRule, promAlertName, toPromRule, type PromRuleOut, type PromRuleRaw } from "./map";
import type { PromPreview, PromPreviewItem } from "./shared";

// SHIELD: alerts as code — a Prometheus rule file (Prometheus, Alertmanager,
// Grafana Mimir/Loki rulers, Dash0) in and out.
//
//   groups:
//     - name: checkout
//       rules:
//         - alert: CheckoutErrors
//           expr: sum(rate(traces_span_metrics_calls_total{service_name="checkout", status_code="STATUS_CODE_ERROR"}[5m]))
//                 / sum(rate(traces_span_metrics_calls_total{service_name="checkout"}[5m])) > 0.05
//           for: 2m
//           labels: { severity: critical }
//
// The PrometheusRule custom resource (monitoring.coreos.com/v1, spec.groups)
// is read the same way. Parsing is strict and bounded: one YAML document of
// at most PROM_FILE_MAX_BYTES, no anchors or aliases (an alias bomb is
// refused before it expands), no duplicate keys, at most PROM_FILE_MAX_RULES
// rules. Each rule is then mapped on its own (map.ts) and checked by the same
// parser that saves a rule, so the preview says exactly what import creates.

export const PROM_FILE_MAX_BYTES = 256 * 1024;
export const PROM_FILE_MAX_GROUPS = 100;
export const PROM_FILE_MAX_RULES = 200;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** A preview item and, for one that imports, the body createRule takes. */
export type PreviewEntry = PromPreviewItem & { body?: Record<string, unknown> };

const GROUP_FIELDS_NOT_KEPT = ["interval", "limit", "query_offset"];

/** The rule file's groups, or what is wrong with the file. */
function readGroups(text: unknown): [string | null, Obj[] | null] {
	const m = getMessage();
	const bad = (reason: string): [string, null] => [m.PROM_FILE_INVALID(reason), null];
	if (typeof text !== "string" || !text.trim()) return bad(m.PROM_FILE_EMPTY);
	if (Buffer.byteLength(text, "utf8") > PROM_FILE_MAX_BYTES) return bad(m.PROM_FILE_TOO_LARGE(PROM_FILE_MAX_BYTES / 1024));
	let root: unknown;
	try {
		const docs = parseAllDocuments(text, { uniqueKeys: true });
		if (!Array.isArray(docs) || docs.length !== 1) return bad(m.PROM_FILE_ONE_DOCUMENT);
		const [doc] = docs;
		if (doc.errors.length) return bad(m.PROM_FILE_NOT_YAML);
		root = doc.toJS({ maxAliasCount: 0 });
	} catch {
		return bad(m.PROM_FILE_NOT_YAML);
	}
	if (!isObj(root)) return bad(m.PROM_FILE_NO_GROUPS);
	const groups = root.kind === "PrometheusRule" && isObj(root.spec) ? root.spec.groups : root.groups;
	if (!Array.isArray(groups) || !groups.length) return bad(m.PROM_FILE_NO_GROUPS);
	if (groups.length > PROM_FILE_MAX_GROUPS) return bad(m.PROM_FILE_TOO_MANY(PROM_FILE_MAX_RULES));
	let count = 0;
	for (const [i, group] of groups.entries()) {
		if (!isObj(group) || typeof group.name !== "string" || !Array.isArray(group.rules)) return bad(m.PROM_FILE_GROUP(i + 1));
		count += group.rules.length;
		if (count > PROM_FILE_MAX_RULES) return bad(m.PROM_FILE_TOO_MANY(PROM_FILE_MAX_RULES));
	}
	return [null, groups as Obj[]];
}

/** Every rule in the file, each as "will import as …" or "can't import: …". */
export function previewRuleFile(text: unknown): [string | null, PreviewEntry[] | null] {
	const m = getMessage();
	const [err, groups] = readGroups(text);
	if (err || !groups) return [err, null];
	const entries: PreviewEntry[] = [];
	for (const group of groups) {
		const groupName = String(group.name).slice(0, 200);
		const groupNotes = GROUP_FIELDS_NOT_KEPT.filter((f) => group[f] !== undefined).map((f) => m.PROM_NOTE_GROUP_FIELD(f));
		for (const rule of group.rules as unknown[]) {
			const index = entries.length;
			const raw = (isObj(rule) ? rule : {}) as PromRuleRaw;
			const alert = typeof raw.alert === "string" ? raw.alert.slice(0, 200) : typeof raw.record === "string" ? raw.record.slice(0, 200) : "";
			const mapped = isObj(rule) ? mapPromRule(raw, groupNotes) : ({ ok: false, reason: m.PROM_REASON_NO_ALERT } as const);
			if (!mapped.ok) {
				entries.push({ index, group: groupName, alert, ok: false, notes: [], reason: mapped.reason });
				continue;
			}
			// The save path's own check: a mapped rule that would not save is not importable.
			const [inputErr] = parseRuleInput(mapped.body);
			if (inputErr) {
				entries.push({ index, group: groupName, alert, ok: false, notes: [], reason: inputErr });
				continue;
			}
			entries.push({ index, group: groupName, alert, ok: true, name: mapped.name, type: String(mapped.body.type), summary: mapped.summary, notes: mapped.notes, body: mapped.body });
		}
	}
	return [null, entries];
}

/** What the preview route returns: the entries without their bodies. */
export function toPreview(entries: PreviewEntry[]): PromPreview {
	return {
		items: entries.map(({ body: _body, ...item }) => item),
		importable: entries.filter((e) => e.ok).length,
	};
}

/** One line of a YAML comment: no line breaks or control characters a rule name could smuggle in. */
const commentLine = (text: string) => text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").slice(0, 300);

/**
 * The project's rules as a Prometheus rule file. Rules with no Prometheus
 * equivalent are listed, with why, in the comment at the top, never dropped
 * without a word.
 */
export function toPromRuleFile(rules: RuleView[], groupName: string, now = new Date()): { yaml: string; exported: number; skipped: { name: string; reason: string }[] } {
	const m = getMessage();
	const taken = new Set<string>();
	const out: PromRuleOut[] = [];
	const skipped: { name: string; reason: string }[] = [];
	for (const rule of rules) {
		const [reason, prom] = toPromRule(rule);
		if (reason || !prom) {
			skipped.push({ name: rule.name, reason: reason || "" });
			continue;
		}
		out.push({ ...prom, alert: promAlertName(rule.name, taken) });
	}
	const header = [
		m.PROM_EXPORT_HEADER(now.toISOString(), out.length),
		...(skipped.length ? [m.PROM_EXPORT_SKIPPED_TITLE(skipped.length), ...skipped.map((s) => `  - ${s.name}: ${s.reason}`)] : []),
	]
		.map((line) => `# ${commentLine(line)}`)
		.join("\n");
	const body = stringify({ groups: [{ name: groupName, rules: out }] }, { aliasDuplicateObjects: false, lineWidth: 0 });
	return { yaml: `${header}\n${body}`, exported: out.length, skipped };
}
