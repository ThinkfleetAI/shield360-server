// SHIELD: EU AI Act — the statement as an evidence package carries it
// (eu-ai-act-statement.json), next to the Statement of Applicability.
//
// Built from the controls export the package already holds, so the statuses
// are the package's own. Incidents carry their category, dates and status,
// never their free text; literacy carries its coverage, never names.

import getMessage from "@/constants/messages";
import type { ControlsExport } from "@/lib/platform/governance/controls/types";
import { listIncidents, readLiteracyCoverage, readProfile } from "./records";
import { buildStatement, type EuStatement } from "./statement";
import type { Incident, LiteracyCoverage } from "./types";

export type EuStatementEvidence = EuStatement & {
	incidents: Pick<Incident, "id" | "assetKey" | "category" | "widespread" | "status" | "awareAt" | "deadlineAt" | "deadlineBasis" | "initialReportAt" | "reportSentAt" | "overdue" | "late">[];
	literacy: LiteracyCoverage;
};

export async function euStatementEvidence(tenantId: string, controls: ControlsExport, now = new Date()): Promise<EuStatementEvidence | null> {
	const framework = controls.frameworks.find((f) => f.id === "eu_ai_act");
	if (!framework) return null;
	const [profile, incidents, literacy] = await Promise.all([readProfile(tenantId), listIncidents(tenantId, now), readLiteracyCoverage(tenantId, now)]);
	return {
		...buildStatement(framework, profile, now.toISOString(), getMessage().EU_DISCLAIMER),
		incidents: incidents.map((i) => ({
			id: i.id,
			assetKey: i.assetKey,
			category: i.category,
			widespread: i.widespread,
			status: i.status,
			awareAt: i.awareAt,
			deadlineAt: i.deadlineAt,
			deadlineBasis: i.deadlineBasis,
			initialReportAt: i.initialReportAt,
			reportSentAt: i.reportSentAt,
			overdue: i.overdue,
			late: i.late,
		})),
		literacy,
	};
}
