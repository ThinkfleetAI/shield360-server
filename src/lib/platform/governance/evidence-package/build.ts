import { randomUUID } from "node:crypto";
import getMessage from "@/constants/messages";
import { controlsCsv, getControlsExport } from "@/lib/platform/governance/controls";
import { listSoa } from "@/lib/platform/governance/controls/soa";
import { attestablePack } from "@/lib/platform/governance/controls/soa-input";
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";
import { getInventory, inventoryCsv, listRow, withoutSpendEvidence } from "@/lib/platform/governance/inventory";
import { getRiskRegister, heatMap, risksCsv, scoreInventory, summariseRisks } from "@/lib/platform/governance/risk";
import { environmentFilter } from "@/lib/platform/compliance/audit-log";
// SHIELD: findings and corrective actions over the period.
import { findingsWithEvents } from "@/lib/platform/governance/findings/records";
import { findingsCsv, findingsForPeriod } from "@/lib/platform/governance/findings/period";
// SHIELD: internal audits and management reviews over the period.
import { auditsForEvidence } from "@/lib/platform/governance/management-system/audits";
import { reviewsForEvidence } from "@/lib/platform/governance/management-system/reviews";
import { auditsInPeriod, internalAuditsCsv, managementReviewsCsv, reviewsInPeriod } from "@/lib/platform/governance/management-system/evidence";
// SHIELD: AI requests and their decisions over the period.
import { intakeWithEvents } from "@/lib/platform/governance/intake/records";
import { intakeCsv, intakeForPeriod } from "@/lib/platform/governance/intake/period";
// SHIELD: transports.
import { readTransportPeriod, transportsCsv, transportsForPeriod } from "@/lib/platform/governance/transports/evidence";
// SHIELD: AI account identity — masked identifiers only.
import { accountsCsv, accountsEvidence } from "@/lib/platform/ai-accounts/evidence";
import { readAccountRows } from "@/lib/platform/ai-accounts/signals";
// SHIELD: Microsoft 365 Copilot — counts by app only.
import { copilotEvidence, copilotEvidenceCsv } from "@/lib/platform/m365-copilot/read";
// SHIELD: AI system impact assessments live during the period.
import { assessmentsForEvidence, buildAssetRows } from "@/lib/platform/governance/impact/records";
import { assessmentsCsv, assessmentsForPeriod } from "@/lib/platform/governance/impact/report";
import {
	MANIFEST_PATH,
	MANIFEST_SCHEMA_VERSION,
	MANIFEST_TYPE,
	PUBLIC_KEY_PATH,
	SIGNATURE_INFO_PATH,
	SIGNATURE_PATH,
	UNLISTED,
	manifestFiles,
	serialiseManifest,
	sha256Hex,
	type EvidenceManifest,
	type ManifestScope,
} from "./manifest";
import { statusPeriodFor, type EvidenceQuery } from "./query";
import { renderReadme, renderReportHtml, type ReportInput } from "./report";
// SHIELD: report.pdf, drawn from the same model as report.html.
import { buildReportModel } from "./report-model";
import { REPORT_PDF_PATH, ReportPdfTooLargeError, renderReportPdf } from "./report-pdf";
import { EVIDENCE_SIGNATURE_ALGORITHM, type EvidenceSigner } from "./signing";
import type { ZipEntry } from "./zip";
import { isDemoOrganisationId } from "@/lib/demo/config";
// SHIELD: agent authorization.
import { agentAuthorizationCsv, readAgentAuthorizationPeriod } from "@/lib/platform/agent-authorization/evidence";
// SHIELD: agent tests red teaming — counts by category and strategy, never a prompt or an answer.
import { readRedTeamPeriod, redTeamCsv } from "@/lib/agent-tests/evidence";
// SHIELD: data lineage — counts and classifications only, never a node name or a value.
import { lineageEvidence } from "@/lib/platform/data-lineage/catalog";
// SHIELD: dataset registry — the register summary, without free text.
import { listDatasets } from "@/lib/platform/datasets/store";
import { registerSummary, type DatasetRegisterSummary } from "@/lib/platform/datasets/evidence";
// SHIELD: EU AI Act — the statement of every Article, as the ISO/IEC 42001 Statement of Applicability.
import { euStatementEvidence, type EuStatementEvidence } from "@/lib/platform/governance/eu-ai-act/package";
// SHIELD: compliance per app.
import type { AppScope } from "@/lib/platform/governance/controls/types";
import { summarise as summariseInventory } from "@/lib/platform/governance/inventory/assemble";

// SHIELD: evidence packages — gathering one environment's evidence and
// assembling the package.
//
// Every file comes from a builder the screens and exports already use: the
// controls export (status, Statement of Applicability, daily history), the
// risk register, the AI inventory list (counts of people and machines, never
// their names), the findings and their steps over the period (findings/period.ts)
// and the audit log, of which only counts by action are taken.
// Nothing here works out a status of its own.
//
// Bounded: rows past the limits below, more bytes than MAX_TOTAL_BYTES, or a
// read that takes longer than GATHER_TIMEOUT_MS fail with EvidenceLimitError
// and a message saying what to do, rather than a timeout nobody can act on.

export const EVIDENCE_LIMITS = {
	risks: 10_000,
	assets: 10_000,
	auditActions: 2_000,
	findings: 10_000,
	// SHIELD: AI requests.
	intake: 10_000,
	audits: 2_000,
	reviews: 500,
	impactAssessments: 10_000,
	// SHIELD: AI account readings.
	aiAccounts: 10_000,
	// SHIELD: transports into or out of the environment.
	transports: 10_000,
	// SHIELD: agent authorization — agents, reviews and elevations, each.
	agentAuthorization: 10_000,
	// SHIELD: red-team runs finished in the period.
	redTeamRuns: 2_000,
	totalBytes: 64 * 1024 * 1024,
	gatherTimeoutMs: 60_000,
} as const;

export class EvidenceLimitError extends Error {
	constructor(message: string, readonly status: 413 | 503) {
		super(message);
	}
}

const db = async () => (await import("@/lib/prisma")).default;
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const utf8 = (text: string) => new Uint8Array(Buffer.from(text, "utf8"));

export type EvidenceContext = {
	tenantId: string;
	organisationId: string | null;
	userId: string | null;
	/** SHIELD: the user's display name, for the report's prose. */
	userName?: string | null;
	environment: { projectId: string | null; name: string | null; projectName: string | null; organisationName?: string | null };
	/**
	 * Generated by an Auditor: the audit-log counts are their environment's
	 * only, never the organisation's, as their audit log is (auditReaderScope).
	 */
	auditor?: boolean;
	/**
	 * SHIELD: compliance per app — the package is for this app: the sources that
	 * can be narrowed to it are (APP_SCOPED_FILES), and the rest is the
	 * environment's, listed so in the manifest. Resolved by the route from the
	 * environment's own inventory.
	 */
	app?: AppScope | null;
};

/**
 * SHIELD: compliance per app — the files whose contents a package for one app
 * narrows to it: the control status (computed with the app's scope, each
 * check labelled), the app's inventory record, the risks linked to it, the
 * findings raised from those risks, and its impact assessments. Every other
 * file holds the environment's evidence as a whole.
 */
export const APP_SCOPED_FILES: readonly string[] = [
	"control-status.json",
	"control-status.csv",
	"ai-inventory-summary.json",
	"ai-inventory.csv",
	"risk-register.json",
	"risk-register.csv",
	"findings.json",
	"findings.csv",
	"impact-assessments.json",
	"impact-assessments.csv",
];

/** SHIELD: compliance per app — the manifest's scope for a package's files. */
export function manifestScope(app: AppScope, paths: readonly string[]): ManifestScope {
	const listed = paths.filter((p) => !UNLISTED.includes(p) && p !== "SHA256SUMS");
	return {
		kind: "app",
		assetKey: app.assetKey,
		name: app.name,
		serviceName: app.serviceName,
		appScopedFiles: listed.filter((p) => APP_SCOPED_FILES.includes(p)).sort(),
		organizationWideFiles: listed.filter((p) => !APP_SCOPED_FILES.includes(p)).sort(),
	};
}

type AuditCounts = {
	/** Null when the package is an Auditor's: no organisation-wide counts. */
	organisationEvents: number | null;
	environmentEvents: number;
	actions: { action: string; category: string; outcome: string; count: number }[] | null;
	environmentActions: { action: string; count: number }[];
};

export async function auditCounts(organisationId: string | null, tenantId: string, query: EvidenceQuery, environmentOnly: boolean): Promise<AuditCounts> {
	if (!organisationId) return { organisationEvents: environmentOnly ? null : 0, environmentEvents: 0, actions: environmentOnly ? null : [], environmentActions: [] };
	const prisma = await db();
	const createdAt = { gte: new Date(`${query.from}T00:00:00.000Z`), lt: new Date(Date.parse(`${query.to}T00:00:00.000Z`) + 86_400_000) };
	const base = { organisationId, createdAt };
	const [byAction, byEnvironment] = await Promise.all([
		environmentOnly
			? Promise.resolve(null)
			: prisma.auditEvent.groupBy({
					by: ["action", "category", "outcome"],
					where: base,
					_count: { _all: true },
					orderBy: [{ action: "asc" }, { category: "asc" }, { outcome: "asc" }],
					take: EVIDENCE_LIMITS.auditActions + 1,
				}),
		prisma.auditEvent.groupBy({
			by: ["action"],
			where: { ...base, ...environmentFilter(tenantId) },
			_count: { _all: true },
			orderBy: [{ action: "asc" }],
			take: EVIDENCE_LIMITS.auditActions + 1,
		}),
	]);
	if ((byAction?.length ?? 0) > EVIDENCE_LIMITS.auditActions || byEnvironment.length > EVIDENCE_LIMITS.auditActions) {
		throw new EvidenceLimitError(getMessage().EVIDENCE_TOO_LARGE, 413);
	}
	const count = (row: { _count: { _all: number } | true | undefined }) => (typeof row._count === "object" ? row._count._all : 0);
	const actions = byAction ? byAction.map((r) => ({ action: r.action, category: r.category, outcome: r.outcome, count: count(r as never) })) : null;
	const environmentActions = byEnvironment.map((r) => ({ action: r.action, count: count(r as never) }));
	return {
		organisationEvents: actions ? actions.reduce((n, a) => n + a.count, 0) : null,
		environmentEvents: environmentActions.reduce((n, a) => n + a.count, 0),
		actions,
		environmentActions,
	};
}

async function policySnapshot(tenantId: string) {
	const [{ effectiveEnforcementPolicy }, { currentRetention }] = await Promise.all([
		import("@/lib/platform/collector/enforcement-store"),
		import("@/lib/platform/retention/routes"),
	]);
	const [enforcement, retention] = await Promise.all([effectiveEnforcementPolicy(tenantId), currentRetention(tenantId, null)]);
	// The settings only: what is enforced and what is stored. Never a key.
	return { enforcement: { settings: enforcement.settings, view: enforcement.view }, dataRetention: { storesContent: retention.storesContent, settings: retention.settings } };
}

async function reportPdf(model: Parameters<typeof renderReportPdf>[0], now: Date): Promise<Uint8Array> {
	try {
		return await renderReportPdf(model, now);
	} catch (err) {
		if (err instanceof ReportPdfTooLargeError) throw new EvidenceLimitError(getMessage().EVIDENCE_TOO_LARGE, 413);
		throw err;
	}
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new EvidenceLimitError(getMessage().EVIDENCE_TIMED_OUT, 503)), ms);
	});
	return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/** Reads everything the package holds. */
export async function gatherEvidence(ctx: EvidenceContext, query: EvidenceQuery, now = new Date(), timeoutMs: number = EVIDENCE_LIMITS.gatherTimeoutMs) {
	const work = (async () => {
		const period = statusPeriodFor(query);
		// SHIELD: findings raised before the period's end, with their steps.
		const periodEnd = new Date(Date.parse(`${query.to}T00:00:00.000Z`) + 86_400_000);
		const [controls, soa, register, inventory, audit, policy, findingRows, auditRows, reviewRows, intakeRows, assessmentRows, accountRows, transportRead, agentAuthorization] = await Promise.all([
			getControlsExport(ctx.tenantId, { framework: query.framework, period }, now, { from: query.from, to: query.to }, ctx.app ?? null),
			attestablePack(query.framework) ? listSoa(ctx.tenantId, query.framework) : Promise.resolve([]),
			getRiskRegister(ctx.tenantId, now),
			getInventory(ctx.tenantId, now),
			auditCounts(ctx.organisationId, ctx.tenantId, query, !!ctx.auditor),
			policySnapshot(ctx.tenantId),
			findingsWithEvents(ctx.tenantId, periodEnd, EVIDENCE_LIMITS.findings, now),
			auditsForEvidence(ctx.tenantId, query.from, query.to, EVIDENCE_LIMITS.audits, now),
			reviewsForEvidence(ctx.tenantId, query.from, query.to, EVIDENCE_LIMITS.reviews, now),
			// SHIELD: AI requests submitted before the period's end, with their steps.
			intakeWithEvents(ctx.tenantId, periodEnd, EVIDENCE_LIMITS.intake, now),
			assessmentsForEvidence(ctx.tenantId, periodEnd, EVIDENCE_LIMITS.impactAssessments, now),
			// SHIELD: AI account identity — the readings as they stand, masked.
			readAccountRows(ctx.tenantId).catch(() => []),
			// SHIELD: transports into or out of the environment with a step in the period.
			readTransportPeriod(ctx.tenantId, query.from, `${query.to}T23:59:59.999Z`, EVIDENCE_LIMITS.transports),
			// SHIELD: agent authorization — every agent's owner, purpose, grants and review, and the period's reviews and elevations.
			readAgentAuthorizationPeriod(ctx.tenantId, query.from, query.to, EVIDENCE_LIMITS.agentAuthorization, now),
		]);
		// SHIELD: agent tests red teaming — each red-team run finished in the period, and coverage as of its end.
		const redTeam = await readRedTeamPeriod(ctx.tenantId, query.from, query.to, EVIDENCE_LIMITS.redTeamRuns, now);
		if (
			register.risks.length > EVIDENCE_LIMITS.risks ||
			inventory.assets.length > EVIDENCE_LIMITS.assets ||
			findingRows.length > EVIDENCE_LIMITS.findings ||
			auditRows.length > EVIDENCE_LIMITS.audits ||
			reviewRows.length > EVIDENCE_LIMITS.reviews ||
			intakeRows.length > EVIDENCE_LIMITS.intake ||
			assessmentRows.length > EVIDENCE_LIMITS.impactAssessments ||
			accountRows.length > EVIDENCE_LIMITS.aiAccounts ||
			transportRead.count > EVIDENCE_LIMITS.transports
		) {
			throw new EvidenceLimitError(getMessage().EVIDENCE_TOO_LARGE, 413);
		}
		const { scores } = await scoreInventory(ctx.tenantId, inventory.assets, now);
		// SHIELD: compliance per app — the app's inventory record, the risks linked to it, the
		// findings raised from those risks and its impact assessments (APP_SCOPED_FILES).
		const app = ctx.app ?? null;
		const appRisks = app ? register.risks.filter((r) => r.assetKeys.includes(app.assetKey)) : null;
		const appRiskIds = appRisks ? new Set(appRisks.map((r) => r.id)) : null;
		if (app && appRisks) {
			register.risks = appRisks;
	register.summary = summariseRisks(appRisks, now);
	register.heatMap = heatMap(appRisks);
			inventory.assets = inventory.assets.filter((a) => a.key === app.assetKey);
			inventory.summary = summariseInventory(inventory.assets);
		}
		const findings = findingsForPeriod(appRiskIds ? findingRows.filter((f) => !!f.riskId && appRiskIds.has(f.riskId)) : findingRows, query.from, query.to);
		// SHIELD: internal audits planned or reported in the period, and reviews that met in it.
		const internalAudits = auditsInPeriod(auditRows, query.from, query.to);
		const managementReviews = reviewsInPeriod(reviewRows, query.from, query.to);
		const intake = intakeForPeriod(intakeRows, query.from, query.to);
		// SHIELD: impact assessments live during the period, and today's coverage of the in-scope assets.
		const scopedAssessments = app ? assessmentRows.filter((a) => a.assetKey === app.assetKey) : assessmentRows;
		const coverage = buildAssetRows(
			scopedAssessments.map((a) => ({
				id: a.id,
				assetKey: a.assetKey,
				assetName: a.assetName,
				assetType: a.assetType,
				version: a.version,
				status: a.status,
				residualRisk: a.residualRisk,
				approvedAt: a.approvedAt ? new Date(a.approvedAt) : null,
				nextReviewDate: a.nextReviewDate ? new Date(`${a.nextReviewDate}T00:00:00.000Z`) : null,
				createdAt: new Date(a.createdAt),
			})),
			inventory.assets,
			now
		);
		const impactAssessments = assessmentsForPeriod(scopedAssessments, query.from, query.to, coverage.summary);
		const aiAccounts = accountsEvidence(accountRows);
		const transports = transportRead.period;
		// SHIELD: Microsoft 365 Copilot over the period — counts by app, no person named. Null when it cannot be read.
		const periodWindow = { start: new Date(`${query.from}T00:00:00.000Z`), end: periodEnd };
		const m365Copilot = await copilotEvidence(ctx.tenantId, periodWindow).catch(() => null);
		// SHIELD: data lineage over the period. Null when it cannot be read.
		const dataLineage = await lineageEvidence(ctx.tenantId, periodWindow).catch(() => null);
		// SHIELD: dataset registry as it stands. Null when it cannot be read.
		const datasets: DatasetRegisterSummary | null = await listDatasets(ctx.tenantId)
			.then(registerSummary)
			.catch(() => null);
		// SHIELD: EU AI Act — every Article's status, the roles, incidents (no free text) and literacy coverage.
		const euAiAct: EuStatementEvidence | null = query.framework === "eu_ai_act" ? await euStatementEvidence(ctx.tenantId, controls, now) : null;
		return { controls, soa, register, inventory, scores, audit, policy, findings, internalAudits, managementReviews, intake, impactAssessments, aiAccounts, transports, agentAuthorization, m365Copilot, redTeam, dataLineage, datasets, euAiAct };
	})();
	return withDeadline(work, timeoutMs);
}

export type GatheredEvidence = Awaited<ReturnType<typeof gatherEvidence>>;

export type AssembledPackage = {
	packageId: string;
	entries: ZipEntry[];
	manifest: EvidenceManifest;
	manifestText: string;
	manifestSha256: string;
	signature: Buffer | null;
	keyId: string | null;
	fileName: string;
};

/** Lays the evidence out as files, lists and hashes them in the manifest, and signs it when a key is configured. */
export async function assemblePackage(
	ctx: EvidenceContext,
	query: EvidenceQuery,
	evidence: GatheredEvidence,
	signer: EvidenceSigner | null,
	now = new Date(),
	packageId: string = `evp_${randomUUID().replace(/-/g, "")}`
): Promise<AssembledPackage> {
	const m = getMessage();
	const generatedAt = now.toISOString();
	const pack = POLICY_PACKS.find((p) => p.framework === query.framework);
	const framework = { id: query.framework, name: m.CONTROLS_FRAMEWORK_LABELS[query.framework] || query.framework, version: pack?.version ?? "" };
	const environment = { databaseConfigId: ctx.tenantId, name: ctx.environment.name, projectName: ctx.environment.projectName, organisationName: ctx.environment.organisationName ?? null };
	const { history, ...status } = evidence.controls;
	const frameworkControls = status.frameworks.find((f) => f.id === query.framework) ?? null;
	const frameworkHistory = history?.frameworks.find((h) => h.framework === query.framework) ?? null;
	const assets = evidence.inventory.assets.map((a) => ({ ...listRow(a), riskScore: evidence.scores.get(a.key) ?? null }));
	// SHIELD: impact assessments; a package built before they existed has none.
	// SHIELD: transports; evidence gathered before they existed has none.
	const transports = evidence.transports ?? transportsForPeriod([], "", query.from, `${query.to}T23:59:59.999Z`);
	const impact = evidence.impactAssessments ?? assessmentsForPeriod([], query.from, query.to, null);

	const data: { path: string; text: string }[] = [
		// SHIELD: the statement cites where the framework's controls come from and how completely they are covered.
		{
			path: "statement-of-applicability.json",
			text: json({
				framework: query.framework,
				attestable: !!attestablePack(query.framework),
				...(pack?.source ? { source: pack.source } : {}),
				...(frameworkControls?.coverage ? { coverage: frameworkControls.coverage } : {}),
				entries: evidence.soa,
			}),
		},
		// SHIELD: EU AI Act — the statement of every Article; evidence gathered before it existed has none.
		...(evidence.euAiAct ? [{ path: "eu-ai-act-statement.json", text: json(evidence.euAiAct) }] : []),
		{ path: "control-status.json", text: json(status) },
		{ path: "control-status.csv", text: controlsCsv(evidence.controls) },
		{ path: "control-history.json", text: json(history ?? null) },
		{
			path: "risk-register.json",
			text: json({ generatedAt: evidence.register.generatedAt, summary: evidence.register.summary, heatMap: evidence.register.heatMap, scoreThreshold: evidence.register.scoreThreshold, risks: evidence.register.risks }),
		},
		{ path: "risk-register.csv", text: risksCsv(evidence.register.risks) },
		// SHIELD: findings and corrective actions over the period.
		{ path: "findings.json", text: json({ period: { from: query.from, to: query.to }, summary: evidence.findings.summary, findings: evidence.findings.findings }) },
		{ path: "findings.csv", text: findingsCsv(evidence.findings) },
		// SHIELD: internal audits and management reviews over the period.
		{ path: "internal-audits.json", text: json({ period: { from: query.from, to: query.to }, audits: evidence.internalAudits }) },
		{ path: "internal-audits.csv", text: internalAuditsCsv(evidence.internalAudits) },
		{ path: "management-reviews.json", text: json({ period: { from: query.from, to: query.to }, reviews: evidence.managementReviews }) },
		{ path: "management-reviews.csv", text: managementReviewsCsv(evidence.managementReviews) },
		// SHIELD: AI requests and their decisions over the period.
		{ path: "ai-requests.json", text: json({ period: { from: query.from, to: query.to }, summary: evidence.intake.summary, requests: evidence.intake.requests }) },
		{ path: "ai-requests.csv", text: intakeCsv(evidence.intake) },
		// SHIELD: AI system impact assessments live during the period.
		{ path: "impact-assessments.json", text: json({ period: { from: query.from, to: query.to }, coverage: impact.summary, assessments: impact.assessments }) },
		{ path: "impact-assessments.csv", text: assessmentsCsv(impact) },
		// SHIELD: AI account identity — personal and company AI accounts, masked identifiers only.
		{ path: "ai-accounts.json", text: json(evidence.aiAccounts) },
		{ path: "ai-accounts.csv", text: accountsCsv(evidence.aiAccounts) },
		// SHIELD: transports into or out of the environment over the period (ISO/IEC 42001 A.6.2.5).
		{ path: "transports.json", text: json({ period: { from: query.from, to: query.to }, summary: transports.summary, transports: transports.transports }) },
		{ path: "transports.csv", text: transportsCsv(transports) },
		// SHIELD: agent authorization — owners, purposes, grants, reviews and elevations (ISO/IEC 42001 A.3.2, A.9.2; EU AI Act Art. 14, 26).
		...(evidence.agentAuthorization
			? [
					{ path: "agent-authorization.json", text: json(evidence.agentAuthorization) },
					{ path: "agent-authorization.csv", text: agentAuthorizationCsv(evidence.agentAuthorization) },
				]
			: []),
		// SHIELD: agent tests red teaming (ISO/IEC 42001 A.6.2.4; EU AI Act Art. 15) — only where the environment tests a target.
		...(evidence.redTeam && (evidence.redTeam.targets.length || evidence.redTeam.runs.length)
			? [
					{ path: "red-team.json", text: json(evidence.redTeam) },
					{ path: "red-team.csv", text: redTeamCsv(evidence.redTeam) },
				]
			: []),
		// SHIELD: Microsoft 365 Copilot over the period; a package gathered before it existed, or unable to read it, says so.
		...(evidence.m365Copilot?.connectors
			? [
					{ path: "m365-copilot.json", text: json({ period: { from: query.from, to: query.to }, ...evidence.m365Copilot }) },
					{ path: "m365-copilot.csv", text: copilotEvidenceCsv(evidence.m365Copilot) },
				]
			: []),
		// SHIELD: data lineage over the period (ISO/IEC 42001 A.7.2, A.7.5; EU AI Act Art. 10): counts by
		// classification and outcome only — no source, consumer or destination is named.
		...(evidence.dataLineage
			? [
					{
						path: "data-lineage-summary.json",
						text: json({
							period: { from: query.from, to: query.to },
							note: m.EVIDENCE_LINEAGE_NOTE,
							flows: evidence.dataLineage.flows,
							events: evidence.dataLineage.events,
							sources: evidence.dataLineage.sources,
							consumers: evidence.dataLineage.consumers,
							destinations: evidence.dataLineage.destinations,
							sensitiveFlows: evidence.dataLineage.sensitiveFlows,
							outcomes: evidence.dataLineage.outcomes,
							byOrigin: evidence.dataLineage.byOrigin,
							classifications: evidence.dataLineage.classifications,
							unownedSensitiveClassifications: evidence.dataLineage.unowned,
							unavailable: evidence.dataLineage.unavailable,
						}),
					},
				]
			: []),
		// SHIELD: dataset registry (EU AI Act Art. 10, Annex IV 2(d); ISO/IEC 42001 A.7.2–A.7.6): each
		// dataset's purpose, status, approval, provenance, license and legal basis recorded, classes,
		// quality points examined, version and hash, and linked systems — never the free text.
		...(evidence.datasets
			? [
					{
						path: "dataset-register.json",
						text: json({ capturedAt: generatedAt, note: m.EVIDENCE_DATASETS_NOTE, summary: evidence.datasets.summary, datasets: evidence.datasets.datasets }),
					},
				]
			: []),
		{
			path: "ai-inventory-summary.json",
			text: json({ generatedAt: evidence.inventory.generatedAt, lookbackDays: evidence.inventory.lookbackDays, summary: evidence.inventory.summary, assets }),
		},
		// Counts, not costs: a connector's billed amount is left out of the evidence column.
		{ path: "ai-inventory.csv", text: inventoryCsv({ ...evidence.inventory, assets: evidence.inventory.assets.map(withoutSpendEvidence) }, evidence.scores) },
		{
			path: "audit-log-summary.json",
			text: json({
				period: { from: query.from, to: query.to },
				note: m.EVIDENCE_AUDIT_NOTE,
				// An Auditor's package has no organisation-wide counts.
				organisation: evidence.audit.actions ? { events: evidence.audit.organisationEvents, byAction: evidence.audit.actions } : null,
				environment: { events: evidence.audit.environmentEvents, byAction: evidence.audit.environmentActions },
			}),
		},
		{ path: "policy-settings.json", text: json({ capturedAt: generatedAt, ...evidence.policy }) },
	];
	// SHIELD: compliance per app — which files are the app's and which the environment's, in a file of its own as well as the manifest.
	if (ctx.app) data.push({ path: "scope.json", text: json({ ...manifestScope(ctx.app, [...data.map((d) => d.path), "scope.json"]), note: m.EVIDENCE_APP_SCOPE_NOTE }) });

	const signed = !!signer;
	const keyId = signer?.keyId ?? null;
	const reportFiles = [
		...["README.txt", "report.html", REPORT_PDF_PATH, "SHA256SUMS", ...data.map((d) => d.path)].sort(),
		MANIFEST_PATH,
		...(signed ? [SIGNATURE_PATH, SIGNATURE_INFO_PATH, PUBLIC_KEY_PATH] : []),
	];
	const files: { path: string; data: Uint8Array }[] = data.map((d) => ({ path: d.path, data: utf8(d.text) }));
	const reportInput: ReportInput = {
		packageId,
		generatedAt,
		generatedByUserId: ctx.userId,
		generatedByName: ctx.userName ?? null,
		environment,
		framework,
		period: { from: query.from, to: query.to },
		signed,
		keyId,
		disclaimer: status.disclaimer,
		controls: frameworkControls,
		soa: evidence.soa,
		history: frameworkHistory,
		risks: {
			total: evidence.register.summary.total,
			open: evidence.register.summary.open,
			highOrCritical: evidence.register.summary.highOrCritical,
			unowned: evidence.register.summary.unowned,
			rows: evidence.register.risks.map((r) => ({ title: r.title, level: r.level, status: r.status, owner: r.owner, score: r.score })),
		},
		// SHIELD: findings and corrective actions over the period.
		findings: {
			summary: evidence.findings.summary,
			rows: evidence.findings.findings.map((f) => ({
				id: f.id,
				title: f.title,
				severity: f.severity,
				status: f.statusAtEnd,
				owner: f.owner,
				dueDate: f.dueDate,
				controls: f.controlIds.join(", "),
				opened: f.createdAt.slice(0, 10),
				closed: f.closedAt && f.closedInPeriod ? f.closedAt.slice(0, 10) : "",
				overdue: f.overdueAtEnd,
			})),
		},
		// SHIELD: internal audits and management reviews over the period.
		internalAudits: evidence.internalAudits.map((a) => ({
			id: a.id,
			title: a.title,
			framework: a.framework,
			plannedDate: a.plannedDate,
			status: a.status,
			reportedAt: a.reportedAt ? a.reportedAt.slice(0, 10) : "",
			controls: a.controlsInScope,
			conclusions: a.conclusionCounts,
		})),
		managementReviews: evidence.managementReviews.map((r) => ({
			id: r.id,
			title: r.title,
			meetingDate: r.meetingDate,
			period: `${r.periodFrom} – ${r.periodTo}`,
			status: r.status,
			attendees: r.attendeeUserIds.length + r.externalAttendees.length,
			actions: r.actionCounts,
			signedOffAt: r.signedOffAt ? r.signedOffAt.slice(0, 10) : "",
		})),
		// SHIELD: AI requests and their decisions over the period.
		intake: {
			summary: evidence.intake.summary,
			rows: evidence.intake.requests.map((r) => ({
				id: r.id,
				name: r.name,
				type: r.assetType,
				status: r.statusAtEnd,
				riskRating: r.riskRating ?? "",
				submitted: r.createdAt.slice(0, 10),
				decided: r.decidedAt && r.decidedInPeriod ? r.decidedAt.slice(0, 10) : "",
				expires: r.statusAtEnd === "approved" && r.decisionExpiresAt ? r.decisionExpiresAt.slice(0, 10) : "",
				effects: r.effects
					.filter((e) => e.outcome === "applied")
					.map((e) => getMessage().INTAKE_EFFECT_LABELS[`${e.kind}/${e.code}`] ?? `${e.kind}/${e.code}`)
					.join("; "),
				overdue: r.overdueAtEnd,
			})),
		},
		// SHIELD: AI system impact assessments live during the period.
		impactAssessments: {
			summary: impact.summary,
			rows: impact.assessments.map((a) => ({
				asset: a.assetName || a.assetKey,
				version: a.version,
				status: a.status,
				overdue: a.overdue,
				residualRisk: a.residualRisk ?? "",
				decision: a.decision ?? "",
				approved: a.approvedAt ? a.approvedAt.slice(0, 10) : "",
				nextReview: a.nextReviewDate ?? "",
			})),
		},
		// SHIELD: transports over the period.
		transports: {
			summary: transports.summary,
			rows: transports.transports.map((t) => ({
				reference: t.reference,
				route: `${t.source} → ${t.target}`,
				status: t.status,
				items: t.itemTypes,
				independent: t.independentApproval,
				submitted: t.submittedAt.slice(0, 10),
				released: t.releasedAt.slice(0, 10),
				rolledBack: t.rolledBackAt.slice(0, 10),
			})),
		},
		inventory: {
			total: evidence.inventory.summary.total,
			active: evidence.inventory.summary.active,
			notApproved: evidence.inventory.summary.notApproved,
			unowned: evidence.inventory.summary.unowned,
			highRisk: evidence.inventory.summary.highRisk,
		},
		audit: {
			organisationEvents: evidence.audit.organisationEvents,
			environmentEvents: evidence.audit.environmentEvents,
			actions: evidence.audit.environmentActions,
		},
		files: reportFiles,
	};
	// One model, two renderings: report.html and report.pdf say the same things in the same order.
	const report = buildReportModel(reportInput);
	files.push({ path: "report.html", data: utf8(renderReportHtml(report)) });
	files.push({ path: REPORT_PDF_PATH, data: await reportPdf(report, now) });
	files.push({ path: "README.txt", data: utf8(renderReadme(reportInput)) });
	// For `sha256sum -c`: every file but itself and the manifest's own files.
	const sums = manifestFiles(files)
		.map((f) => `${f.sha256}  ${f.path}`)
		.join("\n");
	files.push({ path: "SHA256SUMS", data: utf8(`${sums}\n`) });

	const total = files.reduce((n, f) => n + f.data.length, 0);
	if (total > EVIDENCE_LIMITS.totalBytes) throw new EvidenceLimitError(m.EVIDENCE_TOO_LARGE, 413);

	const manifest: EvidenceManifest = {
		type: MANIFEST_TYPE,
		schemaVersion: MANIFEST_SCHEMA_VERSION,
		packageId,
		generatedAt,
		generatedBy: { userId: ctx.userId },
		organisationId: ctx.organisationId,
		environment: { databaseConfigId: ctx.tenantId, projectId: ctx.environment.projectId, name: ctx.environment.name },
		framework,
		period: { from: query.from, to: query.to },
		...(ctx.app ? { scope: manifestScope(ctx.app, manifestFiles(files).map((f) => f.path)) } : {}),
		signature: { signed, algorithm: signed ? EVIDENCE_SIGNATURE_ALGORITHM : null, keyId },
		disclaimer: m.EVIDENCE_NOT_CERTIFICATION,
		files: manifestFiles(files),
	};
	const manifestText = serialiseManifest(manifest);
	const manifestBytes = utf8(manifestText);
	const manifestSha256 = sha256Hex(manifestBytes);
	const signature = signer ? signer.sign(manifestBytes) : null;

	const entries: ZipEntry[] = [...files, { path: MANIFEST_PATH, data: manifestBytes }].map((f) => ({ ...f, modified: now }));
	if (signer && signature) {
		entries.push({ path: SIGNATURE_PATH, data: new Uint8Array(signature), modified: now });
		entries.push({
			path: SIGNATURE_INFO_PATH,
			data: utf8(json({ algorithm: EVIDENCE_SIGNATURE_ALGORITHM, keyId, signature: signature.toString("base64"), manifestSha256, publicKeys: "/api/evidence/keys" })),
			modified: now,
		});
		entries.push({ path: PUBLIC_KEY_PATH, data: utf8(signer.publicKeyPem), modified: now });
	}
	const day = generatedAt.slice(0, 10);
	return {
		packageId,
		entries,
		manifest,
		manifestText,
		manifestSha256,
		signature,
		keyId,
		fileName: `shield360-evidence_${query.framework}${ctx.app ? `_app-${fileSlug(ctx.app.name || ctx.app.serviceName)}` : ""}_${query.from}_${query.to}_${day}.zip`,
	};
}

/** SHIELD: compliance per app — the app's name as it may appear in a file name. */
export function fileSlug(name: string): string {
	return (
		name
			.toLowerCase()
			.replace(/[^a-z0-9_-]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 40) || "app"
	);
}

/** Records a package that was produced: ids, period and hashes, never contents. */
export async function recordEvidencePackage(ctx: EvidenceContext, query: EvidenceQuery, assembled: AssembledPackage) {
	const prisma = await db();
	await prisma.evidencePackage.create({
		data: {
			id: assembled.packageId,
			databaseConfigId: ctx.tenantId,
			organisationId: ctx.organisationId,
			framework: query.framework,
			periodFrom: new Date(`${query.from}T00:00:00.000Z`),
			periodTo: new Date(`${query.to}T00:00:00.000Z`),
			manifestSha256: assembled.manifestSha256,
			signed: !!assembled.keyId,
			signerKeyId: assembled.keyId,
			fileCount: assembled.manifest.files.length,
			generatedByUserId: ctx.userId,
			// SHIELD: compliance per app.
			scopeAssetKey: ctx.app?.assetKey ?? null,
			// The manifest's generatedAt, so the record and the package name the same moment.
			createdAt: new Date(assembled.manifest.generatedAt),
		},
	});
}

/**
 * SHIELD: the demo organisation's package from earlier today for the same
 * environment, framework, period and person, if there is one. Never outside
 * the demo.
 */
async function earlierDemoPackage(ctx: EvidenceContext, query: EvidenceQuery, now: Date) {
	if (!ctx.userId || !isDemoOrganisationId(ctx.organisationId)) return null;
	const prisma = await db();
	return prisma.evidencePackage.findFirst({
		where: {
			databaseConfigId: ctx.tenantId,
			organisationId: ctx.organisationId,
			framework: query.framework,
			periodFrom: new Date(`${query.from}T00:00:00.000Z`),
			periodTo: new Date(`${query.to}T00:00:00.000Z`),
			generatedByUserId: ctx.userId,
			scopeAssetKey: ctx.app?.assetKey ?? null,
			createdAt: { gte: new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`), lte: now },
		},
		orderBy: { createdAt: "desc" },
		select: { id: true, createdAt: true, manifestSha256: true },
	});
}

export type GeneratedPackage = { assembled: AssembledPackage; generatedAt: Date; reused: boolean };

/**
 * Gathers, assembles and records a package.
 *
 * SHIELD: in the demo organisation, a request identical to one made earlier
 * the same UTC day (environment, framework, period, person) is first rebuilt
 * as that package — its id and its moment. When the rebuilt manifest is byte
 * for byte the recorded one, that record is reused and no row is added, so a
 * live demo's history does not grow with every click. When anything in it
 * would differ, a new package is made and recorded as usual. Either way the
 * manifest handed out is one that is recorded, so it verifies.
 */
export async function generateEvidencePackage(
	ctx: EvidenceContext,
	query: EvidenceQuery,
	signer: EvidenceSigner | null,
	now = new Date(),
	gather: typeof gatherEvidence = gatherEvidence
): Promise<GeneratedPackage> {
	const earlier = await earlierDemoPackage(ctx, query, now);
	if (earlier) {
		const again = await assemblePackage(ctx, query, await gather(ctx, query, earlier.createdAt), signer, earlier.createdAt, earlier.id);
		if (again.manifestSha256 === earlier.manifestSha256) return { assembled: again, generatedAt: earlier.createdAt, reused: true };
	}
	const assembled = await assemblePackage(ctx, query, await gather(ctx, query, now), signer, now);
	await recordEvidencePackage(ctx, query, assembled);
	return { assembled, generatedAt: now, reused: false };
}

export type EvidencePackageRow = {
	id: string;
	framework: string;
	from: string;
	to: string;
	signed: boolean;
	keyId: string | null;
	manifestSha256: string;
	generatedByUserId: string | null;
	createdAt: string;
	/** SHIELD: compliance per app — the app's asset key; null for the environment's package. */
	scopeAssetKey: string | null;
};

/** The environment's packages, newest first. */
export async function listEvidencePackages(tenantId: string, take = 50): Promise<EvidencePackageRow[]> {
	const prisma = await db();
	const rows = await prisma.evidencePackage.findMany({ where: { databaseConfigId: tenantId }, orderBy: { createdAt: "desc" }, take });
	return rows.map((r) => ({
		id: r.id,
		framework: r.framework,
		from: r.periodFrom.toISOString().slice(0, 10),
		to: r.periodTo.toISOString().slice(0, 10),
		signed: r.signed,
		keyId: r.signerKeyId,
		manifestSha256: r.manifestSha256,
		generatedByUserId: r.generatedByUserId,
		createdAt: r.createdAt.toISOString(),
		scopeAssetKey: r.scopeAssetKey ?? null,
	}));
}
