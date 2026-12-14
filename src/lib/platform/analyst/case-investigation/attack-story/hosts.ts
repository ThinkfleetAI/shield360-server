import { covers } from "@/lib/platform/response-rules/decide";
import { maskAddress } from "./assemble";
import { toHostRecord, type HostDetectionRow, type HostRecord } from "./records";
import type { StoryWindow } from "./queries";

// SHIELD: investigation — the OS layer of an attack story: the host agent's
// detections (cli/internal/hostagent) in the window, joined to the client by
// the address the host saw (the connection's remote side, or the client
// Shield360 joined the detection to through Edge), or narrowed to one host.
// One indexed Postgres read ([databaseConfigId, at]), bounded by the window
// and a take; the host names in a second, bounded by the ids found. Labels
// only, never a command line or file contents; the remote side is masked to
// its network.

export const HOST_READ_LIMITS = { detections: 200, kept: 50 } as const;

export type HostMatch = {
	/** One full address: the detection's client or remote side is it. */
	address?: string;
	/** A network (/24, /48): the detection's client or remote side is in it. */
	network?: string;
	/** One host agent of the environment. */
	hostAgentId?: string;
};

type Row = HostDetectionRow & { client?: string | null };

/** Whether a detection belongs to what is being followed. Pure. */
export function hostMatches(row: Pick<Row, "client" | "remote" | "hostAgentId">, match: HostMatch): boolean {
	if (match.hostAgentId && row.hostAgentId !== match.hostAgentId) return false;
	const seen = [row.client, row.remote].filter((v): v is string => !!v);
	if (match.address) return seen.some((v) => v.toLowerCase() === match.address!.toLowerCase());
	if (match.network) {
		return seen.some((v) => {
			try {
				return covers(match.network!, v);
			} catch {
				return false;
			}
		});
	}
	return !!match.hostAgentId;
}

export type HostReader = {
	detections: (databaseConfigId: string, window: StoryWindow, match: HostMatch) => Promise<Row[]>;
	names: (databaseConfigId: string, ids: string[]) => Promise<Map<string, string>>;
};

export const liveHostReader: HostReader = {
	detections: async (databaseConfigId, window, match) => {
		const prisma = (await import("@/lib/prisma")).default;
		const near = match.address ? { OR: [{ client: match.address }, { remote: match.address }] } : match.network ? { OR: [{ client: { not: null } }, { remote: { not: null } }] } : {};
		return (await prisma.hostDetection.findMany({
			where: { databaseConfigId, at: { gte: window.start, lte: window.end }, ...(match.hostAgentId ? { hostAgentId: match.hostAgentId } : {}), ...near },
			orderBy: { at: "asc" },
			take: HOST_READ_LIMITS.detections,
			select: { id: true, hostAgentId: true, kind: true, severity: true, confidence: true, at: true, status: true, process: true, remote: true, remotePort: true, file: true, action: true, client: true, clientVia: true },
		})) as Row[];
	},
	names: async (databaseConfigId, ids) => {
		if (!ids.length) return new Map();
		const prisma = (await import("@/lib/prisma")).default;
		const rows = await prisma.hostAgent.findMany({ where: { id: { in: ids.slice(0, HOST_READ_LIMITS.kept) }, databaseConfigId }, select: { id: true, hostname: true } });
		return new Map(rows.map((r) => [r.id, r.hostname]));
	},
};

/** The host detections that belong to what is being followed, as story records. Nothing to match on reads nothing. */
export async function readHostRecords(databaseConfigId: string, window: StoryWindow, match: HostMatch, reader: HostReader = liveHostReader): Promise<{ records: HostRecord[]; truncated: boolean }> {
	if (!match.address && !match.network && !match.hostAgentId) return { records: [], truncated: false };
	const rows = await reader.detections(databaseConfigId, window, match);
	const kept = rows.filter((r) => hostMatches(r, match)).slice(0, HOST_READ_LIMITS.kept);
	const names = await reader.names(databaseConfigId, Array.from(new Set(kept.map((r) => r.hostAgentId))));
	const records = kept.map((r) => toHostRecord({ ...r, hostname: names.get(r.hostAgentId) ?? "" }, maskAddress)).filter((r): r is HostRecord => !!r);
	return { records, truncated: rows.length >= HOST_READ_LIMITS.detections || kept.length >= HOST_READ_LIMITS.kept };
}
