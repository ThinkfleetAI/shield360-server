import { jsonSchema, tool, type Tool } from "ai";
import prisma from "@/lib/prisma";
import { getChatTools } from "@/lib/platform/chat/tools";
import { scrub, type Pseudonymiser } from "../privacy";
import { CONTEXT_MAX_HOURS } from "./context";
import { MAX_WINDOW_HOURS, appLogQueries, toAppHealthSummary, toAppLogSummary, validAppName } from "./telemetry";

// The tools an investigation may call. Read-only and aggregate:
//
//   get_alert_history    this alert's earlier occurrences and how often its
//                        kind fired over the last week, by day
//   get_related_alerts   other alerts in the organisation (the alert's project
//                        when it has one) around the time it fired
//   get_spend_report     Rex's own tool: spend for a window, totals and a
//                        breakdown; a breakdown by user or machine is aliased
//   get_app_health       SHIELD: the alert's app (or one named): requests, error
//                        rate and p95 in the hour around the alert against the
//                        hour before, its worst operations and dependencies
//   get_app_logs         SHIELD: the app's log and error counts around the
//                        alert and its most frequent warning and error
//                        templates, values masked (telemetry.ts)
//   get_recent_changes   SHIELD: flag changes, settings changes and new
//                        releases before the alert (context.ts)
//   get_behavior_findings SHIELD: the behavior engine's anomalies overlapping
//                        the alert
//   get_error_issues     SHIELD: error groups seen around the alert; their
//                        messages only when the organization keeps free text
//
// Rex's other tools are not offered: most change things (rules, prompts,
// secrets, memories), and the telemetry reader returns request contents.
// Every result is scrubbed here and again by the analyst service.

export type InvestigationToolContext = {
	organisationId: string;
	projectId: string | null;
	databaseConfigId: string;
	alert: { id: string; kind: string; dedupeKey: string; firedAt: Date };
	/** SHIELD: the app the alert names (attributes.app / service), when it names one. */
	app?: string | null;
	/** SHIELD: the organization keeps free text (Data retention), so error messages may be read. */
	contentAllowed?: boolean;
	/** Counts of what the tools saw, for the finding's evidence. */
	seen: { relatedAlerts: number; earlierOccurrences: number; telemetryReads?: number; changes?: number; behaviorFindings?: number; errorIssues?: number };
};

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const object = (properties: Record<string, unknown>) => jsonSchema({ type: "object" as const, properties }) as any;

function hoursParam(value: unknown, fallback: number, max: number) {
	const n = Number(value);
	return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), max) : fallback;
}

export function investigationTools(ctx: InvestigationToolContext, p: Pseudonymiser): Record<string, Tool> {
	const rex = getChatTools("analyst", ctx.databaseConfigId) as Record<string, Tool>;
	const spend = rex.get_spend_report as (Tool & { execute?: (input: any, options: any) => Promise<unknown> }) | undefined;

	const tools: Record<string, Tool> = {
		get_alert_history: tool<any, any>({
			description:
				"This alert's earlier occurrences (same dedupe key) over the last 30 days, and how many alerts of the same kind fired in the organization on each of the last 7 days.",
			inputSchema: object({}),
			execute: async () => {
				const since = new Date(ctx.alert.firedAt.getTime() - 30 * DAY_MS);
				const [earlier, sameKind] = await Promise.all([
					prisma.alertEvent.findMany({
						where: { organisationId: ctx.organisationId, dedupeKey: ctx.alert.dedupeKey, id: { not: ctx.alert.id }, firedAt: { gte: since } },
						select: { firedAt: true, resolvedAt: true, occurrences: true, severity: true },
						orderBy: { firedAt: "desc" },
						take: 20,
					}),
					prisma.alertEvent.findMany({
						where: {
							organisationId: ctx.organisationId,
							kind: ctx.alert.kind,
							firedAt: { gte: new Date(ctx.alert.firedAt.getTime() - 7 * DAY_MS) },
						},
						select: { firedAt: true },
						take: 2_000,
					}),
				]);
				ctx.seen.earlierOccurrences = earlier.length;
				const byDay = new Map<string, number>();
				for (const row of sameKind) {
					const day = row.firedAt.toISOString().slice(0, 10);
					byDay.set(day, (byDay.get(day) ?? 0) + 1);
				}
				return scrub(
					{
						success: true,
						earlierOccurrences: earlier.map((e) => ({
							firedAt: e.firedAt,
							resolvedAt: e.resolvedAt,
							occurrences: e.occurrences,
							severity: e.severity,
						})),
						sameKindByDay: Array.from(byDay.entries())
							.sort(([a], [b]) => a.localeCompare(b))
							.map(([day, alerts]) => ({ day, alerts })),
					},
					p
				);
			},
		}),

		get_related_alerts: tool<any, any>({
			description:
				"Other alerts in the organization (in this alert's project when it has one) that fired within a window around this alert. Returns kind, severity, title, times and occurrences.",
			inputSchema: object({
				hours: { type: "number", description: "Hours either side of when this alert fired. Defaults to 24, at most 168." },
			}),
			execute: async (params: any) => {
				const hours = hoursParam(params?.hours, 24, 168);
				const from = new Date(ctx.alert.firedAt.getTime() - hours * HOUR_MS);
				const to = new Date(ctx.alert.firedAt.getTime() + hours * HOUR_MS);
				const rows = await prisma.alertEvent.findMany({
					where: {
						organisationId: ctx.organisationId,
						...(ctx.projectId ? { OR: [{ projectId: ctx.projectId }, { projectId: null }] } : {}),
						id: { not: ctx.alert.id },
						firedAt: { gte: from, lte: to },
					},
					select: { kind: true, severity: true, title: true, status: true, firedAt: true, occurrences: true, attributes: true },
					orderBy: { firedAt: "desc" },
					take: 30,
				});
				ctx.seen.relatedAlerts = rows.length;
				return scrub({ success: true, window: { from, to }, alerts: rows }, p);
			},
		}),
	};

	// SHIELD: the app's own telemetry, aggregate and masked. Offered for every alert; without an app
	// named by the alert the model must name one (a service it saw in the alert or related alerts).
	const appParam = { app: { type: "string", description: "The app (service.name). Defaults to the app this alert names." } };
	const appOf = (params: any) => validAppName(params?.app) ?? ctx.app ?? null;
	tools.get_app_health = tool<any, any>({
		description:
			"An app's requests, error rate and p95 latency in the hour around when this alert fired, against the hour before, with the operations and the databases or external hosts that failed or slowed the most. Aggregates only.",
		inputSchema: object(appParam),
		execute: async (params: any) => {
			const app = appOf(params);
			if (!app) return { success: false, error: "Name the app (service.name) to read." };
			const { serviceDetail } = await import("@/lib/apm/read");
			const aroundTo = new Date(ctx.alert.firedAt.getTime() + 15 * 60_000);
			const beforeTo = new Date(aroundTo.getTime() - HOUR_MS);
			const [around, before] = await Promise.all([serviceDetail(ctx.databaseConfigId, app, "1h", aroundTo, { extras: false }), serviceDetail(ctx.databaseConfigId, app, "1h", beforeTo, { extras: false })]);
			ctx.seen.telemetryReads = (ctx.seen.telemetryReads ?? 0) + 1;
			const summary = toAppHealthSummary(app, around, before, { aroundFrom: beforeTo, aroundTo, beforeFrom: new Date(beforeTo.getTime() - HOUR_MS), beforeTo });
			return scrub({ success: true, ...summary }, p);
		},
	});
	tools.get_app_logs = tool<any, any>({
		description:
			"An app's log volume, error and warning counts from some hours before this alert fired to 15 minutes after, and its most frequent warning and error log templates with their counts and first and last times. Values in templates are masked (<num>, <id>, <email>, ...).",
		inputSchema: object({
			...appParam,
			hours: { type: "number", description: `Hours before the alert to start from. Defaults to 1, at most ${MAX_WINDOW_HOURS}.` },
		}),
		execute: async (params: any) => {
			const app = appOf(params);
			if (!app) return { success: false, error: "Name the app (service.name) to read." };
			const hours = hoursParam(params?.hours, 1, MAX_WINDOW_HOURS);
			const from = new Date(ctx.alert.firedAt.getTime() - hours * HOUR_MS);
			const to = new Date(ctx.alert.firedAt.getTime() + 15 * 60_000);
			const { liveTenantIO } = await import("@/lib/behavior/clickhouse");
			const io = await liveTenantIO(ctx.databaseConfigId, AbortSignal.timeout(30_000), 2);
			const q = appLogQueries(app, from, to);
			const [counts, templates] = await Promise.all([io.read(q.counts.sql, q.counts.params), io.read(q.templates.sql, q.templates.params)]);
			ctx.seen.telemetryReads = (ctx.seen.telemetryReads ?? 0) + 1;
			return scrub({ success: true, ...toAppLogSummary(app, from, to, counts, templates) }, p);
		},
	});

	// SHIELD: correlated context — changes, behavior anomalies and error groups around the alert.
	const scope = { organisationId: ctx.organisationId, projectId: ctx.projectId, databaseConfigId: ctx.databaseConfigId, firedAt: ctx.alert.firedAt };
	const contextParams = {
		app: { type: "string", description: "The app (service.name). Defaults to the app this alert names; leave empty for every app." },
		hours: { type: "number", description: `Hours before the alert to start from. Defaults to 2, at most ${CONTEXT_MAX_HOURS}.` },
	};
	tools.get_recent_changes = tool<any, any>({
		description:
			"Feature flag changes, settings changes and new releases (deploys) in the environment from some hours before this alert to 15 minutes after, newest first, each with minutes before the alert. Changes naming another app are left out when an app is given.",
		inputSchema: object(contextParams),
		execute: async (params: any) => {
			const { recentChanges } = await import("./context");
			const result = await recentChanges(scope, appOf(params), hoursParam(params?.hours, 2, CONTEXT_MAX_HOURS));
			ctx.seen.changes = (ctx.seen.changes ?? 0) + result.changes.length;
			return scrub({ success: true, ...result }, p);
		},
	});
	tools.get_behavior_findings = tool<any, any>({
		description:
			"The behavior engine's findings (spikes, drops, drift, predicted breaches, new error log patterns) that overlap the hours before this alert, with the change each was linked to, if any.",
		inputSchema: object(contextParams),
		execute: async (params: any) => {
			const { behaviorFindingsNear } = await import("./context");
			const result = await behaviorFindingsNear(scope, appOf(params), hoursParam(params?.hours, 2, CONTEXT_MAX_HOURS));
			ctx.seen.behaviorFindings = (ctx.seen.behaviorFindings ?? 0) + result.findings.length;
			return scrub({ success: true, ...result }, p);
		},
	});
	tools.get_error_issues = tool<any, any>({
		description:
			"Error groups (exception type, top code frame, count, first and last seen, releases, whether new in the window) seen in the hours before this alert, with a trace id of the latest occurrence. Messages are included only when the organization keeps free text.",
		inputSchema: object(contextParams),
		execute: async (params: any) => {
			const { errorIssuesNear } = await import("./context");
			const result = await errorIssuesNear(scope, appOf(params), hoursParam(params?.hours, 2, CONTEXT_MAX_HOURS), ctx.contentAllowed === true);
			ctx.seen.errorIssues = (ctx.seen.errorIssues ?? 0) + result.issues.length;
			return scrub({ success: true, ...result }, p);
		},
	});

	if (spend?.execute) {
		tools.get_spend_report = tool<any, any>({
			description: (spend as { description?: string }).description || "Spend for a time window, with totals and an optional breakdown.",
			inputSchema: (spend as { inputSchema?: unknown }).inputSchema as any,
			execute: async (params: any, options: any) => {
				const dimension = params?.dimension;
				const result = await spend.execute!(params, options);
				return scrub(result, p, { labelType: dimension === "user" ? "person" : dimension === "machine" ? "machine" : undefined });
			},
		});
	}
	return tools;
}
