"use client";

/**
 * SHIELD: Compliance → Controls → Applicability.
 *
 * The Statement of Applicability of an attestable framework (ISO/IEC 42001,
 * and SHIELD: the NIST AI RMF, grouped by category):
 * every control with whether it applies, its owner, its last review and its
 * status, and a dialog to record them. The server checks the permission on
 * every change; a role without it sees the table and no edit form.
 */

import { Fragment, useEffect, useState } from "react";
import { Lock, Pencil } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { isEvidenceUrl, isSafeEvidenceRef } from "@/lib/platform/governance/controls/soa-input";
import {
	APPLICABILITY,
	SOA_LIMITS,
	type Applicability,
	type CheckStatus,
	type ControlStatusRow,
	type FrameworkControls,
	type SoaEntry,
} from "@/lib/platform/governance/controls/types";
import { formatDay } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const APPLICABILITY_TONE: Record<Applicability, string> = {
	undecided: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
	applicable: "bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300",
	not_applicable: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
};

export function ApplicabilityBadge({ value }: { value: Applicability }) {
	const m = getMessage();
	return (
		<span className={`inline-flex w-fit whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium ${APPLICABILITY_TONE[value]}`}>
			{m.SOA_APPLICABILITY_LABELS[value] || value}
		</span>
	);
}

// SHIELD: a review date is a calendar day (a typed date is stored at UTC midnight), so it is shown as that day in every zone.
const day = (value: string) => formatDay(value);
const isOverdue = (entry: SoaEntry, now = Date.now()) => !!entry.reviewDueAt && Date.parse(entry.reviewDueAt) < now;

/** The date part an <input type="date"> shows for a review date, as the UTC day it was stored as. */
function dateInput(value: string | null): string {
	if (!value) return "";
	const d = new Date(value);
	if (!Number.isFinite(d.getTime())) return "";
	return d.toISOString().slice(0, 10);
}

type Form = {
	applicability: Applicability;
	justification: string;
	owner: string;
	evidenceRef: string;
	reviewCadenceDays: string;
	lastReviewedAt: string;
	reviewedBy: string;
};

function formOf(entry: SoaEntry): Form {
	return {
		applicability: entry.applicability,
		justification: entry.justification,
		owner: entry.owner,
		evidenceRef: entry.evidenceRef,
		reviewCadenceDays: String(entry.reviewCadenceDays),
		lastReviewedAt: dateInput(entry.lastReviewedAt),
		reviewedBy: entry.reviewedBy,
	};
}

/** Only what changed, so an untouched review date is never re-recorded. */
export function changesOf(form: Form, entry: SoaEntry): Record<string, unknown> {
	const body: Record<string, unknown> = {};
	if (form.applicability !== entry.applicability) body.applicability = form.applicability;
	for (const key of ["justification", "owner", "evidenceRef", "reviewedBy"] as const) {
		if (form[key].trim() !== entry[key]) body[key] = form[key].trim();
	}
	const cadence = Number(form.reviewCadenceDays);
	if (cadence !== entry.reviewCadenceDays) body.reviewCadenceDays = cadence;
	if (form.lastReviewedAt !== dateInput(entry.lastReviewedAt)) body.lastReviewedAt = form.lastReviewedAt || null;
	return body;
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
	return (
		<div className="flex flex-col gap-1">
			<Label htmlFor={id} className="text-xs text-stone-700 dark:text-stone-300">
				{label}
			</Label>
			{children}
			{hint ? <p className="text-xs text-stone-500 dark:text-stone-400">{hint}</p> : null}
		</div>
	);
}

export function SoaDialog({
	control,
	canManage,
	onClose,
	onSaved,
}: {
	control: ControlStatusRow | null;
	canManage: boolean;
	onClose: () => void;
	onSaved: () => void;
}) {
	const m = getMessage();
	const entry = control?.soa;
	const [form, setForm] = useState<Form | null>(entry ? formOf(entry) : null);
	const [err, setErr] = useState("");
	const { fireRequest: save, isLoading: saving } = useFetchWrapper<{ entry: SoaEntry }>();

	useEffect(() => {
		setForm(entry ? formOf(entry) : null);
		setErr("");
	}, [entry]);

	if (!control || !entry || !form) return null;

	const set = (key: keyof Form, value: string) => setForm((f) => (f ? { ...f, [key]: value } : f));
	const disabled = !canManage || saving;
	const cadence = Number(form.reviewCadenceDays);
	const problem =
		form.applicability === "not_applicable" && !form.justification.trim()
			? m.SOA_JUSTIFICATION_REQUIRED
			: !isSafeEvidenceRef(form.evidenceRef)
				? m.SOA_INVALID_EVIDENCE_URL
				: !Number.isInteger(cadence) || cadence < SOA_LIMITS.cadenceMinDays || cadence > SOA_LIMITS.cadenceMaxDays
					? m.SOA_INVALID_CADENCE(SOA_LIMITS.cadenceMinDays, SOA_LIMITS.cadenceMaxDays)
					: "";
	const body = changesOf(form, entry);
	const unchanged = !Object.keys(body).length;

	const submit = () => {
		setErr("");
		save({
			requestType: "PATCH",
			url: "/api/governance/controls/soa",
			responseDataKey: "data",
			body: JSON.stringify({ framework: control.framework, controlId: control.controlId, ...body }),
			successCb: () => {
				toast.success(m.SOA_SAVED, { id: "soa-save" });
				onSaved();
			},
			failureCb: (message?: string) => {
				setErr(message || m.SOA_SAVE_FAILED);
				toast.error(message || m.SOA_SAVE_FAILED, { id: "soa-save" });
			},
		});
	};

	// SHIELD: guidance by framework (ISO/IEC 42001, NIST AI RMF).
	const guidance = m.SOA_GUIDANCE_BY_FRAMEWORK[control.framework]?.[control.controlId];

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>{m.SOA_DIALOG_TITLE(control.controlId, control.title)}</DialogTitle>
					<DialogDescription>{m.SOA_DIALOG_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-3">
					{/* SHIELD: the framework's own wording, where the pack carries it. */}
					{control.text ? (
						<p className="text-xs text-stone-600 dark:text-stone-300">
							<span className="font-medium">{m.CONTROLS_FRAMEWORK_TEXT}: </span>
							{control.text}
						</p>
					) : null}
					{guidance ? (
						<p className="rounded-sm border border-sky-200 bg-sky-50 p-2 text-xs text-sky-800 dark:border-sky-900/60 dark:bg-sky-950/30 dark:text-sky-300">
							<span className="font-medium">{m.SOA_GUIDANCE_LABEL}: </span>
							{guidance}
						</p>
					) : null}
					{!canManage ? (
						<p className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
							<Lock className="h-3.5 w-3.5" />
							{m.SOA_READ_ONLY}
						</p>
					) : null}
					<div className="flex flex-col gap-1">
						<span id="soa-applicability" className="text-xs font-medium text-stone-700 dark:text-stone-300">
							{m.SOA_FIELD_APPLICABILITY}
						</span>
						<div role="radiogroup" aria-labelledby="soa-applicability" className="flex flex-wrap gap-1">
							{APPLICABILITY.map((value) => {
								const active = form.applicability === value;
								return (
									<button
										key={value}
										type="button"
										role="radio"
										aria-checked={active}
										disabled={disabled}
										onClick={() => set("applicability", value)}
										className={`rounded-md border px-2.5 py-1 text-xs font-medium disabled:opacity-60 ${
											active
												? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900"
												: "border-stone-200 text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
										}`}
									>
										{m.SOA_APPLICABILITY_LABELS[value]}
									</button>
								);
							})}
						</div>
					</div>
					<Field id="soa-justification" label={m.SOA_FIELD_JUSTIFICATION} hint={m.SOA_FIELD_JUSTIFICATION_HINT}>
						<Textarea
							id="soa-justification"
							className="text-sm"
							rows={3}
							value={form.justification}
							onChange={(e) => set("justification", e.target.value)}
							disabled={disabled}
							maxLength={SOA_LIMITS.justification}
						/>
					</Field>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field id="soa-owner" label={m.SOA_FIELD_OWNER}>
							<Input
								id="soa-owner"
								className="h-8 text-sm"
								placeholder={m.SOA_FIELD_OWNER_PLACEHOLDER}
								value={form.owner}
								onChange={(e) => set("owner", e.target.value)}
								disabled={disabled}
								maxLength={SOA_LIMITS.owner}
							/>
						</Field>
						<Field id="soa-cadence" label={m.SOA_FIELD_CADENCE}>
							<Input
								id="soa-cadence"
								type="number"
								min={SOA_LIMITS.cadenceMinDays}
								max={SOA_LIMITS.cadenceMaxDays}
								className="h-8 text-sm"
								value={form.reviewCadenceDays}
								onChange={(e) => set("reviewCadenceDays", e.target.value)}
								disabled={disabled}
							/>
						</Field>
					</div>
					<Field id="soa-evidence" label={m.SOA_FIELD_EVIDENCE}>
						<Input
							id="soa-evidence"
							className="h-8 text-sm"
							placeholder={m.SOA_FIELD_EVIDENCE_PLACEHOLDER}
							value={form.evidenceRef}
							onChange={(e) => set("evidenceRef", e.target.value)}
							disabled={disabled}
							maxLength={SOA_LIMITS.evidenceRef}
						/>
					</Field>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field id="soa-last-reviewed" label={m.SOA_FIELD_LAST_REVIEWED}>
							<div className="flex items-center gap-2">
								<Input
									id="soa-last-reviewed"
									type="date"
									className="h-8 text-sm"
									value={form.lastReviewedAt}
									max={dateInput(new Date().toISOString())}
									onChange={(e) => set("lastReviewedAt", e.target.value)}
									disabled={disabled}
								/>
								<Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => set("lastReviewedAt", dateInput(new Date().toISOString()))}>
									{m.SOA_MARK_REVIEWED_TODAY}
								</Button>
							</div>
						</Field>
						<Field id="soa-reviewed-by" label={m.SOA_FIELD_REVIEWED_BY}>
							<Input
								id="soa-reviewed-by"
								className="h-8 text-sm"
								placeholder={m.SOA_FIELD_OWNER_PLACEHOLDER}
								value={form.reviewedBy}
								onChange={(e) => set("reviewedBy", e.target.value)}
								disabled={disabled}
								maxLength={SOA_LIMITS.reviewedBy}
							/>
						</Field>
					</div>
					{problem || err ? (
						<p role="alert" className="text-xs text-red-700 dark:text-red-400">
							{err || problem}
						</p>
					) : null}
				</div>
				<DialogFooter>
					<Button type="button" variant="outline" size="sm" onClick={onClose}>
						{m.SOA_CANCEL}
					</Button>
					{canManage ? (
						<Button type="button" size="sm" disabled={saving || !!problem || unchanged} onClick={submit}>
							{saving ? m.SAVING : m.SOA_SAVE}
						</Button>
					) : null}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function SoaTable({
	framework,
	controls: shown,
	canManage,
	onSaved,
	StatusBadge,
}: {
	framework: FrameworkControls;
	/** SHIELD: the controls to list, after the page's filters; every control when absent. */
	controls?: ControlStatusRow[];
	canManage: boolean;
	onSaved: () => void;
	StatusBadge: (props: { status: CheckStatus }) => React.ReactElement;
}) {
	const m = getMessage();
	const [editing, setEditing] = useState<string | null>(null);
	const controls = framework.controls;
	const editingControl = controls.find((c) => c.id === editing) ?? null;
	const count = (a: Applicability) => controls.filter((c) => (c.soa?.applicability ?? "undecided") === a).length;
	const rows = shown ?? controls;
	// SHIELD: the category each row sits in, so a heading row starts each one.
	const groupTitle = new Map((framework.groups ?? []).map((g) => [g.id, g.title]));

	return (
		<Panel title={m.SOA_PANEL_TITLE(framework.name, controls.length)}>
			{!controls.length ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.SOA_EMPTY}</p>
			) : (
				<div className="flex flex-col gap-3">
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.SOA_SUMMARY(count("applicable"), count("not_applicable"), count("undecided"))}</p>
					{!canManage ? (
						<p className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
							<Lock className="h-3.5 w-3.5" />
							{m.SOA_READ_ONLY}
						</p>
					) : null}
					<div className="overflow-x-auto">
						<table className="w-full min-w-[720px] text-left text-sm">
							<thead>
								<tr className="border-b border-stone-200 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
									<th className="py-2 pr-3 font-medium">{m.SOA_COL_CONTROL}</th>
									<th className="py-2 pr-3 font-medium">{m.SOA_COL_APPLICABILITY}</th>
									<th className="py-2 pr-3 font-medium">{m.SOA_COL_OWNER}</th>
									<th className="py-2 pr-3 font-medium">{m.SOA_COL_LAST_REVIEW}</th>
									<th className="py-2 pr-3 font-medium">{m.SOA_COL_EVIDENCE}</th>
									<th className="py-2 pr-3 font-medium">{m.SOA_COL_STATUS}</th>
									<th className="py-2 font-medium">
										<span className="sr-only">{m.SOA_EDIT}</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{!rows.length ? (
									<tr>
										<td colSpan={7} className="py-3 text-sm text-stone-500 dark:text-stone-400">
											{m.CONTROLS_NO_FILTER_MATCHES}
										</td>
									</tr>
								) : null}
								{rows.map((control, i) => {
									const entry = control.soa;
									if (!entry) return null;
									const heading = control.group && control.group !== rows[i - 1]?.group && groupTitle.has(control.group);
									const overdue = entry.applicability === "applicable" && isOverdue(entry);
									return (
										<Fragment key={control.id}>
										{heading ? (
											<tr className="border-b border-stone-200 dark:border-stone-800">
												<td colSpan={7} className="pb-1 pt-3 text-xs text-stone-600 dark:text-stone-300">
													<span className="font-mono font-medium text-stone-700 dark:text-stone-200">{m.CONTROLS_GROUP_HEADING(control.group!, rows.filter((r) => r.group === control.group).length)}</span>{" "}
													{groupTitle.get(control.group!)}
												</td>
											</tr>
										) : null}
										<tr className="border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60">
											<td className="py-2 pr-3">
												<div className="flex flex-col">
													<span className="font-mono text-xs text-stone-500 dark:text-stone-400">{control.controlId}</span>
													<span className="text-stone-900 dark:text-stone-100">{control.title}</span>
													{entry.applicability === "not_applicable" ? (
														<span className="text-xs text-stone-500 dark:text-stone-400">{entry.justification}</span>
													) : null}
												</div>
											</td>
											<td className="py-2 pr-3">
												<ApplicabilityBadge value={entry.applicability} />
											</td>
											<td className="py-2 pr-3 text-stone-700 dark:text-stone-300">
												{entry.owner || <span className="text-stone-400 dark:text-stone-500">{m.SOA_NO_OWNER}</span>}
											</td>
											<td className="py-2 pr-3 text-stone-700 dark:text-stone-300">
												{/* SHIELD: the overdue mark is a badge of its own, spaced from the date. */}
												<span className="flex flex-wrap items-center gap-1.5">
													{entry.lastReviewedAt ? <span>{day(entry.lastReviewedAt)}</span> : <span className="text-stone-400 dark:text-stone-500">{m.SOA_NEVER}</span>}{" "}
													{overdue ? (
														<span className="inline-flex w-fit whitespace-nowrap rounded-sm bg-red-50 px-1.5 py-0.5 text-xs font-medium text-red-700 dark:bg-red-950/50 dark:text-red-300">{m.SOA_OVERDUE}</span>
													) : null}
												</span>
											</td>
											<td className="py-2 pr-3 text-xs text-stone-600 dark:text-stone-300">
												<div className="flex flex-col">
													<span>{control.attestedOnly ? m.SOA_EVIDENCE_ATTESTED : m.SOA_EVIDENCE_OBSERVED}</span>
													{entry.evidenceRef ? (
														isEvidenceUrl(entry.evidenceRef) ? (
															<a href={entry.evidenceRef} target="_blank" rel="noopener noreferrer" className="max-w-[16rem] truncate text-sky-700 hover:underline dark:text-sky-400">
																{entry.evidenceRef}
															</a>
														) : (
															<span className="max-w-[16rem] truncate text-stone-500 dark:text-stone-400">{entry.evidenceRef}</span>
														)
													) : null}
												</div>
											</td>
											<td className="py-2 pr-3">
												<div className="flex flex-col gap-1">
													<StatusBadge status={control.status} />
													{entry.applicability === "not_applicable" ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.SOA_EXCLUDED}</span> : null}
												</div>
											</td>
											<td className="py-2 text-right">
												<Button
													type="button"
													size="sm"
													variant="outline"
													aria-label={m.SOA_EDIT_LABEL(control.controlId)}
													title={canManage ? undefined : m.SOA_READ_ONLY}
													disabled={!canManage}
													onClick={() => setEditing(control.id)}
												>
													<Pencil className="mr-1 h-3.5 w-3.5" />
													{m.SOA_EDIT}
												</Button>
											</td>
										</tr>
										</Fragment>
									);
								})}
							</tbody>
						</table>
					</div>
				</div>
			)}
			<SoaDialog
				control={editingControl}
				canManage={canManage}
				onClose={() => setEditing(null)}
				onSaved={() => {
					setEditing(null);
					onSaved();
				}}
			/>
		</Panel>
	);
}
