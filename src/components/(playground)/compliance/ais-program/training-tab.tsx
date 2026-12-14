"use client";

/**
 * SHIELD: NAIC AIS Program — the Training tab: AI training programmes, where
 * their prohibited practices are stated, and completions imported from a
 * learning system's CSV (people need not be Shield360 users). An import can
 * be undone.
 */

import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { AIS_LIMITS, type DocumentView, type TrainingView } from "@/lib/platform/governance/ais-program/types";
import { BASE, Empty, Field, FormError, MUTED, Pick, call } from "./parts";

type ProgrammeForm = { title: string; audience: string; description: string; documentId: string | null; prohibitedPracticesRef: string; frequencyMonths: string };

function ProgrammeEditor({ programme, documents, onDone, onCancel }: { programme?: TrainingView; documents: DocumentView[]; onDone: () => void; onCancel: () => void }) {
	const m = getMessage();
	const L = m.AIS_TRAINING_LABELS;
	const [form, setForm] = useState<ProgrammeForm>({
		title: programme?.title ?? "",
		audience: programme?.audience ?? "",
		description: programme?.description ?? "",
		documentId: programme?.documentId ?? null,
		prohibitedPracticesRef: programme?.prohibitedPracticesRef ?? "",
		frequencyMonths: programme?.frequencyMonths ? String(programme.frequencyMonths) : "",
	});
	const [err, setErr] = useState("");
	const [busy, setBusy] = useState(false);
	const set = <K extends keyof ProgrammeForm>(key: K, value: ProgrammeForm[K]) => setForm((f) => ({ ...f, [key]: value }));
	const submit = async () => {
		setBusy(true);
		setErr("");
		const body = { ...form, frequencyMonths: form.frequencyMonths ? Number(form.frequencyMonths) : null };
		const result = programme ? await call("PATCH", `${BASE}/training/${programme.id}`, body) : await call("POST", `${BASE}/training`, body);
		setBusy(false);
		if (!result.ok) return setErr(result.err);
		toast.success(m.AIS_SAVED, { id: "ais-training" });
		onDone();
	};
	return (
		<div className="flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-700" data-testid="ais-training-form">
			<div className="grid gap-3 md:grid-cols-2">
				<Field id="ais-t-title" label={L.title}>
					<Input id="ais-t-title" className="h-8 text-sm" value={form.title} onChange={(e) => set("title", e.target.value)} disabled={busy} />
				</Field>
				<Field id="ais-t-audience" label={L.audience}>
					<Input id="ais-t-audience" className="h-8 text-sm" value={form.audience} onChange={(e) => set("audience", e.target.value)} disabled={busy} />
				</Field>
				<Field id="ais-t-doc" label={L.documentId}>
					<Pick id="ais-t-doc" label={L.documentId} value={form.documentId} allowNone options={documents.map((d) => ({ value: d.id, label: `${d.title} ${d.version}` }))} onChange={(v) => set("documentId", v)} disabled={busy} />
				</Field>
				<Field id="ais-t-frequency" label={L.frequencyMonths}>
					<Input id="ais-t-frequency" type="number" min={1} max={60} placeholder={m.AIS_TRAINING_ONCE} className="h-8 text-sm" value={form.frequencyMonths} onChange={(e) => set("frequencyMonths", e.target.value)} disabled={busy} />
				</Field>
				<Field id="ais-t-prohibited" label={L.prohibitedPracticesRef} wide>
					<Input id="ais-t-prohibited" className="h-8 text-sm" value={form.prohibitedPracticesRef} onChange={(e) => set("prohibitedPracticesRef", e.target.value)} disabled={busy} />
				</Field>
				<Field id="ais-t-description" label={L.description} wide>
					<Textarea id="ais-t-description" rows={2} className="text-sm" value={form.description} onChange={(e) => set("description", e.target.value)} disabled={busy} />
				</Field>
			</div>
			<FormError message={err} />
			<div className="flex gap-2">
				<Button size="sm" onClick={submit} disabled={busy || !form.title.trim()}>
					{m.AIS_SAVE}
				</Button>
				<Button size="sm" variant="outline" onClick={onCancel} disabled={busy}>
					{m.AIS_CANCEL}
				</Button>
			</div>
		</div>
	);
}

type ImportResult = { imported: number; alreadyRecorded: number; problemCount: number; problems: { line: number; reason: string }[] };

function CompletionsImport({ programme, onChanged }: { programme: TrainingView; onChanged: () => void }) {
	const m = getMessage();
	const input = useRef<HTMLInputElement>(null);
	const [result, setResult] = useState<ImportResult | null>(null);
	const [err, setErr] = useState("");
	const [busy, setBusy] = useState(false);
	const upload = async (file: File | undefined) => {
		if (!file) return;
		setErr("");
		setResult(null);
		if (file.size > AIS_LIMITS.importBytes) return setErr(m.AIS_IMPORT_TOO_LARGE(AIS_LIMITS.importBytes / 1_000_000));
		setBusy(true);
		const csv = await file.text();
		const answer = await call<ImportResult>("POST", `${BASE}/training/${programme.id}/completions`, { csv });
		setBusy(false);
		if (input.current) input.current.value = "";
		if (!answer.ok) return setErr(answer.err);
		setResult(answer.data);
		onChanged();
	};
	const undo = async (batchId: string) => {
		const answer = await call("DELETE", `${BASE}/training/${programme.id}/completions?batch=${encodeURIComponent(batchId)}`);
		if (!answer.ok) return toast.error(answer.err, { id: "ais-import-undo" });
		onChanged();
	};
	return (
		<div className="flex flex-col gap-1.5">
			<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.AIS_IMPORT_TITLE}</span>
			<span className={MUTED}>{m.AIS_IMPORT_HINT}</span>
			<div>
				<input ref={input} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => upload(e.target.files?.[0])} aria-label={m.AIS_IMPORT_CHOOSE} />
				<Button size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>
					{m.AIS_IMPORT_CHOOSE}
				</Button>
			</div>
			<FormError message={err} />
			{result ? (
				<div className="text-xs text-stone-700 dark:text-stone-300" role="status">
					<p>{m.AIS_IMPORT_RESULT(result.imported, result.alreadyRecorded, result.problemCount)}</p>
					{result.problems.length ? (
						<ul className="list-disc pl-4">
							{result.problems.map((p) => (
								<li key={p.line}>{m.AIS_IMPORT_PROBLEM(p.line, p.reason)}</li>
							))}
						</ul>
					) : null}
				</div>
			) : null}
			{programme.batches.length ? (
				<ul className="flex flex-col gap-0.5 text-xs">
					{programme.batches.map((b) => (
						<li key={b.id} className="flex items-center gap-2 text-stone-600 dark:text-stone-400">
							{m.AIS_IMPORT_BATCH(b.rows, b.importedAt.slice(0, 10))}
							<button type="button" className="text-red-700 hover:underline dark:text-red-400" onClick={() => undo(b.id)}>
								{m.AIS_IMPORT_UNDO}
							</button>
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
}

export function TrainingPanel({ training, documents, canManage, onChanged }: { training: TrainingView[]; documents: DocumentView[]; canManage: boolean; onChanged: () => void }) {
	const m = getMessage();
	const L = m.AIS_TRAINING_LABELS;
	const [editing, setEditing] = useState<string | "new" | null>(null);
	const done = () => {
		setEditing(null);
		onChanged();
	};
	const remove = async (t: TrainingView) => {
		if (!window.confirm(m.AIS_CONFIRM_DELETE)) return;
		const result = await call("DELETE", `${BASE}/training/${t.id}`);
		if (!result.ok) return toast.error(result.err, { id: "ais-training-delete" });
		onChanged();
	};
	const docName = (id: string | null) => {
		const d = id ? documents.find((x) => x.id === id) : null;
		return d ? `${d.title} ${d.version}` : "";
	};
	return (
		<Panel
			title={m.AIS_TRAINING_TITLE}
			actions={
				canManage && !editing ? (
					<Button size="sm" variant="outline" onClick={() => setEditing("new")}>
						{m.AIS_TRAINING_ADD}
					</Button>
				) : null
			}
		>
			<div className="flex flex-col gap-3" data-testid="ais-training">
				<p className={MUTED}>{m.AIS_TRAINING_HINT}</p>
				{editing === "new" ? <ProgrammeEditor documents={documents} onDone={done} onCancel={() => setEditing(null)} /> : null}
				{training.length ? null : <Empty />}
				{training.map((t) =>
					editing === t.id ? (
						<ProgrammeEditor key={t.id} programme={t} documents={documents} onDone={done} onCancel={() => setEditing(null)} />
					) : (
						<div key={t.id} className="flex flex-col gap-2 border-t border-stone-100 pt-3 first:border-0 first:pt-0 dark:border-stone-800" data-testid="ais-programme">
							<div className="flex flex-wrap items-baseline justify-between gap-2">
								<span className="text-sm font-medium text-stone-900 dark:text-stone-100">
									{t.title}
									{t.audience ? <span className={MUTED}> · {t.audience}</span> : null}
								</span>
								{canManage ? (
									<span className="flex gap-2 text-xs">
										<button type="button" className="text-sky-700 hover:underline dark:text-sky-400" onClick={() => setEditing(t.id)}>
											{m.AIS_EDIT}
										</button>
										<button type="button" className="text-red-700 hover:underline dark:text-red-400" onClick={() => remove(t)}>
											{m.AIS_DELETE}
										</button>
									</span>
								) : null}
							</div>
							<p className="text-xs text-stone-700 dark:text-stone-300">{m.AIS_TRAINING_SUMMARY(t.people, t.completions, t.lastCompletedOn)}</p>
							<dl className="grid gap-x-4 gap-y-1 text-xs md:grid-cols-[max-content_1fr]">
								<dt className="text-stone-500 dark:text-stone-400">{L.frequencyMonths}</dt>
								<dd className="text-stone-800 dark:text-stone-200">{t.frequencyMonths ?? m.AIS_TRAINING_ONCE}</dd>
								{t.documentId ? (
									<>
										<dt className="text-stone-500 dark:text-stone-400">{L.documentId}</dt>
										<dd className="text-stone-800 dark:text-stone-200">{docName(t.documentId)}</dd>
									</>
								) : null}
								{t.prohibitedPracticesRef ? (
									<>
										<dt className="text-stone-500 dark:text-stone-400">{L.prohibitedPracticesRef}</dt>
										<dd className="text-stone-800 dark:text-stone-200">{t.prohibitedPracticesRef}</dd>
									</>
								) : null}
							</dl>
							{canManage ? <CompletionsImport programme={t} onChanged={onChanged} /> : null}
						</div>
					)
				)}
			</div>
		</Panel>
	);
}
