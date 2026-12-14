import { writeAuditEvent } from "@/lib/audit/record";
import { consoleLog } from "@/utils/log";
import type { ChainState } from "@/lib/platform/rogue/chains/classify";
import { hostChainDeltas } from "./chains";
import { FANOUT_KINDS, isPublicAddress, type HostDetectionKind, type HostSettings } from "./model";
import type { HostRow, StoredDetection } from "./store";

// SHIELD: host agent — what Shield360 does with a host's detections, beyond
// storing them (the host already did its own part, guarded, on the box):
//
//   trap      a decoy port touched is a trap hit for that address (AI
//             Defense's fast path: the address's attack chain is confirmed
//             at once, and AI Defense responds by its own settings)
//   fan-out   an attacker's address (a reverse shell's destination, a miner's
//             pool, a decoy port's visitor) is blocked everywhere (Edge, the
//             Defend SDK feed, external firewalls and every host agent of the
//             environment, in seconds) when the organization's host settings
//             are automatic, fan-out is on and the confidence is at the
//             threshold. Public addresses only; the block's own guards (allow
//             list, protected addresses) still apply. One block per address
//             and environment while it lasts.
//   client    a detection tied to a web process was joined to the client
//             that triggered it (correlate.ts: its peer, or Edge's request
//             on that connection). With the same settings, that client is
//             blocked at Edge through the protection triangle's fast path
//             (the shared block every Edge follows within seconds) and
//             everywhere else (block everywhere).
//   chains    findings beyond decoy hits join the actor's attack chain
//             (chains.ts): a shell from the web process is the chain's
//             host_compromise stage.
//   audit     every automatic block is recorded, as the host agent's.

export const HOST_AGENT_ACTOR = "shield360:host-agent";

export type FanOutDeps = {
	block(input: { organisationId: string; databaseConfigId: string; address: string; ttlMinutes: number; reason: string }): Promise<string | null>;
	trap(hit: { id: string; databaseConfigId: string; trap: string; actor: string; at: Date }): void;
	audit(organisationId: string, action: string, targetId: string, metadata: Record<string, unknown>): Promise<void>;
	link(detectionId: string, blockId: string): Promise<void>;
	/** The fast path: every Edge of the environment blocks the client within seconds (edge_flagged_clients, block). */
	flag(input: { databaseConfigId: string; address: string; ttlSeconds: number }): Promise<void>;
	/** A finding joins an actor's attack chain (AI Defense). */
	chain(databaseConfigId: string, actor: string, delta: ChainState): void;
};

/** Kinds that, tied to a web request, mean the client attacked through the app. */
export const WEB_CLIENT_KINDS: readonly HostDetectionKind[] = ["shell_from_web", "reverse_shell", "crumb_used", "privilege_escalation", "container_escape", "metadata_credential_theft", "sensitive_file_read", "ai_agent_enumeration"];

/** Whether the client a web detection was joined to is blocked (pure): the same gates as fan-out. */
export function clientDecision(d: Pick<StoredDetection, "kind" | "confidence"> & { client: string | null }, s: Pick<HostSettings, "mode" | "fanOut" | "threshold" | "allowAddresses">): { block: true; address: string } | { block: false; reason: string } {
	if (!WEB_CLIENT_KINDS.includes(d.kind)) return { block: false, reason: "kind" };
	if (!d.client || !isPublicAddress(d.client)) return { block: false, reason: "not_public" };
	if (s.mode !== "auto") return { block: false, reason: "monitor_mode" };
	if (!s.fanOut) return { block: false, reason: "fan_out_off" };
	if (d.confidence < s.threshold) return { block: false, reason: "below_threshold" };
	if (s.allowAddresses.includes(d.client)) return { block: false, reason: "allow_listed" };
	return { block: true, address: d.client };
}

/** Which detections Shield360 blocks everywhere, and why not for the others (pure). */
export function fanOutDecision(d: Pick<StoredDetection, "kind" | "remote" | "confidence">, s: Pick<HostSettings, "mode" | "fanOut" | "threshold" | "allowAddresses">): { block: true; address: string } | { block: false; reason: string } {
	if (!FANOUT_KINDS.includes(d.kind)) return { block: false, reason: "kind" };
	if (!d.remote || !isPublicAddress(d.remote)) return { block: false, reason: "not_public" };
	if (s.mode !== "auto") return { block: false, reason: "monitor_mode" };
	if (!s.fanOut) return { block: false, reason: "fan_out_off" };
	if (d.confidence < s.threshold) return { block: false, reason: "below_threshold" };
	if (s.allowAddresses.includes(d.remote)) return { block: false, reason: "allow_listed" };
	return { block: true, address: d.remote };
}

export async function respondToDetections(host: Pick<HostRow, "hostname" | "databaseConfigId">, organisationId: string, created: (StoredDetection & { client?: string | null })[], settings: HostSettings, deps: FanOutDeps): Promise<{ blocked: number; traps: number }> {
	let blocked = 0;
	let traps = 0;
	const done = new Set<string>();
	for (const d of created) {
		for (const { actor, delta } of hostChainDeltas({ id: d.id, kind: d.kind, confidence: d.confidence, at: d.at, remote: d.remote, client: d.client ?? null })) deps.chain(host.databaseConfigId, actor, delta);
		const web = clientDecision({ kind: d.kind, confidence: d.confidence, client: d.client ?? null }, settings);
		if (web.block && !done.has(web.address)) {
			done.add(web.address);
			try {
				await deps.flag({ databaseConfigId: host.databaseConfigId, address: web.address, ttlSeconds: settings.ttlMinutes * 60 });
				const blockId = await deps.block({ organisationId, databaseConfigId: host.databaseConfigId, address: web.address, ttlMinutes: settings.ttlMinutes, reason: `Host agent: ${d.kind} on ${host.hostname}, triggered by this client`.slice(0, 300) });
				blocked++;
				if (blockId) await deps.link(d.id, blockId);
				await deps.audit(organisationId, "host_agent.block_client", blockId ?? web.address, { databaseConfigId: host.databaseConfigId, kind: d.kind, confidence: d.confidence, host: host.hostname, ttlMinutes: settings.ttlMinutes, edge: true });
			} catch (error) {
				consoleLog(`host agent: client block failed: ${error instanceof Error ? error.name : "error"}`);
			}
		}
		if (d.kind === "decoy_port_touched" && d.remote && isPublicAddress(d.remote)) {
			deps.trap({ id: `host-${d.id}`.slice(0, 128), databaseConfigId: host.databaseConfigId, trap: `host decoy port ${d.localPort ?? ""} on ${host.hostname}`.slice(0, 200), actor: d.remote, at: d.at });
			traps++;
		}
		const decision = fanOutDecision(d, settings);
		if (!decision.block || done.has(decision.address)) continue;
		done.add(decision.address);
		try {
			const blockId = await deps.block({ organisationId, databaseConfigId: host.databaseConfigId, address: decision.address, ttlMinutes: settings.ttlMinutes, reason: `Host agent: ${d.kind} on ${host.hostname}`.slice(0, 300) });
			if (!blockId) continue;
			blocked++;
			await deps.link(d.id, blockId);
			await deps.audit(organisationId, "host_agent.block_everywhere", blockId, { databaseConfigId: host.databaseConfigId, kind: d.kind, confidence: d.confidence, host: host.hostname, ttlMinutes: settings.ttlMinutes });
		} catch (error) {
			consoleLog(`host agent: fan-out failed: ${error instanceof Error ? error.name : "error"}`);
		}
	}
	return { blocked, traps };
}

export const liveFanOutDeps: FanOutDeps = {
	async block({ organisationId, databaseConfigId, address, ttlMinutes, reason }) {
		const prisma = (await import("@/lib/prisma")).default;
		const active = await prisma.blockAction.findFirst({ where: { organisationId, actorKind: "ip", actorValue: address, databaseConfigIds: { has: databaseConfigId }, undoneAt: null, expiresAt: { gt: new Date() } }, select: { id: true } });
		if (active) return null;
		const { environmentsOf } = await import("@/lib/platform/blocking/scope");
		const environments = await environmentsOf(organisationId, { ids: [databaseConfigId] });
		if (!environments.length) return null;
		const { blockEverywhere } = await import("@/lib/platform/blocking/service");
		const view = await blockEverywhere({
			organisationId,
			userId: HOST_AGENT_ACTOR,
			callerAddress: null,
			origin: "host_agent",
			environments,
			request: { actor: { kind: "ip", value: address }, action: "block", paths: [], scope: { kind: "environment" }, ttlMinutes, widenPaths: false, reason },
		});
		return view.id;
	},
	trap(hit) {
		void import("@/lib/platform/rogue/traps")
			.then(({ reportTrapHit }) => reportTrapHit({ id: hit.id.replace(/[^A-Za-z0-9_.:-]/g, "_"), databaseConfigId: hit.databaseConfigId, kind: "decoy", trap: hit.trap, actorKind: "client_ip", actor: hit.actor, at: hit.at }))
			.catch(() => undefined);
	},
	async audit(organisationId, action, targetId, metadata) {
		await writeAuditEvent({ category: "change", action, outcome: "success", targetType: "block_action", targetId, metadata }, { actorType: "system", actorId: HOST_AGENT_ACTOR, organisationId }).catch(() => undefined);
	},
	async link(detectionId, blockId) {
		const { linkBlock } = await import("./store");
		await linkBlock(detectionId, blockId);
	},
	async flag({ databaseConfigId, address, ttlSeconds }) {
		const { recordFlaggedClients, MAX_FLAGGED_TTL_SECONDS, MIN_FLAGGED_TTL_SECONDS } = await import("@/lib/platform/edge/flagged-clients");
		const { blockRefusal, canonicalAddress } = await import("@/lib/platform/edge/block-address");
		if (blockRefusal(address)) return;
		await recordFlaggedClients(databaseConfigId, [{ address: canonicalAddress(address), ttlSeconds: Math.min(MAX_FLAGGED_TTL_SECONDS, Math.max(MIN_FLAGGED_TTL_SECONDS, ttlSeconds)), block: true }]);
	},
	chain(databaseConfigId, actor, delta) {
		void import("@/lib/platform/rogue/trigger").then(({ noteHostFinding }) => noteHostFinding(databaseConfigId, actor, delta)).catch(() => undefined);
	},
};
