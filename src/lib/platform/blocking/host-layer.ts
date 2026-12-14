import type { BlockLayer, LayerContext, LayerEnvironment, LayerResult } from "./layers";

// SHIELD: host agent — the host layer of block everywhere. Every host agent of
// an environment reads the environment's active single-address blocks with
// its decisions (GET /api/host-agent/decisions, every few seconds) and drops
// that address in its host firewall, through its own guards (never a private
// or management address). Nothing is written here: the block row is the
// list. So:
//
//   applied        the environment has host agents reporting; they pick the
//                  block up within seconds (each host reports its outcome)
//   not_supported  no host agent reports there, or the actor is not one
//                  address (a network, an ASN, a country, an agent identity),
//                  or it is a challenge (a host firewall cannot ask)
//   removed        on undo: the block leaves the list, and every host lifts it

export type HostLayerDeps = { reporting(databaseConfigIds: string[]): Promise<Map<string, number>> };

const liveDeps: HostLayerDeps = {
	async reporting(ids) {
		// Hosts read the block rows whatever this count says: a count that
		// cannot be read only leaves the host layer out of the report.
		try {
			const prisma = (await import("@/lib/prisma")).default;
			const { HOST_FRESH_MS } = await import("@/lib/platform/host-agent/model");
			const rows = await prisma.hostAgent.groupBy({ by: ["databaseConfigId"], where: { databaseConfigId: { in: ids }, lastHeartbeatAt: { gte: new Date(Date.now() - HOST_FRESH_MS) } }, _count: { _all: true } });
			return new Map(rows.map((r) => [r.databaseConfigId, r._count._all]));
		} catch {
			return new Map();
		}
	},
};

const SINGLE = /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-fA-F:]{2,39})$/;

const row = (env: LayerEnvironment, over: Partial<LayerResult>): LayerResult => ({
	layer: "host",
	databaseConfigId: env.databaseConfigId,
	targetRef: null,
	targetName: "Host agents",
	status: "applied",
	reason: null,
	detail: null,
	retryable: false,
	widened: false,
	...over,
});

export function hostLayer(deps: HostLayerDeps = liveDeps): BlockLayer {
	return {
		id: "host",
		async enforce(ctx: LayerContext) {
			const counts = await deps.reporting(ctx.environments.map((e) => e.databaseConfigId));
			const out: LayerResult[] = [];
			for (const env of ctx.environments) {
				const hosts = counts.get(env.databaseConfigId) ?? 0;
				// No host agents: nothing to report for this environment.
				if (!hosts) continue;
				if (ctx.actor.kind !== "ip" || !SINGLE.test(ctx.actor.value)) out.push(row(env, { status: "not_supported", reason: "actor_not_supported" }));
				else if (ctx.action !== "block") out.push(row(env, { status: "not_supported", reason: "action_not_supported" }));
				else out.push(row(env, { detail: String(hosts), widened: ctx.paths.length > 0 }));
			}
			return out;
		},
		async release(_ctx, targets) {
			return targets.map((t) => ({ ...t, status: t.status === "not_supported" ? ("not_supported" as const) : ("removed" as const), reason: null, detail: null, retryable: false, widened: false }));
		},
	};
}
