// SHIELD: EU AI Act — what the controls checks read for one environment.
//
// readEuRaw reads the environment's own records (the profile, classified
// systems, AI requests' Art. 5 screening, serious incidents, literacy
// coverage and approved impact assessments); buildEuEvidence joins them to
// the inventory read alongside, once both are in. A failed read is null in
// the evidence and every EU check says no evidence.

import prisma from "@/lib/prisma";
import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";
import { isOverdue as assessmentOverdue } from "@/lib/platform/governance/impact/types";
import { firstReportAt, isLate, isOverdue } from "./deadlines";
import { friaMissing } from "./fria";
import { mergeSystems, readLiteracyCoverage, readProfile, readSystemRows, type SystemRow } from "./records";
import { storedScreening, type EuProfile, type EuSystem, type IncidentStatus, type LiteracyCoverage } from "./types";

export type EuScreening = { windowRequests: number; windowScreened: number; flagged: number; flaggedApproved: number };
export type EuIncidents = { total: number; open: number; overdue: number; lateInWindow: number; reportedInWindow: number };
/** A current approved impact assessment of an asset: whether it records oversight, and what Art. 27 still lacks. */
export type EuAssessment = { oversight: boolean; friaMissing: string[] };

export type EuRaw = {
	profile: EuProfile;
	rows: SystemRow[];
	screening: EuScreening;
	incidents: EuIncidents;
	literacy: LiteracyCoverage;
	assessments: Record<string, EuAssessment>;
};

export type EuEvidence = Omit<EuRaw, "rows"> & { systems: EuSystem[] };

export async function readEuRaw(tenantId: string, window: { start: Date; end: Date }, now = new Date()): Promise<EuRaw> {
	// Each read starts inside a promise, so one that fails at once still settles with the others.
	const read = <T>(fn: () => Promise<T>) => Promise.resolve().then(fn);
	const [profile, rows, requests, incidentRows, literacy, approved] = await Promise.all([
		read(() => readProfile(tenantId)),
		read(() => readSystemRows(tenantId)),
		read(() =>
			prisma.aiIntakeRequest.findMany({ where: { databaseConfigId: tenantId, createdAt: { lte: window.end } }, select: { status: true, createdAt: true, prohibitedScreening: true }, take: 20_000 })
		),
		read(() =>
			prisma.aiSeriousIncident.findMany({
				where: { databaseConfigId: tenantId },
				select: { status: true, deadlineAt: true, initialReportAt: true, reportSentAt: true },
				take: 5000,
			})
		),
		read(() => readLiteracyCoverage(tenantId, now)),
		read(() =>
			prisma.impactAssessment.findMany({
				where: { databaseConfigId: tenantId, status: "approved" },
				select: { assetKey: true, nextReviewDate: true, context: true, friaUsage: true, affectedGroups: true, harms: true, fundamentalRights: true, oversight: true, friaGovernance: true, friaNotification: true },
				take: 5000,
			})
		),
	]);

	const screening: EuScreening = { windowRequests: 0, windowScreened: 0, flagged: 0, flaggedApproved: 0 };
	for (const r of requests) {
		const s = storedScreening(r.prohibitedScreening);
		if (r.createdAt >= window.start) {
			screening.windowRequests += 1;
			if (s) screening.windowScreened += 1;
		}
		if (s?.flagged.length) {
			screening.flagged += 1;
			if (r.status === "approved") screening.flaggedApproved += 1;
		}
	}

	const incidents: EuIncidents = { total: incidentRows.length, open: 0, overdue: 0, lateInWindow: 0, reportedInWindow: 0 };
	for (const i of incidentRows) {
		const status = i.status as IncidentStatus;
		if (status === "open") incidents.open += 1;
		if (isOverdue({ ...i, status }, now)) incidents.overdue += 1;
		const first = firstReportAt(i);
		if (first !== null && first >= window.start.getTime() && first <= window.end.getTime()) {
			incidents.reportedInWindow += 1;
			if (isLate(i)) incidents.lateInWindow += 1;
		}
	}

	const assessments: Record<string, EuAssessment> = {};
	for (const a of approved) {
		const day = a.nextReviewDate ? a.nextReviewDate.toISOString().slice(0, 10) : null;
		if (assessmentOverdue("approved", day, now)) continue;
		const current: EuAssessment = { oversight: !!a.oversight, friaMissing: friaMissing(a) };
		const prior = assessments[a.assetKey];
		// Two current versions cannot both be approved; keep the more complete one should it ever happen.
		if (!prior || current.friaMissing.length < prior.friaMissing.length) assessments[a.assetKey] = current;
	}

	return { profile, rows, screening, incidents, literacy, assessments };
}

/** The raw read with each system joined to the inventory (null: the inventory could not be read). */
export function buildEuEvidence(raw: EuRaw, assets: InventoryAsset[] | null): EuEvidence {
	const { rows, ...rest } = raw;
	return { ...rest, systems: mergeSystems(rows, assets) };
}

/** Days a trace is kept: null when kept indefinitely. */
export const retentionDays = (ms: number | null) => (ms === null ? null : Math.floor(ms / 86_400_000));
