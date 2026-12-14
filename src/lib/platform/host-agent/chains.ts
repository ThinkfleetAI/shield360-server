import { emptyState, type ChainState } from "@/lib/platform/rogue/chains/classify";
import { isAddress, isPublicAddress, type HostDetectionKind } from "./model";

// SHIELD: host agent findings in AI Defense's attack chains (#988). A host
// finding beyond a decoy hit joins the chain of the actor it is tied to:
//
//   the client   the one that reached the web process (its peer) or the
//                client of the Edge request that triggered it (correlate.ts)
//   the remote   a reverse shell's or a miner's destination: the attacker's
//                own listener or pool
//
// Kinds that mean the attack ran code on the machine are the chain's
// host_compromise stage (the fast path: "Edge probing, then RASP SQL
// injection, then a shell spawned on the host" is a full compromise); a
// credential read is data_access. Decoy touches stay trap hits
// (respond.ts), so they are not counted twice. Pure.

export const HOST_COMPROMISE_KINDS: readonly HostDetectionKind[] = ["shell_from_web", "reverse_shell", "crypto_miner", "container_escape", "privilege_escalation", "crumb_used", "ai_agent_enumeration"];
export const HOST_DATA_KINDS: readonly HostDetectionKind[] = ["metadata_credential_theft", "sensitive_file_read"];
const REMOTE_IS_ATTACKER: readonly HostDetectionKind[] = ["reverse_shell", "crypto_miner"];

export type ChainableDetection = { id: string; kind: HostDetectionKind; confidence: number; at: Date; remote: string | null; client: string | null };

/** The chain deltas of one detection: one per actor it is tied to (none for decoys and unattributed findings). */
export function hostChainDeltas(d: ChainableDetection): { actor: string; delta: ChainState }[] {
	const compromise = HOST_COMPROMISE_KINDS.includes(d.kind);
	if (!compromise && !HOST_DATA_KINDS.includes(d.kind)) return [];
	const actors = new Set<string>();
	if (d.client && (isAddress(d.client) ? isPublicAddress(d.client) : /^[0-9a-fA-F.:/]{2,64}$/.test(d.client))) actors.add(d.client);
	if (d.remote && REMOTE_IS_ATTACKER.includes(d.kind) && isPublicAddress(d.remote)) actors.add(d.remote);
	const ms = d.at.getTime();
	return [...actors].map((actor) => ({
		actor,
		delta: { ...emptyState(), hostFindings: 1, hostCompromise: compromise ? 1 : 0, hostKinds: [d.kind], hostRefs: [`host:${d.id}`.slice(0, 80)], hostConfidence: Math.min(1, Math.max(0, d.confidence)), firstMs: ms, lastMs: ms },
	}));
}
