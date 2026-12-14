"use client";

// SHIELD: model testing — one register of a system: its records as a table,
// the form to add or change one, delete, and the CSV/JSON export. Drift
// measurements add the PSI calculator to the form; complaints add an import.

import { useRef, useState } from "react";
import { Download, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/(playground)/compliance/parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import { column, parseCsv } from "@/lib/platform/governance/model-testing/csv";
import {
	CHANGE_KINDS,
	COMPLAINT_CATEGORIES,
	COMPLAINT_OUTCOMES,
	LIMITS,
	REGULATORY_ACTION_TYPES,
	REGULATORY_STATUSES,
	REVIEW_CONCLUSIONS,
	REVIEW_LAWS,
	type Register,
} from "@/lib/platform/governance/model-testing/types";
import { API, call, download, readText } from "./api";
import DriftCalculator, { type DriftBins } from "./drift-calculator";
import { Badge, FieldGrid, ROW, TABLE, TD, TH, optionLabel, type FieldDef, type FindingOption, type Values } from "./fields";

type Rec = Record<string, any> & { id: string };
type Column = { name: string; render?: (r: Rec) => React.ReactNode };
type Config = { fields: FieldDef[]; columns: Column[]; defaults: () => Values; title: (n: number) => string; empty: string; canDelete?: (r: Rec) => boolean };

const today = () => new Date().toISOString().slice(0, 10);
const LEVEL_TONE = { stable: "good", watch: "warn", act: "bad" } as const;

function configs(): Record<Exclude<Register, "validations">, Config> {
	const m = getMessage();
	return {
		monitoring: {
			title: m.MODEL_TESTING_MONITORING_TITLE,
			empty: m.MODEL_TESTING_MONITORING_EMPTY,
			defaults: () => ({ measuredOn: today(), variable: "", baselineLabel: "", currentLabel: "", warnAt: 0.1, actAt: 0.25, notes: "" }),
			fields: [
				{ name: "measuredOn", kind: "day", required: true },
				{ name: "variable", kind: "text", required: true },
				{ name: "baselineLabel", kind: "text" },
				{ name: "currentLabel", kind: "text" },
				{ name: "warnAt", kind: "number" },
				{ name: "actAt", kind: "number" },
				{ name: "notes", kind: "textarea" },
			],
			columns: [
				{ name: "measuredOn" },
				{ name: "variable" },
				{ name: "value", render: (r) => <span className="tabular-nums">{Number(r.value).toFixed(4)}</span> },
				{ name: "level", render: (r) => <Badge tone={LEVEL_TONE[r.level as keyof typeof LEVEL_TONE] ?? "neutral"}>{optionLabel("level", r.level)}</Badge> },
				{ name: "thresholds", render: (r) => <span className="tabular-nums">{`${r.warnAt} / ${r.actAt}`}</span> },
				{ name: "notes" },
			],
		},
		"material-changes": {
			title: m.MODEL_TESTING_CHANGES_TITLE,
			empty: m.MODEL_TESTING_CHANGES_EMPTY,
			defaults: () => ({ changedOn: today(), kinds: [], description: "", revalidateBy: null }),
			fields: [
				{ name: "changedOn", kind: "day", required: true },
				{ name: "revalidateBy", kind: "day", optional: true, hint: m.MODEL_TESTING_REVALIDATE_HINT },
				{ name: "kinds", kind: "multi", options: CHANGE_KINDS, required: true },
				{ name: "description", kind: "textarea", required: true },
			],
			columns: [
				{ name: "changedOn" },
				{ name: "kinds", render: (r) => (r.kinds as string[]).map((k) => optionLabel("kinds", k)).join(", ") },
				{ name: "description" },
				{ name: "revalidateBy" },
				{ name: "resolved", render: (r) => (r.resolvedAt ? <Badge tone="good">{m.MODEL_TESTING_RESOLVED}</Badge> : <Badge tone="warn">{m.MODEL_TESTING_OPEN}</Badge>) },
			],
			canDelete: (r) => !r.resolvedAt,
		},
		"compliance-reviews": {
			title: m.MODEL_TESTING_REVIEWS_TITLE,
			empty: m.MODEL_TESTING_REVIEWS_EMPTY,
			defaults: () => ({ reviewedOn: today(), reviewer: "", laws: [], lawsOther: "", conclusion: null, notes: "", findingIds: [] }),
			fields: [
				{ name: "reviewedOn", kind: "day", required: true },
				{ name: "reviewer", kind: "text", required: true, hint: m.MODEL_TESTING_REVIEWER_HINT },
				{ name: "laws", kind: "multi", options: REVIEW_LAWS, required: true },
				{ name: "lawsOther", kind: "text" },
				{ name: "conclusion", kind: "select", options: REVIEW_CONCLUSIONS, required: true },
				{ name: "notes", kind: "textarea" },
				{ name: "findingIds", kind: "findings", wide: true },
			],
			columns: [
				{ name: "reviewedOn" },
				{ name: "reviewer" },
				{ name: "laws", render: (r) => [...(r.laws as string[]).map((l) => optionLabel("laws", l)), r.lawsOther].filter(Boolean).join(", ") },
				{ name: "conclusion", render: (r) => <Badge tone={r.conclusion === "issues_open" ? "bad" : r.conclusion === "inconclusive" ? "warn" : "good"}>{optionLabel("conclusion", r.conclusion)}</Badge> },
				{ name: "findingIds", render: (r) => (r.findingIds as string[]).length || "—" },
			],
		},
		"regulatory-actions": {
			title: m.MODEL_TESTING_ACTIONS_TITLE,
			empty: m.MODEL_TESTING_ACTIONS_EMPTY,
			defaults: () => ({ actionType: null, jurisdiction: "", openedOn: today(), closedOn: null, status: "open", reference: "", summary: "" }),
			fields: [
				{ name: "actionType", kind: "select", options: REGULATORY_ACTION_TYPES, required: true },
				{ name: "jurisdiction", kind: "text", required: true },
				{ name: "openedOn", kind: "day", required: true },
				{ name: "closedOn", kind: "day", optional: true },
				{ name: "status", kind: "select", options: REGULATORY_STATUSES },
				{ name: "reference", kind: "text" },
				{ name: "summary", kind: "textarea" },
			],
			columns: [
				{ name: "actionType", render: (r) => optionLabel("actionType", r.actionType) },
				{ name: "jurisdiction" },
				{ name: "openedOn" },
				{ name: "closedOn", render: (r) => r.closedOn || "—" },
				{ name: "status", render: (r) => <Badge tone={r.status === "open" ? "warn" : "neutral"}>{optionLabel("status", r.status)}</Badge> },
				{ name: "summary" },
			],
		},
		complaints: {
			title: m.MODEL_TESTING_COMPLAINTS_TITLE,
			empty: m.MODEL_TESTING_COMPLAINTS_EMPTY,
			defaults: () => ({ externalRef: "", receivedOn: today(), category: null, outcome: "pending", remediation: "", resolvedOn: null }),
			fields: [
				{ name: "externalRef", kind: "text", required: true, hint: m.MODEL_TESTING_EXTERNAL_REF_HINT },
				{ name: "receivedOn", kind: "day", required: true },
				{ name: "category", kind: "select", options: COMPLAINT_CATEGORIES, required: true },
				{ name: "outcome", kind: "select", options: COMPLAINT_OUTCOMES },
				{ name: "resolvedOn", kind: "day", optional: true },
				{ name: "remediation", kind: "textarea", hint: m.MODEL_TESTING_REMEDIATION_HINT },
			],
			columns: [
				{ name: "externalRef" },
				{ name: "receivedOn" },
				{ name: "category", render: (r) => optionLabel("category", r.category) },
				{ name: "outcome", render: (r) => <Badge tone={r.outcome === "pending" ? "warn" : r.outcome === "upheld" || r.outcome === "partially_upheld" ? "bad" : "neutral"}>{optionLabel("outcome", r.outcome)}</Badge> },
				{ name: "remediation" },
			],
		},
	};
}

/** What a form sends: a new record leaves out what is unset; a change sends null to clear a value. */
export function body(values: Values, change: boolean): Values {
	const out: Values = {};
	for (const [k, v] of Object.entries(values)) if (v !== undefined && (change || v !== null)) out[k] = v;
	return out;
}

/** Complaint rows from a CSV with columns external_ref, received_on, category, outcome?, remediation?, resolved_on?. */
function complaintRows(text: string): Values[] {
	const table = parseCsv(text, LIMITS.importRows + 1);
	const get = (h: string) => column(table, h);
	const refs = get("external_ref");
	const received = get("received_on");
	const category = get("category");
	const outcome = get("outcome");
	const remediation = get("remediation");
	const resolved = get("resolved_on");
	return refs.map((ref, i) => {
		const row: Values = { externalRef: ref, receivedOn: received[i] ?? "", category: (category[i] ?? "").toLowerCase() };
		if (outcome[i]) row.outcome = outcome[i].toLowerCase();
		if (remediation[i]) row.remediation = remediation[i];
		if (resolved[i]) row.resolvedOn = resolved[i];
		return row;
	});
}

export default function RegisterPanel({
	register,
	assetKey,
	assetName,
	records,
	canManage,
	findings,
	onChanged,
}: {
	register: Exclude<Register, "validations">;
	assetKey: string;
	assetName: string;
	records: Rec[];
	canManage: boolean;
	findings: FindingOption[];
	onChanged: () => void;
}) {
	const m = getMessage();
	const config = configs()[register];
	const [editing, setEditing] = useState<{ id: string | null; values: Values } | null>(null);
	const [bins, setBins] = useState<DriftBins | null>(null);
	const [busy, setBusy] = useState(false);
	const fileRef = useRef<HTMLInputElement>(null);
	const toastId = `model-testing-${register}`;

	const save = async () => {
		if (!editing) return;
		setBusy(true);
		const values = body(editing.values, !!editing.id);
		const result = editing.id
			? await call(`PATCH`, `${API}/${register}/${editing.id}`, values)
			: await call(`POST`, `${API}/${register}`, { ...values, assetKey, assetName, ...(register === "monitoring" && bins ? bins : {}) });
		setBusy(false);
		if (!result.ok) return void toast.error(result.err, { id: toastId });
		toast.success(m.MODEL_TESTING_SAVED, { id: toastId });
		setEditing(null);
		setBins(null);
		onChanged();
	};

	const remove = async (id: string) => {
		if (!window.confirm(m.MODEL_TESTING_DELETE_CONFIRM)) return;
		const result = await call("DELETE", `${API}/${register}/${id}`);
		if (!result.ok) return void toast.error(result.err, { id: toastId });
		toast.success(m.MODEL_TESTING_DELETED, { id: toastId });
		onChanged();
	};

	const importFile = async (file: File | undefined) => {
		if (!file) return;
		const rows = complaintRows(await readText(file).catch(() => ""));
		if (fileRef.current) fileRef.current.value = "";
		if (!rows.length) return void toast.error(m.MODEL_TESTING_IMPORT_EMPTY, { id: toastId });
		const result = await call<{ created: number; skipped: number }>("POST", `${API}/complaints`, { assetKey, assetName, rows });
		if (!result.ok) return void toast.error(result.err, { id: toastId });
		toast.success(m.MODEL_TESTING_IMPORTED(result.data.created, result.data.skipped), { id: toastId });
		onChanged();
	};

	const exportAs = async (format: "csv" | "json") => {
		const ok = await download(`${API}/${register}/export?format=${format}&asset=${encodeURIComponent(assetKey)}`, `shield360-model-${register}.${format}`);
		if (!ok) toast.error(m.MODEL_TESTING_EXPORT_FAILED, { id: toastId });
	};

	const actions = (
		<div className="flex flex-wrap items-center gap-2">
			<Button size="sm" variant="outline" onClick={() => exportAs("csv")}>
				<Download className="mr-1.5 h-3.5 w-3.5" />
				{m.MODEL_TESTING_EXPORT_CSV}
			</Button>
			<Button size="sm" variant="outline" onClick={() => exportAs("json")}>
				<Download className="mr-1.5 h-3.5 w-3.5" />
				{m.MODEL_TESTING_EXPORT_JSON}
			</Button>
			{canManage ? (
				<DemoReadOnly>
					{register === "complaints" ? (
						<>
							<input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => importFile(e.target.files?.[0])} />
							<Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} title={m.MODEL_TESTING_IMPORT_HINT}>
								<Upload className="mr-1.5 h-3.5 w-3.5" />
								{m.MODEL_TESTING_IMPORT}
							</Button>
						</>
					) : null}
					<Button size="sm" onClick={() => setEditing({ id: null, values: config.defaults() })} disabled={!!editing}>
						<Plus className="mr-1.5 h-3.5 w-3.5" />
						{m.MODEL_TESTING_ADD}
					</Button>
				</DemoReadOnly>
			) : null}
		</div>
	);

	return (
		<Panel title={config.title(records.length)} actions={actions}>
			{editing ? (
				<div className="mb-4 flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-700" data-testid={`mt-form-${register}`}>
					<FieldGrid defs={config.fields} values={editing.values} onChange={(name, value) => setEditing((e) => (e ? { ...e, values: { ...e.values, [name]: value } } : e))} findings={findings} />
					{register === "monitoring" && !editing.id ? <DriftCalculator warnAt={Number(editing.values.warnAt ?? 0.1)} actAt={Number(editing.values.actAt ?? 0.25)} onChange={setBins} /> : null}
					<div className="flex gap-2">
						<Button size="sm" onClick={save} disabled={busy || (register === "monitoring" && !editing.id && !bins)}>
							{busy ? m.MODEL_TESTING_SAVING : m.MODEL_TESTING_SAVE}
						</Button>
						<Button
							size="sm"
							variant="outline"
							onClick={() => {
								setEditing(null);
								setBins(null);
							}}
						>
							{m.MODEL_TESTING_CANCEL}
						</Button>
					</div>
				</div>
			) : null}
			{!records.length ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{config.empty}</p>
			) : (
				<div className="overflow-x-auto">
					<table className={TABLE}>
						<thead>
							<tr>
								{config.columns.map((c) => (
									<th key={c.name} className={TH}>
										{m.MODEL_TESTING_FIELD_LABELS[c.name] || c.name}
									</th>
								))}
								{canManage ? <th className={TH} /> : null}
							</tr>
						</thead>
						<tbody>
							{records.map((r) => (
								<tr key={r.id} className={ROW}>
									{config.columns.map((c) => (
										<td key={c.name} className={`${TD} max-w-xs wrap-break-word`}>
											{c.render ? c.render(r) : String(r[c.name] ?? "") || "—"}
										</td>
									))}
									{canManage ? (
										<td className={`${TD} whitespace-nowrap text-right`}>
											<DemoReadOnly>
												<Button size="sm" variant="ghost" aria-label={m.MODEL_TESTING_EDIT} onClick={() => setEditing({ id: r.id, values: Object.fromEntries(config.fields.map((f) => [f.name, r[f.name]])) })}>
													<Pencil className="h-3.5 w-3.5" />
												</Button>
												{!config.canDelete || config.canDelete(r) ? (
													<Button size="sm" variant="ghost" aria-label={m.MODEL_TESTING_DELETE} onClick={() => remove(r.id)}>
														<Trash2 className="h-3.5 w-3.5" />
													</Button>
												) : null}
											</DemoReadOnly>
										</td>
									) : null}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</Panel>
	);
}
