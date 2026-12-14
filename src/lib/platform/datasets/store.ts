import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { activeOwnerIds, organisationOfTenant } from "@/lib/platform/agent-authorization/members";
import { listDictionary } from "@/lib/platform/data-gateway/store";
import type { DataClass } from "@/lib/platform/data-gateway/types";
import { textNames, type PersonIdentity } from "@/lib/platform/governance/inventory/records";
import { redactSecretsForStorage } from "@/lib/platform/retention/content-fields";
import { DatasetError } from "./errors";
import { isSensitiveAttribute } from "./naic";
import {
	DATASET_LIMITS,
	FREE_TEXT_FIELDS,
	GOVERNED_FIELDS,
	PURPOSE_USAGE,
	SYSTEM_ASSET_TYPES as SYSTEM_TYPES,
	changedFields,
	holdsPersonalData,
	isDatasetStatus,
	isLegalBasis,
	isPurpose,
	isSourceType,
	missingItems,
	nextStatus,
	parseDatasetInput,
	stepRefusal,
	storedQuality,
	type Dataset,
	type DatasetAction,
	type DatasetEvent,
	type DatasetInput,
	type DatasetStatus,
	type DatasetSystemLink,
} from "./types";

// SHIELD: dataset registry — reading and writing one environment's datasets.
// The environment is always the caller's own (the route resolves it from the
// session or key); every read and write is scoped by it, so an id from another
// environment finds nothing. Owners must be active members of the
// environment's organisation; linked AI systems must be assets this
// environment's AI inventory knows; dictionary tables must be in its data
// dictionary.

export { DatasetError };

/** Free text is scrubbed of credential-shaped strings before it is kept. */
export const scrub = (text: string) => redactSecretsForStorage(text);

const SELECT = {
	id: true,
	databaseConfigId: true,
	name: true,
	purpose: true,
	description: true,
	ownerUserId: true,
	sourceType: true,
	origin: true,
	collectionMethod: true,
	collectedFrom: true,
	collectedTo: true,
	license: true,
	legalBasis: true,
	legalNotes: true,
	dataClasses: true,
	sensitiveKinds: true,
	specialCategories: true,
	quality: true,
	preparation: true,
	qualityExaminedAt: true,
	retention: true,
	version: true,
	checksum: true,
	location: true,
	dictionaryTables: true,
	lineageSources: true,
	externalConsumerData: true,
	sensitiveAttributes: true,
	privacyNotice: true,
	npiPresent: true,
	status: true,
	proposedByUserId: true,
	approvedByUserId: true,
	approvedAt: true,
	retiredAt: true,
	createdAt: true,
	updatedAt: true,
	systems: { select: { assetKey: true, assetName: true }, orderBy: { assetKey: "asc" as const } },
} as const;

export type DatasetRow = {
	id: string;
	databaseConfigId?: string;
	name: string;
	purpose: string;
	description: string;
	ownerUserId: string | null;
	sourceType: string;
	origin: string;
	collectionMethod: string;
	collectedFrom: Date | null;
	collectedTo: Date | null;
	license: string;
	legalBasis: string | null;
	legalNotes: string;
	dataClasses: string[];
	sensitiveKinds: string[];
	specialCategories: boolean;
	quality: unknown;
	preparation: string;
	qualityExaminedAt: Date | null;
	retention: string;
	version: string;
	checksum: string;
	location: string;
	dictionaryTables: string[];
	lineageSources: string[];
	/** SHIELD: NAIC flags and privacy; optional so rows read before the migration still map. */
	externalConsumerData?: boolean;
	sensitiveAttributes?: string[];
	privacyNotice?: string;
	npiPresent?: boolean | null;
	status: string;
	proposedByUserId: string | null;
	approvedByUserId: string | null;
	approvedAt: Date | null;
	retiredAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
	systems: { assetKey: string; assetName: string }[];
};

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** A stored row as the screens, exports and checks read it. */
export function toDataset(row: DatasetRow, activeOwners: Set<string>): Dataset {
	const purpose = isPurpose(row.purpose) ? row.purpose : "training";
	const dataClasses = row.dataClasses.filter((c): c is DataClass => !!c) as DataClass[];
	const systems: DatasetSystemLink[] = row.systems.map((s) => ({ key: s.assetKey, name: s.assetName || s.assetKey }));
	const base = {
		id: row.id,
		name: row.name,
		purpose,
		usage: PURPOSE_USAGE[purpose],
		description: row.description,
		ownerUserId: row.ownerUserId,
		sourceType: isSourceType(row.sourceType) ? row.sourceType : "other",
		origin: row.origin,
		collectionMethod: row.collectionMethod,
		collectedFrom: day(row.collectedFrom),
		collectedTo: day(row.collectedTo),
		license: row.license,
		legalBasis: isLegalBasis(row.legalBasis) ? row.legalBasis : null,
		legalNotes: row.legalNotes,
		dataClasses,
		sensitiveKinds: row.sensitiveKinds,
		personalData: holdsPersonalData(dataClasses, row.sensitiveKinds),
		specialCategories: row.specialCategories,
		quality: storedQuality(row.quality),
		preparation: row.preparation,
		qualityExaminedAt: day(row.qualityExaminedAt),
		retention: row.retention,
		version: row.version,
		checksum: row.checksum,
		location: row.location,
		systems,
		dictionaryTables: row.dictionaryTables,
		lineageSources: row.lineageSources,
		externalConsumerData: !!row.externalConsumerData,
		sensitiveAttributes: (row.sensitiveAttributes ?? []).filter(isSensitiveAttribute),
		privacyNotice: row.privacyNotice ?? "",
		npiPresent: typeof row.npiPresent === "boolean" ? row.npiPresent : null,
		status: (isDatasetStatus(row.status) ? row.status : "proposed") as DatasetStatus,
		proposedByUserId: row.proposedByUserId,
		approvedByUserId: row.approvedByUserId,
		approvedAt: iso(row.approvedAt),
		retiredAt: iso(row.retiredAt),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
	return { ...base, missing: missingItems(base, !!row.ownerUserId && activeOwners.has(row.ownerUserId)) };
}

/** A stored row back to the fields a request may set, the base an update starts from. */
export function inputOf(d: Dataset): DatasetInput {
	return {
		name: d.name,
		purpose: d.purpose,
		description: d.description,
		ownerUserId: d.ownerUserId,
		sourceType: d.sourceType,
		origin: d.origin,
		collectionMethod: d.collectionMethod,
		collectedFrom: d.collectedFrom ? new Date(`${d.collectedFrom}T00:00:00.000Z`) : null,
		collectedTo: d.collectedTo ? new Date(`${d.collectedTo}T00:00:00.000Z`) : null,
		license: d.license,
		legalBasis: d.legalBasis,
		legalNotes: d.legalNotes,
		dataClasses: d.dataClasses,
		sensitiveKinds: d.sensitiveKinds,
		specialCategories: d.specialCategories,
		quality: d.quality,
		preparation: d.preparation,
		qualityExaminedAt: d.qualityExaminedAt ? new Date(`${d.qualityExaminedAt}T00:00:00.000Z`) : null,
		retention: d.retention,
		version: d.version,
		checksum: d.checksum,
		location: d.location,
		systemKeys: d.systems.map((s) => s.key),
		dictionaryTables: d.dictionaryTables,
		lineageSources: d.lineageSources,
		externalConsumerData: d.externalConsumerData,
		sensitiveAttributes: d.sensitiveAttributes,
		privacyNotice: d.privacyNotice,
		npiPresent: d.npiPresent,
	};
}

async function activeOwnersOf(tenantId: string, rows: { ownerUserId: string | null }[]): Promise<Set<string>> {
	const ids = rows.map((r) => r.ownerUserId);
	if (!ids.some(Boolean)) return new Set();
	return activeOwnerIds(await organisationOfTenant(tenantId), ids);
}

/** Every dataset of the environment, newest first. */
export async function listDatasets(tenantId: string): Promise<Dataset[]> {
	const rows = (await prisma.aiDataset.findMany({
		where: { databaseConfigId: tenantId },
		select: SELECT,
		orderBy: { updatedAt: "desc" },
		take: DATASET_LIMITS.perEnvironment,
	})) as DatasetRow[];
	const active = await activeOwnersOf(tenantId, rows);
	return rows.map((r) => toDataset(r, active));
}

async function findRow(tenantId: string, id: string): Promise<DatasetRow | null> {
	if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
	return (await prisma.aiDataset.findFirst({ where: { id, databaseConfigId: tenantId }, select: SELECT })) as DatasetRow | null;
}

/** One dataset with its steps, or null when the environment has no such dataset. */
export async function getDataset(tenantId: string, id: string): Promise<{ dataset: Dataset; events: DatasetEvent[] } | null> {
	const row = await findRow(tenantId, id);
	if (!row) return null;
	const [active, events] = await Promise.all([
		activeOwnersOf(tenantId, [row]),
		prisma.aiDatasetEvent.findMany({
			where: { datasetId: row.id, databaseConfigId: tenantId },
			select: { id: true, action: true, fromStatus: true, toStatus: true, changed: true, actorUserId: true, createdAt: true },
			orderBy: { createdAt: "desc" },
			take: DATASET_LIMITS.events,
		}),
	]);
	return {
		dataset: toDataset(row, active),
		events: events.map((e) => ({
			id: e.id,
			action: e.action as DatasetEvent["action"],
			fromStatus: isDatasetStatus(e.fromStatus) ? e.fromStatus : null,
			toStatus: (isDatasetStatus(e.toStatus) ? e.toStatus : "proposed") as DatasetStatus,
			changed: e.changed,
			actorUserId: e.actorUserId,
			createdAt: e.createdAt.toISOString(),
		})),
	};
}

// ---------------------------------------------------------------- what a dataset may name


/**
 * The names of the AI systems `keys` name, as this environment knows them:
 * links the dataset already has keep their stored name; any other key must be
 * an AI system of the environment's AI inventory, or one classified under the
 * EU AI Act here. A key from another environment, or made up, is refused.
 */
export async function resolveSystems(tenantId: string, keys: string[], known: DatasetSystemLink[]): Promise<DatasetSystemLink[]> {
	const stored = new Map(known.map((s) => [s.key, s.name]));
	const fresh = keys.filter((k) => !stored.has(k));
	const names = new Map(stored);
	if (fresh.length) {
		const [{ getInventory }, { readSystemRows }] = await Promise.all([import("@/lib/platform/governance/inventory"), import("@/lib/platform/governance/eu-ai-act/records")]);
		const [inventory, rows] = await Promise.all([getInventory(tenantId).catch(() => null), readSystemRows(tenantId).catch(() => [])]);
		for (const a of inventory?.assets ?? []) if (SYSTEM_TYPES.has(a.type)) names.set(a.key, a.name);
		for (const r of rows) if (!names.has(r.assetKey)) names.set(r.assetKey, r.assetName || r.assetKey);
		const unknown = fresh.filter((k) => !names.has(k));
		if (unknown.length) throw new DatasetError(getMessage().DATASET_UNKNOWN_SYSTEM);
	}
	return keys.map((k) => ({ key: k, name: (names.get(k) || k).slice(0, 200) }));
}

async function checkReferences(tenantId: string, input: DatasetInput, before: DatasetInput | null) {
	const m = getMessage();
	if (input.ownerUserId && input.ownerUserId !== before?.ownerUserId) {
		const active = await activeOwnerIds(await organisationOfTenant(tenantId), [input.ownerUserId]);
		if (!active.has(input.ownerUserId)) throw new DatasetError(m.DATASET_OWNER_NOT_MEMBER);
	}
	const newTables = input.dictionaryTables.filter((t) => !before?.dictionaryTables.includes(t));
	if (newTables.length) {
		const known = new Set((await listDictionary(tenantId)).map((t) => t.tableName));
		if (newTables.some((t) => !known.has(t))) throw new DatasetError(m.DATASET_UNKNOWN_TABLE);
	}
}

const columns = (input: DatasetInput) => {
	const { systemKeys: _systems, ...rest } = input;
	return { ...rest, quality: rest.quality as object };
};

export async function recordEvent(tenantId: string, datasetId: string, action: string, fromStatus: DatasetStatus | null, toStatus: DatasetStatus, changed: string[], actorUserId: string | null) {
	await prisma.aiDatasetEvent.create({ data: { datasetId, databaseConfigId: tenantId, action, fromStatus, toStatus, changed, actorUserId } });
}

const uniqueViolation = (err: unknown) => (err as { code?: string })?.code === "P2002";

// ---------------------------------------------------------------- changes

/** Registers a dataset, proposed by the caller. */
export async function createDataset(tenantId: string, userId: string | null, body: unknown, now = new Date()): Promise<Dataset> {
	const m = getMessage();
	const parsed = parseDatasetInput(body, scrub, now);
	if (!parsed.ok) throw new DatasetError(m.DATASET_INVALID(parsed.field));
	const input = parsed.value;
	await checkReferences(tenantId, input, null);
	const systems = await resolveSystems(tenantId, input.systemKeys, []);
	let id: string;
	try {
		const row = await prisma.aiDataset.create({
			data: {
				databaseConfigId: tenantId,
				...columns(input),
				status: "proposed",
				proposedByUserId: userId,
				createdByUserId: userId,
				updatedByUserId: userId,
				systems: { create: systems.map((s) => ({ databaseConfigId: tenantId, assetKey: s.key, assetName: s.name })) },
			},
			select: { id: true },
		});
		id = row.id;
	} catch (err) {
		if (uniqueViolation(err)) throw new DatasetError(m.DATASET_NAME_TAKEN, 409);
		throw err;
	}
	await recordEvent(tenantId, id, "create", null, "proposed", [], userId);
	return (await getDataset(tenantId, id))!.dataset;
}

export type UpdateResult = { dataset: Dataset; changed: string[]; reproposed: boolean };

/**
 * Changes a dataset's fields. Changing a governed field of an approved
 * dataset proposes it again, by the caller, and clears the approval: an
 * approval covers the dataset as it was approved. A retired dataset is
 * reopened before it is changed.
 */
export async function updateDataset(tenantId: string, id: string, userId: string | null, body: unknown, now = new Date()): Promise<UpdateResult> {
	const m = getMessage();
	const current = await getDataset(tenantId, id);
	if (!current) throw new DatasetError(m.DATASET_NOT_FOUND, 404);
	const before = current.dataset;
	if (before.status === "retired") throw new DatasetError(m.DATASET_RETIRED_READ_ONLY, 409);
	const base = inputOf(before);
	const parsed = parseDatasetInput(body, scrub, now, base);
	if (!parsed.ok) throw new DatasetError(m.DATASET_INVALID(parsed.field));
	const input = parsed.value;
	const changed = changedFields(base, input);
	if (!changed.length) return { dataset: before, changed: [], reproposed: false };
	await checkReferences(tenantId, input, base);
	const systems = changed.includes("systemKeys") ? await resolveSystems(tenantId, input.systemKeys, before.systems) : null;
	const reproposed = before.status === "approved" && changed.some((f) => GOVERNED_FIELDS.includes(f));
	const status: DatasetStatus = reproposed ? "proposed" : before.status;
	try {
		await prisma.$transaction(async (tx) => {
			const { count } = await tx.aiDataset.updateMany({
				where: { id: before.id, databaseConfigId: tenantId, status: before.status, updatedAt: new Date(before.updatedAt) },
				data: {
					...columns(input),
					updatedByUserId: userId,
					...(reproposed ? { status, proposedByUserId: userId, approvedByUserId: null, approvedAt: null } : {}),
				},
			});
			if (count !== 1) throw new DatasetError(m.DATASET_CHANGED_MEANWHILE, 409);
			if (systems) {
				await tx.aiDatasetSystem.deleteMany({ where: { datasetId: before.id, assetKey: { notIn: systems.map((s) => s.key) } } });
				const have = new Set(before.systems.map((s) => s.key));
				const add = systems.filter((s) => !have.has(s.key));
				if (add.length) await tx.aiDatasetSystem.createMany({ data: add.map((s) => ({ datasetId: before.id, databaseConfigId: tenantId, assetKey: s.key, assetName: s.name })) });
			}
		});
	} catch (err) {
		if (uniqueViolation(err)) throw new DatasetError(m.DATASET_NAME_TAKEN, 409);
		throw err;
	}
	await recordEvent(tenantId, before.id, "update", before.status, status, changed, userId);
	return { dataset: (await getDataset(tenantId, before.id))!.dataset, changed, reproposed };
}

/** Approves, retires or reopens a dataset on behalf of the caller. */
export async function stepDataset(tenantId: string, id: string, userId: string | null, action: DatasetAction, now = new Date()): Promise<{ dataset: Dataset; from: DatasetStatus; to: DatasetStatus }> {
	const m = getMessage();
	const current = await getDataset(tenantId, id);
	if (!current) throw new DatasetError(m.DATASET_NOT_FOUND, 404);
	const d = current.dataset;
	const refusal = stepRefusal(action, d, userId);
	if (refusal?.reason === "status") throw new DatasetError(m.DATASET_STEP_NOT_ALLOWED, 409);
	if (refusal?.reason === "self_approval") throw new DatasetError(m.DATASET_SELF_APPROVAL, 403);
	if (refusal?.reason === "incomplete") throw new DatasetError(m.DATASET_INCOMPLETE((refusal.missing ?? []).map((i) => m.DATASET_MISSING_LABELS[i] ?? i).join(", ")), 409, refusal.missing);
	const to = nextStatus(action);
	const data =
		action === "approve"
			? { status: to, approvedByUserId: userId, approvedAt: now }
			: action === "retire"
				? { status: to, retiredAt: now }
				: { status: to, retiredAt: null, approvedByUserId: null, approvedAt: null, proposedByUserId: userId };
	const { count } = await prisma.aiDataset.updateMany({ where: { id: d.id, databaseConfigId: tenantId, status: d.status, updatedAt: new Date(d.updatedAt) }, data: { ...data, updatedByUserId: userId } });
	if (count !== 1) throw new DatasetError(m.DATASET_CHANGED_MEANWHILE, 409);
	await recordEvent(tenantId, d.id, action, d.status, to, [], userId);
	return { dataset: (await getDataset(tenantId, d.id))!.dataset, from: d.status, to };
}

/** Deletes a dataset proposed by mistake: never one that was approved; retire that instead. */
export async function deleteDataset(tenantId: string, id: string): Promise<Dataset> {
	const m = getMessage();
	const current = await getDataset(tenantId, id);
	if (!current) throw new DatasetError(m.DATASET_NOT_FOUND, 404);
	const d = current.dataset;
	if (d.status !== "proposed" || current.events.some((e) => e.action === "approve")) throw new DatasetError(m.DATASET_DELETE_NOT_ALLOWED, 409);
	await prisma.aiDataset.deleteMany({ where: { id: d.id, databaseConfigId: tenantId } });
	return d;
}

/** The display names of the members a list of datasets names (owners, proposers, approvers); names only, never emails. */
export async function namesOf(tenantId: string, datasets: Pick<Dataset, "ownerUserId" | "proposedByUserId" | "approvedByUserId">[], extra: (string | null)[] = []): Promise<Record<string, string>> {
	const ids = [...datasets.flatMap((d) => [d.ownerUserId, d.proposedByUserId, d.approvedByUserId]), ...extra];
	if (!ids.some(Boolean)) return {};
	const { peopleOf } = await import("@/lib/platform/agent-authorization/overview");
	return Object.fromEntries(Object.entries(await peopleOf(tenantId, ids)).map(([id, p]) => [id, p.name]));
}

/** Members who may own a dataset: active members of the organisation who are not Auditors. */
export async function possibleOwners(tenantId: string): Promise<{ id: string; name: string }[]> {
	const { possibleOwners: owners } = await import("@/lib/platform/agent-authorization/overview");
	return (await owners(tenantId)).map((p) => ({ id: p.id, name: p.name }));
}

// ---------------------------------------------------------------- person export and erasure

function searchable(identity: PersonIdentity): string[] {
	return Array.from(new Set([...identity.names, ...identity.emails].map((v) => v.trim()).filter((v) => v.length >= 3)));
}

/** Datasets whose free text names the person, in the organisation's environments. */
export async function datasetsNamingPerson(configIds: string[], identity: PersonIdentity) {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return [];
	const rows = await prisma.aiDataset.findMany({
		where: {
			databaseConfigId: { in: configIds },
			OR: identities.flatMap((value) => FREE_TEXT_FIELDS.map((field) => ({ [field]: { contains: value, mode: "insensitive" as const } }))),
		},
		select: { id: true, databaseConfigId: true, name: true, purpose: true, status: true, description: true, origin: true, collectionMethod: true, license: true, legalNotes: true, preparation: true, retention: true, privacyNotice: true, createdAt: true, updatedAt: true },
	});
	return rows.filter((row) => FREE_TEXT_FIELDS.some((field) => textNames(row[field], identities)));
}

/** Clears the free text that names the person; the dataset, its links and its steps stay. */
export async function eraseDatasetsNamingPerson(configIds: string[], identity: PersonIdentity): Promise<number> {
	const identities = searchable(identity);
	const rows = await datasetsNamingPerson(configIds, identity);
	let changed = 0;
	for (const row of rows) {
		const data: Record<string, string> = {};
		for (const field of FREE_TEXT_FIELDS) if (textNames(row[field], identities)) data[field] = "";
		if (!Object.keys(data).length) continue;
		await prisma.aiDataset.update({ where: { id: row.id }, data });
		changed += 1;
	}
	return changed;
}
