import type { BlockAction, BlockActor, BlockLayerId, TargetReason } from "./model";

// SHIELD: block everywhere — the layers a block fans out to, behind one
// interface. Edge and RASP are built in (edge-layer.ts). The Defend SDK feed
// (AI Defense phase 1) and external firewalls (the external-firewalls
// module, its own PR) plug in through the two registration functions below;
// until they are registered they report "not available" or nothing, never a
// silent success.

export type LayerEnvironment = { databaseConfigId: string; projectId: string; organisationId: string; name: string; projectName: string };

export type LayerContext = {
	blockId: string;
	organisationId: string;
	environments: LayerEnvironment[];
	actor: BlockActor;
	action: BlockAction;
	paths: string[];
	expiresAt: Date;
	ttlMinutes: number;
	userId: string;
	callerAddress: string | null;
	widenPaths: boolean;
	/** Who asks for it at the external firewalls: "block:<id>". */
	source: string;
};

export type LayerStatus = "applied" | "pending" | "failed" | "not_supported" | "removed";

export type LayerResult = {
	layer: BlockLayerId;
	databaseConfigId: string | null;
	/** What undo needs: a response action id, a firewall id. */
	targetRef: string | null;
	targetName: string;
	status: LayerStatus;
	reason: TargetReason | null;
	detail: string | null;
	retryable: boolean;
	widened: boolean;
};

export type StoredTarget = Pick<LayerResult, "layer" | "databaseConfigId" | "targetRef" | "targetName" | "status"> & { id: string };

export interface BlockLayer {
	readonly id: BlockLayerId;
	enforce(ctx: LayerContext): Promise<LayerResult[]>;
	/** Undo: takes the layer's part of the block away. */
	release(ctx: LayerContext, targets: StoredTarget[]): Promise<LayerResult[]>;
}

// ------------------------------------------------------------ Defend SDK feed

/** AI Defense phase 1's SDK decision feed, when it lands: register it with registerDefendFeed. */
export type DefendFeed = Omit<BlockLayer, "id">;
let defendFeed: DefendFeed | null = null;

export function registerDefendFeed(feed: DefendFeed | null) {
	defendFeed = feed;
}

export const defendLayer: BlockLayer = {
	id: "defend_sdk",
	async enforce(ctx) {
		if (defendFeed) return defendFeed.enforce(ctx);
		return [{ layer: "defend_sdk", databaseConfigId: null, targetRef: null, targetName: "Defend SDK", status: "not_supported", reason: "layer_unavailable", detail: null, retryable: false, widened: false }];
	},
	async release(ctx, targets) {
		if (defendFeed) return defendFeed.release(ctx, targets);
		return targets.map((t) => ({ ...t, status: t.status === "not_supported" ? "not_supported" : "removed", reason: null, detail: null, retryable: false, widened: false }));
	},
};

// ------------------------------------------------------------ external firewalls

/**
 * The external-firewalls module's result for one firewall. Structurally the
 * same as its FirewallTargetResult (lib/platform/external-firewalls/service.ts),
 * so wiring it is one call:
 *   registerExternalFirewallEnforcer({ enforce: enforceOnExternalFirewalls, release: releaseFromExternalFirewalls })
 */
export type ExternalFirewallResult = {
	firewallId: string;
	firewallName: string;
	databaseConfigIds: string[];
	status: "applied" | "pending" | "failed" | "not_supported";
	reason: string | null;
	detail: string | null;
	retryable: boolean;
};

export type ExternalFirewallEnforcer = {
	enforce(input: {
		organisationId: string;
		databaseConfigIds: string[];
		actor: { kind: "ip" | "asn" | "country" | "agent"; value: string };
		action: BlockAction;
		paths: string[];
		expiresAt: Date | null;
		source: string;
		userId: string | null;
	}): Promise<ExternalFirewallResult[]>;
	release(organisationId: string, source: string): Promise<ExternalFirewallResult[]>;
};

let externalFirewalls: ExternalFirewallEnforcer | null = null;

export function registerExternalFirewallEnforcer(enforcer: ExternalFirewallEnforcer | null) {
	externalFirewalls = enforcer;
}

const firewallReason = (r: ExternalFirewallResult): TargetReason | null => {
	if (!r.reason) return null;
	if (r.status === "not_supported") return r.reason === "paths" ? "paths_not_supported" : r.reason === "action" ? "action_not_supported" : "actor_not_supported";
	return (["locked", "auth_failed", "forbidden", "not_found", "rate_limited", "quota", "rejected", "unavailable", "conflict", "misconfigured", "disabled"] as const).find((x) => x === r.reason) ?? "error";
};

const fromFirewall = (r: ExternalFirewallResult, status?: LayerStatus): LayerResult => ({
	layer: "external_firewall",
	databaseConfigId: r.databaseConfigIds[0] ?? null,
	targetRef: r.firewallId,
	targetName: r.firewallName,
	status: status ?? r.status,
	reason: firewallReason(r),
	detail: r.detail,
	retryable: r.retryable,
	widened: false,
});

export const externalFirewallLayer: BlockLayer = {
	id: "external_firewall",
	async enforce(ctx) {
		// Not installed: there is no firewall to report on (the block still reaches Edge and the SDKs).
		if (!externalFirewalls) return [];
		const results = await externalFirewalls.enforce({
			organisationId: ctx.organisationId,
			databaseConfigIds: ctx.environments.map((e) => e.databaseConfigId),
			actor: ctx.actor,
			action: ctx.action,
			paths: ctx.paths,
			expiresAt: ctx.expiresAt,
			source: ctx.source,
			userId: ctx.userId,
		});
		return results.map((r) => fromFirewall(r));
	},
	async release(ctx, targets) {
		if (!externalFirewalls) return targets.map((t) => ({ ...t, status: "removed", reason: null, detail: null, retryable: false, widened: false }));
		const results = await externalFirewalls.release(ctx.organisationId, ctx.source);
		const byId = new Map(results.map((r) => [r.firewallId, r]));
		return targets.map((t) => {
			if (t.status === "not_supported") return { ...t, reason: null, detail: null, retryable: false, widened: false };
			const r = t.targetRef ? byId.get(t.targetRef) : undefined;
			// A firewall's "applied" on release means the removal landed.
			if (!r || r.status === "applied") return { ...t, status: "removed", reason: null, detail: null, retryable: false, widened: false };
			return fromFirewall(r);
		});
	},
};

// ------------------------------------------------------------ RASP

/**
 * RASP stops attacks inside the app by attack type; it has no list of
 * addresses, networks or countries to refuse. The dialog says so rather than
 * leaving the layer out.
 */
export const raspLayer: BlockLayer = {
	id: "rasp",
	async enforce() {
		return [{ layer: "rasp", databaseConfigId: null, targetRef: null, targetName: "RASP", status: "not_supported", reason: "rasp_no_actor_list", detail: null, retryable: false, widened: false }];
	},
	async release(_ctx, targets) {
		return targets.map((t) => ({ ...t, reason: "rasp_no_actor_list" as const, detail: null, retryable: false, widened: false }));
	},
};
