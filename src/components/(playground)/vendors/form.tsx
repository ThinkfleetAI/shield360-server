"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { MUTED, SECTION_CLASSES, SELECT_CLASSES, callGateway } from "@/components/(playground)/data-gateway/shared";
import {
	ASSURANCE_TYPES,
	DOCUMENT_KINDS,
	PROFESSIONAL_SERVICES,
	QUESTIONNAIRE_RESULTS,
	VENDOR_CATEGORIES,
	VENDOR_DEFAULTS,
	VENDOR_FIELDS,
	VENDOR_LIMITS,
	VENDOR_RISK_RATINGS,
	VENDOR_STATUSES,
	VENDOR_SYSTEM_ROLES,
	type AssuranceReport,
	type Vendor,
	type VendorDocument,
	type VendorInput,
	type VendorSystem,
} from "@/lib/platform/governance/vendors/types";
import type { FindingOption, Prefill, SystemOption } from "./shared";
import { cn } from "@/lib/utils";

// SHIELD: third-party vendor oversight — record a vendor or change one. The
// server checks every field again; this only shapes the request.

type Props = {
	vendor: Vendor | null;
	prefill?: Prefill;
	options: { systems: SystemOption[]; findings: FindingOption[] } | null;
	onCancel: () => void;
	onSaved: (vendor: Vendor, message: string) => void;
};

const LABEL = "flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300";
const TEXTAREA = "min-h-16 w-full rounded-md border border-stone-200 bg-white px-2 py-1 text-sm text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100";

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<fieldset className="flex flex-col gap-2">
			<legend className="mb-1 text-xs font-semibold text-stone-700 dark:text-stone-200">{title}</legend>
			{children}
		</fieldset>
	);
}

/** A yes / no / not recorded choice. */
function TriState({ label, value, onChange }: { label: string; value: boolean | null; onChange: (v: boolean | null) => void }) {
	const m = getMessage();
	return (
		<label className={LABEL}>
			{label}
			<select className={SELECT_CLASSES} value={value === null ? "" : value ? "yes" : "no"} onChange={(e) => onChange(e.target.value === "" ? null : e.target.value === "yes")}>
				<option value="">{m.VENDORS_NOT_RECORDED}</option>
				<option value="yes">{m.VENDORS_YES}</option>
				<option value="no">{m.VENDORS_NO}</option>
			</select>
		</label>
	);
}

function DayInput({ label, value, onChange }: { label: string; value: string | null; onChange: (v: string | null) => void }) {
	return (
		<label className={LABEL}>
			{label}
			<Input type="date" value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} />
		</label>
	);
}

export default function VendorForm({ vendor, prefill, options, onCancel, onSaved }: Props) {
	const m = getMessage();
	const initial: VendorInput = vendor
		? (Object.fromEntries(VENDOR_FIELDS.map((f) => [f, vendor[f]])) as VendorInput)
		: { ...VENDOR_DEFAULTS, ...(prefill ? { name: prefill.name, category: prefill.category } : {}) };
	const [form, setForm] = useState<VendorInput>(initial);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const set = <K extends keyof VendorInput>(key: K, value: VendorInput[K]) => setForm((f) => ({ ...f, [key]: value }));
	const systems = options?.systems ?? [];
	const findings = options?.findings ?? [];

	const setSystem = (i: number, patch: Partial<VendorSystem>) => set("systems", form.systems.map((s, j) => (j === i ? { ...s, ...patch } : s)));
	const setReport = (i: number, patch: Partial<AssuranceReport>) => set("assuranceReports", form.assuranceReports.map((r, j) => (j === i ? { ...r, ...patch } : r)));
	const setDocument = (i: number, patch: Partial<VendorDocument>) => set("documents", form.documents.map((d, j) => (j === i ? { ...d, ...patch } : d)));

	const save = async () => {
		setSaving(true);
		setError(null);
		try {
			if (vendor) {
				const { vendor: saved } = await callGateway<{ vendor: Vendor }>(`/api/governance/vendors/${encodeURIComponent(vendor.id)}`, { method: "PATCH", body: JSON.stringify(form) });
				onSaved(saved, m.VENDORS_SAVED);
			} else {
				const body = prefill ? { ...form, vendorKey: prefill.vendorKey } : form;
				const saved = await callGateway<Vendor>("/api/governance/vendors", { method: "POST", body: JSON.stringify(body) });
				onSaved(saved, m.VENDORS_CREATED);
			}
		} catch (e) {
			setError((e as Error).message || m.VENDORS_SAVE_FAILED);
			setSaving(false);
		}
	};

	return (
		<form
			className={SECTION_CLASSES}
			aria-label={vendor ? m.VENDORS_FORM_EDIT_TITLE : m.VENDORS_FORM_NEW_TITLE}
			onSubmit={(e) => {
				e.preventDefault();
				save();
			}}
		>
			<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-50">{vendor ? m.VENDORS_FORM_EDIT_TITLE : m.VENDORS_FORM_NEW_TITLE}</h3>
			{!vendor && !prefill && <p className={MUTED}>{m.VENDORS_FORM_MANUAL_HINT}</p>}

			<Section title={m.VENDORS_SECTION_VENDOR}>
				<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
					<label className={LABEL}>
						{m.VENDORS_FIELD_LABELS.name}
						<Input value={form.name} maxLength={VENDOR_LIMITS.name} required disabled={!!prefill} onChange={(e) => set("name", e.target.value)} />
					</label>
					<label className={LABEL}>
						{m.VENDORS_FIELD_LABELS.category}
						<select className={SELECT_CLASSES} value={form.category} onChange={(e) => set("category", e.target.value as VendorInput["category"])}>
							{VENDOR_CATEGORIES.map((c) => (
								<option key={c} value={c}>
									{m.VENDORS_CATEGORY_LABELS[c]}
								</option>
							))}
						</select>
					</label>
					{form.category === "professional_services" && (
						<label className={LABEL}>
							{m.VENDORS_FIELD_LABELS.professionalService}
							<select className={SELECT_CLASSES} value={form.professionalService} onChange={(e) => set("professionalService", e.target.value as VendorInput["professionalService"])}>
								<option value="">{m.VENDORS_NOT_RECORDED}</option>
								{PROFESSIONAL_SERVICES.map((p) => (
									<option key={p} value={p}>
										{m.VENDORS_PROFESSIONAL_LABELS[p]}
									</option>
								))}
							</select>
						</label>
					)}
					<label className={LABEL}>
						{m.VENDORS_FIELD_LABELS.status}
						<select className={SELECT_CLASSES} value={form.status} onChange={(e) => set("status", e.target.value as VendorInput["status"])}>
							{VENDOR_STATUSES.map((s) => (
								<option key={s} value={s}>
									{m.VENDORS_STATUS_LABELS[s]}
								</option>
							))}
						</select>
					</label>
					{form.status !== "active" && (
						<label className={LABEL}>
							{m.VENDORS_FIELD_LABELS.statusReason}
							<Input value={form.statusReason} maxLength={VENDOR_LIMITS.reason} onChange={(e) => set("statusReason", e.target.value)} />
						</label>
					)}
					<label className={LABEL}>
						{m.VENDORS_FIELD_LABELS.relationshipOwner}
						<Input value={form.relationshipOwner} maxLength={VENDOR_LIMITS.owner} onChange={(e) => set("relationshipOwner", e.target.value)} />
					</label>
					<label className="flex items-center gap-1 text-xs text-stone-600 dark:text-stone-300">
						<input type="checkbox" checked={form.material} onChange={(e) => set("material", e.target.checked)} />
						{m.VENDORS_FIELD_LABELS.material}
					</label>
				</div>
				<label className={LABEL}>
					{m.VENDORS_FIELD_LABELS.services}
					<textarea className={TEXTAREA} value={form.services} maxLength={VENDOR_LIMITS.services} onChange={(e) => set("services", e.target.value)} />
				</label>
			</Section>

			<Section title={m.VENDORS_SECTION_SYSTEMS}>
				<p className={MUTED}>{m.VENDORS_SYSTEMS_HINT}</p>
				{form.systems.map((s, i) => (
					<div key={i} className="grid grid-cols-1 items-end gap-2 sm:grid-cols-6">
						<label className={`${LABEL} sm:col-span-2`}>
							{m.VENDORS_COL_SYSTEM}
							<select className={SELECT_CLASSES} value={s.assetKey} onChange={(e) => setSystem(i, { assetKey: e.target.value })}>
								{!systems.some((o) => o.key === s.assetKey) && <option value={s.assetKey}>{s.assetKey}</option>}
								{systems.map((o) => (
									<option key={o.key} value={o.key}>
										{o.name}
									</option>
								))}
							</select>
						</label>
						<label className={LABEL}>
							{m.VENDORS_COL_ROLE}
							<select className={SELECT_CLASSES} value={s.role} onChange={(e) => setSystem(i, { role: e.target.value as VendorSystem["role"] })}>
								{VENDOR_SYSTEM_ROLES.map((r) => (
									<option key={r} value={r}>
										{m.VENDORS_ROLE_LABELS[r]}
									</option>
								))}
							</select>
						</label>
						<TriState label={m.VENDORS_COL_PURCHASED} value={s.purchased} onChange={(v) => setSystem(i, { purchased: v })} />
						<TriState label={m.VENDORS_COL_BUILT_FOR_COMPANY} value={s.builtForCompany} onChange={(v) => setSystem(i, { builtForCompany: v })} />
						<div className="flex items-end gap-1">
							<TriState label={m.VENDORS_COL_MODIFIABLE} value={s.modifiable} onChange={(v) => setSystem(i, { modifiable: v })} />
							<Button type="button" size="sm" variant="outline" onClick={() => set("systems", form.systems.filter((_, j) => j !== i))}>
								{m.VENDORS_REMOVE_ROW}
							</Button>
						</div>
					</div>
				))}
				{systems.length > 0 && form.systems.length < VENDOR_LIMITS.systems ? (
					<Button
						type="button"
						size="sm"
						variant="outline"
						className="self-start"
						onClick={() => {
							const next = systems.find((o) => !form.systems.some((s) => s.assetKey === o.key));
							if (next) set("systems", [...form.systems, { assetKey: next.key, role: "supplies", purchased: null, builtForCompany: null, modifiable: null }]);
						}}
					>
						{m.VENDORS_ADD_SYSTEM}
					</Button>
				) : (
					!systems.length && <p className={MUTED}>{m.VENDORS_NO_SYSTEM_OPTIONS}</p>
				)}
			</Section>

			<Section title={m.VENDORS_SECTION_CONTRACT}>
				<div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
					<DayInput label={m.VENDORS_FIELD_LABELS.contractStart} value={form.contractStart} onChange={(v) => set("contractStart", v)} />
					<DayInput label={m.VENDORS_FIELD_LABELS.contractEnd} value={form.contractEnd} onChange={(v) => set("contractEnd", v)} />
					<DayInput label={m.VENDORS_FIELD_LABELS.renewalDate} value={form.renewalDate} onChange={(v) => set("renewalDate", v)} />
					<label className="flex items-center gap-1 pt-5 text-xs text-stone-600 dark:text-stone-300">
						<input type="checkbox" checked={form.autoRenews} onChange={(e) => set("autoRenews", e.target.checked)} />
						{m.VENDORS_FIELD_LABELS.autoRenews}
					</label>
					<TriState label={m.VENDORS_FIELD_LABELS.auditRights} value={form.auditRights} onChange={(v) => set("auditRights", v)} />
					<TriState label={m.VENDORS_FIELD_LABELS.regulatoryCooperation} value={form.regulatoryCooperation} onChange={(v) => set("regulatoryCooperation", v)} />
					<TriState label={m.VENDORS_FIELD_LABELS.dataUseRestrictions} value={form.dataUseRestrictions} onChange={(v) => set("dataUseRestrictions", v)} />
					<TriState label={m.VENDORS_FIELD_LABELS.modelChangeNotice} value={form.modelChangeNotice} onChange={(v) => set("modelChangeNotice", v)} />
					<TriState label={m.VENDORS_FIELD_LABELS.subcontractorsDisclosed} value={form.subcontractorsDisclosed} onChange={(v) => set("subcontractorsDisclosed", v)} />
				</div>
				<label className={LABEL}>
					{m.VENDORS_FIELD_LABELS.subcontractors}
					<textarea className={TEXTAREA} value={form.subcontractors} maxLength={VENDOR_LIMITS.subcontractors} onChange={(e) => set("subcontractors", e.target.value)} />
				</label>
			</Section>

			<Section title={m.VENDORS_SECTION_DUE_DILIGENCE}>
				<div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
					<DayInput label={m.VENDORS_FIELD_LABELS.questionnaireDate} value={form.questionnaireDate} onChange={(v) => set("questionnaireDate", v)} />
					<label className={LABEL}>
						{m.VENDORS_FIELD_LABELS.questionnaireResult}
						<select className={SELECT_CLASSES} value={form.questionnaireResult ?? ""} onChange={(e) => set("questionnaireResult", (e.target.value || null) as VendorInput["questionnaireResult"])}>
							<option value="">{m.VENDORS_NOT_RECORDED}</option>
							{QUESTIONNAIRE_RESULTS.map((q) => (
								<option key={q} value={q}>
									{m.VENDORS_QUESTIONNAIRE_LABELS[q]}
								</option>
							))}
						</select>
					</label>
					<DayInput label={m.VENDORS_FIELD_LABELS.modelDocsReceivedAt} value={form.modelDocsReceivedAt} onChange={(v) => set("modelDocsReceivedAt", v)} />
					<DayInput label={m.VENDORS_FIELD_LABELS.validationEvidenceAt} value={form.validationEvidenceAt} onChange={(v) => set("validationEvidenceAt", v)} />
					<label className={`${LABEL} sm:col-span-2`}>
						{m.VENDORS_FIELD_LABELS.insuranceCoverage}
						<Input value={form.insuranceCoverage} maxLength={VENDOR_LIMITS.insurance} onChange={(e) => set("insuranceCoverage", e.target.value)} />
					</label>
					<DayInput label={m.VENDORS_FIELD_LABELS.insuranceExpiresAt} value={form.insuranceExpiresAt} onChange={(v) => set("insuranceExpiresAt", v)} />
				</div>
				<p className={MUTED}>{m.VENDORS_REPORTS_HINT}</p>
				{form.assuranceReports.map((r, i) => (
					<div key={i} className="grid grid-cols-1 items-end gap-2 sm:grid-cols-5">
						<label className={LABEL}>
							{m.VENDORS_FIELD_LABELS.assuranceReports}
							<select className={SELECT_CLASSES} value={r.type} onChange={(e) => setReport(i, { type: e.target.value as AssuranceReport["type"] })}>
								{ASSURANCE_TYPES.map((t) => (
									<option key={t} value={t}>
										{m.VENDORS_ASSURANCE_LABELS[t]}
									</option>
								))}
							</select>
						</label>
						<DayInput label={m.VENDORS_REPORT_PERIOD_START} value={r.periodStart} onChange={(v) => setReport(i, { periodStart: v })} />
						<DayInput label={m.VENDORS_REPORT_PERIOD_END} value={r.periodEnd} onChange={(v) => setReport(i, { periodEnd: v })} />
						<DayInput label={m.VENDORS_REPORT_EXPIRES} value={r.expiresAt} onChange={(v) => setReport(i, { expiresAt: v })} />
						<Button type="button" size="sm" variant="outline" onClick={() => set("assuranceReports", form.assuranceReports.filter((_, j) => j !== i))}>
							{m.VENDORS_REMOVE_ROW}
						</Button>
					</div>
				))}
				{form.assuranceReports.length < VENDOR_LIMITS.reports && (
					<Button
						type="button"
						size="sm"
						variant="outline"
						className="self-start"
						onClick={() => set("assuranceReports", [...form.assuranceReports, { type: "soc2_type2", periodStart: null, periodEnd: null, expiresAt: null }])}
					>
						{m.VENDORS_ADD_REPORT}
					</Button>
				)}
			</Section>

			<Section title={m.VENDORS_SECTION_RISK}>
				<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
					<label className={LABEL}>
						{m.VENDORS_FIELD_LABELS.riskRating}
						<select className={SELECT_CLASSES} value={form.riskRating ?? ""} onChange={(e) => set("riskRating", (e.target.value || null) as VendorInput["riskRating"])}>
							<option value="">{m.VENDORS_NOT_RATED}</option>
							{VENDOR_RISK_RATINGS.map((r) => (
								<option key={r} value={r}>
									{m.VENDORS_RISK_LABELS[r]}
								</option>
							))}
						</select>
					</label>
					<DayInput label={m.VENDORS_FIELD_LABELS.lastReviewedAt} value={form.lastReviewedAt} onChange={(v) => set("lastReviewedAt", v)} />
					<label className={LABEL}>
						{m.VENDORS_FIELD_LABELS.reviewCadenceMonths}
						<Input
							type="number"
							min={VENDOR_LIMITS.cadenceMinMonths}
							max={VENDOR_LIMITS.cadenceMaxMonths}
							value={form.reviewCadenceMonths}
							onChange={(e) => set("reviewCadenceMonths", Number(e.target.value) || VENDOR_LIMITS.defaultCadenceMonths)}
						/>
					</label>
				</div>
				<label className={LABEL}>
					{m.VENDORS_FIELD_LABELS.riskReason}
					<textarea className={TEXTAREA} value={form.riskReason} maxLength={VENDOR_LIMITS.reason} onChange={(e) => set("riskReason", e.target.value)} />
				</label>
				{findings.length > 0 || form.findingIds.length > 0 ? (
					<label className={LABEL}>
						{m.VENDORS_FIELD_LABELS.findingIds}
						<select
							multiple
							className={cn(SELECT_CLASSES, "h-24")}
							value={form.findingIds}
							onChange={(e) => set("findingIds", Array.from(e.target.selectedOptions).map((o) => o.value).slice(0, VENDOR_LIMITS.findings))}
						>
							{form.findingIds
								.filter((id) => !findings.some((f) => f.id === id))
								.map((id) => (
									<option key={id} value={id}>
										{id}
									</option>
								))}
							{findings.map((f) => (
								<option key={f.id} value={f.id}>
									{`${m.FINDING_SEVERITY_LABELS[f.severity] || f.severity} · ${f.title}`}
								</option>
							))}
						</select>
					</label>
				) : (
					<p className={MUTED}>{m.VENDORS_NO_FINDING_OPTIONS}</p>
				)}
			</Section>

			<Section title={m.VENDORS_SECTION_DOCUMENTS}>
				<p className={MUTED}>{m.VENDORS_DOCUMENTS_HINT}</p>
				{form.documents.map((d, i) => (
					<div key={i} className="grid grid-cols-1 items-end gap-2 sm:grid-cols-5">
						<label className={LABEL}>
							{m.VENDORS_DOCUMENT_KIND}
							<select className={SELECT_CLASSES} value={d.kind} onChange={(e) => setDocument(i, { kind: e.target.value as VendorDocument["kind"] })}>
								{DOCUMENT_KINDS.map((k) => (
									<option key={k} value={k}>
										{m.VENDORS_DOCUMENT_KIND_LABELS[k]}
									</option>
								))}
							</select>
						</label>
						<label className={LABEL}>
							{m.VENDORS_DOCUMENT_NAME}
							<Input value={d.name} maxLength={VENDOR_LIMITS.docName} onChange={(e) => setDocument(i, { name: e.target.value })} />
						</label>
						<label className={LABEL}>
							{m.VENDORS_DOCUMENT_LOCATION}
							<Input value={d.location} maxLength={VENDOR_LIMITS.docLocation} onChange={(e) => setDocument(i, { location: e.target.value })} />
						</label>
						<DayInput label={m.VENDORS_DOCUMENT_DATE} value={d.date} onChange={(v) => setDocument(i, { date: v })} />
						<Button type="button" size="sm" variant="outline" onClick={() => set("documents", form.documents.filter((_, j) => j !== i))}>
							{m.VENDORS_REMOVE_ROW}
						</Button>
					</div>
				))}
				{form.documents.length < VENDOR_LIMITS.documents && (
					<Button type="button" size="sm" variant="outline" className="self-start" onClick={() => set("documents", [...form.documents, { kind: "contract", name: "", location: "", date: null }])}>
						{m.VENDORS_ADD_DOCUMENT}
					</Button>
				)}
			</Section>

			{error && (
				<p role="alert" className="text-xs text-red-700 dark:text-red-300">
					{error}
				</p>
			)}
			<div className="flex gap-2">
				<Button type="submit" size="sm" disabled={saving || !form.name.trim()}>
					{saving ? m.VENDORS_SAVING : m.VENDORS_SAVE}
				</Button>
				<Button type="button" size="sm" variant="outline" onClick={onCancel} disabled={saving}>
					{m.VENDORS_CANCEL}
				</Button>
			</div>
		</form>
	);
}
