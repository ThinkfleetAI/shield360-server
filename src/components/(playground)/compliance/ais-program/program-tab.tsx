"use client";

/**
 * SHIELD: NAIC AIS Program — the Program tab: the organisation's NAIC filing
 * profile, and the program documents with their versions, adoption, reviews
 * and approval history.
 */

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Panel } from "@/components/(playground)/compliance/parts";
import { Badge, type Tone } from "@/components/(playground)/compliance/management-system-parts";
import getMessage from "@/constants/messages";
import {
	APPROVER_BODIES,
	DOCUMENT_KINDS,
	type CommitteeView,
	type DocumentSection,
	type DocumentView,
	type FilingProfile,
} from "@/lib/platform/governance/ais-program/types";
import { BASE, Empty, Field, FormError, MUTED, Pick, TABLE, TD, TH, call, labelled, splitLines } from "./parts";

const PROFILE_KEYS = ["companyLegalName", "groupName", "naicCompanyCode", "naicGroupCode", "contactName", "contactTitle", "contactEmail", "contactPhone"] as const;

export function FilingProfilePanel({ profile, canManage, onSaved }: { profile: FilingProfile | null; canManage: boolean; onSaved: () => void }) {
	const m = getMessage();
	const [form, setForm] = useState<Record<string, string>>(() => Object.fromEntries(PROFILE_KEYS.map((k) => [k, profile?.[k] ?? ""])));
	const [err, setErr] = useState("");
	const [busy, setBusy] = useState(false);
	const save = async () => {
		setBusy(true);
		setErr("");
		const result = await call("PUT", `${BASE}/filing-profile`, form);
		setBusy(false);
		if (!result.ok) return setErr(result.err);
		toast.success(m.AIS_SAVED, { id: "ais-profile" });
		onSaved();
	};
	return (
		<Panel title={m.AIS_PROFILE_TITLE}>
			<div className="flex flex-col gap-3" data-testid="ais-filing-profile">
				<p className={MUTED}>{profile ? m.AIS_PROFILE_HINT : `${m.AIS_PROFILE_HINT} ${m.AIS_PROFILE_NOT_SET}`}</p>
				<div className="grid gap-3 md:grid-cols-2">
					{PROFILE_KEYS.map((key) => (
						<Field key={key} id={`ais-profile-${key}`} label={m.AIS_PROFILE_LABELS[key]}>
							<Input
								id={`ais-profile-${key}`}
								className="h-8 text-sm"
								value={form[key]}
								onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
								disabled={!canManage || busy}
								inputMode={key === "naicCompanyCode" || key === "naicGroupCode" ? "numeric" : undefined}
								type={key === "contactEmail" ? "email" : "text"}
							/>
						</Field>
					))}
				</div>
				<FormError message={err} />
				{canManage ? (
					<div>
						<Button size="sm" onClick={save} disabled={busy}>
							{m.AIS_SAVE}
						</Button>
					</div>
				) : null}
			</div>
		</Panel>
	);
}

const STATUS_TONE: Record<string, Tone> = { draft: "neutral", adopted: "done", superseded: "neutral", retired: "neutral" };
const REVIEW_TONE: Record<string, Tone> = { ok: "done", due_soon: "warn", overdue: "bad" };

const sectionsText = (sections: DocumentSection[]) => sections.map((s) => [s.label, s.section, s.page].join(" | ")).join("\n");
const sectionsOf = (text: string) => splitLines(text).map(([label = "", section = "", page = ""]) => ({ label, section, page }));

type DocForm = { kind: string; title: string; version: string; governs: string; reviewFrequencyMonths: string; nextReviewOn: string; location: string; sections: string };

function docForm(d?: DocumentView | null, seriesOf?: DocumentView | null): DocForm {
	return {
		kind: d?.kind ?? seriesOf?.kind ?? "program",
		title: d?.title ?? seriesOf?.title ?? "",
		version: d?.version ?? "",
		governs: d?.governs ?? seriesOf?.governs ?? "",
		reviewFrequencyMonths: String(d?.reviewFrequencyMonths ?? seriesOf?.reviewFrequencyMonths ?? 12),
		nextReviewOn: d?.nextReviewOn ?? "",
		location: d?.location ?? seriesOf?.location ?? "",
		sections: sectionsText(d?.sections ?? seriesOf?.sections ?? []),
	};
}

function DocumentForm({ initial, locked, seriesId, editingId, onDone, onCancel }: { initial: DocForm; locked: boolean; seriesId: string | null; editingId: string | null; onDone: () => void; onCancel: () => void }) {
	const m = getMessage();
	const L = m.AIS_DOCUMENT_LABELS;
	const [form, setForm] = useState(initial);
	const [err, setErr] = useState("");
	const [busy, setBusy] = useState(false);
	const set = (key: keyof DocForm, value: string) => setForm((f) => ({ ...f, [key]: value }));
	const submit = async () => {
		setBusy(true);
		setErr("");
		const common = {
			reviewFrequencyMonths: Number(form.reviewFrequencyMonths),
			nextReviewOn: form.nextReviewOn || null,
			location: form.location,
			sections: sectionsOf(form.sections),
		};
		const identity = { kind: form.kind, title: form.title, version: form.version, governs: form.governs };
		const result = editingId
			? await call("PATCH", `${BASE}/documents/${editingId}`, { action: "update", ...common, ...(locked ? {} : identity) })
			: await call("POST", `${BASE}/documents`, { ...identity, ...common, ...(seriesId ? { seriesId } : {}) });
		setBusy(false);
		if (!result.ok) return setErr(result.err);
		toast.success(m.AIS_SAVED, { id: "ais-document" });
		onDone();
	};
	return (
		<div className="flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-700" data-testid="ais-document-form">
			<div className="grid gap-3 md:grid-cols-2">
				<Field id="ais-doc-kind" label={L.kind}>
					<Pick id="ais-doc-kind" label={L.kind} value={form.kind} options={labelled(m.AIS_DOCUMENT_KIND_LABELS, DOCUMENT_KINDS)} onChange={(v) => set("kind", v ?? "program")} disabled={locked || !!seriesId || busy} />
				</Field>
				<Field id="ais-doc-title" label={L.title}>
					<Input id="ais-doc-title" className="h-8 text-sm" value={form.title} onChange={(e) => set("title", e.target.value)} disabled={locked || busy} />
				</Field>
				<Field id="ais-doc-version" label={L.version}>
					<Input id="ais-doc-version" className="h-8 text-sm" value={form.version} onChange={(e) => set("version", e.target.value)} disabled={locked || busy} />
				</Field>
				<Field id="ais-doc-frequency" label={L.reviewFrequencyMonths}>
					<Input id="ais-doc-frequency" type="number" min={1} max={60} className="h-8 text-sm" value={form.reviewFrequencyMonths} onChange={(e) => set("reviewFrequencyMonths", e.target.value)} disabled={busy} />
				</Field>
				<Field id="ais-doc-governs" label={L.governs} wide>
					<Textarea id="ais-doc-governs" rows={2} className="text-sm" value={form.governs} onChange={(e) => set("governs", e.target.value)} disabled={locked || busy} />
				</Field>
				<Field id="ais-doc-location" label={L.location} hint={m.AIS_DOCUMENT_LOCATION_HINT}>
					<Input id="ais-doc-location" className="h-8 text-sm" value={form.location} onChange={(e) => set("location", e.target.value)} disabled={busy} />
				</Field>
				<Field id="ais-doc-next" label={L.nextReviewOn}>
					<Input id="ais-doc-next" type="date" className="h-8 text-sm" value={form.nextReviewOn} onChange={(e) => set("nextReviewOn", e.target.value)} disabled={busy} />
				</Field>
				<Field id="ais-doc-sections" label={L.sections} hint={m.AIS_DOCUMENT_SECTIONS_HINT} wide>
					<Textarea id="ais-doc-sections" rows={3} className="font-mono text-xs" value={form.sections} onChange={(e) => set("sections", e.target.value)} disabled={busy} />
				</Field>
			</div>
			<FormError message={err} />
			<div className="flex gap-2">
				<Button size="sm" onClick={submit} disabled={busy || !form.title.trim() || !form.version.trim()}>
					{m.AIS_SAVE}
				</Button>
				<Button size="sm" variant="outline" onClick={onCancel} disabled={busy}>
					{m.AIS_CANCEL}
				</Button>
			</div>
		</div>
	);
}

type StepForm = { action: "adopt" | "record_review" | "retire"; day: string; body: string; name: string; committeeId: string | null; note: string };

function StepPanel({ doc, step, committees, onDone, onCancel }: { doc: DocumentView; step: StepForm["action"]; committees: CommitteeView[]; onDone: () => void; onCancel: () => void }) {
	const m = getMessage();
	const L = m.AIS_DOCUMENT_LABELS;
	const today = new Date().toISOString().slice(0, 10);
	const [form, setForm] = useState<StepForm>({ action: step, day: today, body: "board", name: "", committeeId: null, note: "" });
	const [err, setErr] = useState("");
	const [busy, setBusy] = useState(false);
	const submit = async () => {
		setBusy(true);
		setErr("");
		const body =
			step === "adopt"
				? { action: step, adoptedOn: form.day, approvedByBody: form.body, approvedByName: form.name, approvedByCommitteeId: form.body === "committee" ? form.committeeId : null, note: form.note }
				: step === "record_review"
					? { action: step, reviewedOn: form.day, note: form.note }
					: { action: step, note: form.note };
		const result = await call("PATCH", `${BASE}/documents/${doc.id}`, body);
		setBusy(false);
		if (!result.ok) return setErr(result.err);
		toast.success(m.AIS_SAVED, { id: "ais-document-step" });
		onDone();
	};
	return (
		<div className="flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-700" data-testid={`ais-document-${step}`}>
			<div className="grid gap-3 md:grid-cols-2">
				{step !== "retire" ? (
					<Field id="ais-step-day" label={step === "adopt" ? L.adoptedOn : L.reviewedOn}>
						<Input id="ais-step-day" type="date" max={today} className="h-8 text-sm" value={form.day} onChange={(e) => setForm((f) => ({ ...f, day: e.target.value }))} disabled={busy} />
					</Field>
				) : null}
				{step === "adopt" ? (
					<>
						<Field id="ais-step-body" label={L.approvedByBody}>
							<Pick id="ais-step-body" label={L.approvedByBody} value={form.body} options={labelled(m.AIS_APPROVER_LABELS, APPROVER_BODIES)} onChange={(v) => setForm((f) => ({ ...f, body: v ?? "board" }))} disabled={busy} />
						</Field>
						<Field id="ais-step-name" label={L.approvedByName}>
							<Input id="ais-step-name" className="h-8 text-sm" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} disabled={busy} />
						</Field>
						{form.body === "committee" ? (
							<Field id="ais-step-committee" label={L.approvedByCommitteeId}>
								<Pick
									id="ais-step-committee"
									label={L.approvedByCommitteeId}
									value={form.committeeId}
									allowNone
									options={committees.map((c) => ({ value: c.id, label: c.name }))}
									onChange={(v) => setForm((f) => ({ ...f, committeeId: v, name: f.name || committees.find((c) => c.id === v)?.name || "" }))}
									disabled={busy}
								/>
							</Field>
						) : null}
					</>
				) : null}
				<Field id="ais-step-note" label={L.note} wide>
					<Textarea id="ais-step-note" rows={2} className="text-sm" value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} disabled={busy} />
				</Field>
			</div>
			<FormError message={err} />
			<div className="flex gap-2">
				<Button size="sm" onClick={submit} disabled={busy || (step === "adopt" && !form.name.trim())}>
					{step === "adopt" ? m.AIS_DOCUMENT_ADOPT : step === "record_review" ? m.AIS_DOCUMENT_RECORD_REVIEW : m.AIS_DOCUMENT_RETIRE}
				</Button>
				<Button size="sm" variant="outline" onClick={onCancel} disabled={busy}>
					{m.AIS_CANCEL}
				</Button>
			</div>
		</div>
	);
}

function History({ doc }: { doc: DocumentView }) {
	const m = getMessage();
	if (!doc.events?.length) return null;
	return (
		<details className="text-xs">
			<summary className="cursor-pointer text-stone-600 dark:text-stone-400">{m.AIS_DOCUMENT_HISTORY}</summary>
			<ul className="mt-1 flex flex-col gap-0.5 pl-3">
				{doc.events.map((e) => (
					<li key={e.id} className="text-stone-700 dark:text-stone-300">
						{e.createdAt.slice(0, 10)} · {m.AIS_DOCUMENT_EVENT_LABELS[e.action] ?? e.action}
						{e.approvedByName ? ` · ${e.approvedByName}` : ""}
						{e.note && e.action !== "superseded" ? ` · ${e.note}` : ""}
					</li>
				))}
			</ul>
		</details>
	);
}

type Mode = { kind: "new" } | { kind: "version"; doc: DocumentView } | { kind: "edit"; doc: DocumentView } | { kind: "step"; doc: DocumentView; step: StepForm["action"] } | null;

export function DocumentsPanel({ documents, committees, canManage, onChanged }: { documents: DocumentView[]; committees: CommitteeView[]; canManage: boolean; onChanged: () => void }) {
	const m = getMessage();
	const L = m.AIS_DOCUMENT_LABELS;
	const [mode, setMode] = useState<Mode>(null);
	const done = () => {
		setMode(null);
		onChanged();
	};
	const remove = async (doc: DocumentView) => {
		if (!window.confirm(m.AIS_CONFIRM_DELETE)) return;
		const result = await call("DELETE", `${BASE}/documents/${doc.id}`);
		if (!result.ok) return toast.error(result.err, { id: "ais-document-delete" });
		toast.success(m.AIS_DELETED, { id: "ais-document-delete" });
		onChanged();
	};
	const hasDraft = (doc: DocumentView) => documents.some((d) => d.seriesId === doc.seriesId && d.status === "draft");
	return (
		<Panel
			title={m.AIS_DOCUMENTS_TITLE}
			actions={
				canManage && !mode ? (
					<Button size="sm" variant="outline" onClick={() => setMode({ kind: "new" })}>
						{m.AIS_DOCUMENT_ADD}
					</Button>
				) : null
			}
		>
			<div className="flex flex-col gap-3" data-testid="ais-documents">
				<p className={MUTED}>{m.AIS_DOCUMENTS_HINT}</p>
				{mode?.kind === "new" ? <DocumentForm initial={docForm()} locked={false} seriesId={null} editingId={null} onDone={done} onCancel={() => setMode(null)} /> : null}
				{documents.length ? (
					<div className="overflow-x-auto">
						<table className={TABLE}>
							<thead>
								<tr>
									<th className={TH}>{L.title}</th>
									<th className={TH}>{L.kind}</th>
									<th className={TH}>{L.version}</th>
									<th className={TH}>{L.status}</th>
									<th className={TH}>{L.adoptedOn}</th>
									<th className={TH}>{L.approvedByBody}</th>
									<th className={TH}>{L.nextReviewOn}</th>
								</tr>
							</thead>
							<tbody>
								{documents.map((doc) => (
									<tr key={doc.id} data-testid="ais-document-row">
										<td className={TD}>
											<div className="flex flex-col gap-1">
												<span className="font-medium">{doc.title}</span>
												{doc.location ? <span className={`${MUTED} break-all`}>{doc.location}</span> : null}
												<History doc={doc} />
												{canManage && doc.status !== "retired" && doc.status !== "superseded" ? (
													<div className="flex flex-wrap gap-2 text-xs">
														<button type="button" className="text-sky-700 hover:underline dark:text-sky-400" onClick={() => setMode({ kind: "edit", doc })}>
															{m.AIS_EDIT}
														</button>
														{doc.status === "draft" ? (
															<button type="button" className="text-sky-700 hover:underline dark:text-sky-400" onClick={() => setMode({ kind: "step", doc, step: "adopt" })}>
																{m.AIS_DOCUMENT_ADOPT}
															</button>
														) : null}
														{doc.status === "adopted" ? (
															<>
																<button type="button" className="text-sky-700 hover:underline dark:text-sky-400" onClick={() => setMode({ kind: "step", doc, step: "record_review" })}>
																	{m.AIS_DOCUMENT_RECORD_REVIEW}
																</button>
																{!hasDraft(doc) ? (
																	<button type="button" className="text-sky-700 hover:underline dark:text-sky-400" onClick={() => setMode({ kind: "version", doc })}>
																		{m.AIS_DOCUMENT_NEW_VERSION}
																	</button>
																) : null}
															</>
														) : null}
														<button type="button" className="text-sky-700 hover:underline dark:text-sky-400" onClick={() => setMode({ kind: "step", doc, step: "retire" })}>
															{m.AIS_DOCUMENT_RETIRE}
														</button>
														{doc.status === "draft" ? (
															<button type="button" className="text-red-700 hover:underline dark:text-red-400" onClick={() => remove(doc)}>
																{m.AIS_DELETE}
															</button>
														) : null}
													</div>
												) : null}
												{mode && "doc" in mode && mode.doc.id === doc.id ? (
													mode.kind === "edit" ? (
														<DocumentForm initial={docForm(doc)} locked={doc.status !== "draft"} seriesId={null} editingId={doc.id} onDone={done} onCancel={() => setMode(null)} />
													) : mode.kind === "version" ? (
														<DocumentForm initial={docForm(null, doc)} locked={false} seriesId={doc.seriesId} editingId={null} onDone={done} onCancel={() => setMode(null)} />
													) : mode.kind === "step" ? (
														<StepPanel doc={doc} step={mode.step} committees={committees} onDone={done} onCancel={() => setMode(null)} />
													) : null
												) : null}
											</div>
										</td>
										<td className={TD}>{m.AIS_DOCUMENT_KIND_LABELS[doc.kind] ?? doc.kind}</td>
										<td className={TD}>{doc.version}</td>
										<td className={TD}>
											<Badge tone={STATUS_TONE[doc.status] ?? "neutral"}>{m.AIS_DOCUMENT_STATUS_LABELS[doc.status] ?? doc.status}</Badge>
										</td>
										<td className={TD}>{doc.adoptedOn ?? ""}</td>
										<td className={TD}>{doc.approvedByName ? `${doc.approvedByName}${doc.approvedByBody ? ` (${m.AIS_APPROVER_LABELS[doc.approvedByBody]})` : ""}` : ""}</td>
										<td className={TD}>
											<div className="flex flex-col gap-1">
												<span>{doc.nextReviewOn ?? ""}</span>
												{doc.review ? <Badge tone={REVIEW_TONE[doc.review]}>{m.AIS_DOCUMENT_REVIEW_LABELS[doc.review]}</Badge> : null}
											</div>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				) : (
					<Empty />
				)}
			</div>
		</Panel>
	);
}
