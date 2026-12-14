// SHIELD: third-party vendor oversight — the export: the environment's vendors
// as CSV (one row per vendor) or JSON (each vendor's oversight summary, the
// shape exporters read), with the standard they were judged against.

import getMessage from "@/constants/messages";
import { toCsv, type Cell } from "@/lib/platform/collector/spend-export";
import { oversightSummary, reportExpiry, type VendorRow } from "./assess";
import type { StandardInForce, VendorFilters } from "./types";

export const EXPORT_FORMATS = ["csv", "json"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

const yesNo = (v: boolean | null | undefined) => (v === true ? "yes" : v === false ? "no" : "");

export function vendorsCsv(rows: VendorRow[]): string {
	const m = getMessage();
	return toCsv([
		m.VENDORS_CSV_HEADERS as Cell[],
		...rows.map((r): Cell[] => {
			const v = r.vendor;
			const reports = (v?.assuranceReports ?? []).map((a) => `${a.type}${reportExpiry(a) ? ` until ${reportExpiry(a)}` : ""}`).join("; ");
			return [
				r.vendorKey,
				r.name,
				v ? "yes" : "no",
				r.category,
				v?.professionalService ?? "",
				v ? yesNo(v.material) : "",
				v?.status ?? "",
				v?.services ?? "",
				(v?.assetKeys ?? []).join("; "),
				v?.contractStart ?? "",
				v?.contractEnd ?? "",
				v?.renewalDate ?? "",
				yesNo(v?.auditRights),
				yesNo(v?.regulatoryCooperation),
				yesNo(v?.dataUseRestrictions),
				yesNo(v?.modelChangeNotice),
				yesNo(v?.subcontractorsDisclosed),
				v?.questionnaireDate ?? "",
				v?.questionnaireResult ?? "",
				reports,
				v?.modelDocsReceivedAt ?? "",
				v?.validationEvidenceAt ?? "",
				v?.insuranceExpiresAt ?? "",
				v?.riskRating ?? "",
				v?.riskReason ?? "",
				v?.lastReviewedAt ?? "",
				v?.nextReviewAt ?? "",
				r.assessment.status,
				r.assessment.failing.join("; "),
				r.assessment.expiring.join("; "),
				(v?.findingIds ?? []).join("; "),
			];
		}),
	]);
}

export function vendorsJson(rows: VendorRow[], standard: StandardInForce, filters: VendorFilters, now: Date): string {
	return JSON.stringify({ generatedAt: now.toISOString(), standard, filters, vendors: rows.map((r) => oversightSummary(r, standard)) }, null, 2);
}

export const exportFileName = (format: ExportFormat, now: Date) => `shield360-vendors-${now.toISOString().slice(0, 10)}.${format}`;
