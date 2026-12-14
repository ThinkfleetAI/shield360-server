// SHIELD: EU AI Act — what the routes call.
//
// The overview reads the controls evidence once and evaluates the EU AI Act
// pack, so its statuses are the ones Compliance → Controls shows. The
// technical documentation pack gathers one system's records.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { readControlEvidence } from "@/lib/platform/governance/controls/sources";
import { evaluateFramework } from "@/lib/platform/governance/controls/evaluate";
import { techDocContext } from "@/lib/platform/governance/controls/checks";
import type { ControlStatusRow, EvidenceSourceId, PeriodId } from "@/lib/platform/governance/controls/types";
import { euAiActPack } from "@/lib/platform/governance/policy-packs/eu-ai-act";
import { riskLevel, riskScore } from "@/lib/platform/governance/risk/types";
import { friaRequired, providedHighRisk, registrationRequired, deriveApplicability } from "./applicability";
import type { EuEvidence } from "./evidence";
import { annexIvRows, missingItems, type AnnexIvRow } from "./tech-doc";
import { buildStatement, type EuStatement } from "./statement";
import { EU_AI_ACT_SOURCE, type EuProfile, type EuSystem, type Incident } from "./types";
import { assetInfo, listIncidents, readSystemRows, toSystem, type AssetInfo } from "./records";
import { getInventory } from "@/lib/platform/governance/inventory";
// SHIELD: dataset registry — Annex IV 2(d).
import { listDatasets } from "@/lib/platform/datasets/store";
import { registerRow, type DatasetRegisterRow } from "@/lib/platform/datasets/evidence";

export type SystemView = EuSystem & {
	/** Annex IV items, for a high-risk system the organisation provides; null otherwise. */
	annexIv: AnnexIvRow[] | null;
	friaRequired: boolean;
	/** What the current approved impact assessment still lacks for Art. 27; null when there is none. */
	friaMissing: string[] | null;
	registrationRequired: boolean;
};

export type EuOverview = {
	statement: EuStatement;
	/** The EU AI Act controls as Compliance → Controls evaluates them, for the attestation dialog. */
	controls: ControlStatusRow[];
	profile: EuProfile;
	systems: SystemView[];
	literacy: EuEvidence["literacy"];
	incidents: EuEvidence["incidents"];
	screening: EuEvidence["screening"];
	/** Evidence sources that could not be read. */
	unavailable: EvidenceSourceId[];
	/** False when the EU AI Act records themselves could not be read. */
	available: boolean;
};

function systemViews(eu: EuEvidence, evidence: Parameters<typeof techDocContext>[0]): SystemView[] {
	return eu.systems.map((s) => ({
		...s,
		annexIv: providedHighRisk(s) ? annexIvRows(s, techDocContext(evidence, s)) : null,
		friaRequired: friaRequired(eu.profile, s),
		friaMissing: eu.assessments[s.assetKey]?.friaMissing ?? null,
		registrationRequired: registrationRequired(eu.profile, s),
	}));
}

export async function getEuOverview(tenantId: string, period: PeriodId, now = new Date()): Promise<EuOverview> {
	const m = getMessage();
	const { evidence, unavailable } = await readControlEvidence(tenantId, period, now);
	const framework = evaluateFramework(euAiActPack, evidence);
	const eu = evidence.euAiAct ?? null;
	const profile = eu?.profile ?? { configured: false, roles: [], publicBody: false, outsideEu: false, gpaiSystemicRisk: false, updatedAt: null };
	return {
		statement: buildStatement(framework, profile, now.toISOString(), m.EU_DISCLAIMER),
		controls: framework.controls,
		profile,
		systems: eu ? systemViews(eu, evidence) : [],
		literacy: eu?.literacy ?? { members: 0, covered: 0, percent: 0, targetPercent: 0 },
		incidents: eu?.incidents ?? { total: 0, open: 0, overdue: 0, lateInWindow: 0, reportedInWindow: 0 },
		screening: eu?.screening ?? { windowRequests: 0, windowScreened: 0, flagged: 0, flaggedApproved: 0 },
		unavailable,
		available: !!eu,
	};
}

export type TechDocPack = {
	schemaVersion: 1;
	generatedAt: string;
	source: typeof EU_AI_ACT_SOURCE;
	disclaimer: string;
	environment: { databaseConfigId: string };
	system: Omit<SystemView, "annexIv">;
	profile: EuProfile;
	/** The Articles that apply to the organisation, as derived (a person's own decisions are on the statement). */
	applicability: Record<string, { applicable: boolean | null; reason: string }>;
	annexIv: (AnnexIvRow & { title: string })[];
	missing: string[];
	complete: boolean;
	/** The records behind the observed items. Counts, ids, levels and statuses; never names. */
	records: {
		impactAssessment: { id: string; version: number; approvedAt: string | null; nextReviewDate: string | null; oversight: string | null; residualRisk: string | null } | null;
		risks: { id: string; category: string; level: string; status: string }[];
		evaluations: { evaluation: string; runs: number; flagged: number }[] | null;
		redTeam: { targets: number; redTeamed: number; criticalFailing: number; maxAgeDays: number } | null;
		cybersecurity: { injectionMode: string; gatewayInjectionMode: string } | null;
		logs: { traceRetentionDays: number | null | undefined; auditRecords: number | null };
		incidents: Pick<Incident, "id" | "category" | "status" | "awareAt" | "deadlineAt" | "overdue" | "late">[];
		/**
		 * SHIELD: dataset registry — Annex IV 2(d): the datasets linked to the
		 * system, as the register summary carries them (choices, dates, hashes
		 * and which items are recorded; no free text). Null when the register
		 * could not be read.
		 */
		datasets: DatasetRegisterRow[] | null;
	};
};

/** The pack for one system; null when the environment has no such system to classify. */
export async function getTechDocPack(tenantId: string, assetKey: string, now = new Date()): Promise<TechDocPack | null> {
	const m = getMessage();
	const { evidence } = await readControlEvidence(tenantId, "90d", now);
	const eu = evidence.euAiAct;
	if (!eu) throw new Error("EU AI Act records could not be read");
	const system = eu.systems.find((s) => s.assetKey === assetKey);
	if (!system) return null;
	const rows = annexIvRows(system, techDocContext(evidence, system));
	const [assessment, risks, incidents, datasets] = await Promise.all([
		prisma.impactAssessment.findFirst({
			where: { databaseConfigId: tenantId, assetKey, status: "approved" },
			orderBy: { version: "desc" },
			select: { id: true, version: true, approvedAt: true, nextReviewDate: true, oversight: true, residualRisk: true },
		}),
		prisma.aiRisk.findMany({ where: { databaseConfigId: tenantId, assetKeys: { has: assetKey } }, select: { id: true, category: true, likelihood: true, impact: true, status: true }, take: 200 }),
		listIncidents(tenantId, now),
		// SHIELD: dataset registry — the datasets that feed this system.
		listDatasets(tenantId)
			.then((rows) => rows.filter((d) => d.status !== "retired" && d.systems.some((s) => s.key === assetKey)).map(registerRow))
			.catch(() => null),
	]);
	const view = systemViews({ ...eu, systems: [system] }, evidence)[0];
	const { annexIv: _annexIv, ...systemOnly } = view;
	return {
		schemaVersion: 1,
		generatedAt: now.toISOString(),
		source: EU_AI_ACT_SOURCE,
		disclaimer: m.EU_TECH_DOC_DISCLAIMER,
		environment: { databaseConfigId: tenantId },
		system: systemOnly,
		profile: eu.profile,
		applicability: deriveApplicability(eu.profile, eu.systems),
		annexIv: rows.map((r) => ({ ...r, title: m.EU_ANNEX_IV_TITLES[r.item] || r.item })),
		missing: missingItems(rows),
		complete: !missingItems(rows).length,
		records: {
			impactAssessment: assessment
				? {
						id: assessment.id,
						version: assessment.version,
						approvedAt: assessment.approvedAt?.toISOString() ?? null,
						nextReviewDate: assessment.nextReviewDate?.toISOString().slice(0, 10) ?? null,
						oversight: assessment.oversight,
						residualRisk: assessment.residualRisk,
					}
				: null,
			risks: risks.map((r) => ({ id: r.id, category: r.category, level: riskLevel(riskScore(r.likelihood, r.impact)), status: r.status })),
			evaluations: evidence.evaluations?.byType ?? null,
			redTeam: evidence.agentTests ? { targets: evidence.agentTests.targets, redTeamed: evidence.agentTests.redTeamed, criticalFailing: evidence.agentTests.criticalFailing, maxAgeDays: evidence.agentTests.maxAgeDays } : null,
			cybersecurity: evidence.enforcement ? { injectionMode: evidence.enforcement.injectionMode, gatewayInjectionMode: evidence.enforcement.gatewayInjectionMode } : null,
			logs: { traceRetentionDays: evidence.retention?.traceRetentionDays, auditRecords: evidence.audit?.records ?? null },
			incidents: incidents
				.filter((i) => i.assetKey === assetKey)
				.map((i) => ({ id: i.id, category: i.category, status: i.status, awareAt: i.awareAt, deadlineAt: i.deadlineAt, overdue: i.overdue, late: i.late })),
			datasets,
		},
	};
}

export { listIncidents } from "./records";

/**
 * The asset a change names, as this environment knows it: an inventory asset,
 * or a system already classified here. Null when neither: a key from another
 * environment, or made up, is refused.
 */
export async function resolveSystemAsset(tenantId: string, assetKey: string, now = new Date()): Promise<AssetInfo | null> {
	const [inventory, rows] = await Promise.all([getInventory(tenantId, now).catch(() => null), readSystemRows(tenantId)]);
	const asset = inventory?.assets.find((a) => a.key === assetKey);
	if (asset) return assetInfo(asset);
	const row = rows.find((r) => r.assetKey === assetKey);
	if (!row) return null;
	const system = toSystem(assetKey, row, { name: row.assetName, type: "", inInventory: false });
	return { name: system.assetName, type: system.assetType, inInventory: false };
}
