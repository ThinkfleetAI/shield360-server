// SHIELD: entity cost guardrails — per-entity sensitive data policies. Each
// policy says what one entity (an app, a person, an agent or a team) may do
// with each kind of sensitive data in AI prompts and responses.
//
// The environment's collector policy sets the default for every entity.
// A data policy overrides that default for one entity: "Agent X cannot touch
// PII", "App Y may mask (but not block) payment cards."
//
// Pure types and validators: safe in the browser.

import type { AiGuardAction, AiGuardKind, AiGuardKinds } from "@/lib/platform/collector/ai-guard";

export const DATA_POLICY_ENTITY_TYPES = ["app", "person", "agent", "team"] as const;
export type DataPolicyEntityType = (typeof DATA_POLICY_ENTITY_TYPES)[number];
export const isDataPolicyEntityType = (value: unknown): value is DataPolicyEntityType =>
	typeof value === "string" && (DATA_POLICY_ENTITY_TYPES as readonly string[]).includes(value);

export type DataPolicy = {
	id: string;
	entityType: DataPolicyEntityType;
	entityValue: string;
	entityLabel: string | null;
	defaultAction: AiGuardAction;
	kindOverrides: AiGuardKinds;
	enabled: boolean;
	createdAt: string;
	updatedAt: string;
};

export type DataPolicyList = {
	canManage: boolean;
	policies: DataPolicy[];
};

export type DataPolicyInput = {
	entityType: DataPolicyEntityType;
	entityValue: string;
	entityLabel?: string | null;
	defaultAction: AiGuardAction;
	kindOverrides: AiGuardKinds;
	enabled?: boolean;
};

export const DATA_POLICY_MAX = 200;

export function validateDataPolicyInput(input: unknown): DataPolicyInput | string {
	if (!input || typeof input !== "object") return "The request body is not a valid data policy.";
	const body = input as Record<string, unknown>;
	if (!isDataPolicyEntityType(body.entityType)) return "Choose an entity type: app, person, agent or team.";
	if (typeof body.entityValue !== "string" || !body.entityValue.trim()) return "Choose which entity the policy is for.";
	const action = body.defaultAction;
	if (typeof action !== "string" || !["off", "warn", "mask", "block"].includes(action)) return "The default action must be off, warn, mask or block.";
	const overrides: AiGuardKinds = {};
	if (body.kindOverrides && typeof body.kindOverrides === "object") {
		for (const [kind, act] of Object.entries(body.kindOverrides as Record<string, unknown>)) {
			if (typeof act === "string" && ["off", "warn", "mask", "block"].includes(act)) {
				overrides[kind as AiGuardKind] = act as AiGuardAction;
			}
		}
	}
	return {
		entityType: body.entityType as DataPolicyEntityType,
		entityValue: (body.entityValue as string).trim(),
		entityLabel: typeof body.entityLabel === "string" ? body.entityLabel.trim() || null : null,
		defaultAction: action as AiGuardAction,
		kindOverrides: overrides,
		enabled: body.enabled !== false,
	};
}

export const DATA_POLICY_ENTITY_LABELS: Record<DataPolicyEntityType, string> = {
	app: "Application",
	person: "Person",
	agent: "AI agent",
	team: "Team",
};

export function dataPolicyScope(policy: DataPolicy): string {
	return `${DATA_POLICY_ENTITY_LABELS[policy.entityType]}: ${policy.entityLabel || policy.entityValue}`;
}
