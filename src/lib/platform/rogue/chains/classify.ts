import { CHAIN_STAGES, stageRank, type ChainEvidence, type ChainPace, type ChainReason, type ChainStage, type FastPath } from "../shared";

// SHIELD: AI Defense — one external actor's attack chain, from its running
// counts. Pure and deterministic.
//
// The counts (ChainState) are what every source adds to: Edge request spans
// and their WAF, decoy and bot events (from the rows ingest writes, or the
// backstop read), RASP findings joined to the actor by trace id, response-
// rule activity and trap hits. Sets are capped so a chain's state stays
// small however long the actor keeps going.
//
//   stages      recon         404 walks (5+), 10+ distinct paths, a decoy,
//                             or a scanner/tool client
//               probing       WAF matches, or 5+ sign-in/access refusals
//               exploitation  a RASP finding (the payload reached the app's
//                             code) or a trap touched
//               data_access   a RASP data-access finding the app did not
//                             block (path traversal, file read, SSRF, SQL,
//                             outbound), or a host agent saw credentials
//                             read on the machine
//               host_compromise  a host agent saw the attack land on the
//                             machine: a shell from the web process, a
//                             reverse shell, a miner, an escape, a stolen
//                             decoy credential used (host-agent/chains.ts)
//   pace        machine: 20+ requests at 2+ per active second, or 30+ at
//               1+ per second over the chain; human: 5+ requests slower
//   breadth     distinct paths
//   mutation    distinct WAF rules + distinct RASP rules
//   likelihood  0.1 base, +0.25 machine pace, +0.15/+0.05 breadth (20/50),
//               +0.2/+0.1 mutation (5/10), +0.1 per stage past recon,
//               +0.1 an automation client, +0.3 a trap or decoy, -0.15
//               human pace; capped at 0.99
//   fast path   a host compromise; a trap or decoy; a RASP finding plus
//               probing from the same actor; machine pace with breadth 20+
//               or mutation 5+. +0.3 likelihood for a host compromise.
//
// A chain quiet for CHAIN_IDLE_MS starts again: a chain never spans more
// than an hour of quiet.

export const CHAIN_IDLE_MS = 3_600_000;
export const CAP = { paths: 100, rules: 50, categories: 30, kinds: 6, seconds: 600, traces: 50, hostKinds: 12, hostRefs: 10 } as const;

/** RASP attack types that are data access when the app let them through. */
export const DATA_ACCESS_ATTACKS = new Set(["path_traversal", "lfi", "ssrf", "sql_injection", "outbound", "nosql_injection", "file_read"]);

export type ChainState = {
	requests: number;
	notFound: number;
	authFailures: number;
	paths: string[];
	wafEvents: number;
	wafBlocked: number;
	wafRules: string[];
	wafCategories: string[];
	decoyHits: number;
	fakeBot: boolean;
	kinds: string[];
	raspFindings: number;
	raspBlocked: number;
	raspRules: string[];
	raspAttacks: string[];
	dataAccess: number;
	responseActions: number;
	trapHits: number;
	/** Distinct epoch seconds with a request (capped), and the first and last request. */
	seconds: number[];
	firstMs: number;
	lastMs: number;
	/** Trace ids seen (capped): evidence, and the RASP join. */
	traces: string[];
	/** Host agent findings tied to this actor, those that are a compromise, their kinds, ids (evidence) and the highest confidence. */
	hostFindings: number;
	hostCompromise: number;
	hostKinds: string[];
	hostRefs: string[];
	hostConfidence: number;
};

export const emptyState = (): ChainState => ({
	requests: 0,
	notFound: 0,
	authFailures: 0,
	paths: [],
	wafEvents: 0,
	wafBlocked: 0,
	wafRules: [],
	wafCategories: [],
	decoyHits: 0,
	fakeBot: false,
	kinds: [],
	raspFindings: 0,
	raspBlocked: 0,
	raspRules: [],
	raspAttacks: [],
	dataAccess: 0,
	responseActions: 0,
	trapHits: 0,
	seconds: [],
	firstMs: 0,
	lastMs: 0,
	traces: [],
	hostFindings: 0,
	hostCompromise: 0,
	hostKinds: [],
	hostRefs: [],
	hostConfidence: 0,
});

const union = (a: string[], b: string[], cap: number) => Array.from(new Set([...a, ...b])).sort().slice(0, cap);
const unionN = (a: number[], b: number[], cap: number) => Array.from(new Set([...a, ...b])).sort((x, y) => x - y).slice(-cap);
const minPos = (a: number, b: number) => (a && b ? Math.min(a, b) : a || b);

/** Two states as one (the order never matters). */
export function mergeState(a: ChainState, b: Partial<ChainState>): ChainState {
	const z = { ...emptyState(), ...b };
	return {
		requests: a.requests + z.requests,
		notFound: a.notFound + z.notFound,
		authFailures: a.authFailures + z.authFailures,
		paths: union(a.paths, z.paths, CAP.paths),
		wafEvents: a.wafEvents + z.wafEvents,
		wafBlocked: a.wafBlocked + z.wafBlocked,
		wafRules: union(a.wafRules, z.wafRules, CAP.rules),
		wafCategories: union(a.wafCategories, z.wafCategories, CAP.categories),
		decoyHits: a.decoyHits + z.decoyHits,
		fakeBot: a.fakeBot || z.fakeBot,
		kinds: union(a.kinds, z.kinds, CAP.kinds),
		raspFindings: a.raspFindings + z.raspFindings,
		raspBlocked: a.raspBlocked + z.raspBlocked,
		raspRules: union(a.raspRules, z.raspRules, CAP.rules),
		raspAttacks: union(a.raspAttacks, z.raspAttacks, CAP.categories),
		dataAccess: a.dataAccess + z.dataAccess,
		responseActions: Math.max(a.responseActions, z.responseActions),
		trapHits: a.trapHits + z.trapHits,
		seconds: unionN(a.seconds, z.seconds, CAP.seconds),
		firstMs: minPos(a.firstMs, z.firstMs),
		lastMs: Math.max(a.lastMs, z.lastMs),
		traces: union(a.traces, z.traces, CAP.traces),
		hostFindings: a.hostFindings + z.hostFindings,
		hostCompromise: a.hostCompromise + z.hostCompromise,
		hostKinds: union(a.hostKinds, z.hostKinds, CAP.hostKinds),
		hostRefs: union(a.hostRefs, z.hostRefs, CAP.hostRefs),
		hostConfidence: Math.max(a.hostConfidence, z.hostConfidence),
	};
}

/** A stored state, if it is one; anything else reads as empty. */
export function parseState(raw: unknown): ChainState {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyState();
	const r = raw as Record<string, unknown>;
	const e = emptyState();
	const num = (k: keyof ChainState) => (typeof r[k] === "number" && Number.isFinite(r[k]) ? (r[k] as number) : 0);
	const strs = (k: keyof ChainState, cap: number) => (Array.isArray(r[k]) ? (r[k] as unknown[]).filter((x): x is string => typeof x === "string").slice(0, cap) : []);
	return {
		...e,
		requests: num("requests"),
		notFound: num("notFound"),
		authFailures: num("authFailures"),
		paths: strs("paths", CAP.paths),
		wafEvents: num("wafEvents"),
		wafBlocked: num("wafBlocked"),
		wafRules: strs("wafRules", CAP.rules),
		wafCategories: strs("wafCategories", CAP.categories),
		decoyHits: num("decoyHits"),
		fakeBot: r.fakeBot === true,
		kinds: strs("kinds", CAP.kinds),
		raspFindings: num("raspFindings"),
		raspBlocked: num("raspBlocked"),
		raspRules: strs("raspRules", CAP.rules),
		raspAttacks: strs("raspAttacks", CAP.categories),
		dataAccess: num("dataAccess"),
		responseActions: num("responseActions"),
		trapHits: num("trapHits"),
		seconds: Array.isArray(r.seconds) ? (r.seconds as unknown[]).filter((x): x is number => typeof x === "number").slice(-CAP.seconds) : [],
		firstMs: num("firstMs"),
		lastMs: num("lastMs"),
		traces: strs("traces", CAP.traces),
		hostFindings: num("hostFindings"),
		hostCompromise: num("hostCompromise"),
		hostKinds: strs("hostKinds", CAP.hostKinds),
		hostRefs: strs("hostRefs", CAP.hostRefs),
		hostConfidence: Math.min(1, num("hostConfidence")),
	};
}

export type Classification = {
	stage: ChainStage;
	stages: ChainStage[];
	pace: ChainPace;
	breadth: number;
	mutation: number;
	likelihood: number;
	reasons: ChainReason[];
	fastPath: FastPath | null;
	evidence: ChainEvidence[];
};

export function paceOf(s: ChainState): ChainPace {
	const active = Math.max(1, s.seconds.length);
	const spanSeconds = Math.max(1, (s.lastMs - s.firstMs) / 1000);
	if ((s.requests >= 20 && s.requests / active >= 2) || (s.requests >= 30 && s.requests / spanSeconds >= 1)) return "machine";
	if (s.requests >= 5) return "human";
	return "unknown";
}

export function stagesOf(s: ChainState): ChainStage[] {
	const present: ChainStage[] = [];
	if (s.notFound >= 5 || s.paths.length >= 10 || s.decoyHits > 0 || s.kinds.includes("scanner") || s.kinds.includes("tool")) present.push("recon");
	if (s.wafEvents > 0 || s.authFailures >= 5) present.push("probing");
	if (s.raspFindings > 0 || s.trapHits > 0) present.push("exploitation");
	if (s.dataAccess > 0 || s.hostFindings > s.hostCompromise) present.push("data_access");
	if (s.hostCompromise > 0) present.push("host_compromise");
	return CHAIN_STAGES.filter((st) => present.includes(st));
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function classify(s: ChainState): Classification {
	const stages = stagesOf(s);
	const stage: ChainStage = stages.length ? stages[stages.length - 1] : "recon";
	const pace = paceOf(s);
	const breadth = s.paths.length;
	const mutation = s.wafRules.length + s.raspRules.length;
	const reasons: ChainReason[] = [];
	let l = 0.1;
	if (pace === "machine") {
		l += 0.25;
		reasons.push({ code: "machine_pace", value: s.requests });
	} else if (pace === "human") {
		l -= 0.15;
		reasons.push({ code: "human_pace", value: s.requests });
	}
	if (breadth >= 50) {
		l += 0.2;
		reasons.push({ code: "very_broad_paths", value: breadth });
	} else if (breadth >= 20) {
		l += 0.15;
		reasons.push({ code: "broad_paths", value: breadth });
	}
	if (mutation >= 10) {
		l += 0.3;
		reasons.push({ code: "heavy_mutation", value: mutation });
	} else if (mutation >= 5) {
		l += 0.2;
		reasons.push({ code: "payload_mutation", value: mutation });
	}
	const past = stages.filter((st) => st !== "recon").length;
	if (past) {
		l += 0.1 * past;
		reasons.push({ code: "stages", value: stages.length });
	}
	if (s.kinds.includes("tool") || s.kinds.includes("scanner")) {
		l += 0.1;
		reasons.push({ code: "automation_client", value: 1 });
	}
	const trapped = s.trapHits + s.decoyHits;
	if (trapped) {
		l += 0.3;
		reasons.push({ code: "trap_hit", value: trapped });
	}
	if (s.raspFindings) reasons.push({ code: "rasp_reached_app", value: s.raspFindings });
	if (s.dataAccess) reasons.push({ code: "data_access", value: s.dataAccess });
	if (s.hostCompromise) {
		l += 0.3;
		reasons.push({ code: "host_compromise", value: s.hostCompromise });
	}
	const likelihood = round2(Math.max(0, Math.min(0.99, l)));

	let fastPath: FastPath | null = null;
	if (s.hostCompromise) fastPath = "host_compromise";
	else if (trapped) fastPath = "trap_hit";
	else if (s.raspFindings > 0 && (s.wafEvents > 0 || s.notFound >= 5 || s.authFailures >= 5)) fastPath = "rasp_plus_probing";
	else if (pace === "machine" && (breadth >= 20 || mutation >= 5)) fastPath = "machine_breadth";

	const evidence: ChainEvidence[] = [];
	if (s.requests) evidence.push({ source: "edge", stage: "recon", count: s.requests, label: `${s.notFound}/${s.paths.length}` });
	if (s.decoyHits) evidence.push({ source: "decoy", stage: "recon", count: s.decoyHits, label: "deception" });
	if (s.wafEvents) evidence.push({ source: "waf", stage: "probing", count: s.wafEvents, label: s.wafCategories.slice(0, 5).join(",") });
	if (s.raspFindings) evidence.push({ source: "rasp", stage: s.dataAccess ? "data_access" : "exploitation", count: s.raspFindings, label: s.raspAttacks.slice(0, 5).join(","), ref: s.traces[0] });
	if (s.trapHits) evidence.push({ source: "trap", stage: "exploitation", count: s.trapHits, label: "trap" });
	if (s.hostFindings) evidence.push({ source: "host", stage: s.hostCompromise ? "host_compromise" : "data_access", count: s.hostFindings, label: `${s.hostKinds.slice(0, 5).join(",")}@${Math.round(s.hostConfidence * 100)}%`, ref: s.hostRefs[0] });
	if (s.responseActions) evidence.push({ source: "response", stage, count: s.responseActions, label: "response_rules" });
	return { stage, stages, pace, breadth, mutation, likelihood, reasons, fastPath, evidence };
}

/** Confirmed: a fast-path signal, or the likelihood at the threshold once the actor is past recon. */
export const isConfirmed = (c: Pick<Classification, "fastPath" | "likelihood" | "stage">, threshold: number) => !!c.fastPath || (c.likelihood >= threshold && stageRank(c.stage) >= stageRank("probing"));
