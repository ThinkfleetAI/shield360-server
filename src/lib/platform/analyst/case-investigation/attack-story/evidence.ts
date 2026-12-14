import prisma from "@/lib/prisma";
import { readSecurityEvent } from "@/lib/security/event-replay/read";
import { buildTraceSpansQuery, toSpanRow, type SpanRow, type AiSecurityEventDetail, type RaspEventDetail } from "@/lib/security/event-replay/shared";
import { maskAddress } from "./assemble";
import { kindOfRef, type StoryEvidence } from "./types";
import { parseStory } from "./view";

// SHIELD: AI attack story — one piece of a step's evidence, for the side
// panel on the Attack story screen. Security shows it in place: a trace's
// spans, a RASP or AI security event, a response-rule action, a detection.
// Only a ref the stored story cites can be opened, so this reads nothing the
// case does not already point at, in the caller's own environment, inside a
// few minutes of the record. Client addresses are masked to their network.

type Row = Record<string, unknown>;

export type StoryEvidenceDetail =
	| { kind: "trace"; evidence: StoryEvidence; spans: Omit<SpanRow, "clientIp">[] }
	| { kind: "rasp"; evidence: StoryEvidence; event: RaspEventDetail | null; app: string }
	| { kind: "ai_security"; evidence: StoryEvidence; event: AiSecurityEventDetail | null; app: string }
	| { kind: "response_action"; evidence: StoryEvidence; action: { ruleName: string; network: string; intended: string; outcome: string; decidedBy: string; expiresAt: string | null; createdAt: string } | null }
	| { kind: "detection"; evidence: StoryEvidence; facts: Record<string, unknown> | null }
	// SHIELD: investigation — a host agent detection (the OS layer): labels only, the remote side masked.
	| { kind: "host"; evidence: StoryEvidence; detection: HostEvidence | null };

export type HostEvidence = {
	hostAgentId: string;
	host: string;
	kind: string;
	severity: string;
	confidence: number;
	process: string;
	parent: string;
	remote: string;
	remotePort: number | null;
	localPort: number | null;
	file: string;
	evidence: string[];
	action: string;
	status: string;
};

/** A host detection as the side panel shows it: labels only, the remote side masked to its network. */
export async function readHostEvidence(tenantId: string, id: string): Promise<HostEvidence | null> {
	const d = await prisma.hostDetection.findFirst({ where: { id, databaseConfigId: tenantId } });
	if (!d) return null;
	const host = await prisma.hostAgent.findFirst({ where: { id: d.hostAgentId, databaseConfigId: tenantId }, select: { hostname: true } });
	const p = (d.process && typeof d.process === "object" && !Array.isArray(d.process) ? d.process : {}) as Record<string, unknown>;
	const a = (d.action && typeof d.action === "object" && !Array.isArray(d.action) ? d.action : {}) as Record<string, unknown>;
	return {
		hostAgentId: d.hostAgentId,
		host: host?.hostname ?? "",
		kind: d.kind,
		severity: d.severity,
		confidence: d.confidence,
		process: String(p.name ?? ""),
		parent: String(p.parent ?? ""),
		remote: d.remote ? maskAddress(d.remote) : "",
		remotePort: d.remotePort,
		localPort: d.localPort,
		file: d.file ?? "",
		evidence: d.evidence.slice(0, 20),
		action: [a.kind, a.status].filter(Boolean).map(String).join(" "),
		status: d.status,
	};
}

export type EvidenceReader = {
	traceSpans: (databaseConfigId: string, traceId: string, at: Date) => Promise<SpanRow[]>;
};

export const liveEvidenceReader: EvidenceReader = {
	traceSpans: async (databaseConfigId, traceId, at) => {
		const { queryScopedTracesSql, traceReadScope } = await import("@/lib/platform/traces/clickhouse-read");
		const scope = await traceReadScope(databaseConfigId);
		const { sql, params } = buildTraceSpansQuery(scope.table, traceId, at);
		const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: { max_execution_time: 10 } });
		if (err) throw new Error("trace read failed");
		return ((Array.isArray(data) ? data : []) as Row[]).map(toSpanRow);
	},
};

/** The evidence the story cites under this ref, or null. */
export async function citedEvidence(tenantId: string, caseId: string, ref: string): Promise<StoryEvidence | null> {
	const row = await prisma.analystAttackStory.findFirst({ where: { caseId, databaseConfigId: tenantId }, select: { story: true } });
	const story = parseStory(row?.story);
	for (const step of story?.steps ?? []) {
		const found = step.evidence.find((e) => e.ref === ref);
		if (found) return found;
	}
	return null;
}

export async function readStoryEvidence(tenantId: string, caseId: string, ref: string, reader: EvidenceReader = liveEvidenceReader): Promise<StoryEvidenceDetail | null> {
	const evidence = await citedEvidence(tenantId, caseId, ref);
	if (!evidence) return null;
	const kind = kindOfRef(ref);
	const id = ref.slice(ref.indexOf(":") + 1);
	const at = new Date(evidence.at);
	switch (kind) {
		case "request":
		case "span": {
			const traceId = id.split(":")[0];
			const spans = await reader.traceSpans(tenantId, traceId, at);
			return { kind: "trace", evidence, spans: spans.map(({ clientIp: _ip, ...s }) => ({ ...s, clientNetwork: maskAddress(s.clientNetwork) })) };
		}
		case "rasp":
		case "ai_security": {
			const event = await readSecurityEvent(tenantId, { source: kind === "rasp" ? "rasp" : "ai_security", id, at }, false);
			if (kind === "rasp") return { kind, evidence, event: event?.rasp ?? null, app: event?.app ?? "" };
			return { kind, evidence, event: event?.ai ?? null, app: event?.app ?? "" };
		}
		case "response_action": {
			const a = await prisma.responseAction.findFirst({ where: { id, databaseConfigId: tenantId } });
			return {
				kind,
				evidence,
				action: a
					? { ruleName: a.ruleName, network: maskAddress(a.target), intended: a.intended, outcome: a.outcome, decidedBy: a.decidedBy, expiresAt: a.expiresAt?.toISOString() ?? null, createdAt: a.createdAt.toISOString() }
					: null,
			};
		}
		case "detection": {
			const e = await prisma.securityCaseEvidence.findFirst({ where: { id, caseId, databaseConfigId: tenantId }, select: { facts: true } });
			return { kind, evidence, facts: (e?.facts as Record<string, unknown> | null) ?? null };
		}
		case "host":
			return { kind, evidence, detection: await readHostEvidence(tenantId, id) };
		default:
			return null;
	}
}
