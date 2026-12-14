// SHIELD: NAIC AI system register — storage. One profile per database config
// and inventory asset key (ai_system_profiles); one risk methodology per
// organisation (ai_risk_methodology). Every read and write names the
// database config or organisation it is for; the routes pass the caller's own.

import prisma from "@/lib/prisma";
import type { MethodologyPatch, ProfilePatch } from "./input";
import {
	AUTONOMY_LEVELS,
	DATA_SENSITIVITY_LEVELS,
	DECISION_ROLES,
	DEVELOPMENT_SOURCES,
	EMPTY_ANSWERS,
	EMPTY_METHODOLOGY,
	MODEL_TYPES,
	OPERATION_AREAS,
	PRODUCTION_STATUSES,
	REVERSIBILITY_LEVELS,
	RISK_TIERS,
	SYSTEM_KINDS,
	TRAINING_SOURCES,
	VENDOR_DEPENDENCE_LEVELS,
	VOLUME_LEVELS,
	type RiskMethodology,
	type RiskTier,
	type SystemKind,
	type SystemProfile,
	type TieringAnswers,
} from "./types";

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const toDate = (value: string | null | undefined) => (value ? new Date(`${value}T00:00:00Z`) : null);
const oneOf = <T extends string>(allowed: readonly T[], value: unknown): T | null => ((allowed as readonly unknown[]).includes(value) ? (value as T) : null);
const someOf = <T extends string>(allowed: readonly T[], value: unknown): T[] => (Array.isArray(value) ? allowed.filter((a) => value.includes(a)) : []);

/** The questionnaire as stored, with anything unknown dropped. */
export function readAnswers(value: unknown): TieringAnswers {
	const v = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
	const exposure = typeof v.financialExposure === "number" && Number.isFinite(v.financialExposure) ? v.financialExposure : null;
	return {
		autonomy: oneOf(AUTONOMY_LEVELS, v.autonomy),
		reversibility: oneOf(REVERSIBILITY_LEVELS, v.reversibility),
		volume: oneOf(VOLUME_LEVELS, v.volume),
		dataSensitivity: oneOf(DATA_SENSITIVITY_LEVELS, v.dataSensitivity),
		vendorDependence: oneOf(VENDOR_DEPENDENCE_LEVELS, v.vendorDependence),
		financialExposure: exposure,
	};
}

// The row as Prisma returns it; typed loosely so a test double can stand in.
type ProfileRow = Record<string, any>;

export function toProfile(row: ProfileRow): SystemProfile {
	return {
		assetKey: row.assetKey,
		registered: !!row.registered,
		kind: oneOf(SYSTEM_KINDS, row.kind) ?? "system",
		name: row.name ?? "",
		description: row.description ?? "",
		parentKey: row.parentKey ?? null,
		operationAreas: someOf(OPERATION_AREAS, row.operationAreas),
		linesOfBusiness: Array.isArray(row.linesOfBusiness) ? row.linesOfBusiness.filter((v: unknown) => typeof v === "string") : [],
		modelTypes: someOf(MODEL_TYPES, row.modelTypes),
		agenticObjectives: row.agenticObjectives ?? "",
		agenticActions: row.agenticActions ?? "",
		decisionRole: oneOf(DECISION_ROLES, row.decisionRole),
		directConsumerImpact: row.directConsumerImpact ?? null,
		consumerImpactDetail: row.consumerImpactDetail ?? "",
		materialFinancialImpact: row.materialFinancialImpact ?? null,
		financialImpactBasis: row.financialImpactBasis ?? "",
		financialStatementEffect: row.financialStatementEffect ?? "",
		version: row.version ?? "",
		implementationDate: day(row.implementationDate),
		productionStatus: oneOf(PRODUCTION_STATUSES, row.productionStatus),
		development: oneOf(DEVELOPMENT_SOURCES, row.development),
		vendorKey: row.vendorKey ?? null,
		vendorName: row.vendorName ?? "",
		purchased: row.purchased ?? null,
		builtForCompany: row.builtForCompany ?? null,
		modifiable: row.modifiable ?? null,
		training: oneOf(TRAINING_SOURCES, row.training),
		limitations: row.limitations ?? "",
		modelRisks: row.modelRisks ?? "",
		humanInLoop: row.humanInLoop ?? null,
		errorHandling: row.errorHandling ?? "",
		tiering: readAnswers(row.tiering),
		riskOverride: oneOf(RISK_TIERS, row.riskOverride),
		riskOverrideReason: row.riskOverrideReason ?? "",
		riskOverrideByUserId: row.riskOverrideByUserId ?? null,
		riskOverrideAt: iso(row.riskOverrideAt),
		residualRisk: oneOf(RISK_TIERS, row.residualRisk),
		residualRationale: row.residualRationale ?? "",
		createdByUserId: row.createdByUserId ?? null,
		updatedByUserId: row.updatedByUserId ?? null,
		createdAt: iso(row.createdAt),
		updatedAt: iso(row.updatedAt),
	};
}

/** A profile with nothing recorded yet, for an asset that has none. */
export function emptyProfile(assetKey: string, kind: SystemKind): SystemProfile {
	return toProfile({ assetKey, kind, registered: false, tiering: EMPTY_ANSWERS });
}

/** Every profile in one database config, by asset key. */
export async function loadProfiles(databaseConfigId: string): Promise<Map<string, SystemProfile>> {
	const rows = await prisma.aiSystemProfile.findMany({ where: { databaseConfigId } });
	return new Map(rows.map((row: ProfileRow) => [row.assetKey, toProfile(row)]));
}

export async function loadProfile(databaseConfigId: string, assetKey: string): Promise<SystemProfile | null> {
	const row = await prisma.aiSystemProfile.findUnique({ where: { databaseConfigId_assetKey: { databaseConfigId, assetKey } } });
	return row ? toProfile(row) : null;
}

/** The patch as columns: dates as dates, the questionnaire merged into what is stored. */
function columns(patch: ProfilePatch, before: SystemProfile | null): Record<string, unknown> {
	const { tiering, implementationDate, ...rest } = patch;
	const data: Record<string, unknown> = { ...rest };
	if (implementationDate !== undefined) data.implementationDate = toDate(implementationDate);
	if (tiering !== undefined) data.tiering = { ...(before?.tiering ?? EMPTY_ANSWERS), ...tiering };
	return data;
}

/** The fields a patch changed, compared as a reader would see them. */
export function changedFields(before: SystemProfile | null, after: SystemProfile): string[] {
	const fields = Object.keys(after).filter((k) => !["createdAt", "updatedAt", "updatedByUserId", "createdByUserId"].includes(k)) as (keyof SystemProfile)[];
	return fields.filter((f) => JSON.stringify(before?.[f] ?? null) !== JSON.stringify(after[f] ?? null));
}

export type SavedProfile = { before: SystemProfile | null; after: SystemProfile; changed: string[] };

/**
 * Registers an AI system or model by hand: its profile, and an inventory
 * register entry so the inventory lists it (and the new-asset scan does not
 * raise it as something it discovered). Null when the key already has a
 * profile in this database config.
 */
export async function registerSystem(databaseConfigId: string, key: string, patch: ProfilePatch & { kind: SystemKind; name: string }, userId: string | null): Promise<SavedProfile | null> {
	const existing = await prisma.aiSystemProfile.findUnique({ where: { databaseConfigId_assetKey: { databaseConfigId, assetKey: key } }, select: { id: true } });
	if (existing) return null;
	const row = await prisma.$transaction(async (tx) => {
		await tx.aiInventoryRecord.upsert({
			where: { databaseConfigId_assetKey: { databaseConfigId, assetKey: key } },
			create: { databaseConfigId, assetKey: key, updatedByUserId: userId },
			update: {},
		});
		return tx.aiSystemProfile.create({
			data: { databaseConfigId, assetKey: key, registered: true, ...columns(patch, null), createdByUserId: userId, updatedByUserId: userId } as never,
		});
	});
	const after = toProfile(row);
	return { before: null, after, changed: changedFields(null, after) };
}

/** Records profile fields for an asset (discovered or registered); creates the profile when there is none. */
export async function saveProfile(databaseConfigId: string, key: string, patch: ProfilePatch, defaults: { kind: SystemKind }, userId: string | null): Promise<SavedProfile> {
	const before = await loadProfile(databaseConfigId, key);
	const data = columns(patch, before);
	const where = { databaseConfigId_assetKey: { databaseConfigId, assetKey: key } };
	const row = await prisma.aiSystemProfile.upsert({
		where,
		create: { databaseConfigId, assetKey: key, kind: defaults.kind, ...data, createdByUserId: userId, updatedByUserId: userId } as never,
		update: { ...data, updatedByUserId: userId } as never,
	});
	const after = toProfile(row);
	return { before, after, changed: changedFields(before, after) };
}

/** Sets or clears the analyst's tier, stamping who and when. */
export async function saveOverride(
	databaseConfigId: string,
	key: string,
	override: { risk: RiskTier | null; reason: string },
	defaults: { kind: SystemKind },
	userId: string | null,
	now = new Date()
): Promise<SavedProfile> {
	const before = await loadProfile(databaseConfigId, key);
	const data = override.risk
		? { riskOverride: override.risk, riskOverrideReason: override.reason, riskOverrideByUserId: userId, riskOverrideAt: now }
		: { riskOverride: null, riskOverrideReason: "", riskOverrideByUserId: null, riskOverrideAt: null };
	const row = await prisma.aiSystemProfile.upsert({
		where: { databaseConfigId_assetKey: { databaseConfigId, assetKey: key } },
		create: { databaseConfigId, assetKey: key, kind: defaults.kind, ...data, createdByUserId: userId, updatedByUserId: userId },
		update: { ...data, updatedByUserId: userId },
	});
	const after = toProfile(row);
	return { before, after, changed: changedFields(before, after) };
}

// ---------------------------------------------------------------- methodology

type MethodologyRow = Record<string, any>;

export function toMethodology(row: MethodologyRow | null): RiskMethodology {
	if (!row) return { ...EMPTY_METHODOLOGY };
	const amount = row.materialityAmount === null || row.materialityAmount === undefined ? null : Number(row.materialityAmount);
	return {
		materialityAmount: amount !== null && Number.isFinite(amount) ? amount : null,
		materialityCurrency: row.materialityCurrency || "USD",
		materialityBasis: row.materialityBasis ?? "",
		materialitySetBy: row.materialitySetBy ?? "",
		materialitySetOn: day(row.materialitySetOn),
		riskCriteria: row.riskCriteria ?? "",
		updatedByUserId: row.updatedByUserId ?? null,
		updatedAt: iso(row.updatedAt),
	};
}

export async function getMethodology(organisationId: string | null): Promise<RiskMethodology> {
	if (!organisationId) return { ...EMPTY_METHODOLOGY };
	return toMethodology(await prisma.aiRiskMethodology.findUnique({ where: { organisationId } }));
}

export async function saveMethodology(organisationId: string, patch: MethodologyPatch, userId: string | null): Promise<{ before: RiskMethodology; after: RiskMethodology }> {
	const before = await getMethodology(organisationId);
	const { materialitySetOn, ...rest } = patch;
	const data: Record<string, unknown> = { ...rest, updatedByUserId: userId };
	if (materialitySetOn !== undefined) data.materialitySetOn = toDate(materialitySetOn);
	const row = await prisma.aiRiskMethodology.upsert({ where: { organisationId }, create: { organisationId, ...data }, update: data });
	return { before, after: toMethodology(row) };
}

/** The organisation a database config belongs to. */
export async function organisationOfConfig(databaseConfigId: string): Promise<string | null> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { project: { select: { organisationId: true } } } });
	return config?.project?.organisationId ?? null;
}

/**
 * The methodology that applies to a database config: its organisation's.
 * One query through the relations, so a page that reads the inventory does
 * not look up the config's placement a second time.
 */
export async function methodologyForConfig(databaseConfigId: string): Promise<RiskMethodology> {
	const row = await prisma.aiRiskMethodology.findFirst({ where: { organisation: { projects: { some: { databaseConfigs: { some: { id: databaseConfigId } } } } } } });
	return toMethodology(row);
}
