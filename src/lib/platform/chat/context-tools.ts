import { tool, jsonSchema, type Tool } from "ai";
import { allows } from "@/lib/rbac/permissions";
import type { AlertScope } from "@/lib/alerts/scope";
import { PROBLEM_ID } from "@/lib/problems/shared";
import { isSloId } from "@/lib/slo/shared";
import { isSecurityEventId, isSecurityEventSource } from "@/lib/security/event-replay/shared";
import { consoleLog } from "@/utils/log";

// SHIELD: Rex panel — the reads behind "what I have open": a problem, an SLO,
// a log line and a security event, each by id. The browser sends ids only;
// these fetch the details on the server, in the caller's own scope (their
// organization, project and database config, resolved from the session) and
// only with the permission the item's own page needs. What comes back is
// structure and metadata: a log's body and an event's captured content only
// where the environment's content policy already allows content.

export type ContextToolAccess = {
	/** The caller's scope, from alertScope(request): never from the request body. */
	scope: AlertScope;
	permissions: Iterable<string>;
	/** The environment's content policy allows content (rex-panel-gate.ts rexContentAllowed). */
	contentAllowed: boolean;
	environment?: string;
};

const refused = (what: string) => ({ success: false, error: `Your role does not allow reading ${what}.` });
const notFound = (what: string) => ({ success: false, error: `No ${what} with that id in this project.` });

/** An error's status, if it is one of the stores' own (AlertError). Its text is never passed on. */
const statusOf = (err: unknown) => (err && typeof err === "object" && "status" in err ? Number((err as { status?: unknown }).status) : 0);

function failure(what: string, err: unknown) {
	if (statusOf(err) === 404) return notFound(what);
	consoleLog(`Rex context tool failed (${what}): ${err instanceof Error ? err.name : "error"}`);
	return { success: false, error: `Could not read the ${what}.` };
}

const LOG_ROW_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const TRACE_ID = /^[0-9a-f]{32}$/i;
const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._:/@+-]{0,127}$/;
const iso = (v: unknown) => {
	if (typeof v !== "string" || !v) return undefined;
	const d = new Date(v);
	return Number.isNaN(d.getTime()) ? undefined : d;
};

/** A log row's metadata, with its body only where content is allowed. */
export function logLineView(record: Record<string, unknown>, contentAllowed: boolean) {
	const attrs = (value: unknown) => {
		if (!value) return {};
		if (typeof value === "string") {
			try {
				const parsed = JSON.parse(value);
				return parsed && typeof parsed === "object" ? parsed : {};
			} catch {
				return {};
			}
		}
		return typeof value === "object" ? (value as Record<string, unknown>) : {};
	};
	const logAttrs = attrs(record.LogAttributes);
	const resourceAttrs = attrs(record.ResourceAttributes);
	const body = typeof record.Body === "string" ? record.Body : record.Body === undefined || record.Body === null ? "" : JSON.stringify(record.Body);
	return {
		timestamp: record.Timestamp ?? null,
		severity: record.SeverityText ?? null,
		severityNumber: record.SeverityNumber ?? null,
		service: record.ServiceName ?? null,
		traceId: record.TraceId || null,
		spanId: record.SpanId || null,
		...(contentAllowed
			? { body, attributes: logAttrs, resource: resourceAttrs }
			: {
					bodyWithheld: true,
					bodyLength: body.length,
					attributeKeys: Object.keys(logAttrs).sort().slice(0, 100),
					resourceKeys: Object.keys(resourceAttrs).sort().slice(0, 100),
				}),
	};
}

export function getContextTools(access: ContextToolAccess): Record<string, Tool> {
	const { scope, contentAllowed } = access;
	const grants = Array.from(access.permissions);
	const may = (key: string) => allows(grants, key);

	return {
		get_problem: tool<any, any>({
			description: "Read one problem by id: its root cause (chosen by a fixed rule), evidence, blast radius and signals, in the current project.",
			inputSchema: jsonSchema({ type: "object" as const, properties: { problem_id: { type: "string" } }, required: ["problem_id"] }) as any,
			execute: async (params: any) => {
				if (!may("observability.read")) return refused("problems");
				const id = String(params?.problem_id ?? "");
				if (!PROBLEM_ID.test(id)) return notFound("problem");
				try {
					const [{ problemDetail }, { problemBrief }] = await Promise.all([import("@/lib/problems/store"), import("@/lib/problems/rex")]);
					const view = await problemDetail(scope, id);
					return { success: true, problem: { id: view.id, ...problemBrief(view) } };
				} catch (err) {
					return failure("problem", err);
				}
			},
		}),

		get_slo: tool<any, any>({
			description: "Read one service level objective by id: its target, window, current SLI, error budget, burn rates and the burn-rate alerts that fired, in the current project.",
			inputSchema: jsonSchema({ type: "object" as const, properties: { slo_id: { type: "string" } }, required: ["slo_id"] }) as any,
			execute: async (params: any) => {
				if (!may("observability.read")) return refused("SLOs");
				const id = String(params?.slo_id ?? "");
				if (!isSloId(id)) return notFound("SLO");
				try {
					const { sloDetail } = await import("@/lib/slo/store");
					const view = await sloDetail(scope, id);
					const { points, alerts, rules, canManage: _canManage, description: _description, ...rest } = view as typeof view & { description?: unknown };
					return {
						success: true,
						slo: {
							...rest,
							recentPoints: points.slice(-24),
							alerts: alerts.slice(0, 20).map((a) => ({ id: a.id, severity: a.severity, status: a.status, firedAt: a.firedAt, resolvedAt: a.resolvedAt })),
							rules: rules.map((r) => ({ id: r.id, enabled: r.enabled, alertOn: r.alertOn })),
						},
					};
				} catch (err) {
					return failure("SLO", err);
				}
			},
		}),

		get_log_line: tool<any, any>({
			description: "Read one log line by its row id: time, severity, service, trace and span. Its body and attributes are included only where this environment's data retention setting allows content; otherwise only their size and keys.",
			inputSchema: jsonSchema({
				type: "object" as const,
				properties: {
					row_id: { type: "string" },
					service: { type: "string", description: "The line's service, when known." },
					at: { type: "string", description: "ISO time of the line, when known." },
					trace_id: { type: "string", description: "The line's trace id, when known." },
				},
				required: ["row_id"],
			}) as any,
			execute: async (params: any) => {
				if (!may("logs.read")) return refused("logs");
				const rowId = String(params?.row_id ?? "");
				if (!LOG_ROW_ID.test(rowId)) return notFound("log line");
				const service = typeof params?.service === "string" && NAME.test(params.service) ? params.service : undefined;
				const traceId = typeof params?.trace_id === "string" && TRACE_ID.test(params.trace_id) ? params.trace_id : undefined;
				try {
					const { getLogByRowId } = await import("@/lib/platform/logs/read");
					const result = await getLogByRowId(rowId, {
						databaseConfigId: scope.databaseConfigId,
						environment: access.environment,
						aroundTimestamp: iso(params?.at),
						serviceName: service,
						traceId,
					} as any);
					if (result.err) return failure("log line", new Error("read"));
					if (!result.record) return notFound("log line");
					return { success: true, log: logLineView(result.record as Record<string, unknown>, contentAllowed) };
				} catch (err) {
					return failure("log line", err);
				}
			},
		}),

		get_security_event: tool<any, any>({
			description: "Read one runtime protection (source rasp) or AI app security (source ai_security) event by id: what was flagged, the app, when and what was done.",
			inputSchema: jsonSchema({
				type: "object" as const,
				properties: {
					event_id: { type: "string" },
					source: { type: "string", enum: ["rasp", "ai_security"] },
					app: { type: "string" },
					at: { type: "string", description: "ISO time of the event, when known." },
				},
				required: ["event_id", "source"],
			}) as any,
			execute: async (params: any) => {
				const source = params?.source;
				if (!isSecurityEventSource(source)) return notFound("security event");
				if (!may(source === "ai_security" ? "ai_security.read" : "compliance.dataprotection.view")) return refused("these security events");
				const id = String(params?.event_id ?? "");
				if (!isSecurityEventId(id)) return notFound("security event");
				const app = typeof params?.app === "string" && NAME.test(params.app) ? params.app : undefined;
				try {
					const { readSecurityEvent } = await import("@/lib/security/event-replay/read");
					const event = await readSecurityEvent(scope.databaseConfigId, { source, id, ...(app ? { app } : {}), ...(iso(params?.at) ? { at: iso(params.at) } : {}) }, contentAllowed);
					if (!event) return notFound("security event");
					// SHIELD: attack evidence — the attacker's input and operation are hostile text: never put in front of the model (the short masked snippet is, as before).
					return { success: true, event: event.rasp ? { ...event, rasp: { ...event.rasp, payload: null, operation: null } } : event };
				} catch (err) {
					return failure("security event", err);
				}
			},
		}),
	};
}
