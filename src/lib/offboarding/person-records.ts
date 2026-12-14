import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { personKey } from "@/lib/platform/collector/collection-levels";
import { resetCollectionLookupCache } from "@/lib/platform/collector/overrides";
import { COLLECTION_OVERRIDE_FIELDS, type RecordSet } from "@/lib/offboarding/postgres-records";
import { eraseRecordsNamingPerson, recordsNamingPerson } from "@/lib/platform/governance/inventory/records";
// SHIELD: AI risk register entries that name the person.
import { eraseRisksNamingPerson, risksNamingPerson } from "@/lib/platform/governance/risk/records";
// SHIELD: AI analyst findings that name the person, or whose aliases stand for them.
import { eraseFindingsNamingPerson, findingsNamingPerson, PERSON_FINDING_FIELDS } from "@/lib/platform/analyst/findings";
// SHIELD: Statement of Applicability entries that name the person.
import { eraseSoaEntriesNamingPerson, soaEntriesNamingPerson } from "@/lib/platform/governance/controls/soa";
// SHIELD: findings (nonconformities) whose free text names the person.
import { complianceFindingsNamingPerson, eraseComplianceFindingsNamingPerson } from "@/lib/platform/governance/findings/records";
// SHIELD: internal audits and management reviews whose free text names the person.
import {
	auditConclusionsNamingPerson,
	eraseManagementSystemNamingPerson,
	internalAuditsNamingPerson,
	managementReviewsNamingPerson,
	reviewActionsNamingPerson,
} from "@/lib/platform/governance/management-system/people";
// SHIELD: AI requests the person made, or whose free text names them.
import { eraseIntakeNamingPerson, intakeRequestsNamingPerson } from "@/lib/platform/governance/intake/people";
// SHIELD: impact assessments whose text names the person.
import { eraseImpactAssessmentsNamingPerson, impactAssessmentsNamingPerson } from "@/lib/platform/governance/impact/records";
// SHIELD: EU AI Act — serious incidents whose text names the person, and their own literacy records.
// SHIELD: dataset registry.
import { datasetsNamingPerson, eraseDatasetsNamingPerson } from "@/lib/platform/datasets/store";
import { eraseIncidentsNamingPerson, eraseLiteracyRecordsOfPerson, incidentsNamingPerson, literacyRecordsOfPerson } from "@/lib/platform/governance/eu-ai-act/records";
// SHIELD: NAIC AIS Program — the person's imported training completions.
import { eraseTrainingCompletionsOfPerson, trainingCompletionsOfPerson } from "@/lib/platform/governance/ais-program/people";
// SHIELD: security cases and review items about the person.
import { casesAboutPerson, eraseCasesAboutPerson, reviewItemsAboutPerson } from "@/lib/platform/cases/people";
// SHIELD: policy targeting — the enforcement policy set for the person by name.
import { targetPersonKey } from "@/lib/platform/collector/enforcement-targets";
import { resetTargetCache } from "@/lib/platform/collector/enforcement-target-store";

// One person's records in PostgreSQL: the models postgres-models.ts marks as
// holding data about a monitored person, found by the same identities the
// ClickHouse side uses (the user name asked about, and any email or UPN the
// directory ties to it). Only the organisation's own configs are read or
// changed.

export type Identity = { names: string[]; emails: string[] };

/** The lowest level of every collection dimension: what "stop collecting" keeps. */
export const STOPPED_LEVELS = { browsingLevel: "off", networkLevel: "off", contentCapture: "minimal", aiSoftwareLevel: "off" } as const;

/** SHIELD: policy targeting — the keys a person target can be stored under for the identity. */
function targetKeysOf(identity: Identity): string[] {
	return Array.from(new Set([...identity.names, ...identity.emails].map(targetPersonKey).filter(Boolean)));
}

/** Account-name keys the identity can appear under, as overrides store them. */
export function personKeys(identity: Identity): string[] {
	return Array.from(new Set([...identity.names, ...identity.emails].map(personKey).filter(Boolean)));
}

function allNames(identity: Identity): string[] {
	return Array.from(new Set([...identity.names, ...identity.emails].map((n) => n.trim()).filter(Boolean)));
}

async function organisationConfigIds(organisationId: string): Promise<string[]> {
	return (await prisma.databaseConfig.findMany({ where: { project: { organisationId } }, select: { id: true } })).map((c) => c.id);
}

async function* all<T extends Record<string, unknown>>(rows: Promise<T[]>): AsyncIterable<Record<string, unknown>> {
	for (const row of await rows) yield row;
}

/** The person's PostgreSQL records, written to a person export as `postgres/<name>.ndjson`. */
export function personRecordSets(organisationId: string, identity: Identity): RecordSet[] {
	const keys = personKeys(identity);
	const names = allNames(identity);
	return [
		{
			name: "collection_overrides",
			models: ["CollectionOverride"],
			rows: async function* () {
				if (!keys.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(
					prisma.collectionOverride.findMany({
						where: { databaseConfigId: { in: ids }, personKey: { in: keys } },
						select: COLLECTION_OVERRIDE_FIELDS,
					})
				);
			},
		},
		{
			// SHIELD: policy targeting — the enforcement policy set for the person by name.
			name: "enforcement_targets",
			models: ["EnforcementTarget"],
			rows: async function* () {
				const targetKeys = targetKeysOf(identity);
				if (!targetKeys.length) return;
				yield* all(
					prisma.enforcementTarget.findMany({
						where: { organisationId, kind: "person", targetKey: { in: targetKeys } },
						select: { kind: true, targetKey: true, label: true, overrides: true, createdAt: true, updatedAt: true },
					})
				);
			},
		},
		{
			name: "subscription_seats",
			models: ["SubscriptionSeat"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(
					prisma.subscriptionSeat.findMany({
						where: { subscription: { databaseConfigId: { in: ids } }, userName: { in: names, mode: "insensitive" } },
						select: {
							userName: true,
							displayName: true,
							assignedAt: true,
							releasedAt: true,
							subscription: { select: { id: true, databaseConfigId: true, name: true, vendor: true, plan: true } },
						},
					})
				);
			},
		},
		{
			name: "collector_devices",
			models: ["CollectorDevice"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(
					prisma.collectorDevice.findMany({
						where: { databaseConfigId: { in: ids }, username: { in: names, mode: "insensitive" } },
						// Not the token hash.
						select: { id: true, databaseConfigId: true, hostname: true, username: true, osType: true, arch: true, collectorVersion: true, enrolledAt: true, lastSeenAt: true, revokedAt: true },
					})
				);
			},
		},
		{
			// SHIELD: AI account identity — which AI accounts the person's tools were signed in to.
			// The masked form and keyed hash only; the full form is seen only through the audited reveal.
			name: "ai_account_identities",
			models: ["AiAccountIdentity"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(
					prisma.aiAccountIdentity.findMany({
						where: { databaseConfigId: { in: ids }, userName: { in: names, mode: "insensitive" } },
						select: { id: true, databaseConfigId: true, userName: true, hostName: true, tool: true, authMode: true, planTier: true, billingType: true, vendorOrgId: true, vendorOrgName: true, identifierKind: true, emailDomain: true, identifierMasked: true, identifierStored: true, accountKind: true, kindReason: true, source: true, readerVersion: true, firstSeenAt: true, lastSeenAt: true },
					})
				);
			},
		},
		{
			// SHIELD: Claude plan limits and extra usage the person's machines reported.
			name: "ai_plan_usage_readings",
			models: ["AiPlanUsageReading"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(
					prisma.aiPlanUsageReading.findMany({
						where: { databaseConfigId: { in: ids }, userName: { in: names, mode: "insensitive" } },
						select: { id: true, databaseConfigId: true, userName: true, hostName: true, tool: true, plan: true, tier: true, fetchedAt: true, anchorDay: true, fiveHourUtil: true, fiveHourResetsAt: true, fiveHourLocked: true, sevenDayUtil: true, sevenDayResetsAt: true, sevenDayLocked: true, extraStatus: true, extraEnabled: true, extraUsed: true, extraCurrency: true, extraMonthlyLimit: true, extraCapReached: true },
					})
				);
			},
		},
		{
			// SHIELD: AI inventory entries whose owner, rationale or notes name the person.
			name: "ai_inventory_records",
			models: ["AiInventoryRecord"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(recordsNamingPerson(ids, identity));
			},
		},
		{
			// SHIELD: AI risks whose title, description, treatment plan, owner or acceptance rationale name the person.
			name: "ai_risks",
			models: ["AiRisk"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(risksNamingPerson(ids, identity));
			},
		},
		{
			// SHIELD: Statement of Applicability entries whose justification, owner, evidence reference or reviewer name the person.
			name: "control_applicability",
			models: ["ControlApplicability"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(soaEntriesNamingPerson(ids, identity));
			},
		},
		{
			// SHIELD: findings whose title, description, owner, approver or recorded steps name the person.
			name: "compliance_findings",
			models: ["ComplianceFinding"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(complianceFindingsNamingPerson(ids, identity) as Promise<Record<string, unknown>[]>);
			},
		},
		// SHIELD: internal audits and management reviews whose free text names the person.
		...(
			[
				["internal_audits", "InternalAudit", internalAuditsNamingPerson],
				["internal_audit_conclusions", "InternalAuditConclusion", auditConclusionsNamingPerson],
				["management_reviews", "ManagementReview", managementReviewsNamingPerson],
				["management_review_actions", "ManagementReviewAction", reviewActionsNamingPerson],
			] as const
		).map(([name, model, find]) => ({
			name,
			models: [model],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(find(ids, identity) as Promise<Record<string, unknown>[]>);
			},
		})),
		{
			// SHIELD: AI requests the person made (by their account's email), or whose free text names them.
			name: "ai_intake_requests",
			models: ["AiIntakeRequest"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(intakeRequestsNamingPerson(ids, identity));
			},
		},
		{
			// SHIELD: impact assessments whose purpose, context or notes name the person.
			name: "impact_assessments",
			models: ["ImpactAssessment"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(impactAssessmentsNamingPerson(ids, identity) as Promise<Record<string, unknown>[]>);
			},
		},
		{
			// SHIELD: EU AI Act Art. 73 — serious incidents whose text names the person.
			name: "ai_serious_incidents",
			models: ["AiSeriousIncident"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(incidentsNamingPerson(ids, identity) as Promise<Record<string, unknown>[]>);
			},
		},
		{
			// SHIELD: dataset registry — datasets whose free text names the person.
			name: "ai_datasets",
			models: ["AiDataset"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(datasetsNamingPerson(ids, identity) as Promise<Record<string, unknown>[]>);
			},
		},
		{
			// SHIELD: EU AI Act Art. 4 — the person's own AI literacy records.
			name: "ai_literacy_records",
			models: ["AiLiteracyRecord"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(literacyRecordsOfPerson(ids, identity) as Promise<Record<string, unknown>[]>);
			},
		},
		{
			// SHIELD: NAIC AIS Program — the person's imported training completions.
			name: "ais_training_completions",
			models: ["AisTrainingCompletion"],
			rows: async function* () {
				if (!names.length) return;
				yield* all(trainingCompletionsOfPerson(organisationId, identity) as Promise<Record<string, unknown>[]>);
			},
		},
		{
			// SHIELD: security cases about the person, or whose text names them. Never the sealed name.
			name: "security_cases",
			models: ["SecurityCase"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(casesAboutPerson(ids, identity) as Promise<Record<string, unknown>[]>);
			},
		},
		{
			// SHIELD: review items about the person. Never the sealed name or content.
			name: "review_items",
			models: ["ReviewItem"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				yield* all(reviewItemsAboutPerson(ids, identity) as Promise<Record<string, unknown>[]>);
			},
		},
		{
			// SHIELD: AI analyst findings: their subjects, text or feedback note name the person.
			name: "analyst_findings",
			models: ["AnalystFinding"],
			rows: async function* () {
				if (!names.length) return;
				const ids = await organisationConfigIds(organisationId);
				const rows = await findingsNamingPerson(ids, identity);
				for (const row of rows) {
					yield Object.fromEntries(Object.keys(PERSON_FINDING_FIELDS).map((key) => [key, (row as Record<string, unknown>)[key]]));
				}
			},
		},
	];
}

export type PersonRecordsErasure = {
	/** What happened to the person's collection override. */
	collectionOverride: { action: "deleted"; rows: number } | { action: "neutralised"; rows: number; configs: number };
	subscriptionSeats: number;
	collectorDevices: number;
	/** SHIELD: AI account readings of the person, deleted. */
	aiAccountIdentities: number;
	aiPlanUsageReadings: number;
	/** AI inventory entries whose free text named the person, now cleared. */
	aiInventoryRecords: number;
	/** SHIELD: per-person budgets on them, deleted. */
	budgets: number;
	/** SHIELD: budget overrides naming them, deleted. */
	budgetOverrides: number;
	/** SHIELD: vendor spend limits on them (and their history), deleted. */
	vendorSpendLimits: number;
	/** SHIELD: AI risks whose free text named the person, now cleared. */
	aiRisks: number;
	/** SHIELD: AI analyst findings that named the person, now without them. */
	analystFindings: number;
	/** SHIELD: Statement of Applicability entries whose free text named the person, now cleared. */
	controlApplicability: number;
	/** SHIELD: findings whose free text named the person, now cleared. */
	complianceFindings: number;
	/** SHIELD: internal audits, their conclusions, management reviews and their actions whose free text named the person, now cleared. */
	managementSystem: { internalAudits: number; auditConclusions: number; managementReviews: number; reviewActions: number };
	/** SHIELD: AI requests whose free text named the person, now cleared. */
	aiIntakeRequests: number;
	/** SHIELD: impact assessments whose text named the person, now cleared. */
	impactAssessments: number;
	/** SHIELD: security cases about the person or naming them, and review items about them, now without them. */
	securityCases: number;
	reviewItems: number;
	/** SHIELD: EU AI Act — serious incidents whose text named the person, now cleared, and their literacy records, deleted. */
	seriousIncidents?: number;
	literacyRecords?: number;
	/** SHIELD: NAIC AIS Program — the person's imported training completions, deleted. */
	aisTrainingCompletions?: number;
	/** SHIELD: dataset registry — datasets whose free text named the person, now cleared. */
	datasets?: number;
	/** SHIELD: policy targeting — enforcement policies set for the person by name, deleted. */
	enforcementTargets?: number;
};

/**
 * Erase the person's PostgreSQL records.
 *
 * The collection override is deleted, so the person follows the
 * organisation's levels again. With `stopCollecting`, it is kept instead at
 * the lowest level of every dimension in every config of the organisation,
 * and the stored display name is replaced with a neutral one. The key (the
 * lower-cased account name) stays: enforcement matches on it, and without it
 * collection would resume.
 */
export async function erasePersonRecords(
	organisationId: string,
	userName: string,
	identity: Identity,
	options: { stopCollecting?: boolean; userId?: string | null } = {}
): Promise<PersonRecordsErasure> {
	const ids = await organisationConfigIds(organisationId);
	const keys = personKeys(identity);
	const names = allNames(identity);
	const byConfig = { databaseConfigId: { in: ids } };

	let collectionOverride: PersonRecordsErasure["collectionOverride"];
	if (options.stopCollecting) {
		const neutral = { personName: getMessage().PERSON_DATA_ERASED_PERSON_NAME, ...STOPPED_LEVELS, updatedByUserId: options.userId ?? null };
		// Every existing override under any of the person's names...
		const updated = keys.length
			? (await prisma.collectionOverride.updateMany({ where: { ...byConfig, personKey: { in: keys } }, data: neutral })).count
			: 0;
		// ...and one under the name asked about in every config, so nothing
		// they report anywhere in the organisation is collected above the minimum.
		const key = personKey(userName);
		if (key) {
			for (const databaseConfigId of ids) {
				await prisma.collectionOverride.upsert({
					where: { databaseConfigId_personKey: { databaseConfigId, personKey: key } },
					create: { databaseConfigId, personKey: key, ...neutral },
					update: neutral,
				});
			}
		}
		collectionOverride = { action: "neutralised", rows: updated, configs: key ? ids.length : 0 };
	} else {
		const deleted = keys.length ? (await prisma.collectionOverride.deleteMany({ where: { ...byConfig, personKey: { in: keys } } })).count : 0;
		collectionOverride = { action: "deleted", rows: deleted };
	}
	for (const id of ids) resetCollectionLookupCache(id);

	const subscriptionSeats = names.length
		? (
				await prisma.subscriptionSeat.deleteMany({
					where: { subscription: byConfig, userName: { in: names, mode: "insensitive" } },
				})
			).count
		: 0;
	// The machine stays enrolled (others may use it); only the account it was
	// enrolled from is forgotten.
	const collectorDevices = names.length
		? (
				await prisma.collectorDevice.updateMany({
					where: { ...byConfig, username: { in: names, mode: "insensitive" } },
					data: { username: "" },
				})
			).count
		: 0;

	// SHIELD: AI account identity — the person's readings go.
	const aiAccountIdentities = names.length
		? (await prisma.aiAccountIdentity.deleteMany({ where: { ...byConfig, userName: { in: names, mode: "insensitive" } } })).count
		: 0;

	// SHIELD: the person's Claude plan-usage readings go.
	const aiPlanUsageReadings = names.length
		? (await prisma.aiPlanUsageReading.deleteMany({ where: { ...byConfig, userName: { in: names, mode: "insensitive" } } })).count
		: 0;

	// The entry stays in the AI inventory; only the text naming the person goes.
	const aiInventoryRecords = await eraseRecordsNamingPerson(ids, identity);

	// SHIELD: a budget on the person names them; it goes.
	const budgets = names.length
		? (
				await prisma.budget.deleteMany({
					where: { organisationId, scopeType: "person", scopeValue: { in: names, mode: "insensitive" } },
				})
			).count
		: 0;
	// SHIELD: budget enforcement — an override names the person it lifts the
	// budget for; clearing the name would widen it to everyone, so it goes.
	const budgetOverrides = names.length
		? (
				await prisma.budgetOverride.deleteMany({
					where: { organisationId, subjectPerson: { in: names, mode: "insensitive" } },
				})
			).count
		: 0;

	// SHIELD: vendor spend limits — a member's mirrored limit names them; it
	// goes, and its change history with it. The vendor still holds the limit.
	const vendorSpendLimits = names.length
		? (
				await prisma.vendorSpendLimit.deleteMany({
					where: { organisationId, scopeType: "user", subject: { in: names, mode: "insensitive" } },
				})
			).count
		: 0;

	// SHIELD: the risk stays in the register; only the text naming the person goes.
	const aiRisks = await eraseRisksNamingPerson(ids, identity);
	// SHIELD: the finding stays; the person's alias mapping and their name in its text go.
	const analystFindings = await eraseFindingsNamingPerson(ids, identity);
	// SHIELD: the Statement of Applicability entry stays; only the text naming the person goes.
	const controlApplicability = await eraseSoaEntriesNamingPerson(ids, identity);
	// SHIELD: the finding and its steps stay; only the text naming the person goes.
	const complianceFindings = await eraseComplianceFindingsNamingPerson(ids, identity);
	// SHIELD: audits, reviews and their actions stay; only the text naming the person goes.
	const managementSystem = await eraseManagementSystemNamingPerson(ids, identity);
	// SHIELD: the request, its decision and its steps stay; only the text naming the person goes.
	const aiIntakeRequests = await eraseIntakeNamingPerson(ids, identity);

	// SHIELD: the assessment, its choices and facts stay; only the text naming the person goes.
	const impactAssessments = await eraseImpactAssessmentsNamingPerson(ids, identity);

	// SHIELD: the case and the review stay; who they are about, and text naming the person, go.
	const { securityCases, reviewItems } = await eraseCasesAboutPerson(ids, identity);

	// SHIELD: EU AI Act — the incident stays with only the text naming the person cleared; their literacy records go.
	const seriousIncidents = await eraseIncidentsNamingPerson(ids, identity);
	const literacyRecords = await eraseLiteracyRecordsOfPerson(ids, identity);
	// SHIELD: dataset registry — the dataset stays; only the text naming the person goes.
	const datasets = await eraseDatasetsNamingPerson(ids, identity);
	// SHIELD: policy targeting — a policy set for the person names them; it
	// goes, and they follow their directory groups and the organisation again.
	const targetKeys = targetKeysOf(identity);
	const enforcementTargets = targetKeys.length
		? (await prisma.enforcementTarget.deleteMany({ where: { organisationId, kind: "person", targetKey: { in: targetKeys } } })).count
		: 0;
	if (enforcementTargets) resetTargetCache(organisationId);
	// SHIELD: NAIC AIS Program — the person's training completions go; the programme stays.
	const aisTrainingCompletions = await eraseTrainingCompletionsOfPerson(organisationId, identity);

	return { collectionOverride, subscriptionSeats, collectorDevices, aiAccountIdentities, aiPlanUsageReadings, aiInventoryRecords, budgets, budgetOverrides, vendorSpendLimits, aiRisks, analystFindings, controlApplicability, complianceFindings, managementSystem, aiIntakeRequests, impactAssessments, securityCases, reviewItems, seriousIncidents, literacyRecords, datasets, enforcementTargets, aisTrainingCompletions };
}
