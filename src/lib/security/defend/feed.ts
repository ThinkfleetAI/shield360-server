import getMessage from "@/constants/messages";
import { placeBlock } from "@/lib/platform/security-command/act";
import type { DefendFeed, LayerContext, LayerEnvironment, LayerResult } from "@/lib/platform/blocking/layers";
import type { TargetReason } from "@/lib/platform/blocking/model";
import { installedApps } from "./store";

// SHIELD: Defend — its part of "block everywhere" (lib/platform/blocking).
//
// Defend instances read the environment's access lists (response-rule blocks
// and challenges, the deny list) in their signed policy, and check the
// decisions feed every 5 seconds: a block on that list reaches every Defend
// instance within about 5 seconds. This layer puts the address on that same
// list (placeBlock: idempotent, so with the Edge layer before it there is
// still one record) and says honestly whether any app in the environment runs
// Defend to enforce it. Undo is the Edge layer's: the one record ends there.
//
// The list holds client addresses for the whole app: an ASN, country or agent
// block is not supported, and a path-scoped one only when widened.

const REFUSAL: Record<string, { reason: TargetReason; retryable: boolean }> = {
	invalid: { reason: "invalid", retryable: false },
	protected: { reason: "protected", retryable: false },
	allow_listed: { reason: "allow_listed", retryable: false },
	caller_address: { reason: "caller_address", retryable: false },
	conflict: { reason: "conflict", retryable: true },
};

export type DefendFeedDeps = { placeBlock: typeof placeBlock; installedApps: (databaseConfigId: string) => Promise<{ app: string }[]> };
const liveDeps: DefendFeedDeps = { placeBlock, installedApps: (id) => installedApps(id) };

const row = (env: LayerEnvironment, over: Partial<LayerResult>): LayerResult => ({
	layer: "defend_sdk",
	databaseConfigId: env.databaseConfigId,
	targetRef: null,
	targetName: "Defend SDK",
	status: "applied",
	reason: null,
	detail: null,
	retryable: false,
	widened: false,
	...over,
});

export function defendFeed(deps: DefendFeedDeps = liveDeps): DefendFeed {
	return {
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
					const apps = await deps.installedApps(env.databaseConfigId);
					if (!apps.length) {
						// On the list, but nothing in this environment enforces it: said, never a silent success.
						out.push(row(env, { status: "not_supported", reason: "layer_unavailable", detail: getMessage().DEFEND_BLOCK_NO_APPS }));
						continue;
					}
					const result = await deps.placeBlock(
						{ databaseConfigId: env.databaseConfigId, projectId: env.projectId, organisationId: env.organisationId },
						{ op: ctx.action, target: ctx.actor.value, ttlMinutes: ctx.ttlMinutes, sourceActionId: null },
						ctx.userId,
						ctx.callerAddress
					);
					if (result.ok) out.push(row(env, { targetRef: result.action.id, detail: getMessage().DEFEND_BLOCK_APPLIED(apps.length), widened: ctx.paths.length > 0 }));
					else out.push(row(env, { status: "failed", ...(REFUSAL[result.reason] ?? { reason: "error", retryable: true }) }));
				} catch {
					out.push(row(env, { status: "failed", reason: "error", retryable: true }));
				}
			}
			return out;
		},
		async release(_ctx, targets) {
			// The Edge layer ends the shared record; Defend instances drop it with their next feed check.
			return targets.map((t) => ({ ...t, status: t.status === "applied" ? "removed" : t.status, reason: null, detail: null, retryable: false, widened: false }));
		},
	};
}
