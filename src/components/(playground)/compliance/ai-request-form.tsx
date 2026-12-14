"use client";

/**
 * SHIELD: AI intake — the status badge, the "Request approval" link the AI
 * inventory shows on an asset nobody approved, and the dialog that submits a
 * request (or, for the requester while it waits, changes its details). The
 * server checks the permission and every field again.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { FilePlus2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FormField } from "@/components/(playground)/compliance/finding-form";
import getMessage from "@/constants/messages";
import {
	INTAKE_ASSET_TYPES,
	INTAKE_DATA_CATEGORIES,
	INTAKE_LIMITS,
	REQUESTABLE_STATUSES,
	intakeRequestHref,
	isIntakeAssetType,
	type IntakeAssetType,
	type IntakeDataCategory,
	type IntakeStatus,
	type IntakeView,
} from "@/lib/platform/governance/intake/types";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
// SHIELD: EU AI Act Art. 5 — the prohibited-practice screening.
import { PROHIBITED_PRACTICES, type ProhibitedPractice } from "@/lib/platform/governance/eu-ai-act/types";

const BADGE = "inline-flex w-fit whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium";
const STATUS_TONE: Record<IntakeStatus, string> = {
	submitted: "bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300",
	in_review: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
	more_info: "bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300",
	approved: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300",
	rejected: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
	withdrawn: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
};

export function IntakeStatusBadge({ status }: { status: IntakeStatus }) {
	const m = getMessage();
	return <span className={`${BADGE} ${STATUS_TONE[status] || STATUS_TONE.withdrawn}`}>{m.INTAKE_STATUS_LABELS[status] || status}</span>;
}

/**
 * "Request approval" for an inventory asset that is not approved, unknown,
 * rejected or whose decision lapsed. Nothing for an API key (issued, not
 * requested) or an approved asset.
 */
export function RequestApprovalLink({ asset }: { asset: { key: string; type: string; name: string; vendor?: string; status: string; decisionExpired?: boolean } }) {
	const m = getMessage();
	if (!isIntakeAssetType(asset.type)) return null;
	if (!asset.decisionExpired && !(REQUESTABLE_STATUSES as readonly string[]).includes(asset.status)) return null;
	return (
		<Link
			href={intakeRequestHref({ key: asset.key, type: asset.type, name: asset.name, vendor: asset.vendor || undefined })}
			onClick={(e) => e.stopPropagation()}
			className="inline-flex w-fit items-center gap-1 whitespace-nowrap text-xs font-medium text-sky-700 hover:underline dark:text-sky-400"
			data-testid="request-approval"
		>
			<FilePlus2 className="h-3.5 w-3.5" />
			{/* SHIELD: a rejected asset is asked about again, not approved from scratch. */}
			{asset.status === "rejected" && !asset.decisionExpired ? m.INTAKE_UI_REQUEST_REREVIEW : m.INTAKE_UI_REQUEST_APPROVAL}
		</Link>
	);
}

export type IntakePrefill = { key: string; type: IntakeAssetType; name: string; vendor: string };

type Form = {
	assetType: IntakeAssetType;
	name: string;
	vendor: string;
	purpose: string;
	useCase: string;
	dataCategories: IntakeDataCategory[];
	users: string;
	justification: string;
	requestedDays: string;
	/** SHIELD: EU AI Act Art. 5 — each practice answered yes or no; unanswered until chosen. */
	screening: Partial<Record<ProhibitedPractice, boolean>>;
};

function formOf(prefill: IntakePrefill | null, existing: IntakeView | null): Form {
	if (existing) {
		return {
			assetType: existing.assetType,
			name: existing.name,
			vendor: existing.vendor,
			purpose: existing.purpose,
			useCase: existing.useCase,
			dataCategories: [...existing.dataCategories],
			users: existing.users,
			justification: existing.justification,
			requestedDays: String(existing.requestedDays),
			screening: { ...(existing.prohibitedScreening?.answers ?? {}) },
		};
	}
	return {
		assetType: prefill?.type ?? "tool",
		name: prefill?.name ?? "",
		vendor: prefill?.vendor ?? "",
		purpose: "",
		useCase: "",
		dataCategories: [],
		users: "",
		justification: "",
		requestedDays: String(INTAKE_LIMITS.daysDefault),
		screening: {},
	};
}

const DETAIL_FIELDS = ["purpose", "useCase", "users", "justification"] as const;

/**
 * Submits a request, or (with `existing`) changes the details of one that
 * waits. What it asks for (type, name, vendor, asset) is fixed once submitted.
 */
export function IntakeFormDialog({
	open,
	prefill,
	existing,
	onClose,
	onSaved,
	screeningOnly = false,
}: {
	open: boolean;
	prefill: IntakePrefill | null;
	existing?: IntakeView | null;
	onClose: () => void;
	/** SHIELD: EU AI Act Art. 5 — only the screening, to answer one a request was held for (allowed in review too). */
	screeningOnly?: boolean;
	onSaved: (request: IntakeView) => void;
}) {
	const m = getMessage();
	const editing = !!existing;
	const [form, setForm] = useState<Form>(() => formOf(prefill, existing ?? null));
	const [err, setErr] = useState("");
	const { fireRequest, isLoading: saving } = useFetchWrapper<{ request: IntakeView }>();

	useEffect(() => {
		if (!open) return;
		setForm(formOf(prefill, existing ?? null));
		setErr("");
	}, [open, prefill, existing]);

	if (!open) return null;

	const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
	const toggle = (c: IntakeDataCategory) =>
		setForm((f) => ({ ...f, dataCategories: f.dataCategories.includes(c) ? f.dataCategories.filter((x) => x !== c) : [...f.dataCategories, c] }));
	const days = Number(form.requestedDays);
	const daysOk = Number.isInteger(days) && days >= INTAKE_LIMITS.daysMin && days <= INTAKE_LIMITS.daysMax;
	const screened = PROHIBITED_PRACTICES.every((p) => typeof form.screening[p] === "boolean");
	const flagged = PROHIBITED_PRACTICES.filter((p) => form.screening[p] === true);
	const problem = screeningOnly
		? !screened
			? m.EU_SCREENING_REQUIRED
			: ""
		: !form.name.trim()
		? m.INTAKE_NAME_REQUIRED
		: form.assetType === "model" && !form.vendor.trim()
			? m.INTAKE_VENDOR_REQUIRED
			: !form.purpose.trim()
				? m.INTAKE_PURPOSE_REQUIRED
				: !form.justification.trim()
					? m.INTAKE_JUSTIFICATION_REQUIRED
					: !daysOk
						? m.INTAKE_INVALID_DAYS(INTAKE_LIMITS.daysMin, INTAKE_LIMITS.daysMax)
						: !screened
							? m.EU_SCREENING_REQUIRED
							: "";

	const body = (): Record<string, unknown> => {
		if (!existing) {
			return {
				assetType: form.assetType,
				assetKey: prefill?.key || undefined,
				name: form.name.trim(),
				vendor: form.vendor.trim() || undefined,
				purpose: form.purpose.trim(),
				useCase: form.useCase.trim(),
				dataCategories: form.dataCategories,
				users: form.users.trim(),
				justification: form.justification.trim(),
				requestedDays: days,
				prohibitedScreening: form.screening,
			};
		}
		// SHIELD: answering a held screening sends the answers alone.
		if (screeningOnly) return screened ? { action: "update", prohibitedScreening: form.screening } : { action: "update" };
		// Only what changed.
		const out: Record<string, unknown> = { action: "update" };
		for (const field of DETAIL_FIELDS) if (form[field].trim() !== existing[field]) out[field] = form[field].trim();
		const before = [...existing.dataCategories].sort().join(",");
		if ([...form.dataCategories].sort().join(",") !== before) out.dataCategories = form.dataCategories;
		if (days !== existing.requestedDays) out.requestedDays = days;
		// SHIELD: EU AI Act Art. 5 — the answers, when they changed (or a request from before screening is answered).
		if (screened && JSON.stringify(PROHIBITED_PRACTICES.map((p) => form.screening[p])) !== JSON.stringify(PROHIBITED_PRACTICES.map((p) => existing.prohibitedScreening?.answers[p]))) {
			out.prohibitedScreening = form.screening;
		}
		return out;
	};
	const payload = body();
	const unchanged = editing && Object.keys(payload).length === 1;

	const submit = () => {
		setErr("");
		fireRequest({
			requestType: editing ? "PATCH" : "POST",
			url: editing ? `/api/governance/intake/${encodeURIComponent(existing!.id)}` : "/api/governance/intake",
			responseDataKey: "data",
			body: JSON.stringify(payload),
			successCb: (data?: { request?: IntakeView }) => {
				toast.success(editing ? m.INTAKE_UI_SAVED : m.INTAKE_UI_SUBMITTED, { id: "intake-form" });
				if (data?.request) onSaved(data.request);
			},
			failureCb: (message?: string) => {
				setErr(message || m.INTAKE_UI_SAVE_FAILED);
				toast.error(message || m.INTAKE_UI_SAVE_FAILED, { id: "intake-form" });
			},
		});
	};

	const locked = saving || editing || !!prefill;
	const area = (key: (typeof DETAIL_FIELDS)[number], label: string, max: number, rows = 3) => (
		<FormField id={`intake-${key}`} label={label}>
			<Textarea id={`intake-${key}`} className="text-sm" rows={rows} maxLength={max} value={form[key]} onChange={(e) => set(key, e.target.value)} disabled={saving} />
		</FormField>
	);

	return (
		<Dialog open onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>{screeningOnly ? m.EU_SCREENING_ANSWER_TITLE : editing ? m.INTAKE_UI_EDIT_DETAILS : m.INTAKE_UI_FORM_TITLE}</DialogTitle>
					<DialogDescription>{screeningOnly ? m.EU_SCREENING_ANSWER_DESCRIPTION : m.INTAKE_UI_FORM_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-3" data-testid="intake-form">
					{/* SHIELD: answering a held screening shows only the screening. */}
					{screeningOnly ? null : (
						<>
							<p className="rounded-sm border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
								{m.INTAKE_UI_FORM_GUIDANCE}
							</p>
							{/* SHIELD: a pre-fill without a key (from the VS Code extension) is not from the inventory. */}
							{prefill?.key && !editing ? (
								<div className="flex flex-col gap-0.5 rounded-sm border border-stone-200 p-2 text-xs dark:border-stone-800">
									<span className="text-stone-600 dark:text-stone-300">{m.INTAKE_UI_FROM_INVENTORY}</span>
									<span className="text-stone-500 dark:text-stone-400">
										{m.INTAKE_UI_FIELD_ASSET_KEY}: <span className="font-mono">{prefill.key}</span>
									</span>
								</div>
							) : null}
							<div className="grid gap-3 sm:grid-cols-3">
								<FormField id="intake-type" label={m.INTAKE_UI_FIELD_TYPE}>
									<Select value={form.assetType} onValueChange={(v) => set("assetType", v as IntakeAssetType)} disabled={locked}>
										<SelectTrigger id="intake-type" className="h-8 text-xs">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{INTAKE_ASSET_TYPES.map((t) => (
												<SelectItem key={t} value={t}>
													{m.INVENTORY_TYPE_LABELS[t] || t}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</FormField>
								<div className="sm:col-span-2">
									<FormField id="intake-name" label={m.INTAKE_UI_FIELD_NAME} hint={editing ? undefined : m.INTAKE_UI_FIELD_NAME_HINT}>
										<Input id="intake-name" className="h-8 text-sm" maxLength={INTAKE_LIMITS.name} value={form.name} onChange={(e) => set("name", e.target.value)} disabled={locked} />
									</FormField>
								</div>
							</div>
							<FormField id="intake-vendor" label={m.INTAKE_UI_FIELD_VENDOR} hint={editing ? undefined : m.INTAKE_UI_FIELD_VENDOR_HINT}>
								<Input
									id="intake-vendor"
									className="h-8 text-sm"
									maxLength={INTAKE_LIMITS.vendor}
									value={form.vendor}
									onChange={(e) => set("vendor", e.target.value)}
									disabled={saving || editing || (!!prefill && !!prefill.vendor)}
								/>
							</FormField>
							{area("purpose", m.INTAKE_UI_FIELD_PURPOSE, INTAKE_LIMITS.purpose)}
							<FormField id="intake-useCase" label={m.INTAKE_UI_FIELD_USE_CASE}>
								<Input id="intake-useCase" className="h-8 text-sm" maxLength={INTAKE_LIMITS.useCase} value={form.useCase} onChange={(e) => set("useCase", e.target.value)} disabled={saving} />
							</FormField>
							<fieldset className="flex flex-col gap-1">
								<legend className="mb-1 text-xs font-medium text-stone-700 dark:text-stone-300">{m.INTAKE_UI_FIELD_DATA}</legend>
								<div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
									{INTAKE_DATA_CATEGORIES.map((c) => (
										<label key={c} className="flex items-center gap-1.5 text-xs text-stone-700 dark:text-stone-300">
											<input type="checkbox" checked={form.dataCategories.includes(c)} onChange={() => toggle(c)} disabled={saving} />
											{m.COLLECTOR_POLICY_AI_KIND_LABELS[c] || c}
										</label>
									))}
								</div>
							</fieldset>
							<FormField id="intake-users" label={m.INTAKE_UI_FIELD_USERS}>
								<Input id="intake-users" className="h-8 text-sm" maxLength={INTAKE_LIMITS.users} value={form.users} onChange={(e) => set("users", e.target.value)} disabled={saving} />
							</FormField>
							{area("justification", m.INTAKE_UI_FIELD_JUSTIFICATION, INTAKE_LIMITS.justification, 4)}
							<FormField id="intake-days" label={m.INTAKE_UI_FIELD_DAYS}>
								<Input
									id="intake-days"
									type="number"
									min={INTAKE_LIMITS.daysMin}
									max={INTAKE_LIMITS.daysMax}
									className="h-8 w-28 text-sm"
									value={form.requestedDays}
									onChange={(e) => set("requestedDays", e.target.value)}
									disabled={saving}
								/>
							</FormField>
						</>
					)}
					{/* SHIELD: EU AI Act Art. 5 — the prohibited-practice screening, every question answered. */}
					<fieldset className="flex flex-col gap-1.5 rounded-sm border border-stone-200 p-2 dark:border-stone-800" data-testid="intake-screening">
						<legend className="px-1 text-xs font-medium text-stone-700 dark:text-stone-300">{m.EU_SCREENING_TITLE}</legend>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.EU_SCREENING_HINT}</p>
						{PROHIBITED_PRACTICES.map((p) => (
							<div key={p} className="flex flex-col gap-1 border-t border-stone-100 pt-1.5 first:border-0 first:pt-0 sm:flex-row sm:items-center sm:justify-between dark:border-stone-800/60">
								<span id={`screen-${p}`} className="text-xs text-stone-700 dark:text-stone-300">
									{m.EU_PROHIBITED_QUESTIONS[p]}
								</span>
								<span role="radiogroup" aria-labelledby={`screen-${p}`} className="flex shrink-0 gap-3">
									{([true, false] as const).map((v) => (
										<label key={String(v)} className="flex items-center gap-1 text-xs text-stone-700 dark:text-stone-300">
											<input type="radio" name={`screen-${p}`} checked={form.screening[p] === v} onChange={() => set("screening", { ...form.screening, [p]: v })} disabled={saving} />
											{v ? m.EU_SCREENING_YES : m.EU_SCREENING_NO}
										</label>
									))}
								</span>
							</div>
						))}
						{flagged.length ? <p className="text-xs font-medium text-red-700 dark:text-red-400">{m.EU_SCREENING_FLAGGED}</p> : null}
					</fieldset>
					{problem || err ? (
						<p role="alert" className="text-xs text-red-700 dark:text-red-400">
							{err || problem}
						</p>
					) : null}
				</div>
				<DialogFooter>
					<Button type="button" variant="outline" size="sm" onClick={onClose}>
						{m.INTAKE_UI_CANCEL}
					</Button>
					<Button type="button" size="sm" disabled={!!problem || saving || unchanged} onClick={submit}>
						{saving ? (editing ? m.INTAKE_UI_SAVING : m.INTAKE_UI_SUBMITTING) : screeningOnly ? m.EU_SCREENING_SAVE : editing ? m.INTAKE_UI_SAVE_DETAILS : m.INTAKE_UI_SUBMIT}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
