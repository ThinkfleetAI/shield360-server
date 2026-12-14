import { createHash, randomBytes } from "crypto";
import prisma from "@/lib/prisma";
import type { AuthenticatedCollector } from "@/lib/platform/collector/enrollment";
import {
	DEFAULT_HOST_SETTINGS,
	MAC_FILE_READS,
	HOST_DECISIONS_EVERY_SECONDS,
	HOST_FRESH_MS,
	HOST_HEARTBEAT_EVERY_SECONDS,
	isAddress,
	isPublicAddress,
	orderIssues,
	parseCrumb,
	type HostCoverage,
	type HostDetail,
	type HostDetectionKind,
	type HostHeartbeat,
	type HostIssue,
	type HostSettings,
	type HostSeverity,
	type HostSummary,
	type ParsedDetection,
	type ParsedReport,
	type PersonActionRequest,
} from "./model";
import { CRUMB_EPOCH_SECONDS, CRUMB_GRACE, hostFingerprint } from "./crumbs";

// SHIELD: host agent — Postgres storage for hosts, their detections, the
// actions people ask of them and the organization's settings. Callers have
// authorized: an agent through its collector token (its host and
// environment come from the token, never the body), a person through the
// route's access check and the environment it resolved.

export type HostRow = {
	id: string;
	databaseConfigId: string;
	deviceId: string;
	hostname: string;
	os: string;
	arch: string;
	kernel: string;
	version: string;
	node: string;
	cluster: string;
	sensor: string;
	coverage: unknown;
	fallback: string;
	firewall: string;
	pods: boolean;
	listening: unknown;
	decoys: unknown;
	actions: unknown;
	stats: unknown;
	decoyKey: string;
	lastHeartbeatAt: Date | null;
};

const MAX_DETECTIONS_PER_HOST = 5000;

/** Decision block ids for Edge's shared blocks (edge_flagged_clients), beside block everywhere's ids. */
export const EDGE_FLAG_PREFIX = "edge-flag-";

/** The host behind an agent's token, made on its first call. */
export async function hostOf(collector: AuthenticatedCollector): Promise<HostRow> {
	const found = (await prisma.hostAgent.findUnique({ where: { deviceId: collector.id } })) as HostRow | null;
	if (found) return found;
	return (await prisma.hostAgent.upsert({
		where: { deviceId: collector.id },
		create: { databaseConfigId: collector.databaseConfigId, deviceId: collector.id, hostname: collector.hostname.slice(0, 128), decoyKey: randomBytes(32).toString("base64") },
		update: {},
	})) as HostRow;
}

export async function recordHeartbeat(host: HostRow, beat: HostHeartbeat, now = new Date()): Promise<void> {
	await prisma.hostAgent.update({
		where: { id: host.id },
		data: {
			hostname: beat.hostname || host.hostname,
			os: beat.os,
			arch: beat.arch,
			kernel: beat.kernel,
			version: beat.version,
			node: beat.node,
			cluster: beat.cluster,
			sensor: beat.coverage.mode,
			coverage: beat.coverage,
			fallback: beat.fallback,
			firewall: beat.firewall,
			pods: beat.pods,
			listening: beat.listening,
			decoys: beat.decoys,
			actions: beat.actions,
			stats: { ...beat.stats, queue: beat.queue },
			lastHeartbeatAt: now,
		},
	});
}

// ------------------------------------------------------------------ settings

type SettingsRow = Omit<HostSettings, "mode" | "actions" | "macFileReads"> & { mode: string; actions: string[]; macFileReads: string };

export async function getHostSettings(organisationId: string): Promise<HostSettings> {
	const row = (await prisma.hostAgentSettings.findUnique({ where: { organisationId } })) as SettingsRow | null;
	if (!row) return { ...DEFAULT_HOST_SETTINGS };
	return {
		mode: row.mode === "auto" ? "auto" : "monitor",
		threshold: row.threshold,
		actions: row.actions.filter((a): a is HostSettings["actions"][number] => ["block_ip", "freeze", "kill", "quarantine_pod"].includes(a)),
		ttlMinutes: row.ttlMinutes,
		allowProcesses: row.allowProcesses,
		allowAddresses: row.allowAddresses,
		managementAddresses: row.managementAddresses,
		captureArgs: row.captureArgs,
		honeypots: row.honeypots,
		decoyPorts: row.decoyPorts,
		fanOut: row.fanOut,
		decoyUploads: row.decoyUploads ?? false,
		persistenceWatch: row.persistenceWatch ?? true,
		strictCredentialReads: row.strictCredentialReads ?? false,
		macFileReads: (MAC_FILE_READS as readonly string[]).includes(row.macFileReads) ? (row.macFileReads as HostSettings["macFileReads"]) : "auto",
	};
}

export async function saveHostSettings(organisationId: string, userId: string, s: HostSettings): Promise<HostSettings> {
	const data = { ...s, updatedByUserId: userId };
	await prisma.hostAgentSettings.upsert({ where: { organisationId }, create: { organisationId, ...data }, update: data });
	return s;
}

/** What the agent reads with its heartbeat (cli/internal/hostagent Settings). crumbSecret: the environment's (null: the host keeps its own key). */
export function heartbeatReply(host: Pick<HostRow, "decoyKey" | "cluster" | "node" | "deviceId">, s: HostSettings, crumbSecret: string | null = null, servedDirs: string[] = []) {
	return {
		settings: {
			mode: s.mode,
			threshold: s.threshold,
			actions: Object.fromEntries(s.actions.map((a) => [a, true])),
			ttlMinutes: s.ttlMinutes,
			allowProcesses: s.allowProcesses,
			allowAddresses: s.allowAddresses,
			managementAddresses: s.managementAddresses,
			captureArgs: s.captureArgs,
			honeypots: { enabled: s.honeypots, files: [], ports: s.decoyPorts, uploadFolders: s.honeypots && s.decoyUploads },
			decoyKey: host.decoyKey,
			crumbs: { secret: crumbSecret ?? "", epochSeconds: CRUMB_EPOCH_SECONDS, grace: CRUMB_GRACE, owner: hostFingerprint(host.deviceId) },
			// SHIELD: uploads — the folders the web server serves, watched for executable files.
			uploads: { servedDirs },
			// SHIELD: persistence — the persistence watch (the agent keeps it on when this is absent).
			persistence: { enabled: s.persistenceWatch },
			// SHIELD: credential owners — runtimes reading credential files at full strength.
			strictCredentialReads: s.strictCredentialReads,
			// SHIELD: macos file reads — the file-read policy (Linux and Windows ignore it).
			macFileReads: s.macFileReads,
		},
		everySeconds: HOST_HEARTBEAT_EVERY_SECONDS,
	};
}

// ------------------------------------------------------------------ decisions

export type HostDecisions = {
	version: string;
	everySeconds: number;
	blocks: { id: string; address: string; expiresAt: string }[];
	actions: { id: string; kind: string; pid?: number; start?: number; name?: string; podUid?: string; address?: string; ttlMinutes?: number; undo?: string }[];
};

/**
 * Every block placed for the host's environment (block everywhere: single
 * addresses; a network or another kind of actor is Edge's and the firewalls'),
 * and the actions people asked of this host in the last hour.
 */
export async function hostDecisions(host: Pick<HostRow, "id" | "databaseConfigId">, now = new Date()): Promise<HostDecisions> {
	const [blocks, actions, flagged] = await Promise.all([
		prisma.blockAction.findMany({
			where: { databaseConfigIds: { has: host.databaseConfigId }, actorKind: "ip", action: "block", undoneAt: null, expiresAt: { gt: now } },
			select: { id: true, actorValue: true, expiresAt: true },
			orderBy: { createdAt: "desc" },
			take: 4000,
		}),
		prisma.hostAction.findMany({
			where: { hostAgentId: host.id, status: "pending", createdAt: { gt: new Date(now.getTime() - 3_600_000) } },
			orderBy: { createdAt: "asc" },
			take: 200,
		}),
		// The protection triangle's fast path: clients an app verdict, a trap or a host blocked at Edge.
		prisma.edgeFlaggedClient.findMany({
			where: { databaseConfigId: host.databaseConfigId, block: true, expiresAt: { gt: now } },
			select: { id: true, address: true, expiresAt: true },
			orderBy: { expiresAt: "desc" },
			take: 2000,
		}),
	]);
	const listed = new Set(blocks.map((b) => b.actorValue));
	const out: HostDecisions = {
		version: "",
		everySeconds: HOST_DECISIONS_EVERY_SECONDS,
		blocks: [
			...blocks.filter((b) => isAddress(b.actorValue)).map((b) => ({ id: b.id, address: b.actorValue, expiresAt: b.expiresAt.toISOString() })),
			...flagged.filter((f) => isPublicAddress(f.address) && !listed.has(f.address)).map((f) => ({ id: `${EDGE_FLAG_PREFIX}${f.id}`, address: f.address, expiresAt: f.expiresAt.toISOString() })),
		],
		actions: actions.map((a) => {
			const t = (a.target ?? {}) as Record<string, unknown>;
			const base = { id: a.id, kind: a.kind, ttlMinutes: a.ttlMinutes };
			if (a.kind === "undo") return { ...base, undo: String(t.undo ?? "") };
			if (a.kind === "block_ip") return { ...base, address: String(t.address ?? "") };
			if (a.kind === "quarantine_pod") return { ...base, podUid: String(t.podUid ?? "") };
			return { ...base, pid: Number(t.pid) || 0, start: Number(t.start) || 0, name: String(t.name ?? "") };
		}),
	};
	out.version = createHash("sha256").update(JSON.stringify([out.blocks, out.actions])).digest("hex").slice(0, 32);
	return out;
}

// ------------------------------------------------------------------ report

export type StoredDetection = ParsedDetection & { id: string; databaseConfigId: string; hostAgentId: string; hostname: string };

/** Store a report: new detections (repeats ignored) and action results. Returns the new detections. */
export async function ingestReport(host: HostRow, report: ParsedReport, now = new Date()): Promise<StoredDetection[]> {
	const created: StoredDetection[] = [];
	for (const d of report.detections) {
		try {
			const row = await prisma.hostDetection.create({
				data: {
					databaseConfigId: host.databaseConfigId,
					hostAgentId: host.id,
					agentDetectionId: d.agentDetectionId,
					kind: d.kind,
					severity: d.severity,
					confidence: d.confidence,
					at: d.at,
					process: d.process ?? undefined,
					remote: d.remote,
					remotePort: d.remotePort,
					localPort: d.localPort,
					file: d.file,
					category: d.category,
					peer: d.peer,
					peerConns: d.peerConns,
					decoy: d.decoy,
					evidence: d.evidence,
					score: d.score ?? undefined,
					crumb: d.crumb ?? undefined,
					action: d.action ?? undefined,
				},
				select: { id: true },
			});
			created.push({ ...d, id: row.id, databaseConfigId: host.databaseConfigId, hostAgentId: host.id, hostname: host.hostname });
		} catch (error) {
			if ((error as { code?: string })?.code !== "P2002") throw error; // P2002: already stored
		}
	}
	for (const r of report.actionResults) {
		const status = r.status === "undone" ? "expired" : r.status;
		await prisma.hostAction.updateMany({ where: { id: r.id, hostAgentId: host.id }, data: { status, reason: r.reason || null, expiresAt: r.expires } });
	}
	// Each block's outcome on this host (block everywhere's list says "applied on 3 of 4 hosts").
	for (const r of report.blockResults) {
		if (r.id.startsWith(EDGE_FLAG_PREFIX)) continue; // Edge's shared blocks are not block everywhere entries
		await prisma.hostBlockResult.upsert({
			where: { blockId_hostAgentId: { blockId: r.id, hostAgentId: host.id } },
			create: { databaseConfigId: host.databaseConfigId, hostAgentId: host.id, blockId: r.id, status: r.status, reason: r.reason || null },
			update: { status: r.status, reason: r.reason || null },
		});
	}
	if (created.length) await trimDetections(host.id);
	void now;
	return created;
}

async function trimDetections(hostAgentId: string) {
	const count = await prisma.hostDetection.count({ where: { hostAgentId } });
	if (count <= MAX_DETECTIONS_PER_HOST) return;
	const cut = await prisma.hostDetection.findMany({ where: { hostAgentId }, orderBy: { at: "desc" }, skip: MAX_DETECTIONS_PER_HOST, take: 1, select: { at: true } });
	if (cut[0]) await prisma.hostDetection.deleteMany({ where: { hostAgentId, at: { lte: cut[0].at }, status: "resolved" } });
}

/** Records the client and Edge request each detection was joined to (correlate.ts). */
export async function recordCorrelations(hostAgentId: string, found: Map<string, { client: string; via: string; edgeRequestId: string | null }>) {
	for (const [id, c] of found) {
		await prisma.hostDetection.updateMany({ where: { id, hostAgentId }, data: { client: c.client, clientVia: c.via, edgeRequestId: c.edgeRequestId } });
	}
}

export async function linkBlock(detectionId: string, blockId: string) {
	await prisma.hostDetection.updateMany({ where: { id: detectionId }, data: { blockId } });
}

// ------------------------------------------------------------------ views

const coverageOf = (v: unknown): HostCoverage => {
	const c = (v && typeof v === "object" ? v : {}) as Partial<HostCoverage>;
	return {
		mode: String(c.mode ?? "unknown"),
		exec: !!c.exec,
		args: !!c.args,
		connect: !!c.connect,
		listen: !!c.listen,
		accept: !!c.accept,
		files: !!c.files,
		fileProcess: !!c.fileProcess,
		privilege: !!c.privilege,
		namespaces: !!c.namespaces,
		modules: !!c.modules,
		note: String(c.note ?? ""),
	};
};

const emptyOpen = (): Record<HostSeverity, number> => ({ critical: 0, high: 0, medium: 0, low: 0 });

function summaryOf(h: HostRow, open: Record<HostSeverity, number>, latest: HostSummary["latest"], now: Date): HostSummary {
	return {
		id: h.id,
		hostname: h.hostname,
		os: h.os,
		kernel: h.kernel,
		version: h.version,
		node: h.node,
		cluster: h.cluster,
		sensor: h.sensor,
		coverage: coverageOf(h.coverage),
		fallback: h.fallback,
		firewall: h.firewall,
		pods: h.pods,
		reporting: !!h.lastHeartbeatAt && now.getTime() - h.lastHeartbeatAt.getTime() < HOST_FRESH_MS,
		lastHeartbeatAt: h.lastHeartbeatAt?.toISOString() ?? null,
		databaseConfigId: h.databaseConfigId,
		open,
		latest,
	};
}

/** The hosts of these environments, the ones with open critical issues first. */
export async function listHosts(databaseConfigIds: string[], now = new Date()): Promise<HostSummary[]> {
	if (!databaseConfigIds.length) return [];
	const hosts = (await prisma.hostAgent.findMany({ where: { databaseConfigId: { in: databaseConfigIds } }, orderBy: { hostname: "asc" }, take: 1000 })) as HostRow[];
	if (!hosts.length) return [];
	const ids = hosts.map((h) => h.id);
	const [counts, latest] = await Promise.all([
		prisma.hostDetection.groupBy({ by: ["hostAgentId", "severity"], where: { hostAgentId: { in: ids }, status: "open" }, _count: { _all: true } }),
		prisma.hostDetection.findMany({ where: { hostAgentId: { in: ids } }, orderBy: { at: "desc" }, distinct: ["hostAgentId"], select: { hostAgentId: true, kind: true, at: true, severity: true } }),
	]);
	const open = new Map<string, Record<HostSeverity, number>>();
	for (const c of counts) {
		const o = open.get(c.hostAgentId) ?? emptyOpen();
		if (c.severity in o) o[c.severity as HostSeverity] += c._count._all;
		open.set(c.hostAgentId, o);
	}
	const last = new Map(latest.map((l) => [l.hostAgentId, { kind: l.kind as HostDetectionKind, at: l.at.toISOString(), severity: l.severity as HostSeverity }]));
	const out = hosts.map((h) => summaryOf(h, open.get(h.id) ?? emptyOpen(), last.get(h.id) ?? null, now));
	const weight = (s: HostSummary) => s.open.critical * 1000 + s.open.high * 100 + s.open.medium * 10 + s.open.low;
	return out.sort((a, b) => weight(b) - weight(a) || a.hostname.localeCompare(b.hostname));
}

/** SHIELD: install everything — how many host agents this environment has, and how many checked in recently. */
export async function countHosts(databaseConfigId: string, now = new Date()): Promise<{ enrolled: number; reporting: number }> {
	const since = new Date(now.getTime() - HOST_FRESH_MS);
	const [enrolled, reporting] = await Promise.all([
		prisma.hostAgent.count({ where: { databaseConfigId } }),
		prisma.hostAgent.count({ where: { databaseConfigId, lastHeartbeatAt: { gte: since } } }),
	]);
	return { enrolled, reporting };
}

export async function getHost(id: string, databaseConfigIds: string[]): Promise<HostRow | null> {
	return (await prisma.hostAgent.findFirst({ where: { id, databaseConfigId: { in: databaseConfigIds } } })) as HostRow | null;
}

type DetectionRow = {
	id: string;
	kind: string;
	severity: string;
	confidence: number;
	at: Date;
	status: string;
	process: unknown;
	remote: string | null;
	remotePort: number | null;
	localPort: number | null;
	file: string | null;
	peer: string | null;
	client?: string | null;
	clientVia?: string | null;
	edgeRequestId?: string | null;
	decoy: string | null;
	evidence: string[];
	score: unknown;
	crumb?: unknown;
	action: unknown;
	blockId: string | null;
};

export function issueOf(r: DetectionRow, alsoSeen: string[] = [], hostOwners: ReadonlyMap<string, string> = new Map()): HostIssue {
	const crumb = parseCrumb(r.crumb);
	const p = (r.process && typeof r.process === "object" ? r.process : null) as Record<string, unknown> | null;
	return {
		id: r.id,
		kind: r.kind as HostDetectionKind,
		severity: r.severity as HostSeverity,
		confidence: r.confidence,
		at: r.at.toISOString(),
		status: r.status === "resolved" ? "resolved" : "open",
		process: p ? { pid: Number(p.pid) || 0, start: Number(p.start) || 0, name: String(p.name ?? ""), parent: String(p.parent ?? ""), container: String(p.container ?? ""), podUid: String(p.podUid ?? "") } : null,
		remote: r.remote,
		remotePort: r.remotePort,
		localPort: r.localPort,
		file: r.file,
		peer: r.peer,
		decoy: r.decoy,
		evidence: r.evidence,
		score: (r.score as HostIssue["score"]) ?? null,
		crumb,
		client: r.client ?? null,
	clientVia: r.clientVia === "peer" || r.clientVia === "edge" ? r.clientVia : null,
	edgeRequestId: r.edgeRequestId ?? null,
	crumbHost: crumb?.owner ? (hostOwners.get(crumb.owner) ?? null) : null,
		action: (r.action as HostIssue["action"]) ?? null,
		blockId: r.blockId,
		alsoSeen,
	};
}

/** The other layers that saw these addresses in the environment (the correlated view). */
export async function alsoSeenAt(databaseConfigId: string, addresses: string[], now = new Date()): Promise<Map<string, string[]>> {
	const out = new Map<string, string[]>();
	const list = Array.from(new Set(addresses.filter(isAddress))).slice(0, 200);
	if (!list.length) return out;
	const since = new Date(now.getTime() - 24 * 3_600_000);
	const [chains, responses] = await Promise.all([
		prisma.attackChain.findMany({ where: { databaseConfigId, actor: { in: list }, lastSeen: { gte: since } }, select: { actor: true, evidence: true } }).catch(() => []),
		prisma.responseAction.findMany({ where: { databaseConfigId, targetKind: "client_ip", target: { in: list }, createdAt: { gte: since } }, select: { target: true } }).catch(() => []),
	]);
	const add = (a: string, layer: string) => {
		const l = out.get(a) ?? [];
		if (!l.includes(layer)) l.push(layer);
		out.set(a, l);
	};
	for (const c of chains) {
		add(c.actor, "attack_chain");
		const ev = Array.isArray(c.evidence) ? (c.evidence as { source?: string }[]) : [];
		for (const e of ev) if (e?.source === "edge" || e?.source === "waf" || e?.source === "rasp") add(c.actor, e.source === "waf" ? "edge" : e.source);
	}
	for (const r of responses) add(r.target, "edge_decision");
	return out;
}

/** The environment's hosts by crumb fingerprint (lib/platform/host-agent/crumbs.ts). */
export async function hostOwnersOf(databaseConfigId: string): Promise<Map<string, string>> {
	const hosts = await prisma.hostAgent.findMany({ where: { databaseConfigId }, select: { deviceId: true, hostname: true }, take: 1000 });
	return new Map(hosts.map((x) => [hostFingerprint(x.deviceId), x.hostname]));
}

export async function hostDetail(h: HostRow, now = new Date()): Promise<HostDetail> {
	const [rows, requested] = await Promise.all([
		prisma.hostDetection.findMany({ where: { hostAgentId: h.id }, orderBy: { at: "desc" }, take: 200 }),
		prisma.hostAction.findMany({ where: { hostAgentId: h.id }, orderBy: { createdAt: "desc" }, take: 50 }),
	]);
	const [seen, owners] = await Promise.all([alsoSeenAt(h.databaseConfigId, rows.flatMap((r) => [r.remote ?? "", r.peer ?? ""]), now), hostOwnersOf(h.databaseConfigId)]);
	const issues = orderIssues(
		rows.map((r) => {
			const layers = [...(seen.get(r.remote ?? "") ?? []), ...(seen.get(r.peer ?? "") ?? [])];
			const c = parseCrumb(r.crumb);
			// A crumb minted for someone who is not a host was served by Edge: the same trail as Edge's honeypots.
			if (c?.owner && c.foreign && !owners.has(c.owner) && !layers.includes("edge_honeypot")) layers.push("edge_honeypot");
			return issueOf(r as DetectionRow, layers, owners);
		}),
	);
	const open = emptyOpen();
	for (const i of issues) if (i.status === "open") open[i.severity] += 1;
	const latest = rows[0] ? { kind: rows[0].kind as HostDetectionKind, at: rows[0].at.toISOString(), severity: rows[0].severity as HostSeverity } : null;
	const decoys = (h.decoys && typeof h.decoys === "object" ? h.decoys : {}) as HostDetail["decoys"];
	const stats = (h.stats && typeof h.stats === "object" ? h.stats : {}) as HostDetail["stats"];
	return {
		...summaryOf(h, open, latest, now),
		listening: Array.isArray(h.listening) ? (h.listening as HostDetail["listening"]) : [],
		decoys: { files: Number(decoys.files) || 0, ports: Array.isArray(decoys.ports) ? decoys.ports : [], skipped: Array.isArray(decoys.skipped) ? decoys.skipped : [], uploadFolders: Number(decoys.uploadFolders) || 0, uploadsIssue: decoys.uploadsIssue === "no_file_sensor" || decoys.uploadsIssue === "no_web_roots" ? decoys.uploadsIssue : "" },
		actionsInForce: Array.isArray(h.actions) ? (h.actions as HostDetail["actionsInForce"]) : [],
		issues,
		requested: requested.map((a) => ({ id: a.id, kind: a.kind, status: a.status, reason: a.reason, target: (a.target ?? {}) as Record<string, unknown>, createdAt: a.createdAt.toISOString(), expiresAt: a.expiresAt?.toISOString() ?? null })),
		stats: { events: Number(stats.events) || 0, dropped: Number(stats.dropped) || 0, capped: Number(stats.capped) || 0 },
	};
}

// ------------------------------------------------------------------ person actions

export async function requestAction(h: HostRow, req: PersonActionRequest, userId: string) {
	const target: Record<string, unknown> =
		req.kind === "block_ip" ? { address: req.address } : req.kind === "quarantine_pod" ? { podUid: req.podUid } : { pid: req.pid, start: req.start, name: req.name };
	return prisma.hostAction.create({
		data: { databaseConfigId: h.databaseConfigId, hostAgentId: h.id, detectionId: req.detectionId, kind: req.kind, target: target as object, ttlMinutes: req.ttlMinutes, requestedByUserId: userId },
	});
}

/** Undo an action in force on the host: a new "undo" action the host runs. */
export async function requestUndo(h: HostRow, actionId: string, userId: string) {
	return prisma.hostAction.create({ data: { databaseConfigId: h.databaseConfigId, hostAgentId: h.id, kind: "undo", target: { undo: actionId }, ttlMinutes: 1, requestedByUserId: userId } });
}

export async function resolveDetection(id: string, databaseConfigIds: string[], userId: string, status: "open" | "resolved", now = new Date()) {
	const { count } = await prisma.hostDetection.updateMany({
		where: { id, databaseConfigId: { in: databaseConfigIds } },
		data: status === "resolved" ? { status, resolvedAt: now, resolvedByUserId: userId } : { status, resolvedAt: null, resolvedByUserId: null },
	});
	return count > 0;
}

export async function getDetection(id: string, databaseConfigIds: string[]) {
	return prisma.hostDetection.findFirst({ where: { id, databaseConfigId: { in: databaseConfigIds } } });
}

// ------------------------------------------------------------------ AI Defense / rules engine

/** Hosts reporting in an environment, and how many see with eBPF. */
export async function hostCoverage(databaseConfigId: string, now = new Date()): Promise<{ hosts: number; ebpf: number }> {
	const rows = await prisma.hostAgent.findMany({ where: { databaseConfigId, lastHeartbeatAt: { gte: new Date(now.getTime() - HOST_FRESH_MS) } }, select: { sensor: true }, take: 5000 });
	return { hosts: rows.length, ebpf: rows.filter((r) => r.sensor === "ebpf").length };
}

export type HostReading = { hosts: number; detections: number; critical: number; acted: number; byKind: { kind: string; count: number }[] };

export async function hostReading(databaseConfigId: string, window: { start: Date; end: Date }, now = new Date()): Promise<HostReading> {
	const where = { databaseConfigId, at: { gte: window.start, lte: window.end } };
	// Settled, not Promise.all: one failed read must not leave the others' rejections unhandled.
	const settled = await Promise.allSettled([
		hostCoverage(databaseConfigId, now),
		Promise.resolve().then(() => prisma.hostDetection.groupBy({ by: ["kind"], where, _count: { _all: true } })),
		Promise.resolve().then(() => prisma.hostDetection.count({ where: { ...where, severity: "critical" } })),
		Promise.resolve().then(() => prisma.hostDetection.count({ where: { ...where, OR: [{ blockId: { not: null } }, { action: { path: ["status"], equals: "applied" } }] } })),
	] as const);
	for (const r of settled) if (r.status === "rejected") throw r.reason;
	const [cov, byKind, critical, acted] = settled.map((r) => (r as PromiseFulfilledResult<unknown>).value) as [{ hosts: number; ebpf: number }, { kind: string; _count: { _all: number } }[], number, number];
	const kinds = byKind.map((k) => ({ kind: k.kind, count: k._count._all })).sort((a, b) => b.count - a.count);
	return { hosts: cov.hosts, detections: kinds.reduce((s, k) => s + k.count, 0), critical, acted, byKind: kinds.slice(0, 11) };
}
