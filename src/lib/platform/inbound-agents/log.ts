import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { csvCell } from "@/lib/platform/data-gateway/access-log";
import {
	ASSURANCE_LEVELS,
	INBOUND_DECISIONS,
	INBOUND_LIMITS,
	INBOUND_STATUSES,
	type Assurance,
	type InboundDecisionRow,
	type InboundDecisionValue,
	type InboundStatus,
	type InboundSummary,
	type OperatorSeen,
} from "./types";

// SHIELD: inbound agents — the inbound decision log: filters, pages, the
// operators seen, the export, the evidence counts and retention. Always one
// environment (the caller's own), never a query field. A row holds names,
// ids, codes and scopes only, so nothing read here can carry a passport, a
// header or a body: there is none to carry.

export const INBOUND_FORMATS = ["csv", "json"] as const;
export type InboundFormat = (typeof INBOUND_FORMATS)[number];

const IDENT = /^[A-Za-z0-9_.:@-]{1,128}$/;
const PAGE_MAX = 10_000;
const FACET_MAX = 200;
const DAY_MS = 86_400_000;

export type InboundFilters = { status?: InboundStatus; decision?: InboundDecisionValue; assurance?: Assurance; operatorId?: string; agentId?: string; from?: Date; to?: Date };
export type InboundQuery = { filters: InboundFilters; page: number; pageSize: number; format: InboundFormat };

function whole(value: string, min: number, max: number): number | null {
	if (!/^\d{1,6}$/.test(value)) return null;
	const n = Number(value);
	return n >= min && n <= max ? n : null;
}

/** Reads the log's filters, page and format from a query string; null when any is malformed. */
export function parseInboundQuery(params: URLSearchParams): InboundQuery | null {
	const get = (key: string) => (params.get(key) ?? "").trim();
	const filters: InboundFilters = {};
	const status = get("status");
	if (status) {
		if (!(INBOUND_STATUSES as readonly string[]).includes(status)) return null;
		filters.status = status as InboundStatus;
	}
	const decision = get("decision");
	if (decision) {
		if (!(INBOUND_DECISIONS as readonly string[]).includes(decision)) return null;
		filters.decision = decision as InboundDecisionValue;
	}
	const assurance = get("assurance");
	if (assurance) {
		if (!(ASSURANCE_LEVELS as readonly string[]).includes(assurance)) return null;
		filters.assurance = assurance as Assurance;
	}
	for (const [key, field] of [
		["operator", "operatorId"],
		["agent", "agentId"],
	] as const) {
		const v = get(key);
		if (!v) continue;
		if (!IDENT.test(v)) return null;
		filters[field] = v;
	}
	for (const key of ["from", "to"] as const) {
		const raw = get(key);
		if (!raw) continue;
		const d = raw.length <= 40 ? new Date(raw) : null;
		if (!d || Number.isNaN(d.getTime())) return null;
		filters[key] = d;
	}
	if (filters.from && filters.to && filters.from > filters.to) return null;
	const page = get("page") ? whole(get("page"), 1, PAGE_MAX) : 1;
	const pageSize = get("pageSize") ? whole(get("pageSize"), 1, INBOUND_LIMITS.pageSizeMax) : INBOUND_LIMITS.pageSize;
	const format = get("format") || "csv";
	if (page === null || pageSize === null || !(INBOUND_FORMATS as readonly string[]).includes(format)) return null;
	return { filters, page, pageSize, format: format as InboundFormat };
}

export function inboundWhere(tenantId: string, filters: InboundFilters): Prisma.InboundAgentDecisionWhereInput {
	const where: Prisma.InboundAgentDecisionWhereInput = { databaseConfigId: tenantId };
	if (filters.status) where.status = filters.status;
	if (filters.decision) where.decision = filters.decision;
	if (filters.assurance) where.assurance = filters.assurance;
	if (filters.operatorId) where.operatorId = filters.operatorId;
	if (filters.agentId) where.agentId = filters.agentId;
	if (filters.from || filters.to) where.checkedAt = { ...(filters.from ? { gte: filters.from } : {}), ...(filters.to ? { lte: filters.to } : {}) };
	return where;
}

const NEWEST_FIRST: Prisma.InboundAgentDecisionOrderByWithRelationInput[] = [{ checkedAt: "desc" }, { id: "desc" }];

type Row = Omit<InboundDecisionRow, "checkedAt" | "expiresAt" | "mandateExpiresAt" | "agentReviewedAt" | "agentEnrolledAt"> & {
	checkedAt: Date;
	expiresAt: Date | null;
	mandateExpiresAt: Date | null;
	agentReviewedAt: Date | null;
	agentEnrolledAt: Date | null;
};
const isoOrNull = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function toInboundRow(r: Row): InboundDecisionRow {
	return {
		id: r.id,
		checkedAt: r.checkedAt.toISOString(),
		status: r.status,
		decision: r.decision,
		blocked: r.blocked,
		reason: r.reason,
		agentId: r.agentId,
		agentName: r.agentName,
		operatorId: r.operatorId,
		operatorName: r.operatorName,
		operatorDomain: r.operatorDomain,
		onBehalfOfId: r.onBehalfOfId,
		onBehalfOfDomain: r.onBehalfOfDomain,
		assurance: r.assurance ?? "",
		mandateId: r.mandateId ?? "",
		mandateExpiresAt: isoOrNull(r.mandateExpiresAt),
		agentStatus: r.agentStatus ?? "",
		agentEnvironment: r.agentEnvironment ?? "",
		agentRisk: r.agentRisk ?? "",
		agentOwnerDomain: r.agentOwnerDomain ?? "",
		agentReviewedAt: isoOrNull(r.agentReviewedAt),
		agentEnrolledAt: isoOrNull(r.agentEnrolledAt),
		scopes: r.scopes ?? [],
		issuer: r.issuer,
		passportId: r.passportId,
		via: r.via ?? "",
		signatureAgent: r.signatureAgent ?? "",
		signatureKeyId: r.signatureKeyId ?? "",
		expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
		route: r.route,
		method: r.method,
		receiver: r.receiver,
	};
}

export type InboundPage = {
	records: InboundDecisionRow[];
	total: number;
	page: number;
	pageSize: number;
	/** What the filters can choose from: the operators and agents this environment's log names. */
	operators: { id: string; name: string }[];
	agents: { id: string; name: string }[];
};

/** One choice per id (a renamed agent or operator appears once), by name. */
function facet(pairs: [string, string][]): { id: string; name: string }[] {
	const byId = new Map<string, string>();
	for (const [id, name] of pairs) if (!byId.get(id)) byId.set(id, name || id);
	return Array.from(byId, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

export async function listInboundPage(tenantId: string, query: Pick<InboundQuery, "filters" | "page" | "pageSize">): Promise<InboundPage> {
	const where = inboundWhere(tenantId, query.filters);
	const [rows, total, operators, agents] = await Promise.all([
		prisma.inboundAgentDecision.findMany({ where, orderBy: NEWEST_FIRST, skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
		prisma.inboundAgentDecision.count({ where }),
		// Grouped in the database: a facet never loads the log's rows.
		prisma.inboundAgentDecision.groupBy({
			by: ["operatorId", "operatorName"],
			where: { databaseConfigId: tenantId, operatorId: { not: "" } },
			orderBy: [{ operatorId: "asc" }, { operatorName: "asc" }],
			take: FACET_MAX,
		}),
		prisma.inboundAgentDecision.groupBy({
			by: ["agentId", "agentName"],
			where: { databaseConfigId: tenantId, agentId: { not: "" } },
			orderBy: [{ agentId: "asc" }, { agentName: "asc" }],
			take: FACET_MAX,
		}),
	]);
	return {
		records: rows.map((r) => toInboundRow(r as unknown as Row)),
		total,
		page: query.page,
		pageSize: query.pageSize,
		operators: facet(operators.map((o) => [o.operatorId, o.operatorName])),
		agents: facet(agents.map((a) => [a.agentId, a.agentName])),
	};
}

const countOf = (g: { _count?: unknown }) => (g._count as { _all?: number } | undefined)?._all ?? 0;

/** Counts by status, decision and block in [since, until). */
export async function inboundSummary(tenantId: string, since: Date, until?: Date): Promise<InboundSummary> {
	const groups = await prisma.inboundAgentDecision.groupBy({
		by: ["status", "decision", "blocked"],
		where: { databaseConfigId: tenantId, checkedAt: { gte: since, ...(until ? { lt: until } : {}) } },
		_count: { _all: true },
	});
	const out: InboundSummary = { total: 0, verified: 0, absent: 0, invalid: 0, denied: 0, blocked: 0 };
	for (const g of groups) {
		const n = countOf(g);
		out.total += n;
		if (g.status === "verified" || g.status === "absent" || g.status === "invalid") out[g.status] += n;
		if (g.decision === "deny") out.denied += n;
		if (g.blocked) out.blocked += n;
	}
	return out;
}

/** The operators whose agents called in [since, until): checks, denials and when last seen, most recent first. */
export async function operatorsSeen(tenantId: string, since: Date, until?: Date, limit = FACET_MAX): Promise<OperatorSeen[]> {
	const groups = await prisma.inboundAgentDecision.groupBy({
		by: ["operatorId", "operatorName", "operatorDomain", "decision", "assurance"],
		where: { databaseConfigId: tenantId, operatorId: { not: "" }, checkedAt: { gte: since, ...(until ? { lt: until } : {}) } },
		_count: { _all: true },
		_max: { checkedAt: true },
	});
	const byId = new Map<string, OperatorSeen & { last: number }>();
	for (const g of groups) {
		const last = (g._max as { checkedAt?: Date | null } | undefined)?.checkedAt?.getTime() ?? 0;
		const n = countOf(g);
		const level = (ASSURANCE_LEVELS as readonly string[]).includes(g.assurance) ? (g.assurance as Assurance) : null;
		const seen = byId.get(g.operatorId);
		if (!seen) {
			const assurance: Record<Assurance, number> = { unverified: 0, named: 0, delegated: 0 };
			if (level) assurance[level] += n;
			byId.set(g.operatorId, { id: g.operatorId, name: g.operatorName, domain: g.operatorDomain, checks: n, denied: g.decision === "deny" ? n : 0, assurance, lastSeenAt: "", last });
			continue;
		}
		seen.checks += n;
		if (level) seen.assurance[level] += n;
		if (g.decision === "deny") seen.denied += n;
		// The name and domain the operator was last seen with.
		if (last > seen.last) Object.assign(seen, { last, name: g.operatorName, domain: g.operatorDomain });
	}
	return Array.from(byId.values())
		.sort((a, b) => b.last - a.last)
		.slice(0, limit)
		.map(({ last, ...o }) => ({ ...o, lastSeenAt: new Date(last).toISOString() }));
}

export const summaryWindowStart = (now = new Date()) => new Date(now.getTime() - INBOUND_LIMITS.summaryDays * DAY_MS);

const EXPORT_COLUMNS = [
	"id",
	"checked_at",
	"status",
	"decision",
	"blocked",
	"reason",
	"agent_id",
	"agent",
	"operator_id",
	"operator",
	"operator_domain",
	"on_behalf_of_id",
	"on_behalf_of_domain",
	"scopes",
	"assurance",
	"mandate_id",
	"mandate_expires_at",
	"agent_status",
	"agent_environment",
	"agent_risk",
	"agent_owner_domain",
	"agent_reviewed_at",
	"agent_enrolled_at",
	"issuer",
	"passport_id",
	"via",
	"signature_agent",
	"signature_key_id",
	"expires_at",
	"method",
	"route",
	"receiver",
] as const;

export type InboundExport = { body: string; contentType: string; filename: string; count: number; truncated: boolean };

/** The filtered log as CSV or JSON, newest first, at most INBOUND_LIMITS.exportRecords records. */
export async function exportInbound(tenantId: string, filters: InboundFilters, format: InboundFormat, now = new Date()): Promise<InboundExport> {
	const max = INBOUND_LIMITS.exportRecords;
	const rows = await prisma.inboundAgentDecision.findMany({ where: inboundWhere(tenantId, filters), orderBy: NEWEST_FIRST, take: max + 1 });
	const truncated = rows.length > max;
	const records = rows.slice(0, max).map((raw) => {
		const r = toInboundRow(raw as unknown as Row);
		return {
			id: r.id,
			checked_at: r.checkedAt,
			status: r.status,
			decision: r.decision,
			blocked: r.blocked,
			reason: r.reason,
			agent_id: r.agentId,
			agent: r.agentName,
			operator_id: r.operatorId,
			operator: r.operatorName,
			operator_domain: r.operatorDomain,
			on_behalf_of_id: r.onBehalfOfId,
			on_behalf_of_domain: r.onBehalfOfDomain,
			scopes: r.scopes,
			assurance: r.assurance,
			mandate_id: r.mandateId,
			mandate_expires_at: r.mandateExpiresAt ?? "",
			agent_status: r.agentStatus,
			agent_environment: r.agentEnvironment,
			agent_risk: r.agentRisk,
			agent_owner_domain: r.agentOwnerDomain,
			agent_reviewed_at: r.agentReviewedAt ?? "",
			agent_enrolled_at: r.agentEnrolledAt ?? "",
			issuer: r.issuer,
			passport_id: r.passportId,
			via: r.via,
			signature_agent: r.signatureAgent,
			signature_key_id: r.signatureKeyId,
			expires_at: r.expiresAt ?? "",
			method: r.method,
			route: r.route,
			receiver: r.receiver,
		};
	});
	const stamp = now.toISOString().slice(0, 10);
	if (format === "json") {
		const body = JSON.stringify(
			{
				exportedAt: now.toISOString(),
				filters: {
					status: filters.status ?? null,
					decision: filters.decision ?? null,
					assurance: filters.assurance ?? null,
					operatorId: filters.operatorId ?? null,
					agentId: filters.agentId ?? null,
					from: filters.from?.toISOString() ?? null,
					to: filters.to?.toISOString() ?? null,
				},
				count: records.length,
				truncated,
				maxRecords: max,
				records,
			},
			null,
			2
		);
		return { body, contentType: "application/json; charset=utf-8", filename: `shield360-inbound-agents_${stamp}.json`, count: records.length, truncated };
	}
	const lines = [EXPORT_COLUMNS.join(",")];
	for (const r of records) lines.push(EXPORT_COLUMNS.map((c) => csvCell(Array.isArray(r[c]) ? (r[c] as string[]).join(" ") : r[c])).join(","));
	return { body: `${lines.join("\n")}\n`, contentType: "text/csv; charset=utf-8", filename: `shield360-inbound-agents_${stamp}.csv`, count: records.length, truncated };
}

/** Deletes inbound decisions past the retention, in every environment. Run by the daily job. */
export async function pruneInboundDecisions(now = new Date()): Promise<number> {
	const { count } = await prisma.inboundAgentDecision.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - INBOUND_LIMITS.retentionDays * DAY_MS) } } });
	return count;
}

export type InboundEvidence = { decisions: number; denied: number; blocked: number; operators: number };

/** The period's inbound checks, for the agents.authorized control and the evidence package. */
export async function inboundEvidence(tenantId: string, window: { start: Date; end: Date }): Promise<InboundEvidence> {
	const [summary, operators] = await Promise.all([
		inboundSummary(tenantId, window.start, window.end),
		prisma.inboundAgentDecision.groupBy({
			by: ["operatorId"],
			where: { databaseConfigId: tenantId, operatorId: { not: "" }, checkedAt: { gte: window.start, lt: window.end } },
		}),
	]);
	return { decisions: summary.total, denied: summary.denied, blocked: summary.blocked, operators: operators.length };
}
