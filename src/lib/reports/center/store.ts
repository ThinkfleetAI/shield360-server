import type { Prisma } from "@prisma/client";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { managedProvider } from "@/lib/managed/providers";
import type { ReportModel } from "@/lib/platform/governance/evidence-package/report-model";
import type { ReportTarget } from "@/lib/reports/ai-spend-risk/gather";
import { ScheduleError } from "@/lib/reports/ai-spend-risk/schedule";
import { REPORT_TYPES, type ReportRow, type ReportType } from "./types";

// SHIELD: the report center — the history of generated reports, per
// environment. A report is stored as drawn (its model), so viewing or
// downloading it again shows what it said when it was generated. Every read
// is scoped by organisation and environment; an id from another environment
// is not found. A report that names people is listed to a reader who may not
// see them, but cannot be opened by them.

/** Reports kept per environment; older ones are removed as new ones arrive. */
export const MAX_HISTORY = 200;
/** Rows the history lists. */
export const HISTORY_ROWS = 50;
/** The largest model stored. */
export const MAX_MODEL_BYTES = 2 * 1024 * 1024;

export type NewReport = {
	type: ReportType;
	scope: Record<string, unknown>;
	title: string;
	model: ReportModel;
	named: boolean;
	trigger: "on_demand" | "cve_impact";
	generatedByUserId: string | null;
	onBehalfOf: string | null;
};

export type StoredReport = { id: string; type: ReportType; title: string; named: boolean; createdAt: Date; model: ReportModel; scope: Record<string, unknown> };

export async function saveReport(target: ReportTarget, report: NewReport, now = new Date()): Promise<{ id: string; createdAt: Date }> {
	const json = JSON.stringify(report.model);
	if (Buffer.byteLength(json, "utf8") > MAX_MODEL_BYTES) throw new ScheduleError(getMessage().EVIDENCE_TOO_LARGE, 413);
	const row = await prisma.generatedReport.create({
		data: {
			organisationId: target.organisationId,
			projectId: target.projectId,
			databaseConfigId: target.databaseConfigId,
			type: report.type,
			scope: report.scope as Prisma.InputJsonValue,
			title: report.title.slice(0, 300),
			model: JSON.parse(json) as Prisma.InputJsonValue,
			named: report.named,
			trigger: report.trigger,
			generatedByUserId: report.generatedByUserId,
			onBehalfOf: report.onBehalfOf,
			createdAt: now,
		},
		select: { id: true, createdAt: true },
	});
	const old = await prisma.generatedReport.findMany({
		where: { databaseConfigId: target.databaseConfigId },
		orderBy: { createdAt: "desc" },
		skip: MAX_HISTORY,
		take: 100,
		select: { id: true },
	});
	if (old.length) await prisma.generatedReport.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
	return row;
}

const scopeOf = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const typeOf = (value: string): ReportType => ((REPORT_TYPES as readonly string[]).includes(value) ? (value as ReportType) : "security_posture");

/** The environment's latest reports, newest first, without their content. */
export async function listReports(target: ReportTarget, viewer: { showPeople: boolean }, limit = HISTORY_ROWS): Promise<ReportRow[]> {
	const m = getMessage();
	const rows = await prisma.generatedReport.findMany({
		where: { organisationId: target.organisationId, databaseConfigId: target.databaseConfigId },
		orderBy: { createdAt: "desc" },
		take: Math.min(Math.max(1, limit), HISTORY_ROWS),
		select: { id: true, type: true, title: true, scope: true, trigger: true, named: true, generatedByUserId: true, onBehalfOf: true, createdAt: true },
	});
	const userIds = Array.from(new Set(rows.map((r) => r.generatedByUserId).filter((id): id is string => !!id)));
	const users = userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } }) : [];
	const names = new Map(users.map((u) => [u.id, u.name || u.email || ""]));
	return rows.map((r) => {
		const provider = r.onBehalfOf?.startsWith("provider:") ? managedProvider(r.onBehalfOf.slice("provider:".length))?.name ?? null : null;
		const by = r.generatedByUserId ? names.get(r.generatedByUserId) || m.FINDING_PERSON_UNRESOLVED : m.RC_GENERATED_BY_SYSTEM;
		return {
			id: r.id,
			type: typeOf(r.type),
			title: r.title,
			scope: scopeOf(r.scope),
			trigger: r.trigger === "cve_impact" ? "cve_impact" : "on_demand",
			named: r.named,
			generatedBy: provider ? m.RC_GENERATED_BY_PROVIDER(by, provider) : by,
			createdAt: new Date(r.createdAt).toISOString(),
			canView: !r.named || viewer.showPeople,
		};
	});
}

/** One stored report of the environment, or why not: 404 when it is not this environment's, 403 when it names people the reader may not see. */
export async function readReport(target: ReportTarget, id: string, viewer: { showPeople: boolean }): Promise<StoredReport> {
	const m = getMessage();
	const row = await prisma.generatedReport.findFirst({
		where: { id, organisationId: target.organisationId, databaseConfigId: target.databaseConfigId },
		select: { id: true, type: true, title: true, named: true, createdAt: true, model: true, scope: true },
	});
	if (!row) throw new ScheduleError(m.RC_NOT_FOUND, 404);
	if (row.named && !viewer.showPeople) throw new ScheduleError(m.RC_NAMED_FORBIDDEN, 403);
	return { id: row.id, type: typeOf(row.type), title: row.title, named: row.named, createdAt: new Date(row.createdAt), model: row.model as unknown as ReportModel, scope: scopeOf(row.scope) };
}

/** The file name a stored report downloads as. */
export function storedFileName(report: Pick<StoredReport, "type" | "createdAt" | "id">, format: "pdf" | "html"): string {
	return `shield360-${report.type.replace(/_/g, "-")}_${report.createdAt.toISOString().slice(0, 10)}_${report.id.slice(-8)}.${format}`;
}
