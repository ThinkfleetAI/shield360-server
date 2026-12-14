import type { MitreRef, StoryStage } from "./types";

// SHIELD: AI attack story — the MITRE ATT&CK (Enterprise) tactics and
// techniques a step may name. A closed list: the model may pick one of these,
// and anything else falls back to what the step's records map to. Ids and
// names as ATT&CK publishes them; names are not translated.

export const TACTICS = {
	TA0043: "Reconnaissance",
	TA0001: "Initial Access",
	TA0002: "Execution",
	// SHIELD: investigation — tactics the host agent's detections reach.
	TA0003: "Persistence",
	TA0004: "Privilege Escalation",
	TA0006: "Credential Access",
	TA0007: "Discovery",
	TA0009: "Collection",
	TA0010: "Exfiltration",
	TA0040: "Impact",
} as const;
export type TacticId = keyof typeof TACTICS;

/** Each technique with the tactic a step that names it is filed under. */
export const TECHNIQUES: Record<string, { name: string; tactic: TacticId }> = {
	T1595: { name: "Active Scanning", tactic: "TA0043" },
	"T1595.002": { name: "Active Scanning: Vulnerability Scanning", tactic: "TA0043" },
	"T1595.003": { name: "Active Scanning: Wordlist Scanning", tactic: "TA0043" },
	T1190: { name: "Exploit Public-Facing Application", tactic: "TA0001" },
	T1078: { name: "Valid Accounts", tactic: "TA0001" },
	T1059: { name: "Command and Scripting Interpreter", tactic: "TA0002" },
	T1106: { name: "Native API", tactic: "TA0002" },
	T1110: { name: "Brute Force", tactic: "TA0006" },
	"T1110.001": { name: "Brute Force: Password Guessing", tactic: "TA0006" },
	"T1110.004": { name: "Brute Force: Credential Stuffing", tactic: "TA0006" },
	T1552: { name: "Unsecured Credentials", tactic: "TA0006" },
	T1083: { name: "File and Directory Discovery", tactic: "TA0007" },
	T1046: { name: "Network Service Discovery", tactic: "TA0007" },
	T1213: { name: "Data from Information Repositories", tactic: "TA0009" },
	T1005: { name: "Data from Local System", tactic: "TA0009" },
	T1041: { name: "Exfiltration Over C2 Channel", tactic: "TA0010" },
	T1499: { name: "Endpoint Denial of Service", tactic: "TA0040" },
	"T1499.002": { name: "Endpoint Denial of Service: Service Exhaustion Flood", tactic: "TA0040" },
	// SHIELD: investigation — what host agent detections map to.
	"T1059.004": { name: "Command and Scripting Interpreter: Unix Shell", tactic: "TA0002" },
	"T1505.003": { name: "Server Software Component: Web Shell", tactic: "TA0003" },
	T1068: { name: "Exploitation for Privilege Escalation", tactic: "TA0004" },
	T1611: { name: "Escape to Host", tactic: "TA0004" },
	"T1552.001": { name: "Unsecured Credentials: Credentials In Files", tactic: "TA0006" },
	"T1552.005": { name: "Unsecured Credentials: Cloud Instance Metadata API", tactic: "TA0006" },
	T1082: { name: "System Information Discovery", tactic: "TA0007" },
	T1496: { name: "Resource Hijacking", tactic: "TA0040" },
};

const TECHNIQUE_ID = /^T\d{4}(\.\d{3})?$/;

export const tacticRef = (id: TacticId): MitreRef => ({ id, name: TACTICS[id] });

/** The technique and its tactic, or null when the id is not on the list. */
export function techniqueRefs(id: unknown): { tactic: MitreRef; technique: MitreRef } | null {
	if (typeof id !== "string" || !TECHNIQUE_ID.test(id.trim())) return null;
	const t = TECHNIQUES[id.trim()];
	if (!t) return null;
	return { tactic: tacticRef(t.tactic), technique: { id: id.trim(), name: t.name } };
}

/** The signals of a step's records that decide its technique. */
export type StepSignals = {
	/** WAF attack categories (sqli, xss, rce, lfi, …) and RASP attack types. */
	attacks: string[];
	/** Edge rules seen (waf.matched, deception.hit, ratelimit.exceeded, …). */
	rules: string[];
	authFailures: number;
	notFound: number;
	dbCalls: number;
	toolCalls: number;
	agentKey: boolean;
	sensitive: number;
	exfiltrated: boolean;
	/** SHIELD: investigation — host agent detection kinds (shell_from_web, reverse_shell, …). */
	hostKinds?: string[];
};

/** The technique a host detection kind points to, by stage; a host's own observation outranks a guess from traffic. */
const HOST_TECHNIQUES: Partial<Record<StoryStage, [string, string][]>> = {
	recon: [
		["ai_agent_enumeration", "T1082"],
		["decoy_port_touched", "T1046"],
		["decoy_file_touched", "T1083"],
	],
	exploit: [
		["privilege_escalation", "T1068"],
		["upload_backdoor", "T1505.003"],
		["reverse_shell", "T1059.004"],
		["udp_reverse_shell", "T1059.004"],
		["shell_from_web", "T1059.004"],
	],
	reached: [
		["container_escape", "T1611"],
		// SHIELD: persistence — cron, systemd, authorized_keys, ld.so.preload, sudoers.
		["persistence", "T1053.003"],
	],
	data: [
		["metadata_credential_theft", "T1552.005"],
		["sensitive_file_read", "T1552.001"],
		["crumb_used", "T1552"],
		["unexpected_outbound", "T1041"],
		["dns_tunnel", "T1071.004"],
	],
	outcome: [["crypto_miner", "T1496"]],
};

/** The stage a host detection kind belongs to. */
export const HOST_STAGES: Record<string, StoryStage> = {
	shell_from_web: "exploit",
	reverse_shell: "exploit",
	udp_reverse_shell: "exploit",
	dns_tunnel: "data",
	upload_backdoor: "exploit",
	privilege_escalation: "exploit",
	container_escape: "reached",
	persistence: "reached",
	metadata_credential_theft: "data",
	sensitive_file_read: "data",
	crumb_used: "data",
	unexpected_outbound: "data",
	ai_agent_enumeration: "recon",
	decoy_file_touched: "recon",
	decoy_port_touched: "recon",
	crypto_miner: "outcome",
};

const has = (list: string[], ...needles: string[]) => list.some((v) => needles.some((n) => v.toLowerCase().includes(n)));

/**
 * The technique a stage's records point to. Deterministic: the story keeps
 * this when the model names none, or one that is not on the list.
 */
export function techniqueFor(stage: StoryStage, s: StepSignals): string {
	const host = (HOST_TECHNIQUES[stage] ?? []).find(([kind]) => (s.hostKinds ?? []).includes(kind));
	if (host) return host[1];
	switch (stage) {
		case "entry":
			return s.agentKey ? "T1078" : "T1190";
		case "recon":
			if (has(s.rules, "deception") || has(s.attacks, "scanner")) return "T1595.002";
			return s.notFound > 0 ? "T1595.003" : "T1595";
		case "exploit":
			if (s.authFailures > 0 && !s.attacks.length) return "T1110";
			if (has(s.attacks, "rce", "shell", "command", "code_injection")) return "T1059";
			if (has(s.attacks, "lfi", "path", "traversal")) return "T1083";
			if (has(s.attacks, "ssrf", "outbound")) return "T1046";
			return "T1190";
		case "reached":
			return s.dbCalls > 0 ? "T1213" : "T1190";
		case "data":
			return s.exfiltrated ? "T1041" : "T1213";
		case "agents":
			if (s.toolCalls > 0) return "T1059";
			return s.agentKey ? "T1078" : "T1106";
		case "outcome":
			if (has(s.rules, "ratelimit", "budget")) return "T1499.002";
			if (s.authFailures > 0 && !s.attacks.length) return "T1110";
			return "T1190";
	}
}

/** Tactic and technique for a stage's records. */
export function mitreFor(stage: StoryStage, s: StepSignals): { tactic: MitreRef; technique: MitreRef } {
	return techniqueRefs(techniqueFor(stage, s)) as { tactic: MitreRef; technique: MitreRef };
}

/** The list as the model is shown it: one line per technique. */
export function mitreCatalogText(): string {
	return Object.entries(TECHNIQUES)
		.map(([id, t]) => `- ${id} ${t.name} (${t.tactic} ${TACTICS[t.tactic]})`)
		.join("\n");
}
