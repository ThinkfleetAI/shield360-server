import prisma from "@/lib/prisma";
import { dataCollector } from "@/lib/platform/common";
import { ch, num, type Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_SCHEMA } from "@/lib/platform/collector/schema";
import { effectiveEnforcementPolicy } from "@/lib/platform/collector/enforcement-store";
import { getApprovedModelsPolicy } from "@/lib/platform/governance/approved-models-policy";
import { getInventory } from "@/lib/platform/governance/inventory";
import { concurrencyLimit } from "@/lib/platform/governance/inventory/sources";
import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";
import { FEED_CATEGORIES, getViolationFeed } from "@/lib/platform/compliance/violations-feed";
import { getCodingAgentsCompliance } from "@/lib/platform/compliance/coding-agents";
import { countGatewayCalls } from "@/lib/platform/agent-gateway/call-counts";
import { listPolicies } from "@/lib/platform/sequence-policies/store";
import { SHIELD360_EVALUATION_TABLE_NAME } from "@/lib/platform/evaluation/table-details";
import { EVALUATION_SOURCE } from "@/constants/evaluation-sources";
import { consoleLog } from "@/utils/log";
import { governanceAlertCoverage, sensitiveCoverage, type ControlEvidence } from "./checks";
import { CONTROL_TARGETS, PERIOD_DAYS, type EvidenceSourceId, type PeriodId } from "./types";
// SHIELD: activity provenance.
import { provenanceCoverage } from "@/lib/platform/provenance/queries";
// SHIELD: activity provenance integrity.
import { verifyProvenance } from "@/lib/platform/provenance/verify";
import { provenanceEnabled } from "@/lib/platform/provenance/enabled";
import { provenanceRecordingFor } from "@/lib/platform/provenance/setting";
// SHIELD: developer standards — repository posture.
import { listRepoPostures } from "@/lib/platform/ai-code/repo-posture-store";
// SHIELD: Statement of Applicability.
import { readSoaEntries } from "./soa";
// SHIELD: AI intake.
import { AWAITING_REVIEW, INTAKE_LIMITS } from "@/lib/platform/governance/intake/types";
// SHIELD: transports.
import { readTransportEvidence } from "@/lib/platform/governance/transports/evidence";
// SHIELD: AI account identity.
import { readAccountRows } from "@/lib/platform/ai-accounts/signals";
import { summariseAccounts } from "@/lib/platform/ai-accounts/read";
// SHIELD: AI system impact assessments.
import { scopeAssets as impactScopeAssets } from "@/lib/platform/governance/impact/scope";
import { coverageRows as impactCoverageRows } from "@/lib/platform/governance/impact/records";
// SHIELD: agent data gateway.
import { dataGovernanceEvidence } from "@/lib/platform/data-gateway/store";
// SHIELD: agent authorization.
import { agentAuthorizationEvidence } from "@/lib/platform/agent-authorization/evidence";
// SHIELD: agent tests red teaming.
import { redTeamEvidence } from "@/lib/agent-tests/evidence";
// SHIELD: AI risk register.
import { listRiskRows, toView as toRiskView } from "@/lib/platform/governance/risk/records";
import { registerEvidence } from "@/lib/platform/governance/risk";
// SHIELD: agent identity coverage — every agent's owner, over the inventory read here.
import { agentOwnershipEvidence } from "@/lib/platform/agent-authorization/coverage";
// SHIELD: compliance per app — the reads narrowed to one app's service name.
import { appEvaluationRuns, appViolationCounts } from "@/lib/platform/governance/app-compliance/queries";
import { summarise as summariseInventory } from "@/lib/platform/governance/inventory/assemble";
import type { AppScope } from "./types";
// SHIELD: EU AI Act — the organisation's own records, and how long traces are kept (Art. 19, 26(6)).
import { buildEuEvidence, readEuRaw, retentionDays } from "@/lib/platform/governance/eu-ai-act/evidence";
import { deriveApplicability } from "@/lib/platform/governance/eu-ai-act/applicability";
import { rawRetentionMs } from "@/lib/platform/otlp/retention";

// SHIELD: control status by framework — the reads behind the checks.
//
// Each read is what its own page already reads, scoped to the one database
// config (environment) the request resolved to:
//
//   inventory          the AI inventory (governance/inventory), with key hygiene
//   approved_models    the environment's approved model list
//   enforcement        the effective central policy (organisation + overrides)
//   violations         the unified violations feed, counts by category
//   audit              audit records of the environment's organisation, counted
//   retention          the collector schema's TTLs and the active legal holds
//   alerts             enabled alert rules of the project, and enabled channels
//   evaluations        the evaluation config and the evaluations that ran
//   sequence_policies  the environment's sequence policies
//   coding_agents      coding-agent sessions, as Compliance → Overview reads them
//   gateway            the agent gateway's call log, counted
//   devices            enrolled collectors, browser extensions and AI proxies
//                      seen in the period: whether each channel is in use
//   repo_posture       SHIELD: the GitHub repositories connected (as scanner
//                      connectors) to the environment's project and
//                      environment, with each one's last settings read
//   code_scans         SHIELD: the latest shield360 scan of each target, as
//                      of the window's end: whether it is current, its AI
//                      components, and the severe findings left open
//                      (lib/security/code/governance.ts)
//   soa                SHIELD: the environment's Statement of Applicability
//                      entries (soa.ts)
//   intake             SHIELD: the environment's AI requests, counted by
//                      whether they are decided or wait for a reviewer
//   impact_assessments SHIELD: each approved or in-review impact assessment's
//                      asset, status and next review date (impact/records.ts)
//   agent_tests        SHIELD: the agent test targets and their red-team runs
//                      in the 30 days before the window's end (agent-tests/evidence.ts)
//   vendors            SHIELD: vendor oversight records joined to the inventory's
//                      vendors, judged against the procurement standard in force
//   risk_register      SHIELD: the AI risk register's risks, as they are now
//                      (risk/records.ts)
//   eu_ai_act          SHIELD: the EU AI Act profile, classified systems,
//                      Art. 5 screening, serious incidents, literacy coverage
//                      and approved impact assessments (eu-ai-act/evidence.ts)
//
// The Compliance overview (compliance/overview.ts) reads several of these too,
// but turns a failed read into zeros; here a failed read must say "no
// evidence", never "met", so each source is read on its own. A source that
// cannot be read is null in the snapshot and named in `unavailable`; the rest
// of the report is still built. A table that does not exist yet reads empty.

const DAY_MS = 86_400_000;
export const CONTROLS_READ_CONCURRENCY = 4;

const missingTable = (err: unknown) => /UNKNOWN_TABLE|doesn't exist|does not exist/i.test(err instanceof Error ? err.message : String(err));

export function windowOf(periodId: PeriodId, now: Date): Window {
	return { start: new Date(now.getTime() - PERIOD_DAYS[periodId] * DAY_MS), end: now };
}

async function evaluationsRun(tenantId: string, window: Window) {
	const excluded = `('${EVALUATION_SOURCE.MANUAL_FEEDBACK}', '${EVALUATION_SOURCE.AUTO_SKIPPED}')`;
	const query = `SELECT evaluationData.evaluation AS evaluation, count() AS runs, countIf(evaluationData.verdict = 'yes') AS flagged
		FROM ${SHIELD360_EVALUATION_TABLE_NAME}
		ARRAY JOIN evaluationData
		WHERE created_at >= ${ch(window.start)} AND created_at <= ${ch(window.end)} AND meta['source'] NOT IN ${excluded}
		GROUP BY evaluation ORDER BY runs DESC LIMIT 50`;
	const { data, err } = await dataCollector({ query }, "query", tenantId);
	if (err) {
		if (missingTable(err)) return [];
		throw err instanceof Error ? err : new Error(String(err));
	}
	return (Array.isArray(data) ? data : []).map((r: Record<string, unknown>) => ({
		evaluation: String(r.evaluation ?? ""),
		runs: num(r.runs),
		flagged: num(r.flagged),
	}));
}

export type ControlSources = { evidence: ControlEvidence; unavailable: EvidenceSourceId[] };

/**
 * SHIELD: SDK-only monitoring — true when no computer (Collector, browser
 * extension or AI proxy) is enrolled, and not revoked, in any environment of
 * the organisation (the environment alone when it has none). A failed read is
 * false: the checks then answer as they always have.
 */
export async function isSdkOnly(tenantId: string, organisationId: string | null): Promise<boolean> {
	try {
		const where = organisationId ? { revokedAt: null, databaseConfig: { project: { organisationId } } } : { revokedAt: null, databaseConfigId: tenantId };
		return (await prisma.collectorDevice.count({ where })) === 0;
	} catch (err) {
		consoleLog(`Controls: enrolled devices could not be counted: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`);
		return false;
	}
}

/**
 * SHIELD: control status history — `window` replaces the period's trailing
 * window, so the daily job can read exactly one UTC day (history.ts).
 */
/**
 * SHIELD: compliance per app — `app` narrows the sources that support it to
 * that app (controls/scope.ts says which); every other source is read for the
 * environment as before, and its checks are labelled organisation-wide.
 */
export async function readControlEvidence(tenantId: string, periodId: PeriodId, now = new Date(), windowOverride?: Window, app?: AppScope | null): Promise<ControlSources> {
	const window = windowOverride ?? windowOf(periodId, now);
	const unavailable: EvidenceSourceId[] = [];
	const limit = concurrencyLimit(CONTROLS_READ_CONCURRENCY);
	const attempt = async <T>(name: EvidenceSourceId, read: () => Promise<T>): Promise<T | null> => {
		try {
			return await limit(read);
		} catch (err) {
			consoleLog(`Controls: ${name} could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
			unavailable.push(name);
			return null;
		}
	};

	// The environment's project and organisation, for the organisation- and
	// project-scoped reads (audit, alerts). Read from the config itself, so a
	// request can never name another.
	const scope = await prisma.databaseConfig
		.findUnique({ where: { id: tenantId }, select: { projectId: true, environment: true, project: { select: { organisationId: true } } } })
		.catch(() => null);
	const projectId = scope?.projectId || null;
	const organisationId = scope?.project?.organisationId || null;
	const environment = scope?.environment || null;
	// SHIELD: SDK-only monitoring — no computer enrolled anywhere in the organisation.
	const sdkOnly = await isSdkOnly(tenantId, organisationId);
	const forApp = <T extends { key: string }>(assets: T[]) => (app ? assets.filter((a) => a.key === app.assetKey) : assets);

	// SHIELD: agent identity coverage — the inventory's assets, kept for the ownership read below.
	let inventoryAssets: InventoryAsset[] | null = null;
	const [inventory, approvedModels, enforcement, violations, audit, retention, alerts, evaluations, sequencePolicies, codingAgents, gateway, devices, provenance, repoPosture, soa, intake, impactAssessments, aiAccounts, dataGateway, agentAuthorization, transports] =
		await Promise.all([
			attempt("inventory", async () => {
				const report = await getInventory(tenantId, now);
				inventoryAssets = report.assets;
				// SHIELD: compliance per app — registration, ownership, review and rating are the app's
				// own; vendors and keys stay the environment's (scope.ts labels them so).
				const all = report.assets.filter((a) => a.status !== "retired");
				const current = forApp(all);
				const vendors = all.filter((a) => a.type === "vendor");
				const keys = all.filter((a) => a.type === "api_key");
				// Ownership and review are measured over what is in use: active, not retired.
				const inUse = current.filter((a) => a.active);
				const reviewedSince = now.getTime() - CONTROL_TARGETS.reviewMaxAgeDays * DAY_MS;
				const reviewedRecently = (at: string | null | undefined) => {
					const t = at ? Date.parse(at) : NaN;
					return Number.isFinite(t) && t >= reviewedSince;
				};
				return {
					lookbackDays: report.lookbackDays,
					summary: app ? summariseInventory(forApp(report.assets)) : report.summary,
					current: current.length,
					rated: current.filter((a) => !!a.record?.riskRating).length,
					ownership: { assets: inUse.length, owned: inUse.filter((a) => !!a.record?.owner).length },
					review: { assets: inUse.length, reviewed: inUse.filter((a) => reviewedRecently(a.record?.reviewedAt)).length },
					vendors: {
						total: vendors.length,
						owned: vendors.filter((a) => !!a.record?.owner).length,
						decided: vendors.filter((a) => a.approval !== "not_covered" || !!a.record?.statusOverride).length,
					},
					keys: { total: keys.length, withIssues: keys.filter((a) => (a.findings.keyIssues?.length ?? 0) > 0).length },
					keyHygieneRead: !report.unavailable.includes("key hygiene"),
					// SHIELD: AI system impact assessments — the assets that need one.
					impactScope: forApp(impactScopeAssets(report.assets)).map((a) => a.key),
				};
			}),
			attempt("approved_models", async () => {
				const policy = await getApprovedModelsPolicy(tenantId);
				return { enabled: policy.enabled, providers: policy.providers.length, models: policy.models.length };
			}),
			attempt("enforcement", async () => {
				const { settings, view } = await effectiveEnforcementPolicy(tenantId);
				return {
					approvedModelsMode: typeof settings.approvedModelsMode === "string" ? settings.approvedModelsMode : "off",
					sensitive: sensitiveCoverage(settings),
					injectionMode: view.injectionMode,
					gatewayInjectionMode: view.gatewayInjectionMode,
					agentGuard: view.agentGuard,
				};
			}),
			attempt("violations", async () => {
				// SHIELD: compliance per app — the app's own guard decisions and injection detections.
				if (app) return appViolationCounts(tenantId, window, app.serviceName);
				const feed = await getViolationFeed(tenantId, window, { filters: {}, cursor: null, limit: 1 }, FEED_CATEGORIES);
				return Object.fromEntries(feed.byCategory.map(({ category, ...counts }) => [category, counts]));
			}),
			attempt("audit", async () => {
				const where = organisationId ? { organisationId } : { databaseConfigId: tenantId };
				const records = await prisma.auditEvent.count({ where: { ...where, createdAt: { gte: window.start, lte: window.end } } });
				return { records };
			}),
			attempt("retention", async () => {
				const activeHolds = await prisma.legalHold.count({ where: { databaseConfigId: tenantId, status: "active" } });
				// Every collector table has a TTL, and so do the traces (otlp/schema).
				const sources = COLLECTOR_SCHEMA.filter((s) => s.ttl?.days > 0).length + 1;
				// SHIELD: EU AI Act Art. 19(1), 26(6) — how long logs are kept, from the
				// tables' own TTLs: the shorter of the traces and the log events, the
				// tables the log retention setting governs (retention/log-retention.ts).
				const kept = await rawRetentionMs(tenantId);
				const limits = [kept.traces, kept.logs].filter((ms): ms is number => typeof ms === "number");
				const traceRetentionDays = retentionDays(limits.length ? Math.min(...limits) : null);
				return { sources, activeHolds, traceRetentionDays };
			}),
			attempt("alerts", async () => {
				if (!projectId || !organisationId) return governanceAlertCoverage([], []);
				const [rules, channels] = await Promise.all([
					prisma.alertRule.findMany({
						where: { projectId, organisationId, enabled: true, OR: [{ databaseConfigId: null }, { databaseConfigId: tenantId }] },
						select: { type: true, params: true, channelIds: true },
					}),
					prisma.alertChannel.findMany({ where: { organisationId, enabled: true }, select: { id: true } }),
				]);
				return governanceAlertCoverage(rules, channels.map((c) => c.id));
			}),
			attempt("evaluations", async () => {
				const [config, byType] = await Promise.all([
					prisma.evaluationConfigs.findUnique({ where: { databaseConfigId: tenantId }, select: { auto: true } }),
					app ? appEvaluationRuns(tenantId, window, app.serviceName) : evaluationsRun(tenantId, window),
				]);
				return { configured: !!config, auto: !!config?.auto, byType };
			}),
			attempt("sequence_policies", async () => {
				const policies = await listPolicies(tenantId);
				const active = policies.filter((p) => p.enabled && p.mode !== "off");
				return { total: policies.length, active: active.length, blocking: active.filter((p) => p.mode === "block").length };
			}),
			attempt("coding_agents", async () => {
				const c = await getCodingAgentsCompliance(tenantId, window);
				return { sessions: c.sessions, permissionsBypassed: c.permissionsBypassed, captureReduced: c.captureReduced, subagentFanout: c.subagentFanout };
			}),
			attempt("gateway", async () => {
				try {
					return await countGatewayCalls(tenantId, window);
				} catch (err) {
					if (missingTable(err)) return { total: 0, denied: 0 };
					throw err;
				}
			}),
			attempt("devices", async () => {
				const rows = await prisma.collectorDevice.groupBy({
					by: ["kind"],
					where: { databaseConfigId: tenantId, revokedAt: null, lastSeenAt: { gte: window.start } },
					_count: { _all: true },
				});
				const seen = (kind: string) => rows.find((r) => r.kind === kind)?._count._all ?? 0;
				return { machine: seen("machine"), browser: seen("browser"), proxy: seen("proxy") };
			}),
			// SHIELD: activity provenance.
			attempt("provenance", async () => {
				// SHIELD: recording switched off — nothing to read, and not a gap.
				// SHIELD: for the deployment, or for this tenant's organisation (ProvenanceSetting).
				if (!provenanceEnabled() || !(await provenanceRecordingFor(tenantId))) return { actions: 0, attributed: 0, integrity: null, disabled: true };
				try {
					const [coverage, integrity] = await Promise.all([
						provenanceCoverage(tenantId, window),
						// SHIELD: activity provenance integrity — the period's records and checkpoints verified.
						verifyProvenance(tenantId, { window })
							.then((v) => ({
								ok: v.ok,
								checked: v.checked,
								firstBrokenSeq: v.firstBrokenSeq,
								checkpointsValid: v.checkpoints.valid,
								checkpointFailures: v.checkpoints.failures.length,
								erased: v.categories.erased,
								expired: v.categories.expired,
								writeFailed: v.categories.writeFailed,
							}))
							.catch((err) => {
								consoleLog(`controls: provenance integrity unavailable: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
								return null;
							}),
					]);
					return { ...coverage, integrity };
				} catch (err) {
					if (missingTable(err)) return { actions: 0, attributed: 0, integrity: null };
					throw err;
				}
			}),
			// SHIELD: developer standards — the project and environment come from
			// the config itself; a config without a project has no connected repositories.
			attempt("repo_posture", async () => {
				if (!projectId || !environment) return { repositories: [] };
				const records = await listRepoPostures(projectId, environment);
				return {
					repositories: records.map((r) => ({
						repoKey: r.repoKey,
						readAt: r.entry?.at ?? null,
						ok: !!r.entry?.ok,
						...(r.entry?.message ? { message: r.entry.message } : {}),
						posture: r.entry?.posture ?? null,
					})),
				};
			}),
			// SHIELD: Statement of Applicability — what people recorded about each control.
			attempt("soa", () => readSoaEntries(tenantId)),
			// SHIELD: AI intake — requests decided, and those waiting past the review target as of the window's end.
			attempt("intake", async () => {
				const end = window.end;
				const overdueBefore = new Date(end.getTime() - INTAKE_LIMITS.reviewTargetDays * DAY_MS);
				const scope = { databaseConfigId: tenantId, createdAt: { lte: end } };
				const [total, decided, waiting, overdue] = await Promise.all([
					prisma.aiIntakeRequest.count({ where: scope }),
					prisma.aiIntakeRequest.count({ where: { ...scope, status: { in: ["approved", "rejected"] } } }),
					prisma.aiIntakeRequest.count({ where: { ...scope, status: { in: [...AWAITING_REVIEW] } } }),
					prisma.aiIntakeRequest.count({ where: { databaseConfigId: tenantId, status: { in: [...AWAITING_REVIEW] }, createdAt: { lt: overdueBefore } } }),
				]);
				return { total, decided, waiting, overdue, reviewTargetDays: INTAKE_LIMITS.reviewTargetDays };
			}),
			// SHIELD: AI system impact assessments — each approved or in-review version's asset and review date.
			attempt("impact_assessments", async () => {
				const rows = await impactCoverageRows(tenantId);
				return app ? rows.filter((r) => r.assetKey === app.assetKey) : rows;
			}),
			// SHIELD: AI account identity — the accounts seen, counted by kind.
			attempt("ai_accounts", async () => {
				const s = summariseAccounts(await readAccountRows(tenantId));
				return { total: s.total, company: s.company, personal: s.personal, otherOrg: s.otherOrg, unknown: s.unknown, riskPeople: s.riskPeople };
			}),
			// SHIELD: agent data gateway — the dictionary's coverage and the period's governed reads.
			attempt("data_gateway", () => dataGovernanceEvidence(tenantId, window)),
			// SHIELD: agent authorization — enrolment, overdue reviews and the period's decisions.
			attempt("agent_authorization", () => agentAuthorizationEvidence(tenantId, window, now)),
			// SHIELD: transports into or out of the environment, as of the window's end.
			attempt("transports", () => readTransportEvidence(tenantId, window.end)),
		]);

	// SHIELD: agent identity coverage — gateway agents always; the inventory's agents when it was read.
	const agentOwnership = await attempt("agent_authorization", () => agentOwnershipEvidence(tenantId, inventoryAssets));

	// SHIELD: Microsoft 365 Copilot — its connectors and the window's interactions.
	const m365Copilot = await attempt("m365_copilot", async () => {
		const { copilotEvidence } = await import("@/lib/platform/m365-copilot/read");
		const e = await copilotEvidence(tenantId, window);
		return { connectors: e.connectors, auditOn: e.auditOn, failing: e.failing, licensed: e.licensed, interactions: e.interactions, labelled: e.labelled };
	});

	// SHIELD: agent tests red teaming — targets red-teamed in the recency window ending at the window's end.
	const agentTests = await attempt("agent_tests", () => redTeamEvidence(tenantId, window.end));

	// SHIELD: code security — the latest scan of each target, as of the window's end.
	const codeScans = await attempt("code_scans", async () => {
		const { readCodeScanEvidence } = await import("@/lib/security/code/governance");
		return readCodeScanEvidence(tenantId, window.end);
	});

	// SHIELD: data lineage — the window's traced flows and the catalog's owners.
	const dataLineage = await attempt("data_lineage", async () => {
		const { lineageEvidence } = await import("@/lib/platform/data-lineage/catalog");
		const l = await lineageEvidence(tenantId, window);
		return { flows: l.flows, classifications: l.classifications.length, unowned: l.unowned, blocked: l.outcomes.blocked, masked: l.outcomes.masked };
	});

	// SHIELD: dataset registry — the register as it is now.
	const datasets = await attempt("datasets", async () => {
		const [{ listDatasets }, { checkRows }] = await Promise.all([import("@/lib/platform/datasets/store"), import("@/lib/platform/datasets/evidence")]);
		return checkRows(await listDatasets(tenantId));
	});

	// SHIELD: third-party vendor oversight — the records, joined to the inventory's vendors read above.
	const vendors = await attempt("vendors", async () => {
		const [{ readVendorEvidence }, { inventoryParts }, { vendorName }] = await Promise.all([
			import("@/lib/platform/governance/vendors/read"),
			import("@/lib/platform/governance/vendors/store"),
			import("@/lib/platform/governance/inventory/display"),
		]);
		const assets = inventoryAssets as InventoryAsset[] | null;
		return readVendorEvidence(tenantId, assets ? inventoryParts(assets, vendorName).vendors : null, now);
	});

	// SHIELD: AI risk register — its risks as they are now.
	// SHIELD: compliance per app — the risks linked to the app.
	const riskRegister = await attempt("risk_register", async () =>
		registerEvidence(
			(await listRiskRows(tenantId)).map((row) => toRiskView(row, now)).filter((r) => !app || r.assetKeys.includes(app.assetKey)),
			now
		)
	);

	// SHIELD: spend budgets and their overrides — enabled budgets, how many enforce (not alert-only) and scope to one entity, and the window's override requests and decisions.
	const budgets = await attempt("budgets", async () => {
		const scope = { databaseConfigId: tenantId };
		const [rows, overrideRequests, overrideDecisions] = await Promise.all([
			prisma.budget.findMany({ where: { ...scope, enabled: true }, select: { scopeType: true, enforcement: true } }),
			prisma.budgetOverride.count({ where: { ...scope, createdAt: { gte: window.start, lte: window.end } } }),
			prisma.budgetOverride.count({ where: { ...scope, status: { in: ["approved", "denied", "cancelled"] }, decidedAt: { gte: window.start, lte: window.end } } }),
		]);
		const enforces = (v: unknown) => !!v && typeof v === "object" && Object.keys(v as Record<string, unknown>).length > 0;
		const enforcing = rows.filter((r) => enforces(r.enforcement)).length;
		const perEntity = rows.filter((r) => r.scopeType && r.scopeType !== "project").length;
		const scopes = new Set(rows.map((r) => r.scopeType)).size;
		return { total: rows.length, enforcing, perEntity, scopes, overrideRequests, overrideDecisions };
	});

	// SHIELD: EU AI Act — the records, joined to the inventory read above, and which Articles apply.
	const euRaw = await attempt("eu_ai_act", () => readEuRaw(tenantId, window, now));
	const euBuilt = euRaw ? buildEuEvidence(euRaw, inventoryAssets) : null;
	// SHIELD: compliance per app — the app's own classification and assessment; the roles, literacy, screening and incidents stay the organisation's.
	const euAiAct =
		euBuilt && app
			? {
					...euBuilt,
					systems: euBuilt.systems.filter((s) => s.assetKey === app.assetKey),
					assessments: Object.fromEntries(Object.entries(euBuilt.assessments).filter(([key]) => key === app.assetKey)),
				}
			: euBuilt;
	const derivedApplicability = euAiAct ? { eu_ai_act: deriveApplicability(euAiAct.profile, euAiAct.systems) } : undefined;

	return {
		evidence: { ...(app ? { scope: app } : {}), ...(sdkOnly ? { sdkOnly } : {}), now, window, inventory, approvedModels, enforcement, violations, audit, retention, alerts, evaluations, sequencePolicies, codingAgents, gateway, devices, provenance, repoPosture, soa, intake, impactAssessments, aiAccounts, dataGateway, agentAuthorization, agentOwnership, transports, m365Copilot, agentTests, codeScans, dataLineage, datasets, vendors, riskRegister, budgets, euAiAct, derivedApplicability },
		unavailable: Array.from(new Set(unavailable)),
	};
}
