"use client";

/**
 * SHIELD: NAIC AIS Program — the Exhibit B tab: the Checklist or the
 * Narrative, item by item in the Supplement's words. Each item is answered by
 * program documents with their section or page, links to Shield360 evidence,
 * and text; Shield360's suggestion (documents of the right type, evidence
 * pages, and a draft from the organisation's settings) can be taken and then
 * edited. A taken draft stays marked until someone confirms it. The export
 * buttons download the completed form.
 */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel } from "@/components/(playground)/compliance/parts";
import { Badge, ErrorBox, type Tone } from "@/components/(playground)/compliance/management-system-parts";
import getMessage from "@/constants/messages";
import type { ExhibitBItemView } from "@/lib/platform/governance/ais-program";
import {
	EVIDENCE_VIEWS,
	evidenceHref,
	itemRef,
	type DocumentRef,
	type EvidenceRef,
	type ExhibitBForm,
	type StatusSummary,
} from "@/lib/platform/governance/ais-program/exhibit-b";
import type { DocumentView } from "@/lib/platform/governance/ais-program/types";
import { getRequestHeaders } from "@/utils/api";
import { BASE, FormError, LINK, MUTED, Pick, call } from "./parts";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

type ExhibitData = { form: ExhibitBForm; items: ExhibitBItemView[]; summary: StatusSummary; canManage: boolean };

const STATUS_TONE: Record<string, Tone> = { answered: "done", partial: "warn", missing: "bad" };

async function download(url: string, fallback: string) {
	const m = getMessage();
	try {
		const response = await fetch(url, { headers: getRequestHeaders() });
		if (!response.ok) throw new Error(String(response.status));
		const blob = await response.blob();
		const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || fallback;
		const href = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = href;
		a.download = name;
		a.click();
		URL.revokeObjectURL(href);
	} catch {
		toast.error(m.NAIC_EXPORT_FAILED, { id: "naic-export" });
	}
}

/** SHIELD: workspace isolation — evidence on another workspace's page (policies, coverage) shows by name. */
function EvidenceLink({ href, label }: { href: string | null; label: string }) {
	return href ? (
		<Link href={href} className={LINK}>
			{label}
		</Link>
	) : (
		<span>{label}</span>
	);
}

function ItemEditor({ form, item, documents, onSaved }: { form: ExhibitBForm; item: ExhibitBItemView; documents: DocumentView[]; onSaved: () => void }) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	const [docs, setDocs] = useState<DocumentRef[]>(item.answer.documentRefs);
	const [evidence, setEvidence] = useState<EvidenceRef[]>(item.answer.evidenceRefs);
	const [text, setText] = useState(item.answer.text);
	const [draft, setDraft] = useState(item.answer.draft);
	const [err, setErr] = useState("");
	const [busy, setBusy] = useState(false);
	const suggestion = item.suggestion;
	const takeSuggestion = () => {
		if (!suggestion) return;
		const haveDocs = new Set(docs.map((d) => d.documentId));
		setDocs([...docs, ...suggestion.documentRefs.filter((d) => !haveDocs.has(d.documentId))]);
		const haveEvidence = new Set(evidence.map((e) => `${e.kind}:${e.ref}`));
		setEvidence([...evidence, ...suggestion.evidenceRefs.filter((e) => !haveEvidence.has(`${e.kind}:${e.ref}`))]);
		if (suggestion.text && !text.trim()) {
			setText(suggestion.text);
			setDraft(true);
		}
	};
	const save = async (confirm = false) => {
		setBusy(true);
		setErr("");
		const result = await call("PUT", `${BASE}/exhibit-b`, { form, itemId: item.id, documentRefs: docs, evidenceRefs: evidence, text, draft: confirm ? false : draft });
		setBusy(false);
		if (!result.ok) return setErr(result.err);
		if (confirm) setDraft(false);
		toast.success(m.AIS_SAVED, { id: "naic-answer" });
		onSaved();
	};
	const toggleView = (kind: (typeof EVIDENCE_VIEWS)[number], on: boolean) =>
		setEvidence(on ? [...evidence, { kind, ref: "", label: m.NAIC_EVIDENCE_LABELS[kind] ?? kind }] : evidence.filter((e) => !(e.kind === kind && !e.ref)));
	const suggestedViews = new Set(suggestion?.evidenceRefs.map((e) => e.kind) ?? []);
	return (
		<div className="flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-700" data-testid="naic-item-editor">
			{suggestion ? (
				<div>
					<Button size="sm" variant="outline" onClick={takeSuggestion} disabled={busy}>
						{m.NAIC_USE_DRAFT}
					</Button>
				</div>
			) : null}
			<div className="flex flex-col gap-1.5">
				<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.NAIC_ANSWER_DOCUMENTS}</span>
				{documents.length ? null : <span className={MUTED}>{m.NAIC_NO_DOCUMENTS}</span>}
				{docs.map((d, i) => (
					<div key={`${d.documentId}-${i}`} className="flex flex-wrap items-center gap-2">
						<Pick
							id={`naic-doc-${item.id}-${i}`}
							label={m.NAIC_ANSWER_DOCUMENTS}
							value={d.documentId}
							className="h-8 w-[260px] text-xs"
							options={documents.map((x) => ({ value: x.id, label: `${x.title} ${x.version}` }))}
							onChange={(v) => v && setDocs(docs.map((y, j) => (j === i ? { ...y, documentId: v } : y)))}
						/>
						<Input aria-label={m.NAIC_ANSWER_SECTION} placeholder={m.NAIC_ANSWER_SECTION} className="h-8 w-[160px] text-xs" value={d.section} onChange={(e) => setDocs(docs.map((y, j) => (j === i ? { ...y, section: e.target.value } : y)))} />
						<Input aria-label={m.NAIC_ANSWER_PAGE} placeholder={m.NAIC_ANSWER_PAGE} className="h-8 w-[80px] text-xs" value={d.page} onChange={(e) => setDocs(docs.map((y, j) => (j === i ? { ...y, page: e.target.value } : y)))} />
						<button type="button" className="text-xs text-red-700 hover:underline dark:text-red-400" onClick={() => setDocs(docs.filter((_, j) => j !== i))}>
							{m.AIS_DELETE}
						</button>
					</div>
				))}
				{documents.length ? (
					<div>
						<Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setDocs([...docs, { documentId: documents[0].id, section: "", page: "" }])}>
							{m.NAIC_ANSWER_ADD_DOCUMENT}
						</Button>
					</div>
				) : null}
			</div>
			<fieldset className="flex flex-col gap-1.5">
				<legend className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.NAIC_ANSWER_EVIDENCE}</legend>
				<div className="flex flex-wrap gap-x-4 gap-y-1">
					{EVIDENCE_VIEWS.map((kind) => (
						<label key={kind} className="flex items-center gap-1.5 text-xs text-stone-700 dark:text-stone-300">
							<input type="checkbox" checked={evidence.some((e) => e.kind === kind && !e.ref)} onChange={(e) => toggleView(kind, e.target.checked)} />
							{m.NAIC_EVIDENCE_LABELS[kind]}
							{suggestedViews.has(kind) ? <span className="text-[10px] uppercase text-sky-700 dark:text-sky-400">{m.NAIC_SUGGESTED}</span> : null}
						</label>
					))}
				</div>
				{evidence.filter((e) => e.ref).length ? (
					<ul className="text-xs">
						{evidence
							.filter((e) => e.ref)
							.map((e) => (
								<li key={`${e.kind}:${e.ref}`}>
									<EvidenceLink href={inWorkspace(evidenceHref(e.kind, e.ref))} label={e.label || m.NAIC_EVIDENCE_LABELS[e.kind]} />
								</li>
							))}
					</ul>
				) : null}
			</fieldset>
			<div className="flex flex-col gap-1">
				<label htmlFor={`naic-text-${item.id}`} className="text-xs font-medium text-stone-700 dark:text-stone-300">
					{form === "checklist" ? m.NAIC_ANSWER_TEXT_HINT_CHECKLIST : m.NAIC_ANSWER_TEXT}
				</label>
				{draft ? (
					<p className="rounded-sm border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">{m.NAIC_DRAFT_BANNER}</p>
				) : null}
				<Textarea id={`naic-text-${item.id}`} rows={draft || text.length > 300 ? 8 : 4} className="text-sm" value={text} onChange={(e) => setText(e.target.value)} disabled={busy} />
			</div>
			<FormError message={err} />
			<div className="flex gap-2">
				<Button size="sm" onClick={() => save(false)} disabled={busy}>
					{m.AIS_SAVE}
				</Button>
				{draft ? (
					<Button size="sm" variant="outline" onClick={() => save(true)} disabled={busy || !text.trim()}>
						{m.NAIC_CONFIRM_DRAFT}
					</Button>
				) : null}
			</div>
		</div>
	);
}

function ItemCard({ form, item, documents, canManage, onSaved }: { form: ExhibitBForm; item: ExhibitBItemView; documents: DocumentView[]; canManage: boolean; onSaved: () => void }) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	const docTitle = (id: string) => documents.find((d) => d.id === id);
	if (item.heading) {
		return (
			<div className="pt-2 text-sm font-semibold text-stone-900 dark:text-stone-100">
				{itemRef(form, item.id)}. {item.question}
			</div>
		);
	}
	return (
		<div className={`flex flex-col gap-2 rounded-lg border border-stone-200 p-3 dark:border-stone-800 ${item.parent ? "ml-4" : ""}`} data-testid="naic-item">
			<div className="flex items-start justify-between gap-3">
				<p className="text-sm text-stone-900 dark:text-stone-100">
					<span className="mr-1 font-semibold">{itemRef(form, item.id)}.</span>
					{item.question}
				</p>
				{item.status ? <Badge tone={STATUS_TONE[item.status]}>{m.NAIC_STATUS_LABELS[item.status]}</Badge> : null}
			</div>
			{!open ? (
				<div className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-300">
					{item.answer.documentRefs.map((d, i) => {
						const doc = docTitle(d.documentId);
						return doc ? (
							<span key={i}>
								{doc.title} {doc.version}
								{d.section ? ` — ${d.section}` : ""}
								{d.page ? `, ${m.NAIC_PAGE(d.page)}` : ""}
							</span>
						) : null;
					})}
					{item.answer.text ? <p className="line-clamp-3 whitespace-pre-wrap">{item.answer.draft ? `${m.NAIC_DRAFT_MARK} ` : ""}{item.answer.text}</p> : null}
					{canManage ? (
						<div>
							<button type="button" className="text-sky-700 hover:underline dark:text-sky-400" onClick={() => setOpen(true)}>
								{m.AIS_EDIT}
							</button>
						</div>
					) : null}
				</div>
			) : (
				<ItemEditor
					form={form}
					item={item}
					documents={documents}
					onSaved={() => {
						setOpen(false);
						onSaved();
					}}
				/>
			)}
		</div>
	);
}

export function ExhibitBPanel({ documents }: { documents: DocumentView[] }) {
	const m = getMessage();
	const [form, setForm] = useState<ExhibitBForm>("checklist");
	const [data, setData] = useState<ExhibitData | null>(null);
	const [err, setErr] = useState("");
	const [loading, setLoading] = useState(true);
	const load = useCallback(async () => {
		setLoading(true);
		const result = await call<ExhibitData>("GET", `${BASE}/exhibit-b?form=${form}`);
		setLoading(false);
		if (!result.ok) return setErr(result.err);
		setErr("");
		setData(result.data);
	}, [form]);
	useEffect(() => {
		load();
	}, [load]);
	const usable = documents.filter((d) => d.status !== "retired");
	return (
		<Panel
			title={form === "checklist" ? m.NAIC_EXHIBIT_B_CHECKLIST_TITLE : m.NAIC_EXHIBIT_B_NARRATIVE_TITLE}
			actions={
				<div className="flex flex-wrap items-center gap-2">
					<Pick id="naic-form" label={m.NAIC_FORM_LABEL} value={form} className="h-8 w-[140px] text-xs" options={[{ value: "checklist", label: m.NAIC_FORM_LABELS.checklist }, { value: "narrative", label: m.NAIC_FORM_LABELS.narrative }]} onChange={(v) => v && setForm(v as ExhibitBForm)} />
					{(["pdf", "html", "csv", "json"] as const).map((format) => (
						<Button key={format} size="sm" variant="outline" className="h-8 px-2 text-xs" onClick={() => download(`${BASE}/exhibit-b/export?form=${form}&format=${format}`, `naic-exhibit-b-${form}.${format}`)}>
							{m.NAIC_EXPORT} {m.NAIC_EXPORT_FORMATS[format]}
						</Button>
					))}
				</div>
			}
		>
			<div className="flex flex-col gap-3" data-testid="naic-exhibit-b">
				<p className={MUTED}>{m.NAIC_FORM_HINT}</p>
				{data ? (
					<p className="text-sm text-stone-800 dark:text-stone-200" title={m.NAIC_STATUS_HINT}>
						{m.NAIC_SUMMARY(data.summary.answered, data.summary.partial, data.summary.missing)}
					</p>
				) : null}
				{err ? <ErrorBox message={err} onRetry={load} /> : null}
				{loading && !data ? <IntermediateState type="loading" /> : null}
				{data && data.form === form
					? data.items.map((item) => <ItemCard key={`${form}:${item.id}:${item.answer.updatedAt ?? ""}`} form={form} item={item} documents={usable} canManage={data.canManage} onSaved={load} />)
					: null}
			</div>
		</Panel>
	);
}
