// SHIELD: third-party vendor oversight — reading and writing the records.
//
// Vendor records belong to one environment (database config), as the AI
// inventory does: every read and write names the caller's own config, so an id
// from another environment finds nothing. The procurement standard belongs to
// the organisation the environment is in. Free text is scrubbed of
// credential-shaped strings before it is kept.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { redactSecretsForStorage } from "@/lib/platform/retention/content-fields";
import { VendorError } from "./errors";
import {
	DEFAULT_STANDARD,
	STANDARD_DEFAULT_INPUT,
	VENDOR_FIELDS,
	VENDOR_LIMITS,
	dayOf,
	isVendorId,
	isVendorKey,
	manualVendorKey,
	nextReviewOf,
	parseStandardInput,
	parseVendorInput,
	type AssuranceReport,
	type ProcurementStandard,
	type StandardInForce,
	type Vendor,
	type VendorDocument,
	type VendorInput,
	type VendorSystem,
} from "./types";
import type { InventoryVendor } from "./assess";

export const scrub = (text: string) => redactSecretsForStorage(text);

const uniqueViolation = (err: unknown) => (err as { code?: string })?.code === "P2002";
const dayOrNull = (d: Date | null | undefined) => (d ? dayOf(d) : null);
const asDate = (day: string | null) => (day ? new Date(`${day}T00:00:00.000Z`) : null);
const jsonArray = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

type VendorRow = Awaited<ReturnType<typeof prisma.aiVendor.findFirst>> & object;

export function toVendor(row: VendorRow): Vendor {
	return {
		id: row.id,
		vendorKey: row.vendorKey,
		name: row.name,
		origin: row.origin as Vendor["origin"],
		category: row.category as Vendor["category"],
		professionalService: row.professionalService as Vendor["professionalService"],
		material: row.material,
		status: row.status as Vendor["status"],
		statusReason: row.statusReason,
		services: row.services,
		relationshipOwner: row.relationshipOwner,
		systems: jsonArray<VendorSystem>(row.systems),
		assetKeys: [...row.assetKeys],
		contractStart: dayOrNull(row.contractStart),
		contractEnd: dayOrNull(row.contractEnd),
		renewalDate: dayOrNull(row.renewalDate),
		autoRenews: row.autoRenews,
		auditRights: row.auditRights,
		regulatoryCooperation: row.regulatoryCooperation,
		dataUseRestrictions: row.dataUseRestrictions,
		modelChangeNotice: row.modelChangeNotice,
		subcontractorsDisclosed: row.subcontractorsDisclosed,
		subcontractors: row.subcontractors,
		questionnaireDate: dayOrNull(row.questionnaireDate),
		questionnaireResult: (row.questionnaireResult as Vendor["questionnaireResult"]) ?? null,
		assuranceReports: jsonArray<AssuranceReport>(row.assuranceReports),
		modelDocsReceivedAt: dayOrNull(row.modelDocsReceivedAt),
		validationEvidenceAt: dayOrNull(row.validationEvidenceAt),
		insuranceCoverage: row.insuranceCoverage,
		insuranceExpiresAt: dayOrNull(row.insuranceExpiresAt),
		riskRating: (row.riskRating as Vendor["riskRating"]) ?? null,
		riskReason: row.riskReason,
		reviewCadenceMonths: row.reviewCadenceMonths,
		lastReviewedAt: dayOrNull(row.lastReviewedAt),
		nextReviewAt: dayOrNull(row.nextReviewAt),
		findingIds: [...row.findingIds],
		documents: jsonArray<VendorDocument>(row.documents),
		createdByUserId: row.createdByUserId,
		updatedByUserId: row.updatedByUserId,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/** The columns for a vendor's fields; the next review follows from the last and the cadence. */
function columns(input: VendorInput) {
	return {
		name: input.name,
		category: input.category,
		professionalService: input.professionalService,
		material: input.material,
		status: input.status,
		statusReason: input.statusReason,
		services: input.services,
		relationshipOwner: input.relationshipOwner,
		systems: input.systems,
		assetKeys: input.systems.map((s) => s.assetKey),
		contractStart: asDate(input.contractStart),
		contractEnd: asDate(input.contractEnd),
		renewalDate: asDate(input.renewalDate),
		autoRenews: input.autoRenews,
		auditRights: input.auditRights,
		regulatoryCooperation: input.regulatoryCooperation,
		dataUseRestrictions: input.dataUseRestrictions,
		modelChangeNotice: input.modelChangeNotice,
		subcontractorsDisclosed: input.subcontractorsDisclosed,
		subcontractors: input.subcontractors,
		questionnaireDate: asDate(input.questionnaireDate),
		questionnaireResult: input.questionnaireResult,
		assuranceReports: input.assuranceReports,
		modelDocsReceivedAt: asDate(input.modelDocsReceivedAt),
		validationEvidenceAt: asDate(input.validationEvidenceAt),
		insuranceCoverage: input.insuranceCoverage,
		insuranceExpiresAt: asDate(input.insuranceExpiresAt),
		riskRating: input.riskRating,
		riskReason: input.riskReason,
		reviewCadenceMonths: input.reviewCadenceMonths,
		lastReviewedAt: asDate(input.lastReviewedAt),
		nextReviewAt: asDate(nextReviewOf(input.lastReviewedAt, input.reviewCadenceMonths)),
		findingIds: input.findingIds,
		documents: input.documents,
	};
}

function refuseField(field: string): never {
	const m = getMessage();
	throw new VendorError(m.VENDORS_INVALID_FIELD(m.VENDORS_FIELD_LABELS[field] ?? field), 400, field);
}

/** Every finding id must name a finding in the same environment. */
async function checkFindings(databaseConfigId: string, ids: string[]) {
	if (!ids.length) return;
	const found = await prisma.complianceFinding.findMany({ where: { databaseConfigId, id: { in: ids } }, select: { id: true } });
	if (found.length !== ids.length) refuseField("findingIds");
}

export async function listVendors(databaseConfigId: string): Promise<Vendor[]> {
	const rows = await prisma.aiVendor.findMany({ where: { databaseConfigId }, orderBy: { name: "asc" }, take: VENDOR_LIMITS.listRows });
	return rows.map(toVendor);
}

export async function getVendor(databaseConfigId: string, id: string): Promise<Vendor | null> {
	if (!isVendorId(id)) return null;
	const row = await prisma.aiVendor.findFirst({ where: { id, databaseConfigId } });
	return row ? toVendor(row) : null;
}

/**
 * Records a vendor. `vendorKey` is the inventory's key for a vendor seen in AI
 * traffic; without it the vendor is added by hand and keyed from its name.
 * A vendor already recorded in the environment is refused (409).
 */
export async function createVendor(databaseConfigId: string, userId: string, body: unknown): Promise<Vendor> {
	const m = getMessage();
	const parsed = parseVendorInput(body, scrub);
	if (!parsed.ok) refuseField(parsed.field);
	const given = (body as Record<string, unknown>).vendorKey;
	if (given !== undefined && !isVendorKey(given)) refuseField("vendorKey");
	const vendorKey = (given as string | undefined) ?? manualVendorKey(parsed.value.name);
	if (!vendorKey) refuseField("name");
	await checkFindings(databaseConfigId, parsed.value.findingIds);
	try {
		const row = await prisma.aiVendor.create({
			data: { databaseConfigId, vendorKey, origin: given !== undefined ? "inventory" : "manual", ...columns(parsed.value), createdByUserId: userId, updatedByUserId: userId },
		});
		return toVendor(row);
	} catch (err) {
		if (uniqueViolation(err)) throw new VendorError(m.VENDORS_ALREADY_RECORDED, 409);
		throw err;
	}
}

/** Changes a vendor's fields; returns the names of the fields that changed, never their values. */
export async function updateVendor(databaseConfigId: string, id: string, userId: string, body: unknown): Promise<{ vendor: Vendor; changed: string[] }> {
	const m = getMessage();
	const current = await getVendor(databaseConfigId, id);
	if (!current) throw new VendorError(m.VENDORS_NOT_FOUND, 404);
	const base = Object.fromEntries(VENDOR_FIELDS.map((f) => [f, current[f]])) as VendorInput;
	const parsed = parseVendorInput(body, scrub, base);
	if (!parsed.ok) refuseField(parsed.field);
	if (!parsed.changed.length) return { vendor: current, changed: [] };
	if (parsed.changed.includes("findingIds")) await checkFindings(databaseConfigId, parsed.value.findingIds);
	const { count } = await prisma.aiVendor.updateMany({ where: { id, databaseConfigId }, data: { ...columns(parsed.value), updatedByUserId: userId } });
	if (count !== 1) throw new VendorError(m.VENDORS_NOT_FOUND, 404);
	const vendor = await getVendor(databaseConfigId, id);
	if (!vendor) throw new VendorError(m.VENDORS_NOT_FOUND, 404);
	return { vendor, changed: parsed.changed };
}

export async function deleteVendor(databaseConfigId: string, id: string): Promise<Vendor> {
	const current = await getVendor(databaseConfigId, id);
	if (!current) throw new VendorError(getMessage().VENDORS_NOT_FOUND, 404);
	await prisma.aiVendor.deleteMany({ where: { id, databaseConfigId } });
	return current;
}

/** The governance findings a vendor links to: id, severity, status and due date (never the title). */
export async function findingsOf(databaseConfigId: string, ids: string[]) {
	if (!ids.length) return [];
	const rows = await prisma.complianceFinding.findMany({ where: { databaseConfigId, id: { in: ids } }, select: { id: true, severity: true, status: true, dueDate: true } });
	return rows.map((r) => ({ id: r.id, severity: r.severity, status: r.status, dueDate: dayOf(r.dueDate) }));
}

/** Open findings in the environment a vendor may link to: id, severity, status and title. */
export async function findingOptions(databaseConfigId: string) {
	const rows = await prisma.complianceFinding.findMany({
		where: { databaseConfigId, status: { notIn: ["closed"] } },
		select: { id: true, title: true, severity: true, status: true },
		orderBy: { createdAt: "desc" },
		take: 200,
	});
	return rows.map((r) => ({ id: r.id, title: r.title.slice(0, 200), severity: r.severity, status: r.status }));
}

export type SystemOption = { key: string; name: string; type: string };

/** What the AI inventory holds that the vendor pages read, from one inventory read; null when it could not be read. */
export async function readInventoryVendors(databaseConfigId: string, now = new Date()): Promise<{ vendors: InventoryVendor[]; systems: SystemOption[] } | null> {
	try {
		const [{ getInventory }, { vendorName }] = await Promise.all([import("@/lib/platform/governance/inventory"), import("@/lib/platform/governance/inventory/display")]);
		return inventoryParts((await getInventory(databaseConfigId, now)).assets, vendorName);
	} catch {
		return null;
	}
}

type AssetLike = { key: string; type: string; name: string; status: string; active: boolean; lastSeen: string | null; record: { owner?: string } | null };

/** The inventory's vendors, and its AI systems a vendor may supply or operate (not keys, not retired). */
export function inventoryParts(assets: AssetLike[], vendorName: (id: string) => string): { vendors: InventoryVendor[]; systems: SystemOption[] } {
	return {
		vendors: assets
			.filter((a) => a.type === "vendor")
			.map((a) => ({ key: a.key, name: vendorName(a.name), owner: a.record?.owner ?? "", status: a.status, active: a.active, lastSeen: a.lastSeen })),
		systems: assets
			.filter((a) => a.type !== "vendor" && a.type !== "api_key" && a.status !== "retired")
			.map((a) => ({ key: a.key, name: a.name, type: a.type }))
			.sort((a, b) => a.name.localeCompare(b.name))
			.slice(0, 500),
	};
}

// ---------------------------------------------------------------- the procurement standard

type StandardRowT = Awaited<ReturnType<typeof prisma.vendorProcurementStandard.findFirst>> & object;

export function toStandard(row: StandardRowT): ProcurementStandard {
	return {
		id: row.id,
		version: row.version,
		status: row.status as ProcurementStandard["status"],
		requirements: row.requirements as ProcurementStandard["requirements"],
		materialOnly: row.materialOnly,
		questionnaireMaxAgeMonths: row.questionnaireMaxAgeMonths,
		expiringWithinDays: row.expiringWithinDays,
		summary: row.summary,
		documentName: row.documentName,
		documentLocation: row.documentLocation,
		effectiveDate: dayOrNull(row.effectiveDate),
		draftedByUserId: row.draftedByUserId,
		approvedByUserId: row.approvedByUserId,
		approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/** The organisation an environment belongs to, through its project; null when it is in none. */
export async function organisationOf(databaseConfigId: string): Promise<string | null> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { project: { select: { organisationId: true } } } });
	return config?.project?.organisationId || null;
}

export async function listStandards(organisationId: string): Promise<ProcurementStandard[]> {
	const rows = await prisma.vendorProcurementStandard.findMany({ where: { organisationId }, orderBy: { version: "desc" }, take: 100 });
	return rows.map(toStandard);
}

/** The standard in force: the latest approved version whose effective day has come. */
export function inForce(versions: ProcurementStandard[], now: Date): StandardInForce {
	const today = dayOf(now);
	const current = versions
		.filter((s) => s.status === "approved" && (!s.effectiveDate || s.effectiveDate <= today))
		.sort((a, b) => b.version - a.version)[0];
	if (!current) return DEFAULT_STANDARD;
	return {
		version: current.version,
		requirements: current.requirements,
		materialOnly: current.materialOnly,
		questionnaireMaxAgeMonths: current.questionnaireMaxAgeMonths,
		expiringWithinDays: current.expiringWithinDays,
		effectiveDate: current.effectiveDate,
	};
}

/** The standard in force for an environment's organisation; the default baseline when it has none. */
export async function standardForConfig(databaseConfigId: string, now = new Date()): Promise<StandardInForce> {
	const organisationId = await organisationOf(databaseConfigId);
	if (!organisationId) return DEFAULT_STANDARD;
	return inForce(await listStandards(organisationId), now);
}

/**
 * Saves the draft: changes the open draft, or starts one from the latest
 * version (or the defaults). Changing a draft clears nothing: it was never
 * approved.
 */
export async function saveStandardDraft(organisationId: string, userId: string, body: unknown): Promise<{ standard: ProcurementStandard; changed: string[]; created: boolean }> {
	const m = getMessage();
	const versions = await listStandards(organisationId);
	const draft = versions.find((s) => s.status === "draft");
	const latest = versions[0];
	const base = draft ?? latest ?? null;
	const parsed = parseStandardInput(body, scrub, base ? { ...base } : STANDARD_DEFAULT_INPUT);
	if (!parsed.ok) throw new VendorError(m.VENDORS_STANDARD_INVALID_FIELD(m.VENDORS_STANDARD_FIELD_LABELS[parsed.field] ?? parsed.field), 400, parsed.field);
	const v = parsed.value;
	const data = {
		requirements: v.requirements,
		materialOnly: v.materialOnly,
		questionnaireMaxAgeMonths: v.questionnaireMaxAgeMonths,
		expiringWithinDays: v.expiringWithinDays,
		summary: v.summary,
		documentName: v.documentName,
		documentLocation: v.documentLocation,
		effectiveDate: asDate(v.effectiveDate),
	};
	if (draft) {
		const { count } = await prisma.vendorProcurementStandard.updateMany({ where: { id: draft.id, organisationId, status: "draft" }, data: { ...data, draftedByUserId: userId } });
		if (count !== 1) throw new VendorError(m.VENDORS_STANDARD_CHANGED, 409);
		const row = await prisma.vendorProcurementStandard.findFirst({ where: { id: draft.id, organisationId } });
		return { standard: toStandard(row!), changed: parsed.changed, created: false };
	}
	try {
		const row = await prisma.vendorProcurementStandard.create({ data: { organisationId, version: (latest?.version ?? 0) + 1, status: "draft", ...data, draftedByUserId: userId } });
		return { standard: toStandard(row), changed: parsed.changed, created: true };
	} catch (err) {
		if (uniqueViolation(err)) throw new VendorError(m.VENDORS_STANDARD_CHANGED, 409);
		throw err;
	}
}

/** Approves the draft. Nobody approves a draft they last changed; an approved standard needs an effective date and at least one requirement. */
export async function approveStandardDraft(organisationId: string, userId: string, now = new Date()): Promise<ProcurementStandard> {
	const m = getMessage();
	const draft = (await listStandards(organisationId)).find((s) => s.status === "draft");
	if (!draft) throw new VendorError(m.VENDORS_STANDARD_NO_DRAFT, 404);
	if (draft.draftedByUserId === userId) throw new VendorError(m.VENDORS_STANDARD_SELF_APPROVAL, 403);
	if (!draft.requirements.length) throw new VendorError(m.VENDORS_STANDARD_INVALID_FIELD(m.VENDORS_STANDARD_FIELD_LABELS.requirements), 400, "requirements");
	const effectiveDate = draft.effectiveDate ?? dayOf(now);
	const { count } = await prisma.vendorProcurementStandard.updateMany({
		where: { id: draft.id, organisationId, status: "draft", draftedByUserId: draft.draftedByUserId },
		data: { status: "approved", approvedByUserId: userId, approvedAt: now, effectiveDate: asDate(effectiveDate) },
	});
	if (count !== 1) throw new VendorError(m.VENDORS_STANDARD_CHANGED, 409);
	const row = await prisma.vendorProcurementStandard.findFirst({ where: { id: draft.id, organisationId } });
	return toStandard(row!);
}

export async function discardStandardDraft(organisationId: string): Promise<ProcurementStandard> {
	const m = getMessage();
	const draft = (await listStandards(organisationId)).find((s) => s.status === "draft");
	if (!draft) throw new VendorError(m.VENDORS_STANDARD_NO_DRAFT, 404);
	await prisma.vendorProcurementStandard.deleteMany({ where: { id: draft.id, organisationId, status: "draft" } });
	return draft;
}
