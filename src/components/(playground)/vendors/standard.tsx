"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { MUTED, SECTION_CLASSES, callGateway } from "@/components/(playground)/data-gateway/shared";
import {
	DUE_DILIGENCE_REQUIREMENTS,
	STANDARD_DEFAULT_INPUT,
	VENDOR_LIMITS,
	VENDOR_REQUIREMENTS,
	type ProcurementStandard,
	type StandardInForce,
	type StandardInput,
	type VendorRequirement,
} from "@/lib/platform/governance/vendors/types";

// SHIELD: third-party vendor oversight — the organisation's vendor procurement
// standard: the version in force, the draft and its approval by a second
// person, and every version so far.

type StandardView = { versions: ProcurementStandard[]; draft: ProcurementStandard | null; inForce: StandardInForce; canManage: boolean };

const LABEL = "flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300";
const TEXTAREA = "min-h-16 w-full rounded-md border border-stone-200 bg-white px-2 py-1 text-sm text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100";

const inputOf = (s: ProcurementStandard | null | undefined): StandardInput =>
	s
		? {
				requirements: s.requirements,
				materialOnly: s.materialOnly,
				questionnaireMaxAgeMonths: s.questionnaireMaxAgeMonths,
				expiringWithinDays: s.expiringWithinDays,
				summary: s.summary,
				documentName: s.documentName,
				documentLocation: s.documentLocation,
				effectiveDate: s.effectiveDate,
			}
		: STANDARD_DEFAULT_INPUT;

export default function ProcurementStandardPanel({ onChanged }: { onChanged: () => void }) {
	const m = getMessage();
	const [view, setView] = useState<StandardView | null>(null);
	const [form, setForm] = useState<StandardInput | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const load = useCallback(async () => {
		setFailed(null);
		try {
			const v = await callGateway<StandardView>("/api/governance/vendors/standard");
			setView(v);
			setForm(inputOf(v.draft ?? v.versions[0]));
		} catch (e) {
			setFailed((e as Error).message || m.VENDORS_LOAD_FAILED);
		}
	}, [m.VENDORS_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	const act = async (run: () => Promise<unknown>, message: string) => {
		setBusy(true);
		setFailed(null);
		setNotice(null);
		try {
			await run();
			setNotice(message);
			await load();
			onChanged();
		} catch (e) {
			setFailed((e as Error).message || m.VENDORS_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	if (!view || !form) return <div className={SECTION_CLASSES}>{failed ? <p className="text-sm text-red-700 dark:text-red-300">{failed}</p> : <p className={MUTED}>{m.VENDORS_LOADING}</p>}</div>;
	const toggle = (r: VendorRequirement, on: boolean) =>
		setForm({ ...form, requirements: VENDOR_REQUIREMENTS.filter((x) => (x === r ? on : form.requirements.includes(x))) });
	const set = <K extends keyof StandardInput>(key: K, value: StandardInput[K]) => setForm({ ...form, [key]: value });
	const draft = view.draft;

	return (
		<div className={SECTION_CLASSES} aria-label={m.VENDORS_STANDARD_TITLE}>
			<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-50">{m.VENDORS_STANDARD_TITLE}</h3>
			<p className={MUTED}>{m.VENDORS_STANDARD_HINT}</p>
			{draft && <p className="text-xs text-amber-700 dark:text-amber-300">{m.VENDORS_STANDARD_DRAFT_OPEN(draft.version)}</p>}

			<fieldset className="flex flex-col gap-2" disabled={!view.canManage || busy}>
				<legend className="mb-1 text-xs font-semibold text-stone-700 dark:text-stone-200">{m.VENDORS_STANDARD_REQUIREMENTS}</legend>
				<div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
					{VENDOR_REQUIREMENTS.map((r) => (
						<label key={r} className="flex items-center gap-1 text-xs text-stone-700 dark:text-stone-200">
							<input type="checkbox" checked={form.requirements.includes(r)} onChange={(e) => toggle(r, e.target.checked)} />
							{m.VENDORS_REQUIREMENT_LABELS[r]}
							<span className={MUTED}>{DUE_DILIGENCE_REQUIREMENTS.includes(r) ? m.VENDORS_REQUIREMENT_GROUP_DUE_DILIGENCE : m.VENDORS_REQUIREMENT_GROUP_CONTRACT}</span>
						</label>
					))}
				</div>
				<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
					<label className={LABEL}>
						{m.VENDORS_STANDARD_FIELD_LABELS.questionnaireMaxAgeMonths}
						<Input
							type="number"
							min={VENDOR_LIMITS.questionnaireMinMonths}
							max={VENDOR_LIMITS.questionnaireMaxMonths}
							value={form.questionnaireMaxAgeMonths}
							onChange={(e) => set("questionnaireMaxAgeMonths", Number(e.target.value) || 12)}
						/>
					</label>
					<label className={LABEL}>
						{m.VENDORS_STANDARD_FIELD_LABELS.expiringWithinDays}
						<Input type="number" min={VENDOR_LIMITS.expiringMinDays} max={VENDOR_LIMITS.expiringMaxDays} value={form.expiringWithinDays} onChange={(e) => set("expiringWithinDays", Number(e.target.value) || 60)} />
					</label>
					<label className={LABEL}>
						{m.VENDORS_STANDARD_FIELD_LABELS.effectiveDate}
						<Input type="date" value={form.effectiveDate ?? ""} onChange={(e) => set("effectiveDate", e.target.value || null)} />
					</label>
					<label className="flex items-center gap-1 text-xs text-stone-600 dark:text-stone-300">
						<input type="checkbox" checked={form.materialOnly} onChange={(e) => set("materialOnly", e.target.checked)} />
						{m.VENDORS_STANDARD_FIELD_LABELS.materialOnly}
					</label>
					<label className={LABEL}>
						{m.VENDORS_STANDARD_FIELD_LABELS.documentName}
						<Input value={form.documentName} maxLength={VENDOR_LIMITS.docName} onChange={(e) => set("documentName", e.target.value)} />
					</label>
					<label className={LABEL}>
						{m.VENDORS_STANDARD_FIELD_LABELS.documentLocation}
						<Input value={form.documentLocation} maxLength={VENDOR_LIMITS.docLocation} onChange={(e) => set("documentLocation", e.target.value)} />
					</label>
				</div>
				<label className={LABEL}>
					{m.VENDORS_STANDARD_FIELD_LABELS.summary}
					<textarea className={TEXTAREA} value={form.summary} maxLength={VENDOR_LIMITS.standardSummary} onChange={(e) => set("summary", e.target.value)} />
				</label>
			</fieldset>

			{failed && (
				<p role="alert" className="text-xs text-red-700 dark:text-red-300">
					{failed}
				</p>
			)}
			{notice && (
				<p role="status" className="text-xs text-emerald-700 dark:text-emerald-300">
					{notice}
				</p>
			)}
			{view.canManage ? (
				<div className="flex flex-wrap gap-2">
					<Button size="sm" disabled={busy} onClick={() => act(() => callGateway("/api/governance/vendors/standard", { method: "PUT", body: JSON.stringify(form) }), m.VENDORS_STANDARD_SAVED)}>
						{m.VENDORS_STANDARD_SAVE_DRAFT}
					</Button>
					{draft && (
						<>
							<Button size="sm" variant="outline" disabled={busy} onClick={() => act(() => callGateway("/api/governance/vendors/standard", { method: "POST", body: JSON.stringify({ action: "approve" }) }), m.VENDORS_STANDARD_APPROVED)}>
								{m.VENDORS_STANDARD_APPROVE}
							</Button>
							<Button size="sm" variant="outline" disabled={busy} onClick={() => act(() => callGateway("/api/governance/vendors/standard", { method: "POST", body: JSON.stringify({ action: "discard" }) }), m.VENDORS_STANDARD_DISCARDED)}>
								{m.VENDORS_STANDARD_DISCARD}
							</Button>
						</>
					)}
				</div>
			) : (
				<p className={MUTED}>{m.VENDORS_READ_ONLY}</p>
			)}

			{view.versions.length > 0 && (
				<table className="w-full text-left text-xs">
					<thead className="text-stone-600 dark:text-stone-300">
						<tr>
							<th className="py-1 pr-2 font-medium">{m.VENDORS_STANDARD_COL_VERSION}</th>
							<th className="py-1 pr-2 font-medium">{m.VENDORS_STANDARD_COL_STATUS}</th>
							<th className="py-1 pr-2 font-medium">{m.VENDORS_STANDARD_COL_EFFECTIVE}</th>
							<th className="py-1 pr-2 font-medium">{m.VENDORS_STANDARD_COL_APPROVED}</th>
							<th className="py-1 pr-2 font-medium">{m.VENDORS_STANDARD_COL_REQUIREMENTS}</th>
						</tr>
					</thead>
					<tbody>
						{view.versions.map((s) => (
							<tr key={s.id} className="border-t border-stone-100 align-top dark:border-stone-800">
								<td className="py-1 pr-2">{s.version}</td>
								<td className="py-1 pr-2">{m.VENDORS_STANDARD_STATUS_LABELS[s.status]}</td>
								<td className="py-1 pr-2">{s.effectiveDate ?? ""}</td>
								<td className="py-1 pr-2">{s.approvedAt ? s.approvedAt.slice(0, 10) : ""}</td>
								<td className="py-1 pr-2">{s.requirements.map((r) => m.VENDORS_REQUIREMENT_LABELS[r] ?? r).join(", ")}</td>
							</tr>
						))}
					</tbody>
				</table>
			)}
		</div>
	);
}
