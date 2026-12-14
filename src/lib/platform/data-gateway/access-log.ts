import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { toAccessRecord } from "./store";
import { LIMITS, isIdentifier, type AccessRecord, type AccessRecordDetail } from "./types";

// SHIELD: agent data gateway — the access log: filtering, pages, one record's
// detail and the export. Always one tenant (the caller's resolved
// environment), never a body or query field. An access record holds names and
// counts only, so neither the detail nor the export can carry a row, filter
// or result value: there is none to carry.

export const ACCESS_OUTCOMES = ["ok", "denied", "error"] as const;
export type AccessOutcome = (typeof ACCESS_OUTCOMES)[number];
export const ACCESS_FORMATS = ["csv", "json"] as const;
export type AccessFormat = (typeof ACCESS_FORMATS)[number];

export const ACCESS_PAGE_SIZE = 25;
export const ACCESS_PAGE_SIZE_MAX = 100;
const ACCESS_PAGE_MAX = 10_000;
/** The most records one export carries, newest first. */
export const ACCESS_EXPORT_MAX = LIMITS.accessExportRecords;
/** Distinct agents and tables offered as filter choices. */
const FACET_MAX = 200;

const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type AccessFilters = { agentId?: string; table?: string; outcome?: AccessOutcome; from?: Date; to?: Date };
export type AccessQuery = { filters: AccessFilters; page: number; pageSize: number; format: AccessFormat };

export const isAccessRecordId = (value: unknown): value is string => typeof value === "string" && RECORD_ID.test(value);

function date(value: string): Date | null {
	const d = new Date(value);
	return Number.isNaN(d.getTime()) ? null : d;
}

function whole(value: string, min: number, max: number): number | null {
	if (!/^\d{1,6}$/.test(value)) return null;
	const n = Number(value);
	return n >= min && n <= max ? n : null;
}

/** Reads the log's filters, page and format from a query string; null when any is malformed. */
export function parseAccessQuery(params: URLSearchParams): AccessQuery | null {
	const get = (key: string) => (params.get(key) ?? "").trim();
	const filters: AccessFilters = {};
	const agent = get("agent");
	if (agent) {
		if (!RECORD_ID.test(agent)) return null;
		filters.agentId = agent;
	}
	const table = get("table");
	if (table) {
		if (!isIdentifier(table)) return null;
		filters.table = table;
	}
	const outcome = get("outcome");
	if (outcome) {
		if (!(ACCESS_OUTCOMES as readonly string[]).includes(outcome)) return null;
		filters.outcome = outcome as AccessOutcome;
	}
	for (const key of ["from", "to"] as const) {
		const raw = get(key);
		if (!raw) continue;
		const d = raw.length <= 40 ? date(raw) : null;
		if (!d) return null;
		filters[key] = d;
	}
	if (filters.from && filters.to && filters.from > filters.to) return null;
	const page = get("page") ? whole(get("page"), 1, ACCESS_PAGE_MAX) : 1;
	const pageSize = get("pageSize") ? whole(get("pageSize"), 1, ACCESS_PAGE_SIZE_MAX) : ACCESS_PAGE_SIZE;
	const format = get("format") || "csv";
	if (page === null || pageSize === null || !(ACCESS_FORMATS as readonly string[]).includes(format)) return null;
	return { filters, page, pageSize, format: format as AccessFormat };
}

export function accessWhere(tenantId: string, filters: AccessFilters): Prisma.DataAccessRecordWhereInput {
	const where: Prisma.DataAccessRecordWhereInput = { databaseConfigId: tenantId };
	if (filters.agentId) where.principalId = filters.agentId;
	if (filters.table) where.tableName = filters.table;
	if (filters.outcome) where.outcome = filters.outcome;
	if (filters.from || filters.to) where.createdAt = { ...(filters.from ? { gte: filters.from } : {}), ...(filters.to ? { lte: filters.to } : {}) };
	return where;
}

const NEWEST_FIRST: Prisma.DataAccessRecordOrderByWithRelationInput[] = [{ createdAt: "desc" }, { id: "desc" }];

export type AccessPage = {
	records: AccessRecord[];
	total: number;
	page: number;
	pageSize: number;
	/** What the filters can choose from: agents and tables this environment's records name. */
	agents: { id: string; name: string }[];
	tables: string[];
};

export async function listAccessPage(tenantId: string, query: Pick<AccessQuery, "filters" | "page" | "pageSize">): Promise<AccessPage> {
	const where = accessWhere(tenantId, query.filters);
	const [rows, total, agents, tables] = await Promise.all([
		prisma.dataAccessRecord.findMany({ where, orderBy: NEWEST_FIRST, skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
		prisma.dataAccessRecord.count({ where }),
		prisma.dataAccessRecord.findMany({
			where: { databaseConfigId: tenantId },
			distinct: ["principalId"],
			select: { principalId: true, principalName: true },
			orderBy: { principalId: "asc" },
			take: FACET_MAX,
		}),
		prisma.dataAccessRecord.findMany({
			where: { databaseConfigId: tenantId, tableName: { not: "" } },
			distinct: ["tableName"],
			select: { tableName: true },
			orderBy: { tableName: "asc" },
			take: FACET_MAX,
		}),
	]);
	return {
		records: rows.map(toAccessRecord),
		total,
		page: query.page,
		pageSize: query.pageSize,
		agents: agents.map((a) => ({ id: a.principalId, name: a.principalName || a.principalId })).sort((a, b) => a.name.localeCompare(b.name)),
		tables: tables.map((t) => t.tableName),
	};
}

/** One record of this tenant, or null (another tenant's id reads as missing). */
export async function getAccessRecord(tenantId: string, id: string): Promise<AccessRecordDetail | null> {
	if (!isAccessRecordId(id)) return null;
	const row = await prisma.dataAccessRecord.findFirst({ where: { id, databaseConfigId: tenantId } });
	if (!row) return null;
	const [authorization, user] = await Promise.all([
		row.authorizationId
			? prisma.dataAuthorization.findFirst({ where: { id: row.authorizationId, databaseConfigId: tenantId }, select: { name: true } })
			: Promise.resolve(null),
		row.userId ? prisma.user.findUnique({ where: { id: row.userId }, select: { email: true } }) : Promise.resolve(null),
	]);
	return { ...toAccessRecord(row), authorizationId: row.authorizationId, authorizationName: authorization?.name ?? null, runBy: user?.email ?? null };
}

/** A CSV cell: quoted when it must be, and never read as a formula. */
export function csvCell(value: unknown): string {
	let text = value === null || value === undefined ? "" : String(value);
	if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
	return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const EXPORT_COLUMNS = [
	"id",
	"created_at",
	"agent_id",
	"agent",
	"channel",
	"user_id",
	"authorization_id",
	"purpose",
	"table",
	"fields_clear",
	"fields_masked",
	"fields_denied",
	"filter_fields",
	"aggregate",
	"row_count",
	"outcome",
	"reason",
	"duration_ms",
] as const;

export type AccessExport = { body: string; contentType: string; filename: string; count: number; truncated: boolean };

/** The filtered log as CSV or JSON, newest first, at most ACCESS_EXPORT_MAX records. */
export async function exportAccess(tenantId: string, filters: AccessFilters, format: AccessFormat, now = new Date()): Promise<AccessExport> {
	const rows = await prisma.dataAccessRecord.findMany({
		where: accessWhere(tenantId, filters),
		orderBy: NEWEST_FIRST,
		take: ACCESS_EXPORT_MAX + 1,
		select: {
			id: true,
			createdAt: true,
			principalId: true,
			principalName: true,
			channel: true,
			userId: true,
			authorizationId: true,
			purpose: true,
			tableName: true,
			fieldsClear: true,
			fieldsMasked: true,
			fieldsDenied: true,
			filterFields: true,
			aggregate: true,
			rowCount: true,
			outcome: true,
			reason: true,
			durationMs: true,
		},
	});
	const truncated = rows.length > ACCESS_EXPORT_MAX;
	const kept = rows.slice(0, ACCESS_EXPORT_MAX);
	const records = kept.map((r) => ({
		id: r.id,
		created_at: r.createdAt.toISOString(),
		agent_id: r.principalId,
		agent: r.principalName,
		channel: r.channel,
		user_id: r.userId ?? "",
		authorization_id: r.authorizationId ?? "",
		purpose: r.purpose,
		table: r.tableName,
		fields_clear: r.fieldsClear,
		fields_masked: r.fieldsMasked,
		fields_denied: r.fieldsDenied,
		filter_fields: r.filterFields,
		aggregate: r.aggregate,
		row_count: r.rowCount,
		outcome: r.outcome,
		reason: r.reason,
		duration_ms: r.durationMs,
	}));
	const stamp = now.toISOString().slice(0, 10);
	if (format === "json") {
		const body = JSON.stringify(
			{
				exportedAt: now.toISOString(),
				filters: {
					agentId: filters.agentId ?? null,
					table: filters.table ?? null,
					outcome: filters.outcome ?? null,
					from: filters.from?.toISOString() ?? null,
					to: filters.to?.toISOString() ?? null,
				},
				count: records.length,
				truncated,
				maxRecords: ACCESS_EXPORT_MAX,
				records,
			},
			null,
			2
		);
		return { body, contentType: "application/json; charset=utf-8", filename: `shield360-data-access_${stamp}.json`, count: records.length, truncated };
	}
	const lines = [EXPORT_COLUMNS.join(",")];
	for (const r of records) {
		lines.push(EXPORT_COLUMNS.map((c) => csvCell(Array.isArray(r[c]) ? (r[c] as string[]).join(" ") : r[c])).join(","));
	}
	return { body: `${lines.join("\n")}\n`, contentType: "text/csv; charset=utf-8", filename: `shield360-data-access_${stamp}.csv`, count: records.length, truncated };
}
