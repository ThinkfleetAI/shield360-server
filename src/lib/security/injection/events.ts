import { randomBytes } from "crypto";
import getMessage from "@/constants/messages";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { alertPlaceOfTenant, dedupePart } from "@/lib/alerts/place";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";
import { consoleLog } from "@/utils/log";
import type { InjectionMatch, InjectionResult, InjectionSource } from "./detector";

// Recording what the platform's own checks (the MCP gateway) find. Coding-agent
// hooks report theirs from the machine, over the collector token, into the
// same table with the same attributes (cli/internal/coding/injection/hook.go).
//
// What is kept: rule ids, score, where, what was done, and per match a short
// masked snippet (only when the organisation's content capture is "full") and
// a keyed fingerprint. Never the content.

export type InjectionMode = "off" | "warn" | "block";

export type InjectionEventInput = {
	tenantId: string;
	source: InjectionSource;
	mode: InjectionMode;
	/** What was done: block (withheld or refused) or warn (passed, annotated). */
	action: "block" | "warn";
	result: InjectionResult;
	tool?: string;
	agentId?: string;
	agentName?: string;
	resourceId?: string;
	/** Whether snippets may be kept (content capture "full"). */
	withSnippets: boolean;
	llmChecked?: boolean;
	/** SHIELD: guard check API — who checked: "api" with the caller's label. Default: the MCP gateway. */
	origin?: "gateway" | "api";
	client?: string;
	/** SHIELD: security per app — the app's service.name (guard check API), already validated. */
	app?: string;
};

/** Identifies the gateway where a machine's rows carry its collector id. */
export const GATEWAY_COLLECTOR_ID = "gateway";
/** SHIELD: and the guard check API (POST /api/guard/check). */
export const API_COLLECTOR_ID = "api";

export function injectionEventAttrs(input: InjectionEventInput): Record<string, string | boolean> {
	const findings = input.result.matches.map((m) => ({
		rule: m.rule,
		category: m.category,
		...(input.withSnippets ? { snippet: m.snippet } : {}),
		...(m.fingerprint ? { fingerprint: m.fingerprint } : {}),
	}));
	return {
		"shield360.injection.event_id": randomBytes(16).toString("hex"),
		"shield360.injection.origin": input.origin || "gateway",
		"shield360.injection.client": (input.client || "mcp-gateway").slice(0, 64),
		"shield360.injection.source": input.source,
		"shield360.injection.mode": input.mode,
		"shield360.injection.action": input.action,
		"shield360.injection.enforceable": true,
		"shield360.injection.score": input.result.score.toFixed(3),
		"shield360.injection.rules": input.result.matches.map((m) => m.rule).join(","),
		"shield360.injection.categories": input.result.categories.join(","),
		"shield360.injection.version": input.result.version,
		"shield360.injection.tool": (input.tool || "").slice(0, 200),
		"shield360.injection.agent_id": input.agentId || "",
		"shield360.injection.agent_name": (input.agentName || "").slice(0, 200),
		"shield360.injection.resource_id": input.resourceId || "",
		"shield360.injection.findings": JSON.stringify(findings),
		"shield360.injection.fingerprints": input.result.matches
			.map((m) => m.fingerprint)
			.filter(Boolean)
			.join(","),
		"shield360.injection.llm_checked": input.llmChecked === true,
		...(input.app ? { "shield360.injection.app": input.app } : {}),
	};
}

/**
 * Writes one detection. Never throws: the gateway has already decided what to
 * do with the call, and failing to record it must not change that.
 */
export async function recordInjectionEvent(input: InjectionEventInput): Promise<void> {
	const attrs = injectionEventAttrs(input);
	try {
		await ingestCollectorEvents({
			events: [{ name: COLLECTOR_EVENTS.injectionDetection, time: new Date().toISOString(), attrs }],
			tenantId: input.tenantId,
			collectorId: input.origin === "api" ? API_COLLECTOR_ID : GATEWAY_COLLECTOR_ID,
		});
	} catch (err) {
		// The kind of failure only: never content, snippets or an error body.
		consoleLog(`injection event write failed (${input.source}): ${err instanceof Error ? err.name : "error"}`);
	}
	try {
		await notifyDetection(input);
	} catch {
		// Alerting is best effort.
	}
}

/** The match that says most about the detection: the heaviest, then the first by rule id. */
function primaryMatch(matches: InjectionMatch[]): InjectionMatch | undefined {
	return [...matches].sort((a, b) => b.weight - a.weight || a.rule.localeCompare(b.rule))[0];
}

/**
 * The dedupe key of a detection: project, source, rule, and the agent (or,
 * without one, the tool). Repeats of it within the kind's window
 * (lib/alerts/kinds.ts) are counted on the open alert, not raised again.
 */
export function injectionDedupeKey(projectId: string, input: Pick<InjectionEventInput, "source" | "result" | "agentId" | "tool">): string {
	const rule = primaryMatch(input.result.matches)?.rule;
	return [
		"prompt_injection",
		dedupePart(projectId),
		dedupePart(input.source),
		dedupePart(rule),
		dedupePart(input.agentId || input.tool),
	].join(":");
}

/**
 * Raises prompt_injection.detected. Only rule ids, categories, the score, a
 * keyed fingerprint and names reach the alert: never the content or even its
 * masked snippet, since alerts go to Slack, email and webhooks.
 */
export async function notifyDetection(input: InjectionEventInput): Promise<void> {
	const place = await alertPlaceOfTenant(input.tenantId);
	if (!place) return;
	const m = getMessage();
	const blocked = input.action === "block";
	const primary = primaryMatch(input.result.matches);
	await emitAlertEvent({
		...place,
		kind: "prompt_injection.detected",
		// Stopped at the gateway is a warning; content that reached the agent is critical.
		severity: blocked ? "warning" : "critical",
		title: m.INJECTION_ALERT_TITLE(input.source, blocked),
		body: m.INJECTION_ALERT_BODY(input.result.categories.join(", "), input.agentName || "", input.tool || ""),
		link: "/compliance/prompt-injection",
		dedupeKey: injectionDedupeKey(place.projectId || place.databaseConfigId, input),
		occurredAt: new Date(),
		attributes: {
			source: input.source,
			action: input.action,
			score: Number(input.result.score.toFixed(3)),
			rule: primary?.rule || "",
			rules: input.result.matches.map((match) => match.rule).join(","),
			categories: input.result.categories.join(","),
			...(primary?.fingerprint ? { fingerprint: primary.fingerprint } : {}),
			...(input.agentId ? { agentId: input.agentId } : {}),
			...(input.tool ? { tool: input.tool.slice(0, 200) } : {}),
		},
	});
}
