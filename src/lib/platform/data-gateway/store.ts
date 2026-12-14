import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { suggestClass } from "./classify";
import {
	DATA_CLASSES,
	DEFAULT_CLEAR_CLASSES,
	LIMITS,
	NEVER_RELEASED,
	isDataClass,
	isIdentifier,
	type AccessRecord,
	type Authorization,
	type DataClass,
	type DictionaryColumn,
	type DictionaryTable,
	type RowFilter,
} from "./types";

// SHIELD: agent data gateway — the dictionary, authorization objects and
// access records, always read and written for one tenant (database config).
// A tenant id comes from the caller's resolved environment, never a body.

export class DataGatewayError extends Error {
	constructor(message: string, readonly status = 400) {
		super(message);
		this.name = "DataGatewayError";
	}
}

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

function columnsOf(raw: unknown): DictionaryColumn[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
		.map((c) => ({
			name: String(c.name ?? ""),
			type: String(c.type ?? ""),
			dataClass: isDataClass(c.dataClass) ? c.dataClass : "internal",
			suggestedClass: isDataClass(c.suggestedClass) ? c.suggestedClass : null,
			confirmed: c.confirmed === true,
			description: String(c.description ?? ""),
		}))
		.filter((c) => c.name);
}

type TableRow = { id: string; tableName: string; description: string; owner: string; columns: unknown; updatedAt: Date };

function toTable(row: TableRow): DictionaryTable {
	return { id: row.id, tableName: row.tableName, description: row.description, owner: row.owner, columns: columnsOf(row.columns), updatedAt: iso(row.updatedAt) };
}

export async function listDictionary(tenantId: string): Promise<DictionaryTable[]> {
	const rows = await prisma.dataDictionaryTable.findMany({ where: { databaseConfigId: tenantId }, orderBy: { tableName: "asc" } });
	return rows.map(toTable);
}

/**
 * Brings tables into the dictionary from the source's own schema. A new
 * column carries the class its name suggests, unconfirmed. A table already
 * in the dictionary keeps every class and description people set; columns the
 * source no longer has are dropped, new ones are added unconfirmed.
 */
export async function importTables(
	tenantId: string,
	userId: string | null,
	tables: { tableName: string; columns: { name: string; type: string }[] }[]
): Promise<DictionaryTable[]> {
	const existingCount = await prisma.dataDictionaryTable.count({ where: { databaseConfigId: tenantId } });
	const saved: DictionaryTable[] = [];
	for (const table of tables) {
		if (!isIdentifier(table.tableName)) continue;
		const before = await prisma.dataDictionaryTable.findUnique({ where: { databaseConfigId_tableName: { databaseConfigId: tenantId, tableName: table.tableName } } });
		if (!before && existingCount + saved.length >= LIMITS.tablesPerDictionary) {
			throw new DataGatewayError(getMessage().DATA_GATEWAY_ERR_TABLE_LIMIT(LIMITS.tablesPerDictionary));
		}
		const known = new Map(columnsOf(before?.columns).map((c) => [c.name, c]));
		const columns: DictionaryColumn[] = table.columns
			.filter((c) => isIdentifier(c.name))
			.slice(0, LIMITS.columnsPerTable)
			.map((c) => {
				const prior = known.get(c.name);
				if (prior) return { ...prior, type: c.type.slice(0, 200) };
				const suggested = suggestClass(c.name);
				return { name: c.name, type: c.type.slice(0, 200), dataClass: suggested, suggestedClass: suggested, confirmed: false, description: "" };
			});
		const row = await prisma.dataDictionaryTable.upsert({
			where: { databaseConfigId_tableName: { databaseConfigId: tenantId, tableName: table.tableName } },
			create: { databaseConfigId: tenantId, tableName: table.tableName, columns, updatedByUserId: userId },
			update: { columns, updatedByUserId: userId },
		});
		saved.push(toTable(row));
	}
	return saved;
}

/** Saves an administrator's tags for one table already in the dictionary. Columns cannot be added here. */
export async function saveDictionaryTable(tenantId: string, userId: string | null, input: unknown): Promise<{ table: DictionaryTable; changedColumns: string[] }> {
	const m = getMessage();
	const raw = (input || {}) as Record<string, unknown>;
	const id = text(raw.id, 64);
	if (!id) throw new DataGatewayError(m.DATA_GATEWAY_ERR_NAME_TABLE);
	const before = await prisma.dataDictionaryTable.findFirst({ where: { id, databaseConfigId: tenantId } });
	if (!before) throw new DataGatewayError(m.DATA_GATEWAY_ERR_TABLE_NOT_IN_DICTIONARY, 404);
	const current = columnsOf(before.columns);
	const given = Array.isArray(raw.columns) ? (raw.columns as Record<string, unknown>[]) : [];
	const updates = new Map<string, Record<string, unknown>>();
	for (const c of given) {
		if (!c || typeof c !== "object" || typeof c.name !== "string") throw new DataGatewayError(m.DATA_GATEWAY_ERR_COLUMN_NAME);
		if (c.dataClass !== undefined && !isDataClass(c.dataClass)) throw new DataGatewayError(m.DATA_GATEWAY_ERR_DATA_CLASS(DATA_CLASSES.join(", ")));
		updates.set(c.name, c);
	}
	const changedColumns: string[] = [];
	const columns = current.map((col) => {
		const u = updates.get(col.name);
		if (!u) return col;
		const next: DictionaryColumn = {
			...col,
			dataClass: isDataClass(u.dataClass) ? u.dataClass : col.dataClass,
			confirmed: u.confirmed === undefined ? true : u.confirmed === true,
			description: u.description === undefined ? col.description : text(u.description, LIMITS.descriptionChars),
		};
		if (next.dataClass !== col.dataClass || next.confirmed !== col.confirmed || next.description !== col.description) changedColumns.push(col.name);
		return next;
	});
	const row = await prisma.dataDictionaryTable.update({
		where: { id: before.id },
		data: {
			columns,
			description: raw.description === undefined ? before.description : text(raw.description, LIMITS.descriptionChars),
			owner: raw.owner === undefined ? before.owner : text(raw.owner, LIMITS.ownerChars),
			updatedByUserId: userId,
		},
	});
	return { table: toTable(row), changedColumns };
}

export async function deleteDictionaryTable(tenantId: string, id: string): Promise<string | null> {
	const row = await prisma.dataDictionaryTable.findFirst({ where: { id, databaseConfigId: tenantId }, select: { id: true, tableName: true } });
	if (!row) return null;
	await prisma.dataDictionaryTable.delete({ where: { id: row.id } });
	return row.tableName;
}

// ---------------------------------------------------------------- authorizations

type AuthRow = {
	id: string;
	name: string;
	agentId: string;
	purposes: string[];
	tables: string[];
	clearClasses: string[];
	maskedClasses: string[];
	deniedFields: string[];
	rowFilter: unknown;
	maxRows: number;
	aggregateOnly: boolean;
	enabled: boolean;
	updatedAt: Date;
	agent?: { name: string } | null;
};

function rowFilterOf(raw: unknown): RowFilter | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (!isIdentifier(r.table) || !isIdentifier(r.column) || typeof r.value !== "string") return null;
	return { table: r.table, column: r.column, value: r.value };
}

const classes = (raw: string[]) => raw.filter(isDataClass).filter((c) => !NEVER_RELEASED.includes(c));

export function toAuthorization(row: AuthRow): Authorization {
	return {
		id: row.id,
		name: row.name,
		principalType: "agent",
		agentId: row.agentId,
		...(row.agent ? { agentName: row.agent.name } : {}),
		purposes: row.purposes,
		tables: row.tables,
		clearClasses: classes(row.clearClasses),
		maskedClasses: classes(row.maskedClasses),
		deniedFields: row.deniedFields,
		rowFilter: rowFilterOf(row.rowFilter),
		maxRows: Math.max(1, Math.min(row.maxRows, LIMITS.maxRows)),
		aggregateOnly: row.aggregateOnly,
		enabled: row.enabled,
		updatedAt: iso(row.updatedAt),
	};
}

export async function listAuthorizations(tenantId: string): Promise<Authorization[]> {
	const rows = await prisma.dataAuthorization.findMany({
		where: { databaseConfigId: tenantId },
		include: { agent: { select: { name: true } } },
		orderBy: { name: "asc" },
	});
	return rows.map(toAuthorization);
}

/** One agent's authorizations in one tenant. */
export async function authorizationsFor(tenantId: string, agentId: string): Promise<Authorization[]> {
	const rows = await prisma.dataAuthorization.findMany({ where: { databaseConfigId: tenantId, agentId }, orderBy: { name: "asc" } });
	return rows.map(toAuthorization);
}

/** Whether an agent has any enabled authorization: what puts the data tools in its catalog. */
export async function hasDataAccess(tenantId: string, agentId: string): Promise<boolean> {
	try {
		return (await prisma.dataAuthorization.count({ where: { databaseConfigId: tenantId, agentId, enabled: true } })) > 0;
	} catch {
		// Fails closed: no data tools rather than a broken catalog.
		return false;
	}
}

function stringList(raw: unknown, max: number, each: number): string[] {
	if (!Array.isArray(raw)) return [];
	return Array.from(new Set(raw.filter((v): v is string => typeof v === "string").map((v) => v.trim().slice(0, each)).filter(Boolean))).slice(0, max);
}

/** Creates or (with an id) updates an authorization object. Anything not stated is denied. */
export async function saveAuthorization(tenantId: string, userId: string | null, input: unknown): Promise<Authorization> {
	const m = getMessage();
	const raw = (input || {}) as Record<string, unknown>;
	const name = text(raw.name, LIMITS.nameChars);
	if (!name) throw new DataGatewayError(m.DATA_GATEWAY_ERR_NAME_AUTHORIZATION);
	const agentId = text(raw.agentId, 64);
	const agent = agentId ? await prisma.agentIdentity.findFirst({ where: { id: agentId, databaseConfigId: tenantId }, select: { id: true } }) : null;
	if (!agent) throw new DataGatewayError(m.DATA_GATEWAY_ERR_CHOOSE_AGENT, 404);

	const purposes = stringList(raw.purposes, LIMITS.purposes, LIMITS.purposeChars);
	if (!purposes.length) throw new DataGatewayError(m.DATA_GATEWAY_ERR_PURPOSE_REQUIRED);

	const dictionary = await listDictionary(tenantId);
	const known = new Map(dictionary.map((t) => [t.tableName, t]));
	const tables = stringList(raw.tables, LIMITS.tablesPerDictionary, 128);
	const missing = tables.filter((t) => !known.has(t));
	if (missing.length) throw new DataGatewayError(m.DATA_GATEWAY_ERR_NOT_IN_DICTIONARY(missing.slice(0, 5).join(", ")));

	const pick = (value: unknown, fallback: DataClass[]): DataClass[] => {
		if (value === undefined) return fallback;
		const list = stringList(value, DATA_CLASSES.length, 32);
		const bad = list.filter((c) => !isDataClass(c));
		if (bad.length) throw new DataGatewayError(m.DATA_GATEWAY_ERR_UNKNOWN_CLASS(bad[0]));
		if (list.some((c) => NEVER_RELEASED.includes(c as DataClass))) throw new DataGatewayError(m.DATA_GATEWAY_ERR_SECRET_NEVER);
		return list as DataClass[];
	};
	const clearClasses = pick(raw.clearClasses, DEFAULT_CLEAR_CLASSES);
	const maskedClasses = pick(raw.maskedClasses, []).filter((c) => !clearClasses.includes(c));

	const deniedFields = stringList(raw.deniedFields, 500, 260);
	for (const field of deniedFields) {
		const [table, column] = field.split(".");
		if (!isIdentifier(table) || !isIdentifier(column) || field.split(".").length !== 2) throw new DataGatewayError(m.DATA_GATEWAY_ERR_DENIED_FIELD(field));
	}

	let rowFilter: RowFilter | null = null;
	if (raw.rowFilter !== undefined && raw.rowFilter !== null) {
		rowFilter = rowFilterOf({ ...(raw.rowFilter as object), value: String((raw.rowFilter as Record<string, unknown>).value ?? "").slice(0, LIMITS.filterValueChars) });
		if (!rowFilter) throw new DataGatewayError(m.DATA_GATEWAY_ERR_ROW_FILTER);
		const table = known.get(rowFilter.table);
		if (!table || !table.columns.some((c) => c.name === rowFilter!.column)) throw new DataGatewayError(m.DATA_GATEWAY_ERR_ROW_FILTER_COLUMN);
	}

	const maxRows = Number(raw.maxRows ?? 50);
	if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > LIMITS.maxRows) throw new DataGatewayError(m.DATA_GATEWAY_ERR_MAX_ROWS(LIMITS.maxRows));

	const data = {
		name,
		agentId: agent.id,
		purposes,
		tables,
		clearClasses,
		maskedClasses,
		deniedFields,
		rowFilter: rowFilter ?? undefined,
		maxRows,
		aggregateOnly: raw.aggregateOnly === true,
		enabled: raw.enabled !== false,
	};
	const id = text(raw.id, 64);
	try {
		if (id) {
			const existing = await prisma.dataAuthorization.findFirst({ where: { id, databaseConfigId: tenantId }, select: { id: true } });
			if (!existing) throw new DataGatewayError(m.DATA_GATEWAY_ERR_AUTHORIZATION_MISSING, 404);
			const row = await prisma.dataAuthorization.update({
				where: { id: existing.id },
				data: { ...data, rowFilter: rowFilter ?? (null as never) },
				include: { agent: { select: { name: true } } },
			});
			return toAuthorization(row);
		}
		const row = await prisma.dataAuthorization.create({
			data: { ...data, databaseConfigId: tenantId, createdByUserId: userId },
			include: { agent: { select: { name: true } } },
		});
		return toAuthorization(row);
	} catch (error) {
		if ((error as { code?: string }).code === "P2002") throw new DataGatewayError(m.DATA_GATEWAY_ERR_AUTHORIZATION_EXISTS, 409);
		throw error;
	}
}

export async function deleteAuthorization(tenantId: string, id: string): Promise<string | null> {
	const row = await prisma.dataAuthorization.findFirst({ where: { id, databaseConfigId: tenantId }, select: { id: true, name: true } });
	if (!row) return null;
	await prisma.dataAuthorization.delete({ where: { id: row.id } });
	return row.name;
}

// ---------------------------------------------------------------- access records

export type AccessRecordInput = {
	principalId: string;
	principalName: string;
	channel: "mcp" | "try_it";
	userId?: string | null;
	authorizationId?: string | null;
	purpose: string;
	tableName: string;
	fieldsClear: string[];
	fieldsMasked: string[];
	fieldsDenied: string[];
	filterFields: string[];
	aggregate: boolean;
	rowCount: number;
	outcome: "ok" | "denied" | "error";
	reason: string;
	durationMs: number;
};

/** Writes the change document of one read: names and counts, never a value. */
export async function recordAccess(tenantId: string, input: AccessRecordInput): Promise<string> {
	const row = await prisma.dataAccessRecord.create({
		data: {
			databaseConfigId: tenantId,
			principalType: "agent",
			principalId: input.principalId,
			principalName: input.principalName.slice(0, 100),
			channel: input.channel,
			userId: input.userId ?? null,
			authorizationId: input.authorizationId ?? null,
			purpose: input.purpose.slice(0, LIMITS.purposeChars),
			tableName: input.tableName.slice(0, 128),
			fieldsClear: input.fieldsClear.slice(0, 100),
			fieldsMasked: input.fieldsMasked.slice(0, 100),
			fieldsDenied: input.fieldsDenied.slice(0, 100),
			filterFields: input.filterFields.slice(0, 20),
			aggregate: input.aggregate,
			rowCount: input.rowCount,
			outcome: input.outcome,
			reason: input.reason.slice(0, 300),
			durationMs: Math.max(0, Math.round(input.durationMs)),
		},
		select: { id: true },
	});
	return row.id;
}

export async function listAccess(tenantId: string, limit = 100): Promise<AccessRecord[]> {
	const rows = await prisma.dataAccessRecord.findMany({
		where: { databaseConfigId: tenantId },
		orderBy: { createdAt: "desc" },
		take: Math.min(Math.max(1, limit), 200),
	});
	return rows.map(toAccessRecord);
}

type AccessRow = {
	id: string;
	principalId: string;
	principalName: string;
	channel: string;
	purpose: string;
	tableName: string;
	fieldsClear: string[];
	fieldsMasked: string[];
	fieldsDenied: string[];
	filterFields: string[];
	aggregate: boolean;
	rowCount: number;
	outcome: string;
	reason: string;
	durationMs: number;
	createdAt: Date;
};

export function toAccessRecord(r: AccessRow): AccessRecord {
	return {
		id: r.id,
		principalId: r.principalId,
		principalName: r.principalName,
		channel: r.channel,
		purpose: r.purpose,
		tableName: r.tableName,
		fieldsClear: r.fieldsClear,
		fieldsMasked: r.fieldsMasked,
		fieldsDenied: r.fieldsDenied,
		filterFields: r.filterFields,
		aggregate: r.aggregate,
		rowCount: r.rowCount,
		outcome: r.outcome,
		reason: r.reason,
		durationMs: r.durationMs,
		createdAt: r.createdAt.toISOString(),
	};
}

/** ISO/IEC 42001 evidence: what the dictionary covers and what the gateway recorded in a window. */
export async function dataGovernanceEvidence(tenantId: string, window: { start: Date; end: Date }) {
	const [tables, authorizations, records] = await Promise.all([
		prisma.dataDictionaryTable.findMany({ where: { databaseConfigId: tenantId }, select: { columns: true } }),
		prisma.dataAuthorization.count({ where: { databaseConfigId: tenantId, enabled: true } }),
		prisma.dataAccessRecord.groupBy({
			by: ["outcome"],
			where: { databaseConfigId: tenantId, createdAt: { gte: window.start, lte: window.end } },
			_count: { _all: true },
		}),
	]);
	const columns = tables.flatMap((t) => columnsOf(t.columns));
	const count = (outcome: string) => records.find((r) => r.outcome === outcome)?._count._all ?? 0;
	return {
		tables: tables.length,
		columns: columns.length,
		unconfirmed: columns.filter((c) => !c.confirmed).length,
		authorizations,
		accesses: records.reduce((sum, r) => sum + r._count._all, 0),
		denied: count("denied"),
	};
}
