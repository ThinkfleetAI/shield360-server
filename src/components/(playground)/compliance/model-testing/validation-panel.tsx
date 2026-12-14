"use client";

// SHIELD: model testing — a system's validations and tests (NAIC Exhibit C
// 10, 10a and 11): the list, and one record to fill in, submit and have
// signed off by somebody else. The unfair discrimination test and the proxy
// analysis are part of the record.

import { useCallback, useEffect, useState } from "react";
import { Download, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Panel } from "@/components/(playground)/compliance/parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { DiscriminationInput } from "@/lib/platform/governance/model-testing/discrimination";
import {
	LIMITS,
	VALIDATION_DECISIONS,
	VALIDATION_KINDS,
	VALIDATION_METHODS,
	VALIDATION_SCOPES,
	type Attachment,
	type ProxyAnalysis,
	type ValidationAction,
	type ValidationView,
} from "@/lib/platform/governance/model-testing/types";
import { API, call, download } from "./api";
import DiscriminationCalculator, { DiscriminationTable } from "./discrimination-calculator";
import { Badge, FieldGrid, ROW, TABLE, TD, TH, fieldLabel, optionLabel, type FieldDef, type FindingOption, type Values } from "./fields";
import { body } from "./register-panel";

const TOAST = "model-testing-validations";
const STATUS_TONE = { draft: "neutral", in_review: "warn", signed_off: "good" } as const;

const FIELDS: FieldDef[] = [
	{ name: "validatedOn", kind: "day", required: true },
	{ name: "kind", kind: "select", options: VALIDATION_KINDS, required: true },
	{ name: "method", kind: "select", options: VALIDATION_METHODS, required: true },
	{ name: "performedBy", kind: "text", required: true },
	{ name: "independent", kind: "bool" },
	{ name: "scope", kind: "multi", options: VALIDATION_SCOPES, required: true },
	{ name: "scopeOther", kind: "text" },
	{ name: "methodology", kind: "textarea" },
	{ name: "results", kind: "textarea", required: true },
	{ name: "materialDifferences", kind: "bool" },
	{ name: "materialDifferencesNotes", kind: "textarea" },
	{ name: "decision", kind: "select", options: VALIDATION_DECISIONS, required: true },
	{ name: "decisionNotes", kind: "textarea" },
	{ name: "findingIds", kind: "findings", wide: true },
];

type Detail = { record: ValidationView; nextActions: ValidationAction[]; missing: string[]; canSignOff: boolean; canManage: boolean; names: Record<string, string> };

const today = () => new Date().toISOString().slice(0, 10);
const fresh = (): Values => ({ validatedOn: today(), kind: "periodic", method: "internal", performedBy: "", independent: false, scope: [], scopeOther: "", methodology: "", results: "", materialDifferences: false, materialDifferencesNotes: "", decision: null, decisionNotes: "", findingIds: [] });
const valuesOf = (v: ValidationView): Values => Object.fromEntries(FIELDS.map((f) => [f.name, (v as unknown as Values)[f.name]]));

function Attachments({ value, onChange, disabled }: { value: Attachment[]; onChange: (v: Attachment[]) => void; disabled: boolean }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-1.5">
			<span className="text-xs font-medium text-stone-600 dark:text-stone-300">{fieldLabel("attachments")}</span>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.MODEL_TESTING_ATTACHMENTS_HINT}</p>
			{value.map((a, i) => (
				<div key={i} className="grid grid-cols-1 gap-2 md:grid-cols-[1fr_2fr_auto]">
					<Input aria-label={m.MODEL_TESTING_ATTACHMENT_NAME} placeholder={m.MODEL_TESTING_ATTACHMENT_NAME} value={a.name} disabled={disabled} onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
					<Input aria-label={m.MODEL_TESTING_ATTACHMENT_LOCATION} placeholder={m.MODEL_TESTING_ATTACHMENT_LOCATION} value={a.location} disabled={disabled} onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, location: e.target.value } : x)))} />
					{disabled ? null : (
						<Button size="sm" variant="ghost" aria-label={m.MODEL_TESTING_DELETE} onClick={() => onChange(value.filter((_, j) => j !== i))}>
							<Trash2 className="h-3.5 w-3.5" />
						</Button>
					)}
				</div>
			))}
			{disabled || value.length >= LIMITS.attachments ? null : (
				<Button size="sm" variant="outline" className="self-start" onClick={() => onChange([...value, { name: "", location: "" }])}>
					<Plus className="mr-1.5 h-3.5 w-3.5" />
					{m.MODEL_TESTING_ATTACHMENT_ADD}
				</Button>
			)}
		</div>
	);
}

function Proxy({ value, onChange, disabled }: { value: ProxyAnalysis; onChange: (v: ProxyAnalysis) => void; disabled: boolean }) {
	const m = getMessage();
	const text = (name: keyof Omit<ProxyAnalysis, "variables">) => (
		<div className="flex flex-col gap-1">
			<span className="text-xs text-stone-600 dark:text-stone-300">{m.MODEL_TESTING_PROXY_LABELS[name]}</span>
			<Textarea rows={2} value={value[name]} disabled={disabled} aria-label={m.MODEL_TESTING_PROXY_LABELS[name]} onChange={(e) => onChange({ ...value, [name]: e.target.value })} />
		</div>
	);
	return (
		<div className="flex flex-col gap-2 rounded-md border border-dashed border-stone-300 p-3 dark:border-stone-700" data-testid="mt-proxy">
			<span className="text-xs font-medium text-stone-600 dark:text-stone-300">{m.MODEL_TESTING_PROXY_TITLE}</span>
			<div className="flex flex-col gap-1">
				<span className="text-xs text-stone-600 dark:text-stone-300">{m.MODEL_TESTING_PROXY_LABELS.variables}</span>
				<Input
					aria-label={m.MODEL_TESTING_PROXY_LABELS.variables}
					placeholder={m.MODEL_TESTING_PROXY_VARIABLES_PLACEHOLDER}
					value={value.variables.join(", ")}
					disabled={disabled}
					onChange={(e) => onChange({ ...value, variables: e.target.value.split(",").map((v) => v.trimStart()) })}
				/>
			</div>
			{text("method")}
			{text("findings")}
			{text("action")}
		</div>
	);
}

function Editor({ id, assetKey, assetName, findings, onDone }: { id: string | null; assetKey: string; assetName: string; findings: FindingOption[]; onDone: (changed: boolean) => void }) {
	const m = getMessage();
	const [detail, setDetail] = useState<Detail | null>(null);
	const [values, setValues] = useState<Values>(fresh);
	const [attachments, setAttachments] = useState<Attachment[]>([]);
	const [proxy, setProxy] = useState<ProxyAnalysis>({ variables: [], method: "", findings: "", action: "" });
	const [discrimination, setDiscrimination] = useState<DiscriminationInput | null>(null);
	const [notes, setNotes] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	const load = useCallback(async () => {
		if (!id) return;
		const result = await call<Detail>("GET", `${API}/validations/${id}`);
		if (!result.ok) return setError(result.err);
		setDetail(result.data);
		setValues(valuesOf(result.data.record));
		setAttachments(result.data.record.attachments);
		if (result.data.record.proxy) setProxy(result.data.record.proxy);
	}, [id]);
	useEffect(() => {
		load();
	}, [load]);

	const record = detail?.record ?? null;
	const editable = !record || record.status === "draft";
	const scope = (values.scope as string[]) ?? [];
	const payload = () => {
		const out: Values = { ...body(values, !!id), attachments: attachments.filter((a) => a.name.trim()) };
		if (scope.includes("proxy_analysis")) out.proxy = { ...proxy, variables: proxy.variables.map((v) => v.trim()).filter(Boolean) };
		if (discrimination) out.discrimination = discrimination;
		return out;
	};

	const save = async (then?: ValidationAction) => {
		setBusy(true);
		const saved = id ? await call<{ record: ValidationView }>("PATCH", `${API}/validations/${id}`, payload()) : await call<{ record: ValidationView }>("POST", `${API}/validations`, { ...payload(), assetKey, assetName });
		if (!saved.ok && !(saved.status === 400 && saved.err === m.MODEL_TESTING_NOTHING_TO_CHANGE)) {
			setBusy(false);
			return void toast.error(saved.err, { id: TOAST });
		}
		const savedId = id ?? (saved.ok ? saved.data.record.id : "");
		if (then && savedId) {
			const stepped = await call("PATCH", `${API}/validations/${savedId}`, { action: then });
			setBusy(false);
			if (!stepped.ok) {
				toast.error(stepped.err, { id: TOAST });
				return onDone(true);
			}
		}
		setBusy(false);
		toast.success(then ? m.MODEL_TESTING_STEP_DONE[then] : m.MODEL_TESTING_SAVED, { id: TOAST });
		onDone(true);
	};

	const step = async (action: ValidationAction) => {
		setBusy(true);
		const result = await call("PATCH", `${API}/validations/${id}`, { action, notes });
		setBusy(false);
		if (!result.ok) return void toast.error(result.err, { id: TOAST });
		toast.success(m.MODEL_TESTING_STEP_DONE[action], { id: TOAST });
		onDone(true);
	};

	const remove = async () => {
		if (!id || !window.confirm(m.MODEL_TESTING_DELETE_CONFIRM)) return;
		const result = await call("DELETE", `${API}/validations/${id}`);
		if (!result.ok) return void toast.error(result.err, { id: TOAST });
		toast.success(m.MODEL_TESTING_DELETED, { id: TOAST });
		onDone(true);
	};

	if (error) return <p className="text-sm text-red-600 dark:text-red-400">{error}</p>;
	if (id && !detail) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.MODEL_TESTING_LOADING}</p>;
	const name = (userId: string | null) => (userId ? detail?.names[userId] || m.MODEL_TESTING_SOMEONE : "—");

	return (
		<div className="flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-700" data-testid="mt-validation-editor">
			{record ? (
				<div className="flex flex-wrap items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
					<Badge tone={STATUS_TONE[record.status]}>{m.MODEL_TESTING_STATUS_LABELS[record.status]}</Badge>
					<span>{m.MODEL_TESTING_CREATED_BY(name(record.createdByUserId))}</span>
					{record.submittedByUserId ? <span>· {m.MODEL_TESTING_SUBMITTED_BY(name(record.submittedByUserId))}</span> : null}
					{record.signedOffByUserId ? <span>· {m.MODEL_TESTING_SIGNED_OFF_BY(name(record.signedOffByUserId), (record.signedOffAt ?? "").slice(0, 10))}</span> : null}
				</div>
			) : null}
			<FieldGrid defs={FIELDS} values={values} onChange={(n, v) => setValues((s) => ({ ...s, [n]: v }))} disabled={!editable} findings={findings} />
			{scope.includes("proxy_analysis") || record?.proxy ? <Proxy value={proxy} onChange={setProxy} disabled={!editable} /> : null}
			{record?.discrimination && !discrimination ? (
				<div className="flex flex-col gap-1">
					<span className="text-xs font-medium text-stone-600 dark:text-stone-300">{m.MODEL_TESTING_DISC_ATTACHED(record.discrimination.groupColumn, record.discrimination.outcomeColumn)}</span>
					<DiscriminationTable result={record.discrimination.result} />
				</div>
			) : null}
			{editable && scope.includes("unfair_discrimination") ? <DiscriminationCalculator onChange={setDiscrimination} /> : null}
			<Attachments value={attachments} onChange={setAttachments} disabled={!editable} />
			{record?.signOffNotes ? <p className="text-sm text-stone-700 dark:text-stone-200">{m.MODEL_TESTING_SIGN_OFF_NOTES}: {record.signOffNotes}</p> : null}
			{detail?.missing.length && record?.status === "draft" ? <p className="text-xs text-amber-700 dark:text-amber-300">{m.MODEL_TESTING_MISSING(detail.missing.map(fieldLabel).join(", "))}</p> : null}
			<DemoReadOnly>
				<div className="flex flex-wrap items-center gap-2">
					{editable ? (
						<>
							<Button size="sm" onClick={() => save()} disabled={busy}>
								{busy ? m.MODEL_TESTING_SAVING : m.MODEL_TESTING_SAVE}
							</Button>
							<Button size="sm" variant="outline" onClick={() => save("submit")} disabled={busy}>
								{m.MODEL_TESTING_SUBMIT}
							</Button>
						</>
					) : null}
					{record?.status === "in_review" ? (
						<>
							<Input className="h-9 max-w-sm" placeholder={m.MODEL_TESTING_SIGN_OFF_NOTES} aria-label={m.MODEL_TESTING_SIGN_OFF_NOTES} value={notes} onChange={(e) => setNotes(e.target.value)} />
							<Button size="sm" onClick={() => step("sign_off")} disabled={busy || !detail?.canSignOff} title={detail?.canSignOff ? undefined : m.MODEL_TESTING_SIGN_OFF_SOMEONE_ELSE}>
								{m.MODEL_TESTING_SIGN_OFF}
							</Button>
							<Button size="sm" variant="outline" onClick={() => step("return")} disabled={busy}>
								{m.MODEL_TESTING_RETURN}
							</Button>
						</>
					) : null}
					{record?.status === "draft" ? (
						<Button size="sm" variant="ghost" onClick={remove} disabled={busy}>
							<Trash2 className="mr-1.5 h-3.5 w-3.5" />
							{m.MODEL_TESTING_DELETE}
						</Button>
					) : null}
					<Button size="sm" variant="ghost" onClick={() => onDone(false)}>
						{m.MODEL_TESTING_CLOSE}
					</Button>
				</div>
			</DemoReadOnly>
			{record?.status === "in_review" && !detail?.canSignOff ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.MODEL_TESTING_SIGN_OFF_SOMEONE_ELSE}</p> : null}
		</div>
	);
}

export default function ValidationPanel({
	assetKey,
	assetName,
	records,
	canManage,
	findings,
	onChanged,
}: {
	assetKey: string;
	assetName: string;
	records: ValidationView[];
	canManage: boolean;
	findings: FindingOption[];
	onChanged: () => void;
}) {
	const m = getMessage();
	const [open, setOpen] = useState<string | null | undefined>(undefined);
	const exportAs = async (format: "csv" | "json") => {
		const ok = await download(`${API}/validations/export?format=${format}&asset=${encodeURIComponent(assetKey)}`, `shield360-model-validations.${format}`);
		if (!ok) toast.error(m.MODEL_TESTING_EXPORT_FAILED, { id: TOAST });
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
					<Button size="sm" onClick={() => setOpen(null)} disabled={open !== undefined}>
						<Plus className="mr-1.5 h-3.5 w-3.5" />
						{m.MODEL_TESTING_ADD_VALIDATION}
					</Button>
				</DemoReadOnly>
			) : null}
		</div>
	);
	return (
		<Panel title={m.MODEL_TESTING_VALIDATIONS_TITLE(records.length)} actions={actions}>
			{open !== undefined ? (
				<div className="mb-4">
					<Editor
						key={open ?? "new"}
						id={open}
						assetKey={assetKey}
						assetName={assetName}
						findings={findings}
						onDone={(changed) => {
							setOpen(undefined);
							if (changed) onChanged();
						}}
					/>
				</div>
			) : null}
			{!records.length ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.MODEL_TESTING_VALIDATIONS_EMPTY}</p>
			) : (
				<div className="overflow-x-auto">
					<table className={TABLE}>
						<thead>
							<tr>
								{["validatedOn", "kind", "method", "independent", "scope", "decision", "status"].map((c) => (
									<th key={c} className={TH}>
										{fieldLabel(c)}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{records.map((v) => (
								<tr key={v.id} className={`${ROW} cursor-pointer hover:bg-stone-50 dark:hover:bg-stone-800/50`} onClick={() => setOpen(v.id)}>
									<td className={`${TD} whitespace-nowrap`}>{v.validatedOn}</td>
									<td className={TD}>{optionLabel("kind", v.kind)}</td>
									<td className={TD}>{optionLabel("method", v.method)}</td>
									<td className={TD}>{v.independent ? m.MODEL_TESTING_YES : m.MODEL_TESTING_NO}</td>
									<td className={`${TD} max-w-xs`}>
										{v.scope.map((s) => optionLabel("scope", s)).join(", ")}
										{v.discrimination?.result.flagged.length ? (
											<span className="ml-1">
												<Badge tone="bad">{m.MODEL_TESTING_DISC_FLAGGED(v.discrimination.result.flagged.length)}</Badge>
											</span>
										) : null}
									</td>
									<td className={TD}>{v.decision ? optionLabel("decision", v.decision) : "—"}</td>
									<td className={TD}>
										<Badge tone={STATUS_TONE[v.status]}>{m.MODEL_TESTING_STATUS_LABELS[v.status]}</Badge>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</Panel>
	);
}
