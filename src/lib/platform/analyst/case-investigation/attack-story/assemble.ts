import getMessage from "@/constants/messages";
import { HOST_STAGES, mitreFor, type StepSignals } from "./mitre";
import { hostStopped, isSensitiveFinding, recordLabel, SENSITIVE_EDGE_RULES, type ClientRow, type RequestRecord, type SpanRecord, type StoryRecord } from "./records";
import {
	STORY_LIMITS,
	STORY_STAGES,
	type AttackStory,
	type PathEdge,
	type PathNode,
	type StoryClient,
	type StoryConfidence,
	type StoryCost,
	type StoryEvidence,
	type StoryStage,
	type StoryStep,
} from "./types";

// SHIELD: AI attack story — the story from its records alone. Pure.
//
// Records are sorted into the seven stages by what they are: the first
// request is the entry; 404s, decoys and scanner verdicts are reconnaissance;
// WAF matches, RASP hits and refused logins are exploitation attempts;
// requests the app answered and their database calls are what was reached;
// sensitive-data findings are data touched; model, tool and MCP calls and
// agent keys are the agents involved; response-rule actions, detections and
// Edge's own refusals are the outcome. Each stage with records is one step,
// with its MITRE technique, a confidence and a cost. This is the draft the
// investigator narrates, and the story shown when it cannot.

export type StoryInput = {
	client: ClientRow | null;
	/** The client is who the case is about. */
	isSubject: boolean;
	records: StoryRecord[];
	/** USD per millisecond of server time, by service, where compute cost was available. */
	computeRate: Map<string, number> | null;
	window: { start: Date; end: Date };
	truncated: boolean;
	now: Date;
};

const DECOY_RULE = /^(deception\.|reputation\.|bot\.|openapi\.)/;
const BLOCKED = new Set(["blocked", "denied", "deny", "block", "challenge", "challenged", "refused"]);
const ENFORCED_ACTIONS = new Set(["blocked", "challenged"]);

const isWaf = (r: RequestRecord) => r.edgeRules.some((x) => x.startsWith("waf.")) || r.attacks.length > 0;
const isAuthFailure = (r: RequestRecord) => (r.status === 401 || r.status === 403) && !r.answered;
const isRecon = (r: RequestRecord) => r.status === 404 || r.edgeRules.some((x) => DECOY_RULE.test(x)) || r.clientKind === "scanner";
const wasStopped = (r: RequestRecord) => r.answered && (r.edgeDecisions.some((d) => BLOCKED.has(d)) || r.status === 403 || r.status === 429);
const isAgentSpan = (s: SpanRecord) => !!(s.tool || s.mcpMethod || s.agentName || s.agentKey || s.model);
const isDbSpan = (s: SpanRecord) => !!s.dbSystem;

const byTime = (a: { at: string }, b: { at: string }) => a.at.localeCompare(b.at);

/** The network of an address: /24 for IPv4, /48 for IPv6. A network is kept as it is. */
export function maskAddress(address: string): string {
	const value = address.trim().toLowerCase();
	if (!value) return "";
	if (value.includes("/")) return value;
	if (value.includes(":")) return `${value.split(":").slice(0, 3).join(":")}::/48`;
	const parts = value.split(".");
	return parts.length === 4 ? `${parts.slice(0, 3).join(".")}.0/24` : "";
}

/** Any IPv4 or IPv6 address in free text, masked to its network. */
export function maskAddressesIn(text: string): string {
	return text
		.replace(/\b(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}\b(?!\/)/g, "$1.0/24")
		.replace(/\b([0-9a-f]{1,4}:[0-9a-f]{1,4}:[0-9a-f]{1,4})(?::[0-9a-f]{0,4}){2,5}\b(?!\/)/gi, "$1::/48");
}

/** What the records cost. Per trace, the app's own model spans win over Edge's AI usage, so one call is not counted twice. */
export function costOf(records: StoryRecord[], computeRate: Map<string, number> | null): StoryCost {
	const traces = new Map<string, { span: number; edge: number; spanTokens: number; edgeTokens: number }>();
	let serverMs = 0;
	let computeUsd: number | null = computeRate ? 0 : null;
	const seen = new Set<string>();
	for (const r of records) {
		if (seen.has(r.ref)) continue;
		seen.add(r.ref);
		if (r.kind !== "request" && r.kind !== "span") continue;
		const t = traces.get(r.traceId) ?? { span: 0, edge: 0, spanTokens: 0, edgeTokens: 0 };
		if (r.kind === "span") {
			t.span += r.aiUsd;
			t.spanTokens += r.aiTokens;
			if (r.server) {
				serverMs += r.durationMs;
				const rate = computeRate?.get(r.service);
				if (computeUsd !== null && rate) computeUsd += rate * r.durationMs;
			}
		} else {
			t.edge += r.aiUsd;
			t.edgeTokens += r.aiTokens;
		}
		traces.set(r.traceId, t);
	}
	let aiUsd = 0;
	let aiTokens = 0;
	for (const t of traces.values()) {
		const useSpans = t.span > 0 || t.spanTokens > 0;
		aiUsd += useSpans ? t.span : t.edge;
		aiTokens += useSpans ? t.spanTokens : t.edgeTokens;
	}
	const round = (v: number) => Math.round(v * 1e6) / 1e6;
	return { aiUsd: round(aiUsd), aiTokens: Math.round(aiTokens), computeUsd: computeUsd === null ? null : round(computeUsd), serverMs: Math.round(serverMs) };
}

export function addCosts(costs: StoryCost[]): StoryCost {
	const anyCompute = costs.some((c) => c.computeUsd !== null);
	return {
		aiUsd: Math.round(costs.reduce((s, c) => s + c.aiUsd, 0) * 1e6) / 1e6,
		aiTokens: costs.reduce((s, c) => s + c.aiTokens, 0),
		computeUsd: anyCompute ? Math.round(costs.reduce((s, c) => s + (c.computeUsd ?? 0), 0) * 1e6) / 1e6 : null,
		serverMs: costs.reduce((s, c) => s + c.serverMs, 0),
	};
}

/** The signals of a set of records that decide a step's technique. */
export function signalsOf(records: StoryRecord[]): StepSignals {
	const s: StepSignals = { attacks: [], rules: [], authFailures: 0, notFound: 0, dbCalls: 0, toolCalls: 0, agentKey: false, sensitive: 0, exfiltrated: false, hostKinds: [] };
	for (const r of records) {
		if (r.kind === "request") {
			s.attacks.push(...r.attacks);
			s.rules.push(...r.edgeRules);
			if (isAuthFailure(r)) s.authFailures += 1;
			if (r.status === 404) s.notFound += 1;
			if (r.agentKey) s.agentKey = true;
			if (r.edgeRules.some((x) => SENSITIVE_EDGE_RULES.includes(x))) {
				s.sensitive += 1;
				if (!r.answered) s.exfiltrated = true;
			}
			if (r.clientKind === "scanner") s.attacks.push("scanner");
		} else if (r.kind === "span") {
			if (isDbSpan(r)) s.dbCalls += 1;
			if (r.tool || r.mcpMethod) s.toolCalls += 1;
			if (r.agentKey) s.agentKey = true;
		} else if (r.kind === "rasp") {
			s.attacks.push(r.attack, r.rule);
		} else if (r.kind === "ai_security") {
			if (isSensitiveFinding(r)) {
				s.sensitive += 1;
				if (!ENFORCED_ACTIONS.has(r.action) && !["redacted", "stripped", "dropped", "denied"].includes(r.action)) s.exfiltrated = true;
			} else if (r.tool) s.toolCalls += 1;
		} else if (r.kind === "response_action") {
			s.rules.push(r.trigger === "request_rate" ? "ratelimit" : r.trigger);
		} else if (r.kind === "host") {
			// SHIELD: investigation — the OS layer's own observations.
			s.hostKinds!.push(r.detection);
			if (["sensitive_file_read", "metadata_credential_theft", "crumb_used"].includes(r.detection)) s.sensitive += 1;
			if (r.detection === "unexpected_outbound" && !hostStopped(r)) s.exfiltrated = true;
		}
	}
	s.hostKinds = Array.from(new Set(s.hostKinds));
	s.attacks = Array.from(new Set(s.attacks.filter(Boolean)));
	s.rules = Array.from(new Set(s.rules.filter(Boolean)));
	return s;
}

const STRONG = new Set(["rasp", "ai_security", "response_action", "detection", "host"]);

/**
 * How sure a step is, from what it rests on: a direct security record (a WAF
 * match, a RASP hit, an AI security finding, a rule's action, a detection) or
 * three or more records is high; two is medium; one is low. Following a
 * network rather than one address lowers it a step.
 */
export function confidenceOf(records: StoryRecord[], byAddress: boolean): StoryConfidence {
	const strong = records.some((r) => STRONG.has(r.kind) || (r.kind === "request" && isWaf(r)));
	let level: StoryConfidence = strong || records.length >= 3 ? "high" : records.length === 2 ? "medium" : "low";
	if (!byAddress) level = level === "high" ? "medium" : "low";
	return level;
}

const RANK: Record<StoryConfidence, number> = { low: 0, medium: 1, high: 2 };
/** The lower of two confidences. */
export const lowerConfidence = (a: StoryConfidence, b: StoryConfidence): StoryConfidence => (RANK[a] <= RANK[b] ? a : b);

export function toEvidence(records: StoryRecord[]): StoryEvidence[] {
	const seen = new Set<string>();
	const out: StoryEvidence[] = [];
	for (const r of [...records].sort(byTime)) {
		if (seen.has(r.ref)) continue;
		seen.add(r.ref);
		out.push({ ref: r.ref, kind: r.kind, at: r.at, label: recordLabel(r) });
		if (out.length >= STORY_LIMITS.evidencePerStep) break;
	}
	return out;
}

/** The records of each stage. A record may sit in more than one (a WAF match the app still answered). */
export function bucketRecords(records: StoryRecord[]): Record<StoryStage, StoryRecord[]> {
	const buckets = Object.fromEntries(STORY_STAGES.map((s) => [s, [] as StoryRecord[]])) as Record<StoryStage, StoryRecord[]>;
	const sorted = [...records].sort(byTime);
	const requests = sorted.filter((r): r is RequestRecord => r.kind === "request");
	if (requests.length) buckets.entry.push(requests[0]);
	const spansByTrace = new Map<string, SpanRecord[]>();
	for (const r of sorted) if (r.kind === "span") spansByTrace.set(r.traceId, [...(spansByTrace.get(r.traceId) ?? []), r]);

	for (const r of sorted) {
		switch (r.kind) {
			case "request":
				if (isRecon(r)) buckets.recon.push(r);
				if (isWaf(r) || isAuthFailure(r)) buckets.exploit.push(r);
				if (!r.answered && r.status > 0 && r.status < 400) buckets.reached.push(r);
				if (r.edgeRules.some((x) => SENSITIVE_EDGE_RULES.includes(x))) buckets.data.push(r);
				if (r.agentKey) buckets.agents.push(r);
				if (wasStopped(r)) buckets.outcome.push(r);
				break;
			case "span":
				if (isDbSpan(r)) buckets.reached.push(r);
				else if (isAgentSpan(r)) buckets.agents.push(r);
				else if (r.server) buckets.reached.push(r);
				break;
			case "rasp":
				buckets.exploit.push(r);
				break;
			case "ai_security":
				(isSensitiveFinding(r) ? buckets.data : buckets.agents).push(r);
				break;
			case "response_action":
			case "detection":
				buckets.outcome.push(r);
				break;
			case "host":
				// SHIELD: investigation — a host detection sits in its kind's stage, and in the outcome when the host stopped it.
				buckets[HOST_STAGES[r.detection] ?? "exploit"].push(r);
				if (hostStopped(r) && HOST_STAGES[r.detection] !== "outcome") buckets.outcome.push(r);
				break;
		}
	}
	// Requests the app answered are only "reached" when something about them looked wrong, or the app did real work under them.
	const suspicious = new Set(buckets.exploit.concat(buckets.recon).map((r) => r.ref));
	buckets.reached = buckets.reached.filter((r) => r.kind !== "request" || suspicious.has(r.ref) || (spansByTrace.get(r.traceId) ?? []).some(isDbSpan));
	if (!buckets.outcome.length && requests.length) buckets.outcome.push(requests[requests.length - 1]);
	return buckets;
}

/** The path graph: client → Edge → each service → the data stores, agents and tools under it. */
export function buildPath(records: StoryRecord[], clientLabel: string): { nodes: PathNode[]; edges: PathEdge[] } {
	const nodes = new Map<string, PathNode>();
	const edges = new Map<string, PathEdge>();
	const node = (id: string, kind: PathNode["kind"], label: string) => {
		if (!nodes.has(id) && nodes.size < 16) nodes.set(id, { id, kind, label: label.slice(0, 60) });
		return nodes.has(id);
	};
	const edge = (from: string, to: string) => {
		if (!nodes.has(from) || !nodes.has(to)) return;
		const key = `${from}>${to}`;
		const e = edges.get(key) ?? { from, to, count: 0 };
		e.count += 1;
		edges.set(key, e);
	};
	const requests = records.filter((r): r is RequestRecord => r.kind === "request");
	if (!requests.length && !records.length) return { nodes: [], edges: [] };
	node("client", "client", clientLabel);
	if (requests.length) {
		node("edge", "edge", getMessage().ATTACK_STORY_PATH_EDGE);
		for (let i = 0; i < requests.length; i++) edge("client", "edge");
	}
	const from = requests.length ? "edge" : "client";
	const servedTraces = new Set<string>();
	for (const r of records) {
		if (r.kind === "span") {
			const svc = `service:${r.service}`;
			if (!r.service) continue;
			node(svc, "service", r.service);
			if (r.server && !servedTraces.has(`${r.traceId}|${r.service}`)) {
				servedTraces.add(`${r.traceId}|${r.service}`);
				edge(from, svc);
			}
			if (r.dbSystem && node(`data:${r.dbSystem}`, "data", r.dbSystem)) edge(svc, `data:${r.dbSystem}`);
			const tool = r.tool || r.mcpMethod;
			if (tool && node(`tool:${tool}`, "tool", r.mcpServer ? `${tool} (${r.mcpServer})` : tool)) edge(svc, `tool:${tool}`);
			if (r.agentName && node(`agent:${r.agentName}`, "agent", r.agentName)) edge(svc, `agent:${r.agentName}`);
		} else if (r.kind === "rasp" && r.app) {
			node(`service:${r.app}`, "service", r.app);
		} else if (r.kind === "ai_security" && r.app && r.tool) {
			node(`service:${r.app}`, "service", r.app);
			if (node(`tool:${r.tool}`, "tool", r.server ? `${r.tool} (${r.server})` : r.tool)) edge(`service:${r.app}`, `tool:${r.tool}`);
		} else if (r.kind === "host" && r.hostAgentId) {
			// SHIELD: investigation — the host the attack reached, from the client directly or through Edge.
			if (node(`host:${r.hostAgentId}`, "host", r.host || r.hostAgentId)) edge(r.via === "edge" && nodes.has("edge") ? "edge" : "client", `host:${r.hostAgentId}`);
		}
	}
	return { nodes: Array.from(nodes.values()), edges: Array.from(edges.values()) };
}

export function storyClient(client: ClientRow | null, isSubject: boolean): StoryClient | null {
	if (!client) return null;
	return { network: maskAddress(client.network || client.client) || "client", kind: client.kind, country: client.country, byAddress: client.byAddress, isSubject };
}

/** One step from a stage's records. */
export function stepFrom(stage: StoryStage, records: StoryRecord[], input: Pick<StoryInput, "computeRate">, byAddress: boolean, titleNarrative?: { title: string; narrative: string }): Omit<StoryStep, "id"> {
	const m = getMessage();
	const sorted = [...records].sort(byTime);
	const signals = signalsOf(sorted);
	const { tactic, technique } = mitreFor(stage, signals);
	const text = titleNarrative ?? { title: m.ATTACK_STORY_STAGE_TITLES[stage], narrative: m.ATTACK_STORY_STAGE_NARRATIVE(stage, sorted.length, signals) };
	return {
		stage,
		title: text.title,
		narrative: text.narrative,
		at: sorted[0]?.at ?? "",
		evidence: toEvidence(sorted),
		tactic,
		technique,
		confidence: confidenceOf(sorted, byAddress),
		cost: costOf(sorted, input.computeRate),
	};
}

/** The story built from its records alone. */
export function assembleStory(input: StoryInput): AttackStory {
	const m = getMessage();
	const client = storyClient(input.client, input.isSubject);
	const byAddress = !!input.client?.byAddress;
	const buckets = bucketRecords(input.records);
	const steps: StoryStep[] = [];
	for (const stage of STORY_STAGES) {
		const records = buckets[stage];
		if (!records.length) continue;
		steps.push({ id: `s${steps.length + 1}`, ...stepFrom(stage, records, input, byAddress) });
	}
	const requests = input.records.filter((r): r is RequestRecord => r.kind === "request");
	const stopped = requests.filter(wasStopped).length;
	return {
		version: 1,
		builtAt: input.now.toISOString(),
		window: { start: input.window.start.toISOString(), end: input.window.end.toISOString() },
		client,
		summary: steps.length ? m.ATTACK_STORY_RECORDS_SUMMARY(requests.length, stopped, steps.length) : m.ATTACK_STORY_NO_PATH,
		narratedBy: "records",
		steps,
		path: buildPath(input.records, client?.network ?? m.ATTACK_STORY_PATH_CLIENT),
		totals: costOf(input.records, input.computeRate),
		dropped: 0,
		truncated: input.truncated,
	};
}
