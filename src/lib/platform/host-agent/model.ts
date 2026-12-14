// SHIELD: host agent — the shapes the host agent (cli/internal/hostagent)
// sends and reads, checked at the edge of the server, and what the host view
// shows. Pure and client-safe: the routes, the store and the page read it.
//
// Everything from an agent is untrusted: every field is checked, bounded and
// reduced to shaped values. A command line or file contents never arrive
// (the agent sends labels), and anything that does not fit is dropped.

export const HOST_DETECTION_KINDS = [
	"shell_from_web",
	"reverse_shell",
	"crypto_miner",
	"metadata_credential_theft",
	"sensitive_file_read",
	"privilege_escalation",
	"container_escape",
	"unexpected_outbound",
	"ai_agent_enumeration",
	"decoy_file_touched",
	"decoy_port_touched",
	"crumb_used",
	// SHIELD: uploads — an uploaded script or program where it becomes a backdoor (sink host.upload).
	"upload_backdoor",
	// SHIELD: persistence — a change where persistence is planted (cron, systemd, authorized_keys, ld.so.preload, sudoers…).
	"persistence",
	// SHIELD: UDP and DNS — DNS tunnels and out-of-band callbacks (the only report with a DNS name), UDP reverse shells.
	"dns_tunnel",
	"udp_reverse_shell",
] as const;

/** The upload_backdoor rules the host agent reports (evidence "rule:<rule>"), the SDKs' names. */
export const HOST_UPLOAD_RULES = ["backdoor.write_executable", "backdoor.write_served", "backdoor.chmod", "backdoor.exec"] as const;
export type HostDetectionKind = (typeof HOST_DETECTION_KINDS)[number];

export const HOST_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type HostSeverity = (typeof HOST_SEVERITIES)[number];

/** What automatic mode may do on a host. */
export const HOST_AUTO_ACTIONS = ["block_ip", "freeze", "kill", "quarantine_pod"] as const;
export type HostAutoAction = (typeof HOST_AUTO_ACTIONS)[number];

/** What a person may ask a host to do. Revoking an AI agent's credentials is the kill switch (agent authorization), not the host's. */
export const HOST_PERSON_ACTIONS = ["block_ip", "freeze", "unfreeze", "kill", "quarantine_pod"] as const;
export type HostPersonAction = (typeof HOST_PERSON_ACTIONS)[number];

export const HOST_ACTION_STATUSES = ["pending", "applied", "refused", "failed", "expired"] as const;
export type HostActionStatus = (typeof HOST_ACTION_STATUSES)[number];

export const SENSOR_MODES = ["ebpf", "proc", "poll", "none"] as const;

/** A host is "reporting" while its heartbeat is this recent. */
export const HOST_FRESH_MS = 5 * 60_000;
export const HOST_DECISIONS_EVERY_SECONDS = 5;
export const HOST_HEARTBEAT_EVERY_SECONDS = 60;
export const MAX_DETECTIONS_PER_REPORT = 200;
export const MAX_RESULTS_PER_REPORT = 1000;
export const MAX_TTL_MINUTES = 24 * 60;

/** Kinds whose remote address is an attacker's: blocked everywhere when automatic fan-out allows. */
export const FANOUT_KINDS: readonly HostDetectionKind[] = ["reverse_shell", "udp_reverse_shell", "crypto_miner", "decoy_port_touched"];

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const SHAPED = /^[A-Za-z0-9 _.,:;@%+=/()\[\]#~-]*$/;
const shaped = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max && SHAPED.test(v) ? v : null);
const clip = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max) : "");
const int = (v: unknown, min: number, max: number): number | null => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null);
const num = (v: unknown, min: number, max: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null);
const bool = (v: unknown) => v === true;

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^[0-9a-fA-F:.]{2,45}$/;
export const isAddress = (v: unknown): v is string => typeof v === "string" && (IPV4.test(v) || (v.includes(":") && IPV6.test(v)));
const CIDR = /^[0-9a-fA-F:.]{2,45}\/(12[0-8]|1[01]\d|[1-9]?\d)$/;
export const isAddressOrCidr = (v: unknown): v is string => isAddress(v) || (typeof v === "string" && CIDR.test(v) && isAddress(v.split("/")[0]));

/** Private, loopback, link-local and unspecified addresses are never blocked everywhere. */
export function isPublicAddress(a: string): boolean {
	if (!isAddress(a)) return false;
	if (IPV4.test(a)) {
		const [x, y] = a.split(".").map(Number);
		if (x === 10 || x === 127 || x === 0 || x >= 224) return false;
		if (x === 172 && y >= 16 && y <= 31) return false;
		if (x === 192 && y === 168) return false;
		if (x === 169 && y === 254) return false;
		if (x === 100 && y >= 64 && y <= 127) return false;
		return true;
	}
	const l = a.toLowerCase();
	return !(l === "::" || l === "::1" || l.startsWith("fe8") || l.startsWith("fe9") || l.startsWith("fea") || l.startsWith("feb") || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("ff") || l.startsWith("::ffff:"));
}

// ------------------------------------------------------------------ heartbeat

export type HostCoverage = {
	mode: string;
	exec: boolean;
	args: boolean;
	connect: boolean;
	listen: boolean;
	accept: boolean;
	files: boolean;
	fileProcess: boolean;
	privilege: boolean;
	namespaces: boolean;
	modules: boolean;
	note: string;
};

export type HostHeartbeat = {
	version: string;
	hostname: string;
	os: string;
	arch: string;
	kernel: string;
	node: string;
	cluster: string;
	coverage: HostCoverage;
	fallback: string;
	stats: { events: number; dropped: number; capped: number };
	listening: { port: number; process: string }[];
	decoys: { files: number; ports: number[]; skipped: { port: number; why: string }[]; uploadFolders: number; uploadsIssue: "" | "no_file_sensor" | "no_web_roots" };
	firewall: string;
	actions: { id: string; kind: string; target: string; source: string; expires: string }[];
	pods: boolean;
	queue: { pending: number; dropped: number };
};

const FIREWALL_STATES = ["off", "confirmed", "trial", "rolled_back", "error", "unavailable"];

export function parseHeartbeat(body: unknown): HostHeartbeat | null {
	if (!isObject(body)) return null;
	const c = isObject(body.coverage) ? body.coverage : {};
	const mode = typeof c.mode === "string" && (SENSOR_MODES as readonly string[]).includes(c.mode) ? c.mode : "none";
	const stats = isObject(body.stats) ? body.stats : {};
	const decoys = isObject(body.decoys) ? body.decoys : {};
	const queue = isObject(body.queue) ? body.queue : {};
	const listening = Array.isArray(body.listening)
		? body.listening
				.filter(isObject)
				.map((l) => ({ port: int(l.port, 1, 65535) ?? 0, process: shaped(l.process, 64) ?? "" }))
				.filter((l) => l.port > 0)
				.slice(0, 200)
		: [];
	const skippedRaw = isObject(decoys.skipped) ? decoys.skipped : {};
	const actions = Array.isArray(body.actions)
		? body.actions
				.filter(isObject)
				.map((a) => ({ id: shaped(a.id, 120) ?? "", kind: shaped(a.kind, 32) ?? "", target: shaped(a.target, 160) ?? "", source: shaped(a.source, 32) ?? "", expires: typeof a.expires === "string" && !Number.isNaN(Date.parse(a.expires)) ? new Date(a.expires).toISOString() : "" }))
				.filter((a) => a.id && a.kind)
				.slice(0, 200)
		: [];
	return {
		version: shaped(body.version, 64) ?? "",
		hostname: clip(body.hostname, 128),
		os: shaped(body.os, 32) ?? "",
		arch: shaped(body.arch, 32) ?? "",
		kernel: shaped(body.kernel, 128) ?? "",
		node: shaped(body.node, 253) ?? "",
		cluster: shaped(body.cluster, 128) ?? "",
		coverage: {
			mode,
			exec: bool(c.exec),
			args: bool(c.args),
			connect: bool(c.connect),
			listen: bool(c.listen),
			accept: bool(c.accept),
			files: bool(c.files),
			fileProcess: bool(c.fileProcess),
			privilege: bool(c.privilege),
			namespaces: bool(c.namespaces),
			modules: bool(c.modules),
			note: shaped(c.note, 200) ?? "",
		},
		fallback: clip(body.fallback, 200),
		stats: { events: num(stats.events, 0, 1e15) ?? 0, dropped: num(stats.dropped, 0, 1e15) ?? 0, capped: num(stats.capped, 0, 1e15) ?? 0 },
		listening,
		decoys: {
			files: int(decoys.files, 0, 1000) ?? 0,
			ports: Array.isArray(decoys.ports) ? decoys.ports.map((p) => int(p, 1, 65535)).filter((p): p is number => p !== null).slice(0, 16) : [],
			skipped: Object.entries(skippedRaw)
				.map(([port, why]) => ({ port: Number(port), why: shaped(why, 32) ?? "" }))
				.filter((s) => Number.isInteger(s.port) && s.port > 0 && s.port <= 65535)
				.slice(0, 16),
			// SHIELD: decoy upload folders — how many are planted, and why none when asked for.
			uploadFolders: int(decoys.uploadFolders, 0, 64) ?? 0,
			uploadsIssue: decoys.uploadsIssue === "no_file_sensor" || decoys.uploadsIssue === "no_web_roots" ? decoys.uploadsIssue : "",
		},
		firewall: typeof body.firewall === "string" && FIREWALL_STATES.includes(body.firewall) ? body.firewall : "unavailable",
		actions,
		pods: bool(body.pods),
		queue: { pending: num(queue.pending, 0, 1e9) ?? 0, dropped: num(queue.dropped, 0, 1e12) ?? 0 },
	};
}

// ------------------------------------------------------------------ report

export type HostProcess = { pid: number; start: number; name: string; exe: string; parent: string; parentPid: number; uid: number; container: string; podUid: string };

export type ParsedDetection = {
	agentDetectionId: string;
	kind: HostDetectionKind;
	severity: HostSeverity;
	confidence: number;
	at: Date;
	process: HostProcess | null;
	remote: string | null;
	remotePort: number | null;
	localPort: number | null;
	file: string | null;
	category: string | null;
	peer: string | null;
	/** The connections that reached the web process ("ip:port", newest first, at most 4). */
	peerConns: string[];
	decoy: string | null;
	evidence: string[];
	score: { score: number; distinct: number; perMinute: number; gapSeconds: number; aiTool: string; fromWeb: boolean } | null;
	crumb: HostCrumb | null;
	action: { kind: string; status: string; reason: string; target: string; expires: string | null; id: string } | null;
};

/** A deception crumb a detection involved (the spec's attributes, never the token). */
export type HostCrumb = { kind: string; state: string; owner: string; foreign: boolean; epoch: number; level: number };

const CRUMB_KINDS = ["path", "credential", "header", "tripwire", "network", "document"];
const CRUMB_STATES = ["fresh", "grace", "burned", ""];

/** A crumb as an agent reports it (and as stored), shaped strictly; null when absent or not a crumb. */
export function parseCrumb(v: unknown): HostCrumb | null {
	if (!isObject(v) || !CRUMB_KINDS.includes(String(v.kind)) || !CRUMB_STATES.includes(String(v.state ?? ""))) return null;
	const owner = typeof v.owner === "string" && /^[0-9a-f]{12}$/.test(v.owner) ? v.owner : "";
	return { kind: String(v.kind), state: String(v.state ?? ""), owner, foreign: bool(v.foreign), epoch: int(v.epoch, 0, 2 ** 32 - 1) ?? 0, level: int(v.level, 1, 4) ?? 1 };
}

export type ParsedResult = { id: string; status: HostActionStatus | "undone"; reason: string; expires: Date | null };
export const HOST_BLOCK_STATUSES = ["applied", "failed", "refused", "unsupported"] as const;
export type HostBlockStatus = (typeof HOST_BLOCK_STATUSES)[number];
export type ParsedReport = { detections: ParsedDetection[]; actionResults: ParsedResult[]; blockResults: { id: string; status: HostBlockStatus; reason: string }[]; dropped: number };

const ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const PATH = /^\/[A-Za-z0-9._@%+=,:~\/ -]{0,250}$/;
const LABEL = /^[a-z_]{1,40}(:[A-Za-z0-9_.@%+=/-]{0,80})?$/;

function parseProcess(v: unknown): HostProcess | null {
	if (!isObject(v)) return null;
	const pid = int(v.pid, 0, 2 ** 32 - 1);
	if (pid === null) return null;
	return {
		pid,
		start: int(v.start, 0, Number.MAX_SAFE_INTEGER) ?? 0,
		name: shaped(v.name, 64) ?? "",
		exe: typeof v.exe === "string" && PATH.test(v.exe) ? v.exe : "",
		parent: shaped(v.parent, 64) ?? "",
		parentPid: int(v.parentPid, 0, 2 ** 32 - 1) ?? 0,
		uid: int(v.uid, 0, 2 ** 32 - 1) ?? 0,
		container: /^[0-9a-f]{0,64}$/.test(String(v.container ?? "")) ? String(v.container ?? "") : "",
		podUid: /^[0-9a-f-]{0,36}$/.test(String(v.podUid ?? "")) ? String(v.podUid ?? "") : "",
	};
}

const CONN = /^\[?([0-9a-fA-F.:]+?)\]?:(\d{1,5})$/;

/** A connection as the agent reports it ("ip:port" or "[v6]:port"), or null. */
export function parseConn(v: unknown): string | null {
	if (typeof v !== "string" || v.length > 64) return null;
	const m = CONN.exec(v);
	if (!m || !isAddress(m[1]) || Number(m[2]) < 1 || Number(m[2]) > 65535) return null;
	return v;
}

export function parseDetection(v: unknown, now: Date): ParsedDetection | null {
	if (!isObject(v)) return null;
	const id = typeof v.id === "string" && ID.test(v.id) ? v.id : null;
	const kind = (HOST_DETECTION_KINDS as readonly string[]).includes(String(v.kind)) ? (v.kind as HostDetectionKind) : null;
	const confidence = num(v.confidence, 0, 1);
	if (!id || !kind || confidence === null) return null;
	const severity = (HOST_SEVERITIES as readonly string[]).includes(String(v.severity)) ? (v.severity as HostSeverity) : "low";
	const t = typeof v.at === "string" ? Date.parse(v.at) : NaN;
	// An agent's clock is trusted within a day; anything else is "now".
	const at = Number.isFinite(t) && Math.abs(t - now.getTime()) < 86_400_000 ? new Date(t) : now;
	const s = isObject(v.score) ? v.score : null;
	const a = isObject(v.action) ? v.action : null;
	return {
		agentDetectionId: id,
		kind,
		severity,
		confidence: Math.round(confidence * 100) / 100,
		at,
		process: parseProcess(v.process),
		remote: isAddress(v.remote) ? v.remote : null,
		remotePort: int(v.remotePort, 1, 65535),
		localPort: int(v.localPort, 1, 65535),
		file: typeof v.file === "string" && PATH.test(v.file) ? v.file : null,
		category: shaped(v.category, 40),
		peer: isAddress(v.peer) ? v.peer : null,
		peerConns: Array.isArray(v.peerConns) ? v.peerConns.map(parseConn).filter((c): c is string => !!c).slice(0, 4) : [],
		decoy: typeof v.decoy === "string" && /^[A-Za-z0-9_./:@-]{1,200}$/.test(v.decoy) ? v.decoy : null,
		evidence: Array.isArray(v.evidence) ? v.evidence.filter((e): e is string => typeof e === "string" && LABEL.test(e)).slice(0, 12) : [],
		score: s
			? {
					score: num(s.score, 0, 1) ?? 0,
					distinct: int(s.distinct, 0, 1000) ?? 0,
					perMinute: num(s.perMinute, 0, 1e6) ?? 0,
					gapSeconds: num(s.gapSeconds, 0, 1e6) ?? 0,
					aiTool: shaped(s.aiTool, 32) ?? "",
					fromWeb: bool(s.fromWeb),
				}
			: null,
		crumb: parseCrumb(v.crumb),
		action: a
			? {
					kind: shaped(a.kind, 32) ?? "",
					status: shaped(a.status, 32) ?? "",
					reason: shaped(a.reason, 64) ?? "",
					target: shaped(a.target, 160) ?? "",
					expires: typeof a.expires === "string" && Date.parse(a.expires) > 0 ? new Date(a.expires).toISOString() : null,
					id: shaped(a.id, 120) ?? "",
				}
			: null,
	};
}

export function parseReport(body: unknown, now: Date): ParsedReport | null {
	if (!isObject(body)) return null;
	const raw = Array.isArray(body.detections) ? body.detections : [];
	if (raw.length > MAX_DETECTIONS_PER_REPORT) return null;
	const detections: ParsedDetection[] = [];
	let dropped = 0;
	for (const d of raw) {
		const p = parseDetection(d, now);
		if (p) detections.push(p);
		else dropped++;
	}
	const results = Array.isArray(body.actionResults) ? body.actionResults.slice(0, MAX_RESULTS_PER_REPORT) : [];
	const actionResults: ParsedResult[] = results
		.filter(isObject)
		.map((r) => ({
			id: typeof r.id === "string" && ID.test(r.id) ? r.id : "",
			status: (["applied", "refused", "failed", "expired", "undone"] as const).find((s) => s === r.status) ?? ("failed" as const),
			reason: shaped(r.reason, 64) ?? "",
			expires: typeof r.expires === "string" && Date.parse(r.expires) > 0 ? new Date(r.expires) : null,
		}))
		.filter((r) => r.id);
	const blockResults = (Array.isArray(body.blockResults) ? body.blockResults.slice(0, MAX_RESULTS_PER_REPORT) : [])
		.filter(isObject)
		.map((r) => {
			// An older agent sent its guard's reason as the status ("not_public"): a refusal.
			const raw = shaped(r.status, 40) ?? "";
			const status: HostBlockStatus = (HOST_BLOCK_STATUSES as readonly string[]).includes(raw) ? (raw as HostBlockStatus) : raw === "" ? "failed" : "refused";
			const reason = shaped(r.reason, 120) ?? (status === "refused" && raw !== "refused" ? raw : "");
			return { id: typeof r.id === "string" && ID.test(r.id) ? r.id : "", status, reason: clip(reason, 120) };
		})
		.filter((r) => r.id);
	return { detections, actionResults, blockResults, dropped };
}

// ------------------------------------------------------------------ settings

export type HostSettings = {
	mode: "monitor" | "auto";
	threshold: number;
	actions: HostAutoAction[];
	ttlMinutes: number;
	allowProcesses: string[];
	allowAddresses: string[];
	managementAddresses: string[];
	captureArgs: boolean;
	honeypots: boolean;
	decoyPorts: number[];
	fanOut: boolean;
	/** SHIELD: decoy upload folders (with honeypots on). */
	decoyUploads: boolean;
	/** SHIELD: persistence — watch cron, systemd units, authorized_keys, ld.so.preload, sudoers… (detect-only; on by default). */
	persistenceWatch: boolean;
	/** SHIELD: credential owners — python, node, java or go reading a cloud credential file is reported at full strength (off: low confidence, report-only, unless run from a temporary or download folder or started by a web server). */
	strictCredentialReads: boolean;
	/** SHIELD: macos file reads — auto (paused while eslogger is over its CPU budget), always or off. */
	macFileReads: MacFileReads;
};

export const MAC_FILE_READS = ["auto", "always", "off"] as const;
export type MacFileReads = (typeof MAC_FILE_READS)[number];

export const DEFAULT_HOST_SETTINGS: HostSettings = {
	mode: "monitor",
	threshold: 0.9,
	actions: [],
	ttlMinutes: 60,
	allowProcesses: [],
	allowAddresses: [],
	managementAddresses: [],
	captureArgs: true,
	honeypots: false,
	decoyPorts: [],
	fanOut: true,
	decoyUploads: false,
	persistenceWatch: true,
	strictCredentialReads: false,
	macFileReads: "auto",
};

export const SUGGESTED_DECOY_PORTS = [2222, 2375, 6379, 9200] as const;

export type SettingsParse = { ok: true; settings: HostSettings } | { ok: false; field: keyof HostSettings | "body" };

const PROCESS = /^[A-Za-z0-9._+-]{1,64}$|^\/[A-Za-z0-9._+\/-]{1,250}$/;

/** A settings change, on top of what is saved (fields left out keep their value). */
export function parseHostSettings(body: unknown, before: HostSettings): SettingsParse {
	if (!isObject(body)) return { ok: false, field: "body" };
	const s = { ...before };
	if (body.mode !== undefined) {
		if (body.mode !== "monitor" && body.mode !== "auto") return { ok: false, field: "mode" };
		s.mode = body.mode;
	}
	if (body.threshold !== undefined) {
		const t = num(body.threshold, 0.5, 0.99);
		if (t === null) return { ok: false, field: "threshold" };
		s.threshold = Math.round(t * 100) / 100;
	}
	if (body.actions !== undefined) {
		if (!Array.isArray(body.actions) || !body.actions.every((a) => (HOST_AUTO_ACTIONS as readonly string[]).includes(String(a)))) return { ok: false, field: "actions" };
		s.actions = Array.from(new Set(body.actions as HostAutoAction[]));
	}
	if (body.ttlMinutes !== undefined) {
		const t = int(body.ttlMinutes, 1, MAX_TTL_MINUTES);
		if (t === null) return { ok: false, field: "ttlMinutes" };
		s.ttlMinutes = t;
	}
	const list = (k: "allowProcesses" | "allowAddresses" | "managementAddresses", ok: (v: unknown) => boolean, max: number): boolean => {
		const v = body[k];
		if (v === undefined) return true;
		if (!Array.isArray(v) || v.length > max) return false;
		const trimmed = v.map((x) => (typeof x === "string" ? x.trim() : x)).filter((x) => x !== "");
		if (!trimmed.every(ok)) return false;
		s[k] = Array.from(new Set(trimmed as string[]));
		return true;
	};
	if (!list("allowProcesses", (v) => typeof v === "string" && PROCESS.test(v), 200)) return { ok: false, field: "allowProcesses" };
	if (!list("allowAddresses", isAddressOrCidr, 500)) return { ok: false, field: "allowAddresses" };
	if (!list("managementAddresses", isAddressOrCidr, 200)) return { ok: false, field: "managementAddresses" };
	for (const k of ["captureArgs", "honeypots", "fanOut", "decoyUploads", "persistenceWatch", "strictCredentialReads"] as const) {
		if (body[k] !== undefined) {
			if (typeof body[k] !== "boolean") return { ok: false, field: k };
			s[k] = body[k] as boolean;
		}
	}
	if (body.macFileReads !== undefined) {
		if (!(MAC_FILE_READS as readonly unknown[]).includes(body.macFileReads)) return { ok: false, field: "macFileReads" };
		s.macFileReads = body.macFileReads as MacFileReads;
	}
	if (body.decoyPorts !== undefined) {
		if (!Array.isArray(body.decoyPorts) || body.decoyPorts.length > 16 || !body.decoyPorts.every((p) => int(p, 1, 65535) !== null)) return { ok: false, field: "decoyPorts" };
		s.decoyPorts = Array.from(new Set(body.decoyPorts as number[])).sort((a, b) => a - b);
	}
	return { ok: true, settings: s };
}

/** Whether a change gives automatic response more power (needs the containment permission). */
export function raisesHostPower(before: HostSettings, after: HostSettings): boolean {
	if (after.mode === "auto" && before.mode !== "auto") return true;
	if (after.mode === "auto" && after.threshold < before.threshold) return true;
	if (after.mode === "auto" && after.actions.some((a) => !before.actions.includes(a))) return true;
	if (after.ttlMinutes > before.ttlMinutes && after.mode === "auto") return true;
	if (before.allowProcesses.some((p) => !after.allowProcesses.includes(p)) && after.mode === "auto") return true;
	if (before.allowAddresses.some((p) => !after.allowAddresses.includes(p)) && after.mode === "auto") return true;
	if (before.managementAddresses.some((p) => !after.managementAddresses.includes(p)) && after.mode === "auto") return true;
	if (after.fanOut && !before.fanOut && after.mode === "auto") return true;
	return false;
}

// ------------------------------------------------------------------ person actions

export type PersonActionRequest = {
	kind: HostPersonAction;
	detectionId: string | null;
	pid: number | null;
	start: number | null;
	name: string | null;
	podUid: string | null;
	address: string | null;
	ttlMinutes: number;
	reason: string | null;
};

export type ActionParse = { ok: true; value: PersonActionRequest } | { ok: false; field: string };

export function parsePersonAction(body: unknown): ActionParse {
	if (!isObject(body)) return { ok: false, field: "body" };
	if (!(HOST_PERSON_ACTIONS as readonly string[]).includes(String(body.kind))) return { ok: false, field: "kind" };
	const kind = body.kind as HostPersonAction;
	const v: PersonActionRequest = { kind, detectionId: null, pid: null, start: null, name: null, podUid: null, address: null, ttlMinutes: 60, reason: null };
	if (body.detectionId !== undefined && body.detectionId !== null) {
		if (typeof body.detectionId !== "string" || !ID.test(body.detectionId)) return { ok: false, field: "detectionId" };
		v.detectionId = body.detectionId;
	}
	if (body.ttlMinutes !== undefined) {
		const t = int(body.ttlMinutes, 1, MAX_TTL_MINUTES);
		if (t === null) return { ok: false, field: "ttlMinutes" };
		v.ttlMinutes = t;
	}
	if (body.reason !== undefined && body.reason !== null) {
		if (typeof body.reason !== "string" || body.reason.length > 300) return { ok: false, field: "reason" };
		v.reason = body.reason.trim() || null;
	}
	switch (kind) {
		case "block_ip":
			if (!isAddress(body.address)) return { ok: false, field: "address" };
			v.address = body.address;
			break;
		case "freeze":
		case "unfreeze":
		case "kill": {
			const pid = int(body.pid, 3, 2 ** 32 - 1);
			if (pid === null) return { ok: false, field: "pid" };
			v.pid = pid;
			v.start = int(body.start, 0, Number.MAX_SAFE_INTEGER) ?? 0;
			v.name = shaped(body.name, 64);
			break;
		}
		case "quarantine_pod":
			if (typeof body.podUid !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(body.podUid)) return { ok: false, field: "podUid" };
			v.podUid = body.podUid;
			break;
	}
	return { ok: true, value: v };
}

// ------------------------------------------------------------------ views

export type HostIssue = {
	id: string;
	kind: HostDetectionKind;
	severity: HostSeverity;
	confidence: number;
	at: string;
	status: "open" | "resolved";
	process: { pid: number; start: number; name: string; parent: string; container: string; podUid: string } | null;
	remote: string | null;
	remotePort: number | null;
	localPort: number | null;
	file: string | null;
	peer: string | null;
	decoy: string | null;
	evidence: string[];
	score: ParsedDetection["score"];
	crumb: HostCrumb | null;
	/** The client the detection was joined to (peer: it reached the host directly; edge: Edge's request), and Edge's request id. */
	client: string | null;
	clientVia: "peer" | "edge" | null;
	edgeRequestId: string | null;
	/** The host whose decoy the crumb came from (its owner is a host of the environment). */
	crumbHost: string | null;
	action: ParsedDetection["action"];
	blockId: string | null;
	/** Shield360 saw the same address at other layers (Edge, RASP, an attack chain). */
	alsoSeen: string[];
};

export type HostSummary = {
	id: string;
	hostname: string;
	os: string;
	kernel: string;
	version: string;
	node: string;
	cluster: string;
	sensor: string;
	coverage: HostCoverage;
	fallback: string;
	firewall: string;
	pods: boolean;
	reporting: boolean;
	lastHeartbeatAt: string | null;
	databaseConfigId: string;
	open: Record<HostSeverity, number>;
	latest: { kind: HostDetectionKind; at: string; severity: HostSeverity } | null;
};

export type HostDetail = HostSummary & {
	listening: { port: number; process: string }[];
	decoys: HostHeartbeat["decoys"];
	actionsInForce: HostHeartbeat["actions"];
	issues: HostIssue[];
	requested: { id: string; kind: string; status: string; reason: string | null; target: Record<string, unknown>; createdAt: string; expiresAt: string | null }[];
	stats: HostHeartbeat["stats"];
};

const SEVERITY_RANK: Record<HostSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/** Issues in the order a person reads them: open first, then most severe, then newest. */
export function orderIssues<T extends Pick<HostIssue, "status" | "severity" | "at">>(issues: T[]): T[] {
	return [...issues].sort((a, b) => (a.status === b.status ? 0 : a.status === "open" ? -1 : 1) || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.at.localeCompare(a.at));
}

/**
 * The parts of an issue's plain sentence: the message key (HA_SENTENCE_<kind>)
 * and the values it fills in. The page renders it; tests pin it.
 */
export function sentenceParts(i: Pick<HostIssue, "kind" | "process" | "remote" | "remotePort" | "file" | "decoy" | "localPort" | "evidence" | "score">): { key: string; values: Record<string, string> } {
	const proc = i.process?.name || "a process";
	const parent = i.process?.parent || i.evidence.find((e) => e.startsWith("parent:"))?.slice(7) || "";
	const values: Record<string, string> = {
		process: proc,
		parent: parent || "its parent",
		remote: i.remote ? `${i.remote}${i.remotePort ? `:${i.remotePort}` : ""}` : "",
		file: i.file ?? i.decoy ?? "",
		port: String(i.localPort ?? i.remotePort ?? ""),
		distinct: String(i.score?.distinct ?? ""),
		tool: i.score?.aiTool ?? "",
	};
	let key = `HA_SENTENCE_${i.kind.toUpperCase()}`;
	if (i.kind === "reverse_shell" && !i.remote) key = "HA_SENTENCE_REVERSE_SHELL_ARGS";
	if (i.kind === "ai_agent_enumeration" && i.score?.aiTool) key = "HA_SENTENCE_AI_AGENT_ENUMERATION_KNOWN";
	if (i.kind === "decoy_port_touched") values.remote = i.remote ?? "";
	if (i.kind === "upload_backdoor") {
		// One sentence per rule; the folder, never the file name, and its extension.
		const rule = i.evidence.find((e) => e.startsWith("rule:"))?.slice(5) ?? "";
		const ext = i.evidence.find((e) => e.startsWith("ext:"))?.slice(4) ?? "";
		values.ext = ext ? `.${ext}` : "a";
		if ((HOST_UPLOAD_RULES as readonly string[]).includes(rule)) key = `HA_SENTENCE_UPLOAD_BACKDOOR_${rule.slice("backdoor.".length).toUpperCase()}`;
	}
	if (i.kind === "persistence") {
		// SHIELD: persistence — the change and who made it (the file's contents are never sent).
		const change = i.evidence.find((e) => e.startsWith("change:"))?.slice(7) ?? "";
		values.change = PERSIST_CHANGES[change] ?? "changed";
		values.process = i.process?.name || "a process the agent could not name";
		values.tool = i.evidence.find((e) => e.startsWith("package_manager:"))?.slice(16) ?? "a package manager";
		if (i.evidence.includes("likely_benign")) key = "HA_SENTENCE_PERSISTENCE_BENIGN";
	}
	// SHIELD: credential owners — an app runtime reading a credential file, reported only.
	if (i.kind === "sensitive_file_read" && i.evidence.includes("runtime_reader")) key = "HA_SENTENCE_SENSITIVE_FILE_READ_RUNTIME";
	if (i.kind === "dns_tunnel") {
		// SHIELD: UDP and DNS — the zone and the (bounded) name the agent sent; an out-of-band callback has its own sentence.
		values.zone = i.evidence.find((e) => e.startsWith("zone:"))?.slice(5) ?? "one domain";
		values.name = i.evidence.find((e) => e.startsWith("name:"))?.slice(5) ?? "";
		values.distinct = i.evidence.find((e) => e.startsWith("unique_names:"))?.slice(13) ?? "many";
		if (i.evidence.includes("rule:oob_callback")) key = "HA_SENTENCE_DNS_TUNNEL_OOB_CALLBACK";
	}
	if (i.kind === "udp_reverse_shell" && i.evidence.includes("stdio:udp_socket")) {
		key = "HA_SENTENCE_UDP_REVERSE_SHELL_STDIO";
		values.remote = values.remote ? ` (to ${values.remote})` : "";
	}
	return { key, values };
}

const PERSIST_CHANGES: Record<string, string> = { create: "created", modify: "changed", delete: "removed", attrib: "given a new owner or mode" };

/** Fill {name} placeholders. */
export function fill(template: string, values: Record<string, string>): string {
	return template.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? "");
}
