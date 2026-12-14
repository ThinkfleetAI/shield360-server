// SHIELD: model testing and oversight — each register as CSV or JSON. Pure.
//
// CSV is one row per record with the fields the screen shows (lists joined
// with "; "); JSON carries every record in full, the unfair discrimination
// test's per-group measures and the drift bins included. Text cells that
// a spreadsheet would read as a formula are neutralised (csvField).

import getMessage from "@/constants/messages";
import type { Register, RegisterView } from "./types";

type Cell = string | number | null | undefined;

/** One CSV field: a leading = + - @ tab or CR is prefixed with ' so a spreadsheet never runs it. */
export function csvField(cell: Cell): string {
	if (cell === null || cell === undefined) return "";
	if (typeof cell === "number") return Number.isFinite(cell) ? String(cell) : "";
	const text = /^[=+\-@\t\r]/.test(cell) ? `'${cell}` : cell;
	return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** With a byte-order mark, so Excel reads the file as UTF-8. */
const toCsv = (rows: Cell[][]) => "\uFEFF" + rows.map((row) => row.map(csvField).join(",")).join("\r\n") + "\r\n";

export const EXPORT_FORMATS = ["csv", "json"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export const isExportFormat = (value: unknown): value is ExportFormat => typeof value === "string" && (EXPORT_FORMATS as readonly string[]).includes(value);

const list = (values: string[] | null | undefined) => (values ?? []).join("; ");
const yes = (value: boolean) => (value ? "yes" : "no");

const ROWS: { [K in Register]: (r: RegisterView[K]) => Cell[] } = {
	validations: (v) => [
		v.id,
		v.assetKey,
		v.assetName,
		v.validatedOn,
		v.kind,
		v.method,
		v.performedBy,
		yes(v.independent),
		list(v.scope),
		v.scopeOther,
		v.methodology,
		v.results,
		yes(v.materialDifferences),
		v.materialDifferencesNotes,
		v.decision ?? "",
		v.decisionNotes,
		list(v.findingIds),
		list(v.attachments.map((a) => (a.location ? `${a.name} (${a.location})` : a.name))),
		v.discrimination?.result.reference ?? "",
		v.discrimination ? list(v.discrimination.result.groups.map((g) => `${g.group}: rate ${g.rate}, AIR ${g.air ?? "n/a"}${g.smd !== null ? `, SMD ${g.smd}` : ""}`)) : "",
		v.discrimination ? list(v.discrimination.result.flagged) : "",
		v.proxy ? list(v.proxy.variables) : "",
		v.proxy?.method ?? "",
		v.proxy?.findings ?? "",
		v.proxy?.action ?? "",
		v.status,
		v.submittedAt ?? "",
		v.signedOffByUserId ?? "",
		v.signedOffAt ?? "",
		v.createdAt,
		v.updatedAt,
	],
	monitoring: (e) => [e.id, e.assetKey, e.assetName, e.measuredOn, e.metric, e.variable, e.value, e.warnAt, e.actAt, e.level, e.baselineLabel, e.currentLabel, e.bins.length, e.notes, e.createdAt],
	"material-changes": (c) => [c.id, c.assetKey, c.assetName, c.changedOn, list(c.kinds), c.description, c.revalidateBy, c.resolvedByValidationId ?? "", c.resolvedAt ?? "", c.createdAt],
	"compliance-reviews": (r) => [r.id, r.assetKey, r.assetName, r.reviewedOn, r.reviewer, list(r.laws), r.lawsOther, r.conclusion, r.notes, list(r.findingIds), r.createdAt, r.updatedAt],
	"regulatory-actions": (a) => [a.id, a.assetKey, a.assetName, a.actionType, a.jurisdiction, a.openedOn, a.closedOn ?? "", a.status, a.reference, a.summary, a.createdAt, a.updatedAt],
	complaints: (c) => [c.id, c.assetKey, c.assetName, c.externalRef, c.receivedOn, c.category, c.outcome, c.remediation, c.resolvedOn ?? "", c.createdAt, c.updatedAt],
};

export function registerCsv<K extends Register>(register: K, records: RegisterView[K][]): string {
	const headers = getMessage().MODEL_TESTING_CSV_HEADERS[register] as Cell[];
	return toCsv([headers, ...records.map((r) => ROWS[register](r))]);
}

export function registerJson<K extends Register>(register: K, records: RegisterView[K][], generatedAt: Date, assetKey: string | null): string {
	return `${JSON.stringify({ schemaVersion: 1, register, generatedAt: generatedAt.toISOString(), assetKey, records }, null, 2)}\n`;
}

export const exportFileName = (register: Register, format: ExportFormat, at: Date) => `shield360-model-${register}_${at.toISOString().slice(0, 10)}.${format}`;
