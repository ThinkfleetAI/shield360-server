import { placeBlock } from "@/lib/platform/security-command/act";
import { actOn } from "@/lib/platform/response-rules/store";
import type { BlockLayer, LayerContext, LayerEnvironment, LayerResult } from "./layers";
import type { TargetReason } from "./model";

// SHIELD: block everywhere — Shield360 Edge, through the decisions feed every
// enrolled Edge instance reads every few seconds (shield360.decisions_refresh).
// A block here is a person's decision on the response rules' own list
// (security-command/act.ts placeBlock), with all its guardrails: TTL, the
// allow list, protected and private addresses, and never the caller's own
// address. Undo ends it now (response-rules actOn "undo").
//
// The feed carries client addresses only, for the whole site: an ASN,
// country or agent block is not supported here, and a path-scoped block is
// only applied (to the whole site) when the person asked to widen it.

const REFUSAL: Record<string, { reason: TargetReason; retryable: boolean }> = {
	invalid: { reason: "invalid", retryable: false },
	protected: { reason: "protected", retryable: false },
	allow_listed: { reason: "allow_listed", retryable: false },
	caller_address: { reason: "caller_address", retryable: false },
	conflict: { reason: "conflict", retryable: true },
	not_found: { reason: "error", retryable: true },
	mismatch: { reason: "error", retryable: true },
};

const row = (env: LayerEnvironment, over: Partial<LayerResult>): LayerResult => ({
	layer: "edge",
	databaseConfigId: env.databaseConfigId,
	targetRef: null,
	targetName: "Shield360 Edge",
	status: "applied",
	reason: null,
	detail: null,
	retryable: false,
	widened: false,
	...over,
});

export type EdgeDeps = { placeBlock: typeof placeBlock; actOn: typeof actOn };
const liveEdgeDeps: EdgeDeps = { placeBlock, actOn };

export function edgeLayer(deps: EdgeDeps = liveEdgeDeps): BlockLayer {
	return {
		id: "edge",
		async enforce(ctx: LayerContext) {
			const out: LayerResult[] = [];
			for (const env of ctx.environments) {
				if (ctx.actor.kind !== "ip") {
					out.push(row(env, { status: "not_supported", reason: "actor_not_supported" }));
					continue;
				}
				if (ctx.paths.length && !ctx.widenPaths) {
					out.push(row(env, { status: "not_supported", reason: "paths_not_supported" }));
					continue;
				}
				try {
					const result = await deps.placeBlock(
						{ databaseConfigId: env.databaseConfigId, projectId: env.projectId, organisationId: env.organisationId },
						{ op: ctx.action, target: ctx.actor.value, ttlMinutes: ctx.ttlMinutes, sourceActionId: null },
						ctx.userId,
						ctx.callerAddress
					);
					if (result.ok) out.push(row(env, { targetRef: result.action.id, widened: ctx.paths.length > 0 }));
					else out.push(row(env, { status: "failed", ...(REFUSAL[result.reason] ?? { reason: "error", retryable: true }) }));
				} catch {
					out.push(row(env, { status: "failed", reason: "error", retryable: true }));
				}
			}
			return out;
		},
		async release(ctx, targets) {
			const out: LayerResult[] = [];
			for (const t of targets) {
				const env = ctx.environments.find((e) => e.databaseConfigId === t.databaseConfigId);
				if (t.status !== "applied" || !t.targetRef || !env) {
					out.push({ ...t, status: t.status === "applied" ? "removed" : t.status, reason: null, detail: null, retryable: false, widened: false });
					continue;
				}
				try {
					const result = await deps.actOn({ databaseConfigId: env.databaseConfigId, projectId: env.projectId, organisationId: env.organisationId }, t.targetRef, "undo", ctx.userId, null);
					// Already ended (expired, or undone elsewhere) is the outcome undo wants.
					if (result.ok || result.reason === "conflict" || result.reason === "not_found") out.push({ ...t, status: "removed", reason: null, detail: null, retryable: false, widened: false });
					else out.push({ ...t, status: "failed", reason: "error", detail: null, retryable: true, widened: false });
				} catch {
					out.push({ ...t, status: "failed", reason: "error", detail: null, retryable: true, widened: false });
				}
			}
			return out;
		},
	};
}
