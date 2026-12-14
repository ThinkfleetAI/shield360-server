"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { Chip, MUTED, SECTION_CLASSES, callGateway } from "@/components/(playground)/data-gateway/shared";
import { reportExpiry, type VendorAssessment } from "@/lib/platform/governance/vendors/assess";
import type { StandardInForce, Vendor } from "@/lib/platform/governance/vendors/types";
import { findingHref } from "@/lib/platform/governance/findings/types";
import { DueDiligenceChip, RequirementChip, yesNo } from "./shared";

// SHIELD: third-party vendor oversight — one vendor: what is recorded, the
// standard's checks against it, its AI systems and its findings.

type Detail = {
	vendor: Vendor;
	assessment: VendorAssessment;
	standard: StandardInForce;
	assetNames: Record<string, string>;
	findings: { id: string; severity: string; status: string; dueDate: string }[];
	canManage: boolean;
};

function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex flex-col gap-0.5">
			<span className={MUTED}>{label}</span>
			<span className="text-xs text-stone-800 dark:text-stone-100">{children}</span>
		</div>
	);
}

export default function VendorDetail({ id, onClose, onChanged, onEdit }: { id: string; onClose: () => void; onChanged: () => void; onEdit: (vendor: Vendor) => void }) {
	const m = getMessage();
	const [detail, setDetail] = useState<Detail | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [confirming, setConfirming] = useState(false);

	useEffect(() => {
		let live = true;
		callGateway<Detail>(`/api/governance/vendors/${encodeURIComponent(id)}`)
			.then((d) => live && setDetail(d))
			.catch((e) => live && setFailed((e as Error).message || m.VENDORS_LOAD_FAILED));
		return () => {
			live = false;
		};
	}, [id, m.VENDORS_LOAD_FAILED]);

	const remove = async () => {
		setBusy(true);
		try {
			await callGateway(`/api/governance/vendors/${encodeURIComponent(id)}`, { method: "DELETE" });
			onChanged();
		} catch (e) {
			setFailed((e as Error).message);
			setBusy(false);
		}
	};

	if (failed && !detail) {
		return (
			<div className={SECTION_CLASSES}>
				<p className="text-sm text-red-700 dark:text-red-300">{failed}</p>
				<Button size="sm" variant="outline" onClick={onClose}>
					{m.VENDORS_CLOSE}
				</Button>
			</div>
		);
	}
	if (!detail) return <p className={MUTED}>{m.VENDORS_LOADING}</p>;
	const { vendor: v, assessment, standard } = detail;
	const day = (d: string | null) => d ?? m.VENDORS_NOT_RECORDED;

	return (
		<div className={SECTION_CLASSES} aria-label={m.VENDORS_DETAIL_LABEL(v.name)}>
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="flex flex-col gap-1">
					<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-50">{v.name}</h3>
					<div className="flex flex-wrap items-center gap-1">
						<DueDiligenceChip status={assessment.status} />
						<Chip>{m.VENDORS_CATEGORY_LABELS[v.category]}</Chip>
						{v.professionalService && <Chip>{m.VENDORS_PROFESSIONAL_LABELS[v.professionalService]}</Chip>}
						{v.material && <Chip tone="warn">{m.VENDORS_MATERIAL}</Chip>}
						{v.status !== "active" && <Chip>{m.VENDORS_STATUS_LABELS[v.status]}</Chip>}
						<span className={MUTED}>{v.vendorKey}</span>
					</div>
				</div>
				<div className="flex flex-wrap gap-1">
					{detail.canManage && (
						<Button size="sm" onClick={() => onEdit(v)} disabled={busy}>
							{m.VENDORS_EDIT}
						</Button>
					)}
					{detail.canManage &&
						(confirming ? (
							<>
								<Button size="sm" variant="destructive" onClick={remove} disabled={busy}>
									{m.VENDORS_REMOVE_CONFIRM}
								</Button>
								<Button size="sm" variant="outline" onClick={() => setConfirming(false)} disabled={busy}>
									{m.VENDORS_CANCEL}
								</Button>
							</>
						) : (
							<Button size="sm" variant="outline" onClick={() => setConfirming(true)} disabled={busy}>
								{m.VENDORS_REMOVE}
							</Button>
						))}
					<Button size="sm" variant="outline" onClick={onClose}>
						{m.VENDORS_CLOSE}
					</Button>
				</div>
			</div>
			{failed && <p className="text-xs text-red-700 dark:text-red-300">{failed}</p>}
			{v.statusReason && <p className={MUTED}>{v.statusReason}</p>}

			<div className="flex flex-col gap-2">
				<h4 className="text-xs font-semibold text-stone-700 dark:text-stone-200">{m.VENDORS_SECTION_DUE_DILIGENCE}</h4>
				<p className={MUTED}>{standard.version === null ? m.VENDORS_STANDARD_DEFAULT_IN_FORCE : m.VENDORS_STANDARD_IN_FORCE(standard.version, standard.effectiveDate ?? "")}</p>
				<div className="flex flex-wrap gap-1">
					{assessment.results.map((r) => (
						<RequirementChip key={r.requirement} result={r} />
					))}
				</div>
				<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
					<Field label={m.VENDORS_FIELD_LABELS.questionnaireDate}>
						{v.questionnaireDate ? `${v.questionnaireDate} · ${v.questionnaireResult ? m.VENDORS_QUESTIONNAIRE_LABELS[v.questionnaireResult] : m.VENDORS_NOT_RECORDED}` : m.VENDORS_NOT_RECORDED}
					</Field>
					<Field label={m.VENDORS_FIELD_LABELS.modelDocsReceivedAt}>{day(v.modelDocsReceivedAt)}</Field>
					<Field label={m.VENDORS_FIELD_LABELS.validationEvidenceAt}>{day(v.validationEvidenceAt)}</Field>
					<Field label={m.VENDORS_FIELD_LABELS.insuranceCoverage}>{v.insuranceCoverage ? `${v.insuranceCoverage}${v.insuranceExpiresAt ? ` · ${m.VENDORS_EXPIRES_ON(v.insuranceExpiresAt)}` : ""}` : m.VENDORS_NOT_RECORDED}</Field>
				</div>
				{v.assuranceReports.length > 0 && (
					<ul className="flex flex-col gap-0.5 text-xs text-stone-700 dark:text-stone-200">
						{v.assuranceReports.map((r, i) => (
							<li key={i}>
								{m.VENDORS_ASSURANCE_LABELS[r.type]}
								{r.periodStart || r.periodEnd ? ` · ${m.VENDORS_PERIOD(r.periodStart ?? "", r.periodEnd ?? "")}` : ""}
								{reportExpiry(r) ? ` · ${m.VENDORS_EXPIRES_ON(reportExpiry(r)!)}` : ""}
							</li>
						))}
					</ul>
				)}
			</div>

			<div className="flex flex-col gap-2">
				<h4 className="text-xs font-semibold text-stone-700 dark:text-stone-200">{m.VENDORS_SECTION_CONTRACT}</h4>
				<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
					<Field label={m.VENDORS_FIELD_LABELS.contractStart}>{day(v.contractStart)}</Field>
					<Field label={m.VENDORS_FIELD_LABELS.contractEnd}>{v.contractEnd ? `${v.contractEnd}${v.autoRenews ? ` · ${m.VENDORS_AUTO_RENEWS}` : ""}` : m.VENDORS_NOT_RECORDED}</Field>
					<Field label={m.VENDORS_FIELD_LABELS.renewalDate}>{day(v.renewalDate)}</Field>
					<Field label={m.VENDORS_FIELD_LABELS.auditRights}>{yesNo(v.auditRights)}</Field>
					<Field label={m.VENDORS_FIELD_LABELS.regulatoryCooperation}>{yesNo(v.regulatoryCooperation)}</Field>
					<Field label={m.VENDORS_FIELD_LABELS.dataUseRestrictions}>{yesNo(v.dataUseRestrictions)}</Field>
					<Field label={m.VENDORS_FIELD_LABELS.modelChangeNotice}>{yesNo(v.modelChangeNotice)}</Field>
					<Field label={m.VENDORS_FIELD_LABELS.subcontractorsDisclosed}>{yesNo(v.subcontractorsDisclosed)}</Field>
					{v.subcontractors && <Field label={m.VENDORS_FIELD_LABELS.subcontractors}>{v.subcontractors}</Field>}
				</div>
			</div>

			<div className="flex flex-col gap-2">
				<h4 className="text-xs font-semibold text-stone-700 dark:text-stone-200">{m.VENDORS_SECTION_SERVICES}</h4>
				<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
					<Field label={m.VENDORS_FIELD_LABELS.services}>{v.services || m.VENDORS_NOT_RECORDED}</Field>
					<Field label={m.VENDORS_FIELD_LABELS.relationshipOwner}>{v.relationshipOwner || m.VENDORS_NOT_RECORDED}</Field>
				</div>
				{v.systems.length ? (
					<table className="w-full text-left text-xs">
						<thead className="text-stone-600 dark:text-stone-300">
							<tr>
								<th className="py-1 pr-2 font-medium">{m.VENDORS_COL_SYSTEM}</th>
								<th className="py-1 pr-2 font-medium">{m.VENDORS_COL_ROLE}</th>
								<th className="py-1 pr-2 font-medium">{m.VENDORS_COL_PURCHASED}</th>
								<th className="py-1 pr-2 font-medium">{m.VENDORS_COL_BUILT_FOR_COMPANY}</th>
								<th className="py-1 pr-2 font-medium">{m.VENDORS_COL_MODIFIABLE}</th>
							</tr>
						</thead>
						<tbody>
							{v.systems.map((s) => (
								<tr key={s.assetKey} className="border-t border-stone-100 dark:border-stone-800">
									<td className="py-1 pr-2 text-stone-800 dark:text-stone-100">{detail.assetNames[s.assetKey] || s.assetKey}</td>
									<td className="py-1 pr-2">{m.VENDORS_ROLE_LABELS[s.role]}</td>
									<td className="py-1 pr-2">{yesNo(s.purchased)}</td>
									<td className="py-1 pr-2">{yesNo(s.builtForCompany)}</td>
									<td className="py-1 pr-2">{yesNo(s.modifiable)}</td>
								</tr>
							))}
						</tbody>
					</table>
				) : (
					<p className={MUTED}>{m.VENDORS_NO_SYSTEMS}</p>
				)}
			</div>

			<div className="flex flex-col gap-2">
				<h4 className="text-xs font-semibold text-stone-700 dark:text-stone-200">{m.VENDORS_SECTION_RISK}</h4>
				<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
					<Field label={m.VENDORS_FIELD_LABELS.riskRating}>{v.riskRating ? m.VENDORS_RISK_LABELS[v.riskRating] : m.VENDORS_NOT_RATED}</Field>
					<Field label={m.VENDORS_FIELD_LABELS.lastReviewedAt}>{v.lastReviewedAt ?? m.VENDORS_NEVER_REVIEWED}</Field>
					<Field label={m.VENDORS_NEXT_REVIEW}>{v.nextReviewAt ? m.VENDORS_NEXT_REVIEW_EVERY(v.nextReviewAt, v.reviewCadenceMonths) : m.VENDORS_NEVER_REVIEWED}</Field>
				</div>
				{v.riskReason && <p className="text-xs text-stone-700 dark:text-stone-200">{v.riskReason}</p>}
				{detail.findings.length > 0 && (
					<ul className="flex flex-col gap-0.5 text-xs">
						{detail.findings.map((f) => (
							<li key={f.id}>
								<a className="underline" href={findingHref(f.id)}>
									{m.VENDORS_FINDING_LINE(m.FINDING_SEVERITY_LABELS[f.severity] || f.severity, m.FINDING_STATUS_LABELS[f.status] || f.status, f.dueDate)}
								</a>
							</li>
						))}
					</ul>
				)}
			</div>

			{v.documents.length > 0 && (
				<div className="flex flex-col gap-2">
					<h4 className="text-xs font-semibold text-stone-700 dark:text-stone-200">{m.VENDORS_SECTION_DOCUMENTS}</h4>
					<ul className="flex flex-col gap-0.5 text-xs text-stone-700 dark:text-stone-200">
						{v.documents.map((d, i) => (
							<li key={i}>
								{`${m.VENDORS_DOCUMENT_KIND_LABELS[d.kind]} · ${d.name}`}
								{d.date ? ` · ${d.date}` : ""}
								{d.location ? <span className={MUTED}>{` · ${d.location}`}</span> : null}
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}
