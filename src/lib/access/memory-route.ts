/**
 * Memory route protection and audit.
 *
 * Every memory action names the permission it needs (rbac/catalog.ts):
 *
 *   read                     memory.read      browse and search memories
 *   feedback                 memory.feedback  rate a memory
 *   create, update, delete   memory.manage    add, copy, change and delete memories
 *
 * A monitoring provider's staff hold none of them (PROVIDER_PERMISSIONS).
 * Library callers (Rex chat tools) use requireMemoryAccess /
 * recordMemoryMutationAudit because they do not go through HTTP wrappers.
 */
import { requireActionAccess, withActionAccess } from "@/lib/access/action-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";

export type MemoryAction = "read" | "create" | "update" | "delete" | "feedback";

export const MEMORY_ACCESS_KEYS: Record<MemoryAction, string> = {
	read: "memory.read",
	feedback: "memory.feedback",
	create: "memory.manage",
	update: "memory.manage",
	delete: "memory.manage",
};

export type MemoryMutationAuditInput = {
	action: Exclude<MemoryAction, "read">;
	targetId?: string;
	connectorId?: string;
	userId?: string;
	sessionId?: string;
	agentId?: string;
	contentLength?: number;
	rating?: unknown;
	hasReason?: boolean;
	source?: string;
};

type RouteHandler = (request: any, context: any) => Promise<Response> | Response;

export function withMemoryAccess<THandler>(action: MemoryAction, handler: THandler): THandler {
	// SHIELD: licensing — an unlicensed self-hosted deployment refuses changes (never reads).
	return withActionAccess(MEMORY_ACCESS_KEYS[action], action, handler);
}

/** Records every change a memory route makes (never the request body, so never a memory's text). */
export function withMemoryAudit<THandler>(handler: THandler): THandler {
	return withAudit(handler as unknown as RouteHandler) as unknown as THandler;
}

export async function requireMemoryAccess(action: MemoryAction): Promise<void> {
	await requireActionAccess(MEMORY_ACCESS_KEYS[action]);
}

/**
 * A memory change made by a library caller (a Rex tool). Records who changed
 * which memory and how; never the memory's text, only its length.
 */
export async function recordMemoryMutationAudit(input: MemoryMutationAuditInput): Promise<void> {
	const rating =
		typeof input.rating === "number" || typeof input.rating === "boolean" || typeof input.rating === "string"
			? String(input.rating).slice(0, 32)
			: undefined;
	await recordAuditEvent({
		action: `memory.${input.action}`,
		category: "change",
		targetType: "memory",
		targetId: input.targetId,
		metadata: {
			connectorId: input.connectorId,
			agentId: input.agentId,
			sessionId: input.sessionId,
			memoryUserId: input.userId,
			contentLength: typeof input.contentLength === "number" ? input.contentLength : undefined,
			rating,
			hasReason: input.hasReason === true ? true : undefined,
			source: input.source,
		},
	});
}
