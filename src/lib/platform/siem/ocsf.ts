import { createHash } from "crypto";
import type { OcsfEvent, SecurityEvent, SiemCategory, SiemSeverity } from "@/lib/platform/siem/types";
import { tokenFor } from "@/lib/platform/retention/sensitive";
import { keyHintToken, parseKeyPrints } from "@/lib/platform/spend/key-hints";

// Shield360's security events, normalised to OCSF (Open Cybersecurity Schema
// Framework, https://schema.ocsf.io, version below).
//
//   guard decision (block / redact / warn)  → Detection Finding  (2004)
//   agent gateway denial                    → Detection Finding  (2004)
//   audit: a change or a read of data       → API Activity       (6003)
//   audit: sign-in and admission            → Authentication     (3002)
//   shadow AI: a process reached a provider → Network Activity   (4001)
//   SHIELD: a prompt submitted to an AI site → API Activity      (6003)
//   SHIELD: an OpenShell sandbox decision   → the class OpenShell wrote it
//           as (Network 4001, HTTP 4002, SSH 4007, Process 1007, Device
//           Config State Change 5019, …), from what Shield360 kept of it
//
// What is deliberately left out, everywhere: prompt and response text, the
// value a guard found (only its type, token and keyed fingerprint), the file
// or command a guard stopped, an agent's search text and tool arguments, API
// keys (only the masked hint the collector already reports), and request
// bodies. The mappers pick fields one by one; nothing is spread from a row.

export const OCSF_VERSION = "1.3.0";
const PRODUCT = { name: "Shield360", vendor_name: "Shield360", uid: "shield360" };

const SEVERITY: Record<SiemSeverity, { id: number; name: string }> = {
	informational: { id: 1, name: "Informational" },
	low: { id: 2, name: "Low" },
	medium: { id: 3, name: "Medium" },
	high: { id: 4, name: "High" },
};

/** Where an event came from, which the envelope and `metadata` carry. */
export type EventContext = {
	organisationId: string;
	projectId?: string;
	databaseConfigId?: string;
	environment?: string;
};

/**
 * A stable event id: the same source record always produces the same id, so
 * a batch delivered twice (at-least-once) can be deduplicated downstream.
 */
export function stableEventId(stream: string, tenant: string, nativeId: string): string {
	const digest = createHash("sha256").update(`${stream}\u0000${tenant}\u0000${nativeId}`).digest("hex");
	return `s360-${digest.slice(0, 32)}`;
}

const text = (value: unknown, max = 256): string | undefined =>
	typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;

const epochMs = (value: unknown): number => {
	const n = typeof value === "number" ? value : Number(value);
	if (Number.isFinite(n) && n > 0) return Math.floor(n);
	const d = new Date(String(value));
	return Number.isNaN(d.getTime()) ? Date.now() : d.getTime();
};

/** Drops undefined, empty strings and empty objects so payloads stay small. */
export function compact<T>(value: T): T {
	if (Array.isArray(value)) return value.map(compact).filter((v) => v !== undefined) as unknown as T;
	if (value && typeof value === "object" && !(value instanceof Date)) {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			if (v === undefined || v === null || v === "") continue;
			const c = compact(v);
			if (c && typeof c === "object" && !Array.isArray(c) && Object.keys(c).length === 0) continue;
			if (Array.isArray(c) && c.length === 0) continue;
			out[k] = c;
		}
		return out as T;
	}
	return value;
}

type ClassSpec = {
	class_uid: number;
	class_name: string;
	category_uid: number;
	category_name: string;
	activity_id: number;
	activity_name: string;
};

function envelope(
	spec: ClassSpec,
	args: {
		id: string;
		category: SiemCategory | "test";
		kind: string;
		time: number;
		loggedTime?: number;
		severity: SiemSeverity;
		summary: string;
		ctx: EventContext;
		host?: string;
		user?: string;
		body: Record<string, unknown>;
		shield360?: Record<string, unknown>;
	}
): SecurityEvent {
	const severity = SEVERITY[args.severity];
	const ocsf: OcsfEvent = compact({
		...spec,
		type_uid: spec.class_uid * 100 + spec.activity_id,
		type_name: `${spec.class_name}: ${spec.activity_name}`,
		time: args.time,
		severity_id: severity.id,
		severity: severity.name,
		message: args.summary,
		metadata: {
			version: OCSF_VERSION,
			uid: args.id,
			product: PRODUCT,
			log_name: args.category,
			event_code: args.kind,
			tenant_uid: args.ctx.organisationId,
			logged_time: args.loggedTime,
		},
		...args.body,
		unmapped: {
			shield360: {
				category: args.category,
				kind: args.kind,
				organisation_id: args.ctx.organisationId,
				project_id: args.ctx.projectId,
				database_config_id: args.ctx.databaseConfigId,
				environment: args.ctx.environment,
				...(args.shield360 || {}),
			},
		},
	});
	return {
		id: args.id,
		category: args.category,
		kind: args.kind,
		time: new Date(args.time).toISOString(),
		severity: args.severity,
		summary: args.summary,
		organisationId: args.ctx.organisationId,
		projectId: args.ctx.projectId,
		databaseConfigId: args.ctx.databaseConfigId,
		environment: args.ctx.environment,
		host: args.host,
		user: args.user,
		ocsf,
	};
}

const DETECTION_FINDING = {
	class_uid: 2004,
	class_name: "Detection Finding",
	category_uid: 2,
	category_name: "Findings",
	activity_id: 1,
	activity_name: "Create",
};

// ----------------------------------------------------------- guard decisions

export type GuardRow = {
	event_id: string;
	occurred_ms: number | string;
	ingested_s?: number | string;
	action: string;
	source?: string;
	client?: string;
	target?: string;
	kinds?: string;
	tool?: string;
	hook_event?: string;
	guard_name?: string;
	session_id?: string;
	model?: string;
	findings?: string;
	user_name?: string;
	host_name?: string;
	os_type?: string;
	environment?: string;
	// SHIELD: which policy produced the decision, and why a warned person sent anyway.
	policy_version?: string;
	override_reason?: string;
};

const FINGERPRINT = /^[0-9a-f]{16}$/;

/**
 * A finding as a reviewer may see it: the kind, a token and the fingerprint.
 * SHIELD: the token is rebuilt from kind and fingerprint, so a partial mask an
 * older client stored (a key's prefix and last four) is never exported, and
 * the vault secret the fingerprint matches is named by reference.
 */
function reviewerFindings(raw?: string): { kind: string; masked: string; fingerprint?: string; vault_ref?: string }[] {
	if (!raw) return [];
	try {
		const list = JSON.parse(raw);
		if (!Array.isArray(list)) return [];
		return list.slice(0, 20).flatMap((f) => {
			if (!f || typeof f !== "object" || typeof f.kind !== "string") return [];
			const kind = f.kind.slice(0, 64);
			const fingerprint = typeof f.fingerprint === "string" && FINGERPRINT.test(f.fingerprint) ? f.fingerprint : undefined;
			const ref = f.vaultRef && typeof f.vaultRef === "object" && typeof f.vaultRef.name === "string" ? f.vaultRef.name.slice(0, 256) : undefined;
			return [{ kind, masked: tokenFor(kind, fingerprint), fingerprint, ...(ref ? { vault_ref: ref } : {}) }];
		});
	} catch {
		return [];
	}
}

const GUARD_OUTCOME: Record<string, { outcome: "blocked" | "redacted" | "warned"; severity: SiemSeverity; action: [number, string]; disposition: [number, string] }> = {
	block: { outcome: "blocked", severity: "high", action: [2, "Denied"], disposition: [2, "Blocked"] },
	deny: { outcome: "blocked", severity: "high", action: [2, "Denied"], disposition: [2, "Blocked"] },
	redact: { outcome: "redacted", severity: "medium", action: [4, "Modified"], disposition: [11, "Corrected"] },
	warn: { outcome: "warned", severity: "low", action: [3, "Observed"], disposition: [15, "Detected"] },
	// SHIELD: the browser extension reports outcomes rather than verbs.
	blocked: { outcome: "blocked", severity: "high", action: [2, "Denied"], disposition: [2, "Blocked"] },
	redacted: { outcome: "redacted", severity: "medium", action: [4, "Modified"], disposition: [11, "Corrected"] },
	warned: { outcome: "warned", severity: "low", action: [3, "Observed"], disposition: [15, "Detected"] },
	"warned-sent": { outcome: "warned", severity: "medium", action: [1, "Allowed"], disposition: [1, "Allowed"] },
};

export function guardEventToOcsf(row: GuardRow, ctx: EventContext): SecurityEvent {
	const how = GUARD_OUTCOME[row.action] || GUARD_OUTCOME.warn;
	const kinds = (row.kinds || "").split(",").map((k) => k.trim()).filter(Boolean).slice(0, 20);
	const findings = reviewerFindings(row.findings);
	const time = epochMs(row.occurred_ms);
	const id = stableEventId("guard", ctx.databaseConfigId || ctx.organisationId, row.event_id);
	const who = text(row.user_name);
	const where = text(row.host_name) || text(row.client);
	const summary = `Guard ${how.outcome} ${kinds.length ? kinds.join(", ") : "sensitive data"}${who ? ` for ${who}` : ""}${where ? ` on ${where}` : ""}`;
	return envelope(DETECTION_FINDING, {
		id,
		category: "data_protection",
		kind: `guard.${how.outcome}`,
		time,
		loggedTime: row.ingested_s ? epochMs(Number(row.ingested_s) * 1000) : undefined,
		severity: how.severity,
		summary,
		ctx: { ...ctx, environment: text(row.environment) || ctx.environment },
		host: text(row.host_name),
		user: who,
		body: {
			action_id: how.action[0],
			action: how.action[1],
			disposition_id: how.disposition[0],
			disposition: how.disposition[1],
			status_id: 1,
			status: "New",
			finding_info: {
				uid: id,
				title: `Sensitive data ${how.outcome} by a guard`,
				types: kinds,
				created_time: time,
				analytic: { name: text(row.guard_name) || "Shield360 guard", type_id: 1, type: "Rule" },
				data_sources: [
					text(row.source) === "sdk"
						? "Shield360 SDK"
						: text(row.source) === "extension"
							? "Shield360 browser extension"
							: // SHIELD: the AI proxy (`shield360 proxy serve`).
								text(row.source) === "proxy"
								? "Shield360 AI proxy"
								: "Shield360 collector",
				],
			},
			actor: { user: who ? { name: who } : undefined, app_name: text(row.client) },
			device: text(row.host_name) ? { hostname: text(row.host_name), os: text(row.os_type) ? { name: text(row.os_type) } : undefined } : undefined,
			resources: text(row.tool) ? [{ type: text(row.target) || "tool", name: text(row.tool) }] : undefined,
			evidences: findings.length ? findings.map((f) => ({ data: f })) : undefined,
		},
		shield360: {
			source: text(row.source),
			client: text(row.client),
			target: text(row.target),
			tool: text(row.tool),
			hook_event: text(row.hook_event),
			model: text(row.model),
			session_id: text(row.session_id),
			kinds,
			fingerprints: findings.map((f) => f.fingerprint).filter(Boolean),
			policy_version: text(row.policy_version),
			override_reason: text(row.override_reason),
		},
	});
}

// ----------------------------------------------------------------- audit log

export type AuditRow = {
	id: string;
	organisationId: string | null;
	databaseConfigId: string | null;
	category: string;
	action: string;
	outcome: string;
	actorType: string;
	actorId: string | null;
	actorEmail: string | null;
	targetType: string | null;
	targetId: string | null;
	method: string | null;
	path: string | null;
	status: number | null;
	ip: string | null;
	userAgent: string | null;
	metadata: unknown;
	createdAt: Date | string;
};

/** Metadata keys that must never leave, whatever wrote them. */
const SECRET_KEY = /(password|passwd|secret|token|value|api[-_]?key|authorization|cookie|credential|private[-_]?key|bearer|prompt|content|body)/i;

/** The audit record's small metadata, re-checked on the way out. */
export function exportableMetadata(input: unknown, depth = 0): Record<string, unknown> | undefined {
	if (!input || typeof input !== "object" || Array.isArray(input) || depth > 2) return undefined;
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(input as Record<string, unknown>).slice(0, 20)) {
		if (SECRET_KEY.test(key)) continue;
		if (typeof value === "string") out[key] = value.slice(0, 256);
		else if (typeof value === "number" || typeof value === "boolean") out[key] = value;
		else if (value && typeof value === "object" && !Array.isArray(value)) {
			const nested = exportableMetadata(value, depth + 1);
			if (nested && Object.keys(nested).length) out[key] = nested;
		}
	}
	return Object.keys(out).length ? out : undefined;
}

const API_ACTIVITY = { class_uid: 6003, class_name: "API Activity", category_uid: 6, category_name: "Application Activity" };
const AUTHENTICATION = { class_uid: 3002, class_name: "Authentication", category_uid: 3, category_name: "Identity & Access Management" };

function apiActivity(action: string, method: string | null, category: string): [number, string] {
	if (category === "access") return [2, "Read"];
	const verb = action.split(".").pop();
	if (verb === "create" || method === "POST") return [1, "Create"];
	if (verb === "update" || method === "PUT" || method === "PATCH") return [3, "Update"];
	if (verb === "delete" || method === "DELETE") return [4, "Delete"];
	return [99, "Other"];
}

function authActivity(action: string): [number, string] {
	if (/sign[-_]?in|log[-_]?in/.test(action)) return [1, "Logon"];
	if (/sign[-_]?out|log[-_]?out/.test(action)) return [2, "Logoff"];
	return [99, "Other"];
}

/** Whether an audit record belongs to the authentication category. */
export const isAuthenticationAudit = (row: Pick<AuditRow, "category">) => row.category === "auth";

export function auditEventToOcsf(row: AuditRow, ctx: EventContext): SecurityEvent {
	const time = epochMs(row.createdAt instanceof Date ? row.createdAt.getTime() : row.createdAt);
	const id = stableEventId("audit", ctx.organisationId, row.id);
	const success = row.outcome === "success";
	const status: [number, string] = success ? [1, "Success"] : [2, "Failure"];
	const actorName = text(row.actorEmail);
	const user = {
		uid: text(row.actorId, 128),
		email_addr: actorName && actorName.includes("@") ? actorName : undefined,
		name: actorName,
		type_id: row.actorType === "user" ? 1 : row.actorType === "api_key" ? 3 : 99,
		type: row.actorType === "user" ? "User" : row.actorType === "api_key" ? "System" : "Other",
	};
	const common = {
		status_id: status[0],
		status: status[1],
		status_code: row.status ? String(row.status) : undefined,
		status_detail: row.outcome,
		src_endpoint: text(row.ip, 64) ? { ip: text(row.ip, 64) } : undefined,
		http_request: {
			http_method: text(row.method, 16),
			url: text(row.path) ? { path: text(row.path) } : undefined,
			user_agent: text(row.userAgent),
		},
	};
	const shield360 = {
		action: row.action,
		outcome: row.outcome,
		actor_type: row.actorType,
		details: exportableMetadata(row.metadata),
	};

	if (isAuthenticationAudit(row)) {
		const [activityId, activityName] = authActivity(row.action);
		const verb = row.action.replace(/^auth\./, "").replace(/-/g, "_");
		const kind = `auth.${verb}.${success ? "succeeded" : row.outcome}`;
		return envelope(
			{ ...AUTHENTICATION, activity_id: activityId, activity_name: activityName },
			{
				id,
				category: "authentication",
				kind,
				time,
				severity: success ? "informational" : "medium",
				summary: `${actorName || "Someone"} ${success ? "signed in" : `could not sign in (${row.outcome})`}`,
				ctx,
				user: actorName,
				body: { ...common, user, is_mfa: undefined },
				shield360,
			}
		);
	}

	const [activityId, activityName] = apiActivity(row.action, row.method, row.category);
	const denied = row.outcome === "denied";
	return envelope(
		{ ...API_ACTIVITY, activity_id: activityId, activity_name: activityName },
		{
			id,
			category: "audit",
			kind: `audit.${row.category}.${row.outcome}`,
			time,
			severity: denied ? "medium" : row.outcome === "failed" ? "low" : "informational",
			summary: `${actorName || row.actorType} ${row.action} (${row.outcome})`,
			ctx,
			user: actorName,
			body: {
				...common,
				actor: { user },
				api: { operation: row.action, response: row.status ? { code: row.status } : undefined },
				resources: text(row.targetType) ? [{ type: text(row.targetType, 64), uid: text(row.targetId) }] : undefined,
			},
			shield360,
		}
	);
}

// ------------------------------------------------------- shadow AI (network)

export type NetworkRow = {
	row_key: string;
	ingested_s?: number | string;
	first_seen_ms: number | string;
	last_seen_ms: number | string;
	process?: string;
	process_path?: string;
	pid?: number | string;
	os_user?: string;
	provider?: string;
	samples?: number | string;
	key_fingerprints?: string;
	user_name?: string;
	host_name?: string;
	os_type?: string;
	environment?: string;
};

/**
 * Keys seen in the process, as hint fingerprint tokens. SHIELD: never a
 * character of a key; older collectors' hints are not exported.
 */
function keyHints(raw?: string): { provider?: string; variable?: string; fingerprint: string }[] {
	return parseKeyPrints(raw)
		.slice(0, 10)
		.map((k) => ({ provider: text(k.provider, 64) || undefined, variable: text(k.variable, 64) || undefined, fingerprint: keyHintToken(k.hintHash) }));
}

export function networkObservationToOcsf(row: NetworkRow, ctx: EventContext): SecurityEvent {
	const start = epochMs(row.first_seen_ms);
	const end = epochMs(row.last_seen_ms);
	const id = stableEventId("network", ctx.databaseConfigId || ctx.organisationId, row.row_key);
	const process = text(row.process) || "a process";
	const provider = text(row.provider) || "an AI provider";
	const host = text(row.host_name);
	const who = text(row.os_user) || text(row.user_name);
	const hints = keyHints(row.key_fingerprints);
	return envelope(
		{ class_uid: 4001, class_name: "Network Activity", category_uid: 4, category_name: "Network Activity", activity_id: 6, activity_name: "Traffic" },
		{
			id,
			category: "shadow_ai",
			kind: "shadow_ai.network",
			time: start,
			loggedTime: row.ingested_s ? epochMs(Number(row.ingested_s) * 1000) : undefined,
			severity: "low",
			summary: `${process}${host ? ` on ${host}` : ""} reached ${provider} directly`,
			ctx: { ...ctx, environment: text(row.environment) || ctx.environment },
			host,
			user: who,
			body: {
				start_time: start,
				end_time: end,
				count: Number(row.samples) || undefined,
				actor: {
					process: {
						name: text(row.process),
						pid: Number(row.pid) || undefined,
						file: text(row.process_path, 1024) ? { path: text(row.process_path, 1024), name: text(row.process) } : undefined,
						user: who ? { name: who } : undefined,
					},
					user: who ? { name: who } : undefined,
				},
				device: host ? { hostname: host, os: text(row.os_type) ? { name: text(row.os_type) } : undefined } : undefined,
				dst_endpoint: { svc_name: text(row.provider) },
			},
			shield360: { provider: text(row.provider), key_hints: hints },
		}
	);
}

// ------------------------------------------------------ agent gateway denials

export type GatewayRow = {
	id: string;
	created_ms: number | string;
	agent_id?: string;
	agent_name?: string;
	method?: string;
	tool?: string;
	resource_kind?: string;
	resource_id?: string;
	outcome?: string;
};

export function gatewayDenialToOcsf(row: GatewayRow, ctx: EventContext): SecurityEvent {
	const time = epochMs(row.created_ms);
	const id = stableEventId("gateway", ctx.databaseConfigId || ctx.organisationId, row.id);
	const agent = text(row.agent_name) || text(row.agent_id) || "An agent";
	const tool = text(row.tool);
	return envelope(DETECTION_FINDING, {
		id,
		category: "agent_gateway",
		kind: "agent_gateway.denied",
		time,
		severity: "medium",
		summary: `Agent gateway refused ${agent}${tool ? ` calling ${tool}` : ""}: not granted`,
		ctx,
		user: agent,
		body: {
			action_id: 2,
			action: "Denied",
			disposition_id: 2,
			disposition: "Blocked",
			status_id: 1,
			status: "New",
			finding_info: {
				uid: id,
				title: "Agent gateway refused a tool call",
				types: ["agent_gateway.denied"],
				created_time: time,
				analytic: { name: "Agent gateway grant check", type_id: 1, type: "Rule" },
			},
			actor: { app_name: text(row.agent_name), app_uid: text(row.agent_id, 64) },
			api: { operation: text(row.method, 32) },
			resources: [{ type: text(row.resource_kind, 64) || "tool", uid: text(row.resource_id, 128), name: tool }],
		},
		shield360: { agent_id: text(row.agent_id, 64), agent_name: text(row.agent_name), method: text(row.method, 32), tool },
	});
}

// ------------------------------------------------- SHIELD: activity provenance

/** An agent's action is not a create/read/update/delete of a Shield360 object: "Other". */
const AGENT_API_ACTIVITY = { ...API_ACTIVITY, activity_id: 99, activity_name: "Other" };

/** A provenance record as the SIEM stream reads it. */
export type ProvenanceSiemRow = {
	record_id: string;
	occurred_ms: number | string;
	ingested_s?: number | string;
	source?: string;
	agent?: string;
	model?: string;
	action_type?: string;
	action_tool?: string;
	action_text?: string;
	target_kind?: string;
	target_host?: string;
	target_resource?: string;
	cloud_resource_key?: string;
	host_name?: string;
	os_type?: string;
	initiating_human?: string;
	acting_principal?: string;
	privilege_level?: string;
	result?: string;
	exit_code?: number | string | null;
	policy_decision?: string;
	approval_decision?: string;
	approval_by?: string;
	session_id?: string;
	trace_id?: string;
	span_id?: string;
	cost_usd?: number | string;
	record_hash?: string;
};

/**
 * One agent action as an OCSF API Activity event. The action's text is the
 * tokenized form Shield360 stores (credentials as type and keyed fingerprint),
 * and only when the tenant keeps actions.
 */
export function provenanceToOcsf(row: ProvenanceSiemRow, ctx: EventContext): SecurityEvent {
	const time = epochMs(row.occurred_ms);
	const id = stableEventId("provenance", ctx.databaseConfigId || ctx.organisationId, row.record_id);
	const agent = text(row.agent) || "An agent";
	const type = text(row.action_type, 32) || "other";
	const result = text(row.result, 16) || "unknown";
	const privileged = row.privilege_level === "admin" || row.privilege_level === "root";
	const severity: SiemSeverity = result === "denied" || (privileged && result === "success") ? "medium" : result === "failure" || row.privilege_level === "elevated" ? "low" : "informational";
	const target = text(row.target_host) || text(row.target_resource);
	const exit = row.exit_code === null || row.exit_code === undefined || row.exit_code === "" ? undefined : Number(row.exit_code);
	return envelope(AGENT_API_ACTIVITY, {
		id,
		category: "agent_activity",
		kind: `agent_activity.${type}`,
		time,
		severity,
		summary: `${agent} ${type}${target ? ` on ${target}` : ""}: ${result}`,
		ctx,
		host: text(row.host_name),
		user: text(row.initiating_human),
		body: {
			status_id: result === "success" ? 1 : result === "unknown" ? 0 : 2,
			status: result === "success" ? "Success" : result === "unknown" ? "Unknown" : "Failure",
			status_code: exit === undefined || !Number.isFinite(exit) ? undefined : String(exit),
			actor: {
				app_name: text(row.agent),
				user: text(row.initiating_human) ? { name: text(row.initiating_human) } : undefined,
				invoked_by: text(row.acting_principal),
			},
			api: { operation: type, service: { name: text(row.action_tool) }, request: { uid: text(row.record_id, 64) } },
			src_endpoint: { hostname: text(row.host_name), os: text(row.os_type, 32) ? { name: text(row.os_type, 32) } : undefined },
			dst_endpoint: text(row.target_host) ? { hostname: text(row.target_host) } : undefined,
			resources: target ? [{ type: text(row.target_kind, 32) || "resource", name: text(row.target_resource), uid: text(row.cloud_resource_key, 512) }] : undefined,
		},
		shield360: {
			source: text(row.source, 32),
			model: text(row.model),
			action_text: text(row.action_text, 1100),
			privilege_level: text(row.privilege_level, 16),
			policy_decision: text(row.policy_decision, 16),
			approval: text(row.approval_decision, 32),
			approved_by: text(row.approval_by),
			session_id: text(row.session_id, 128),
			trace_id: text(row.trace_id, 64),
			span_id: text(row.span_id, 32),
			cost_usd: Number(row.cost_usd) || 0,
			record_hash: text(row.record_hash, 64),
		},
	});
}

// ------------------------------------------------------- AI interactions

/** SHIELD: interaction records — one prompt submitted to an AI site, as the SIEM stream reads it. */
export type InteractionSiemRow = {
	event_id: string;
	occurred_ms: number | string;
	ingested_s?: number | string;
	source?: string;
	client?: string;
	site?: string;
	account_type?: string;
	model?: string;
	prompt_length?: number | string;
	attachment_count?: number | string;
	attachment_types?: string;
	kinds?: string;
	decision?: string;
	sent?: number | string;
	policy_version?: string;
	content_stored?: number | string;
	user_name?: string;
	host_name?: string;
	os_type?: string;
	environment?: string;
};

/** A prompt is a request sent to the AI site's API: "Create". */
const AI_INTERACTION_ACTIVITY = { ...API_ACTIVITY, activity_id: 1, activity_name: "Create" };

const INTERACTION_DECISIONS = new Set(["allowed", "warned", "warned-sent", "redacted", "blocked"]);

/**
 * SHIELD: one prompt a person submitted to an AI site, as an OCSF API Activity
 * event. Metadata only: who, which site and model, the account type, the
 * prompt's length, attached file types, the kinds of sensitive data found
 * and the guard's decision. Never the prompt or response text, even where
 * Shield360 stores it; `content_stored` says whether it does.
 */
export function interactionToOcsf(row: InteractionSiemRow, ctx: EventContext): SecurityEvent {
	const time = epochMs(row.occurred_ms);
	const id = stableEventId("interaction", ctx.databaseConfigId || ctx.organisationId, row.event_id);
	const decision = INTERACTION_DECISIONS.has(String(row.decision)) ? String(row.decision) : "allowed";
	const kinds = (row.kinds || "").split(",").map((k) => k.trim()).filter(Boolean).slice(0, 20);
	const sent = row.sent === 1 || row.sent === "1";
	const severity: SiemSeverity =
		decision === "blocked" ? "medium" : decision === "warned-sent" || (kinds.length && sent) ? "low" : "informational";
	const who = text(row.user_name);
	const app = text(row.site) || text(row.client) || "an AI site";
	const summary = `${who || "Someone"} sent a prompt to ${app}: ${decision}${kinds.length ? ` (${kinds.join(", ")})` : ""}`;
	const attachmentTypes = (row.attachment_types || "").split(",").map((t) => t.trim()).filter(Boolean).slice(0, 20);
	return envelope(AI_INTERACTION_ACTIVITY, {
		id,
		category: "ai_interaction",
		kind: `ai_interaction.${decision}`,
		time,
		loggedTime: row.ingested_s ? epochMs(Number(row.ingested_s) * 1000) : undefined,
		severity,
		summary,
		ctx: { ...ctx, environment: text(row.environment) || ctx.environment },
		host: text(row.host_name),
		user: who,
		body: {
			status_id: sent ? 1 : 2,
			status: sent ? "Success" : "Failure",
			actor: { user: who ? { name: who } : undefined, app_name: text(row.client) },
			api: { operation: "prompt", service: { name: text(row.site) || text(row.client) }, request: { uid: text(row.event_id, 64) } },
			src_endpoint: text(row.host_name) ? { hostname: text(row.host_name), os: text(row.os_type, 32) ? { name: text(row.os_type, 32) } : undefined } : undefined,
			dst_endpoint: text(row.site) ? { hostname: text(row.site) } : undefined,
		},
		shield360: {
			source: text(row.source, 32),
			client: text(row.client),
			site: text(row.site),
			account_type: text(row.account_type, 16),
			model: text(row.model),
			prompt_length: Number(row.prompt_length) || 0,
			attachment_count: Number(row.attachment_count) || 0,
			attachment_types: attachmentTypes,
			kinds,
			decision,
			sent,
			policy_version: text(row.policy_version, 32),
			content_stored: row.content_stored === 1 || row.content_stored === "1",
		},
	});
}

// ---------------------------------------------------------------- test event

/** What "Send test event" sends: shaped like a real finding, clearly labelled. */
export function testEvent(ctx: EventContext, destinationId: string, now = Date.now()): SecurityEvent {
	const id = stableEventId("test", destinationId, String(now));
	return envelope(DETECTION_FINDING, {
		id,
		category: "test",
		kind: "shield360.test",
		time: now,
		severity: "informational",
		summary: "Shield360 test event: this destination is receiving Shield360 security events",
		ctx,
		body: {
			action_id: 3,
			action: "Observed",
			disposition_id: 16,
			disposition: "No Action",
			status_id: 1,
			status: "New",
			finding_info: {
				uid: id,
				title: "Shield360 test event",
				types: ["shield360.test"],
				created_time: now,
				analytic: { name: "Shield360 SIEM export test", type_id: 99, type: "Other" },
			},
		},
	});
}

// ------------------------------------------- SHIELD: NVIDIA OpenShell sandboxes

/**
 * One OpenShell sandbox decision as the SIEM stream reads it from otel_traces:
 * the attributes the collector kept (cli/internal/collector/openshell), never
 * more. OpenShell wrote it as OCSF; this is mapped back to the class it came
 * from. What was dropped on the way in (the free-text message, command lines,
 * the query string, bodies, headers, resolved addresses) cannot come back,
 * and the path is here only when the tenant kept it (content capture "full").
 */
export type OpenShellSiemRow = {
	trace_id: string;
	span_id: string;
	span_name?: string;
	time_ms: number | string;
	/** When the platform received it (openshell.ingested_at, stamped at ingest). */
	received_ms?: number | string;
	cls?: string;
	activity?: string;
	decision?: string;
	disposition?: string;
	severity?: string;
	reason?: string;
	dest_host?: string;
	dest_port?: number | string;
	http_method?: string;
	http_scheme?: string;
	http_path?: string;
	executable?: string;
	agent?: string;
	policy_rule?: string;
	policy_engine?: string;
	policy_hash?: string;
	policy_changed?: string;
	config_state?: string;
	sandbox_id?: string;
	sandbox_name?: string;
	workspace?: string;
	openshell_version?: string;
	ocsf_version?: string;
	host_name?: string;
	user_name?: string;
};

type OpenShellClass = { class_uid: number; class_name: string; category_uid: number; category_name: string; activities: Record<string, number> };

const CONNECTION_ACTIVITIES = { open: 1, close: 2, reset: 3, fail: 4, refuse: 5, traffic: 6, listen: 7 };
const OPENSHELL_CLASSES: Record<string, OpenShellClass> = {
	network: { class_uid: 4001, class_name: "Network Activity", category_uid: 4, category_name: "Network Activity", activities: CONNECTION_ACTIVITIES },
	http: {
		class_uid: 4002,
		class_name: "HTTP Activity",
		category_uid: 4,
		category_name: "Network Activity",
		activities: { connect: 1, delete: 2, get: 3, head: 4, options: 5, post: 6, put: 7, trace: 8, patch: 9 },
	},
	ssh: { class_uid: 4007, class_name: "SSH Activity", category_uid: 4, category_name: "Network Activity", activities: CONNECTION_ACTIVITIES },
	process: { class_uid: 1007, class_name: "Process Activity", category_uid: 1, category_name: "System Activity", activities: { launch: 1, terminate: 2, open: 3, inject: 4, set_user_id: 5 } },
	file: { class_uid: 1001, class_name: "File System Activity", category_uid: 1, category_name: "System Activity", activities: {} },
	auth: { class_uid: 3002, class_name: "Authentication", category_uid: 3, category_name: "Identity & Access Management", activities: { logon: 1, logoff: 2 } },
	finding: { class_uid: 2004, class_name: "Detection Finding", category_uid: 2, category_name: "Findings", activities: { create: 1, update: 2, close: 3 } },
	config: { class_uid: 5019, class_name: "Device Config State Change", category_uid: 5, category_name: "Discovery", activities: { log: 1, loaded: 1 } },
	api: { class_uid: 6003, class_name: "API Activity", category_uid: 6, category_name: "Application Activity", activities: { create: 1, read: 2, update: 3, delete: 4 } },
};

const OPENSHELL_ACTIONS: Record<string, { action: [number, string]; disposition?: [number, string] }> = {
	allow: { action: [1, "Allowed"], disposition: [1, "Allowed"] },
	deny: { action: [2, "Denied"], disposition: [2, "Blocked"] },
	observe: { action: [3, "Observed"] },
	modify: { action: [4, "Modified"] },
	other: { action: [99, "Other"] },
};

const titleCase = (s: string) => s.replace(/(^|_)([a-z])/g, (_m, sep: string, c: string) => (sep ? " " : "") + c.toUpperCase());
const baseName = (p: string) => p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1) || p;

function openShellSeverity(severity: string | undefined, decision: string): SiemSeverity {
	switch (severity) {
		case "informational":
		case "low":
		case "medium":
			return severity;
		case "high":
		case "critical":
		case "fatal":
			return "high";
	}
	return decision === "deny" ? "medium" : "informational";
}

export function openShellSpanToOcsf(row: OpenShellSiemRow, ctx: EventContext): SecurityEvent {
	const cls = text(row.cls, 16) || (text(row.span_name, 64) || "").replace(/^openshell\./, "") || "other";
	const spec = OPENSHELL_CLASSES[cls] ?? { class_uid: 0, class_name: "Base Event", category_uid: 0, category_name: "Uncategorized", activities: {} };
	const method = (text(row.http_method, 16) || "").toUpperCase();
	const activityKey = cls === "http" ? method.toLowerCase() : (text(row.activity, 32) || "").toLowerCase();
	const activityId = spec.activities[activityKey] ?? 99;
	const activityName = activityId === 99 ? "Other" : cls === "config" ? "Log" : titleCase(activityKey);
	const decision = (text(row.decision, 16) || "").toLowerCase();
	const action = OPENSHELL_ACTIONS[decision];
	const host = text(row.dest_host, 253);
	const port = Number(row.dest_port) > 0 && Number(row.dest_port) <= 65535 ? Number(row.dest_port) : undefined;
	const executable = text(row.executable, 512);
	const sandbox = text(row.sandbox_name, 128);
	const scheme = text(row.http_scheme, 16);
	const path = text(row.http_path, 512);
	const policyChanged = row.policy_changed === "true";
	const time = epochMs(row.time_ms);
	const id = stableEventId("openshell", ctx.databaseConfigId || ctx.organisationId, `${row.trace_id}${row.span_id}`);
	const destination = host ? `${host}${port ? `:${port}` : ""}` : "";
	const verb = decision === "deny" ? "denied" : decision === "allow" ? "allowed" : decision || "recorded";
	const summary =
		cls === "config"
			? `OpenShell sandbox ${sandbox || "(unnamed)"} ${policyChanged ? "replaced" : "loaded"} its policy`
			: cls === "process"
				? `OpenShell sandbox ${sandbox || "(unnamed)"} started ${executable ? baseName(executable) : "a process"}`
				: `OpenShell ${verb} ${[executable ? baseName(executable) : "", method, destination || cls].filter(Boolean).join(" ")}${sandbox ? ` in sandbox ${sandbox}` : ""}`;
	const kind = cls === "config" ? `openshell.config.${policyChanged ? "policy_changed" : "loaded"}` : `openshell.${cls}.${decision || activityKey || "event"}`;
	const processObject = executable ? { name: baseName(executable), file: { path: executable, name: baseName(executable) } } : undefined;
	return envelope(
		{ class_uid: spec.class_uid, class_name: spec.class_name, category_uid: spec.category_uid, category_name: spec.category_name, activity_id: activityId, activity_name: activityName },
		{
			id,
			category: "agent_sandbox",
			kind,
			time,
			loggedTime: row.received_ms ? epochMs(row.received_ms) : undefined,
			severity: openShellSeverity(text(row.severity, 16), decision),
			summary,
			ctx,
			host: text(row.host_name),
			user: text(row.user_name),
			body: {
				action_id: action?.action[0],
				action: action?.action[1],
				disposition_id: action?.disposition?.[0],
				disposition: action?.disposition?.[1],
				status_detail: text(row.reason, 96),
				dst_endpoint: host ? { hostname: host, port } : undefined,
				http_request:
					cls === "http" && (method || host)
						? {
								http_method: method || undefined,
								url: {
									hostname: host,
									port,
									scheme,
									path,
									url_string: path && scheme && host ? `${scheme}://${host}${port ? `:${port}` : ""}${path}` : undefined,
								},
							}
						: undefined,
				actor: processObject || text(row.agent) ? { process: cls === "process" ? undefined : processObject, app_name: text(row.agent) } : undefined,
				process: cls === "process" ? processObject : undefined,
				firewall_rule: text(row.policy_rule) || text(row.policy_engine) ? { name: text(row.policy_rule), type: text(row.policy_engine, 32) } : undefined,
				container: text(row.sandbox_id) || sandbox ? { uid: text(row.sandbox_id, 64), name: sandbox } : undefined,
				device: text(row.host_name) ? { hostname: text(row.host_name) } : undefined,
			},
			shield360: {
				openshell_version: text(row.openshell_version, 64),
				source_ocsf_version: text(row.ocsf_version, 16),
				workspace: text(row.workspace, 128),
				config_state: cls === "config" ? text(row.config_state, 32) : undefined,
				policy_hash: text(row.policy_hash, 128),
				policy_changed: cls === "config" ? policyChanged : undefined,
				trace_id: text(row.trace_id, 64),
				span_id: text(row.span_id, 32),
			},
		}
	);
}
