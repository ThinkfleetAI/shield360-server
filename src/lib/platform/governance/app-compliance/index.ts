import { getInventory } from "@/lib/platform/governance/inventory";
import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";
import { getControlsReport } from "@/lib/platform/governance/controls";
import { windowOf } from "@/lib/platform/governance/controls/sources";
import type { GovernancePolicyFramework } from "@/types/governance-report";
import type { PeriodId } from "@/lib/platform/governance/controls/types";
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";
import { getApprovedModelsPolicy, isApproved } from "@/lib/platform/governance/approved-models-policy";
import { readProfile, readSystemRows, toSystem, assetInfo } from "@/lib/platform/governance/eu-ai-act/records";
import { deriveApplicability } from "@/lib/platform/governance/eu-ai-act/applicability";
import { buildAssetRows, listAssessmentRows } from "@/lib/platform/governance/impact/records";
import { listRiskRows, toView as toRiskView } from "@/lib/platform/governance/risk/records";
import { listFindings } from "@/lib/platform/governance/findings/records";
import { DONE_STATUSES } from "@/lib/platform/governance/findings/types";
import { readContentPolicy, configuredLogRetention } from "@/lib/platform/retention/store";
import { hoursToDays } from "@/lib/platform/retention/log-retention";
import { rawRetentionMs } from "@/lib/platform/otlp/retention";
import { retentionDays } from "@/lib/platform/governance/eu-ai-act/evidence";
import { consoleLog } from "@/utils/log";
import { appScopeOf, appRows, isApp, isAppKey, serviceNameOf } from "./apps";
import { appEvaluationCoverage, appEvaluationRuns, appModelCalls, appViolationCounts } from "./queries";
import type { AppComplianceView, AppEuView, AppInventoryRecord, AppSection } from "./types";

// SHIELD: compliance per app — one app's compliance, on one page.
//
// The app is found in the environment's own AI inventory by its asset key,
// never trusted from the request beyond that key's shape. Each section reads
// what its own page reads, narrowed to the app where the data allows:
//
//   controls     the controls engine with the app's scope (controls/scope.ts)
//   eu_ai_act    the app's classification, and the Articles it brings into play
//   impact       the app's impact assessments and whether one is current
//   models       the app's model calls against the approved model list
//   evaluations  evaluations of the app's spans, and how many spans they covered
//   guard        the app's guard decisions and injection detections, counted
//   retention    the environment's data retention, which is the app's
//   findings     risks linked to the app, and the findings raised from them
//
// A section that cannot be read is null and named in `unavailable`.

export { appRows, isApp, isAppKey } from "./apps";

/** The environment's apps, for the list. */
export async function listApps(tenantId: string, now = new Date()) {
	const report = await getInventory(tenantId, now);
	return { generatedAt: report.generatedAt, lookbackDays: report.lookbackDays, apps: appRows(report.assets), unavailable: report.unavailable };
}

/** The app with this key in the environment's inventory, or null. */
export async function findApp(tenantId: string, key: string, now = new Date()): Promise<InventoryAsset | null> {
	if (!isAppKey(key)) return null;
	const report = await getInventory(tenantId, now);
	const asset = report.assets.find((a) => a.key === key);
	return asset && isApp(asset) ? asset : null;
}

export function inventoryRecord(asset: InventoryAsset): AppInventoryRecord {
	return {
		key: asset.key,
		name: asset.name,
		serviceName: serviceNameOf(asset),
		type: asset.type,
		active: asset.active,
		firstSeen: asset.firstSeen,
		lastSeen: asset.lastSeen,
		owner: asset.record?.owner ?? "",
		businessOwner: asset.record?.businessOwner ?? "",
		purpose: (asset.record?.purpose || asset.record?.useCase || "").trim(),
		riskRating: asset.record?.riskRating ?? null,
		status: asset.status,
		decisionExpiresAt: asset.record?.decisionExpiresAt ?? null,
		decisionExpired: asset.decisionExpired,
		reviewedAt: asset.record?.reviewedAt ?? null,
		aiSystem: asset.aiSystem ?? null,
	};
}

const EU_TITLES: Record<string, string> = Object.fromEntries(
	(POLICY_PACKS.find((p) => p.framework === "eu_ai_act")?.controls ?? []).map((c) => [c.control_id, c.title])
);

async function euView(tenantId: string, asset: InventoryAsset): Promise<AppEuView> {
	const [profile, rows] = await Promise.all([readProfile(tenantId), readSystemRows(tenantId)]);
	const row = rows.find((r) => r.assetKey === asset.key) ?? null;
	const system = toSystem(asset.key, row, assetInfo(asset));
	const derived = deriveApplicability(profile, [system]);
	const obligations = Object.entries(derived)
		.filter(([, d]) => d.applicable === true)
		.map(([id, d]) => ({ id, title: EU_TITLES[id] ?? id, reason: d.reason }));
	return {
		profileConfigured: profile.configured,
		classified: system.riskClass !== "unclassified",
		riskClass: system.riskClass,
		systemRole: system.systemRole,
		annexIiiArea: system.annexIiiArea,
		reviewedAt: system.reviewedAt,
		obligations,
		undecided: Object.values(derived).filter((d) => d.applicable === null).length,
	};
}

export type AppComplianceQuery = { framework: GovernancePolicyFramework; period: PeriodId };

export async function getAppCompliance(tenantId: string, asset: InventoryAsset, query: AppComplianceQuery, now = new Date()): Promise<AppComplianceView> {
	const window = windowOf(query.period, now);
	const scope = appScopeOf(asset);
	const unavailable: AppSection[] = [];
	const section = async <T>(name: AppSection, read: () => Promise<T>): Promise<T | null> => {
		try {
			return await read();
		} catch (err) {
			consoleLog(`App compliance: ${name} could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
			unavailable.push(name);
			return null;
		}
	};

	const [controls, euAiAct, impact, models, evaluations, guard, retention, findings] = await Promise.all([
		section("controls", () => getControlsReport(tenantId, { framework: query.framework, period: query.period }, now, scope)),
		section("eu_ai_act", () => euView(tenantId, asset)),
		section("impact", async () => {
			const rows = (await listAssessmentRows(tenantId)).filter((r) => r.assetKey === asset.key);
			const row = buildAssetRows(rows, [asset], now).rows.find((r) => r.assetKey === asset.key) ?? null;
			const inScope = !!row?.inScope;
			const coverage = !inScope ? null : row?.current ? (row.current.overdue ? "overdue" : "assessed") : "missing";
			return { inScope, coverage, row } as const;
		}),
		section("models", async () => {
			const [policy, calls] = await Promise.all([getApprovedModelsPolicy(tenantId), appModelCalls(tenantId, window, scope.serviceName)]);
			const rows = calls.map((c) => ({ ...c, approved: isApproved(policy, c.provider, c.model) }));
			return {
				policyEnabled: policy.enabled,
				calls: rows.reduce((n, r) => n + r.calls, 0),
				outsideCalls: rows.filter((r) => !r.approved).reduce((n, r) => n + r.calls, 0),
				models: rows,
			};
		}),
		section("evaluations", async () => {
			const [byType, coverage] = await Promise.all([appEvaluationRuns(tenantId, window, scope.serviceName), appEvaluationCoverage(tenantId, window, scope.serviceName)]);
			return {
				spans: coverage.spans,
				evaluated: Math.min(coverage.evaluated, coverage.spans),
				runs: byType.reduce((n, t) => n + t.runs, 0),
				flagged: byType.reduce((n, t) => n + t.flagged, 0),
				byType,
			};
		}),
		section("guard", async () => {
			const byCategory = await appViolationCounts(tenantId, window, scope.serviceName);
			const counts = Object.values(byCategory);
			return {
				byCategory,
				total: counts.reduce((n, c) => n + (c?.total ?? 0), 0),
				through: counts.reduce((n, c) => n + (c ? c.warned + c.sentAnyway + c.notEnforceable : 0), 0),
			};
		}),
		section("retention", async () => {
			const [policy, logs, kept] = await Promise.all([readContentPolicy(tenantId), configuredLogRetention(tenantId), rawRetentionMs(tenantId)]);
			return {
				settings: policy.settings,
				logRetentionDays: logs.hours > 0 ? hoursToDays(logs.hours) : null,
				traceRetentionDays: retentionDays(kept.traces ?? null),
			};
		}),
		section("findings", async () => {
			const risks = (await listRiskRows(tenantId)).map((r) => toRiskView(r, now)).filter((r) => r.assetKeys.includes(asset.key) && r.status !== "closed");
			const riskIds = new Set(risks.map((r) => r.id));
			const found = riskIds.size ? (await listFindings(tenantId, now)).filter((f) => f.riskId && riskIds.has(f.riskId) && !DONE_STATUSES.includes(f.status) && f.status !== "accepted") : [];
			return {
				risks: risks.map((r) => ({ id: r.id, title: r.title, level: r.level, status: r.status, owner: r.owner })),
				findings: found.map((f) => ({ id: f.id, title: f.title, severity: f.severity, status: f.status, dueDate: f.dueDate, overdue: f.overdue, via: "risk" as const })),
			};
		}),
	]);

	return {
		generatedAt: now.toISOString(),
		period: { id: query.period, start: window.start.toISOString(), end: window.end.toISOString() },
		app: inventoryRecord(asset),
		controls,
		euAiAct,
		impact,
		models,
		evaluations,
		guard,
		retention,
		findings,
		unavailable,
	};
}
