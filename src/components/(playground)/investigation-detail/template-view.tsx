"use client";

/**
 * SHIELD: investigation template — the Details tab's sections: what, where,
 * when, why, how, next steps (if expected / if not) and harden. Sections an
 * analyst edited say so (who and when) and can go back to the generated
 * text. Next steps open real actions; `renderInline` draws the existing
 * control for a step the page can take in place (block an address, silence
 * an alert). Presentation only: the server checks every edit.
 */

import Link from "next/link";
import { useState } from "react";
import { ArrowUpRight, Pencil, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { editStartingText, TEMPLATE_LIMITS, type EditableField, type InvestigationTemplate, type NextStep, type TemplateEdits } from "@/lib/investigation/template";
import { formatDateTime } from "@/utils/date";
import { Chip, DualTime, HEADING, LINK, MUTED, SECTION, SEVERITY_TONE } from "./parts";

export type TemplateViewProps = {
	template: InvestigationTemplate;
	edits: TemplateEdits;
	canEdit: boolean;
	/** Saves one section (an empty value clears the edit). Rejects with a message on failure. */
	onSave: (field: EditableField, value: string) => Promise<void>;
	/** Draws a step's existing control in place; return null to show the step as text. */
	renderInline?: (step: NextStep) => React.ReactNode;
};

function EditedMark({ field, edits, canEdit, busy, onRevert }: { field: EditableField; edits: TemplateEdits; canEdit: boolean; busy: boolean; onRevert: () => void }) {
	const m = getMessage();
	const edit = edits[field];
	if (!edit) return null;
	return (
		<span className="flex flex-wrap items-center gap-2 text-xs text-amber-700 dark:text-amber-300" data-testid={`investigation-edited-${field}`}>
			<span>{m.INVT_EDITED_BY(edit.editedByName ?? m.INVT_SOMEONE, formatDateTime(edit.editedAt))}</span>
			{canEdit ? (
				<button type="button" className="inline-flex items-center gap-1 text-stone-600 hover:underline disabled:opacity-50 dark:text-stone-300" disabled={busy} onClick={onRevert}>
					<RotateCcw className="h-3 w-3" aria-hidden />
					{m.INVT_REVERT}
				</button>
			) : null}
		</span>
	);
}

/** A section with a heading, its edited mark, and (for an editable one) an edit form in place of its body. */
function Section({
	title,
	field,
	props,
	children,
}: {
	title: string;
	field?: EditableField;
	props: TemplateViewProps;
	children: React.ReactNode;
}) {
	const m = getMessage();
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState("");
	const [busy, setBusy] = useState(false);
	const save = async (value: string) => {
		if (!field) return;
		setBusy(true);
		try {
			await props.onSave(field, value);
			setEditing(false);
			toast.success(value ? m.INVT_EDIT_SAVED : m.INVT_EDIT_REVERTED, { id: "investigation-edit" });
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.INVT_EDIT_FAILED, { id: "investigation-edit" });
		} finally {
			setBusy(false);
		}
	};
	return (
		<section className={SECTION} aria-label={title} data-testid={field ? `investigation-section-${field}` : undefined}>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className={HEADING}>{title}</h3>
				<div className="flex flex-wrap items-center gap-2">
					{field ? <EditedMark field={field} edits={props.edits} canEdit={props.canEdit} busy={busy} onRevert={() => void save("")} /> : null}
					{field && props.canEdit && !editing ? (
						<Button
							size="sm"
							variant="ghost"
							className="h-7 gap-1 px-2 text-xs"
							onClick={() => {
								setDraft(editStartingText(props.template, props.edits, field));
								setEditing(true);
							}}
						>
							<Pencil className="h-3 w-3" aria-hidden />
							{m.INVT_EDIT}
						</Button>
					) : null}
				</div>
			</div>
			{editing && field ? (
				<div className="flex flex-col gap-2">
					<Textarea
						rows={field === "harden" ? 6 : 4}
						className="text-sm"
						aria-label={m.INVT_EDIT_FIELD_LABEL(title)}
						maxLength={TEMPLATE_LIMITS.value}
						value={draft}
						onChange={(e) => setDraft(e.target.value)}
					/>
					<p className={MUTED}>{field === "harden" ? m.INVT_EDIT_HARDEN_HINT : field === "expected" || field === "not_expected" ? m.INVT_EDIT_NOTE_HINT : m.INVT_EDIT_HINT}</p>
					<div className="flex gap-2">
						<Button size="sm" disabled={busy || !draft.trim()} onClick={() => void save(draft)}>
							{m.INVT_SAVE}
						</Button>
						<Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(false)}>
							{m.INVT_CANCEL}
						</Button>
					</div>
				</div>
			) : (
				children
			)}
		</section>
	);
}

function Steps({ steps, note, renderInline }: { steps: NextStep[]; note: string | null; renderInline?: TemplateViewProps["renderInline"] }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-2">
			{note ? <p className="whitespace-pre-wrap rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">{note}</p> : null}
			{steps.length ? (
				<ul className="flex flex-col gap-2">
					{steps.map((step, i) => {
						const inline = step.inline && renderInline ? renderInline(step) : null;
						return (
							<li key={`${step.key}-${i}`} className="flex flex-col gap-1 border-l-2 border-stone-200 pl-3 dark:border-stone-700" data-testid={`investigation-step-${step.key}`}>
								{step.href ? (
									<Link href={step.href} className={`${LINK} inline-flex w-fit items-center gap-1 text-sm font-medium`}>
										{step.label}
										<ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
									</Link>
								) : (
									<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{step.label}</span>
								)}
								{step.detail ? <span className={MUTED}>{step.detail}</span> : null}
								{inline ? <div className="pt-1">{inline}</div> : null}
							</li>
						);
					})}
				</ul>
			) : (
				<p className={MUTED}>{m.INVT_NO_STEPS}</p>
			)}
		</div>
	);
}

export default function TemplateView(props: TemplateViewProps) {
	const m = getMessage();
	const { template, edits } = props;
	const S = m.INVT_SECTION_LABELS;
	return (
		<div className="flex flex-col gap-4" data-testid="investigation-template">
			<Section title={S.what} field="what" props={props}>
				<p className="whitespace-pre-wrap text-sm text-stone-800 dark:text-stone-200">{template.what.text || m.INVT_NOT_KNOWN}</p>
			</Section>

			<div className="grid gap-4 lg:grid-cols-2">
				<Section title={S.where} props={props}>
					{template.where.entities.length ? (
						<ul className="flex flex-wrap gap-2">
							{template.where.entities.map((e) => (
								<li key={`${e.kind}:${e.value}`} className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-stone-200 px-2 py-1 text-xs dark:border-stone-700">
									<span className="text-stone-500 dark:text-stone-400">{m.INVT_ENTITY_LABELS[e.kind]}</span>
									{e.href ? (
										<Link href={e.href} className={`${LINK} break-all font-mono`}>
											{e.value}
										</Link>
									) : (
										<span className="break-all font-mono text-stone-900 dark:text-stone-100">{e.value}</span>
									)}
								</li>
							))}
						</ul>
					) : (
						<p className={MUTED}>{m.INVT_WHERE_NONE}</p>
					)}
				</Section>
				<Section title={S.when} props={props}>
					<dl className="grid grid-cols-2 gap-3 text-sm text-stone-900 dark:text-stone-100">
						<div>
							<dt className={MUTED}>{m.INVT_FIRST_SEEN}</dt>
							<dd>
								<DualTime iso={template.when.firstSeen} />
							</dd>
						</div>
						<div>
							<dt className={MUTED}>{m.INVT_LAST_SEEN}</dt>
							<dd>
								<DualTime iso={template.when.lastSeen} />
							</dd>
						</div>
					</dl>
				</Section>
			</div>

			<Section title={S.why} field="why" props={props}>
				<div className="flex flex-col gap-2">
					<Chip tone={SEVERITY_TONE[template.why.severity]}>{m.INVT_SEVERITY_LABELS[template.why.severity]}</Chip>
					<p className="whitespace-pre-wrap text-sm text-stone-800 dark:text-stone-200">{template.why.text}</p>
				</div>
			</Section>

			<Section title={S.how} field="how" props={props}>
				<div className="flex flex-col gap-2 text-sm text-stone-800 dark:text-stone-200">
					<dl className="flex flex-wrap gap-x-6 gap-y-1">
						<div className="flex gap-1.5">
							<dt className={MUTED}>{m.INVT_LAYER}</dt>
							<dd>{m.INVT_LAYER_LABELS[template.how.layer]}</dd>
						</div>
						{template.how.ruleId || template.how.ruleName ? (
							<div className="flex gap-1.5">
								<dt className={MUTED}>{m.INVT_RULE}</dt>
								<dd className="font-mono text-xs">
									{template.how.ruleHref ? (
										<Link href={template.how.ruleHref} className={LINK}>
											{template.how.ruleName || template.how.ruleId}
										</Link>
									) : (
										template.how.ruleName || template.how.ruleId
									)}
								</dd>
							</div>
						) : null}
					</dl>
					<p className="whitespace-pre-wrap">{template.how.text}</p>
				</div>
			</Section>

			<div className="grid gap-4 lg:grid-cols-2">
				<Section title={S.expected} field="expected" props={props}>
					<Steps steps={template.next.expected} note={edits.expected?.value ?? null} renderInline={props.renderInline} />
				</Section>
				<Section title={S.not_expected} field="not_expected" props={props}>
					<Steps steps={template.next.notExpected} note={edits.not_expected?.value ?? null} renderInline={props.renderInline} />
				</Section>
			</div>

			<Section title={S.harden} field="harden" props={props}>
				{template.harden.items.length ? (
					<ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-stone-800 dark:text-stone-200">
						{template.harden.items.map((item, i) => (
							<li key={i}>
								{item.href ? (
									<Link href={item.href} className={LINK}>
										{item.text}
									</Link>
								) : (
									item.text
								)}
							</li>
						))}
					</ul>
				) : (
					<p className={MUTED}>{m.INVT_NO_STEPS}</p>
				)}
			</Section>
		</div>
	);
}
