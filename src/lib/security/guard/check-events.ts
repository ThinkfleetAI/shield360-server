import { randomBytes } from "crypto";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";
import { injectionRuleCatalog, type InjectionResult, type InjectionSource } from "@/lib/security/injection/detector";
import { recordInjectionEvent } from "@/lib/security/injection/events";
import { consoleLog } from "@/utils/log";
import type { GuardCheckPolicy, GuardCheckResult, GuardFinding } from "./check";

// SHIELD: guard check API — what one check leaves in Shield360.
//
// Only what was decided: the action, the kinds of sensitive data and how many
// of each, the injection rules that matched, the caller's label and the app. Never the
// text, a snippet of it, a span, a masked value or a fingerprint. The rows go
// through ingest, so the organisation's data-retention settings apply on top.
//
//   sensitive data   a guard decision (Compliance → Data protection), source
//                    "sdk" like every app reporting over an API key
//   prompt injection an injection detection (Compliance → Prompt injection),
//                    origin "api"
//
// Checks that allow are not recorded, as SDK guards do not report them. Both
// writes raise the alerts their tables raise. Never throws.

/** Identifies guard check rows where a machine's rows carry its collector id. */
export const GUARD_CHECK_COLLECTOR_ID = "api";
export const GUARD_CHECK_NAME = "guard-check-api";

const GUARD_ACTION: Record<GuardFinding["action"], string> = { allow: "allow", warn: "warn", mask: "redact", block: "block" };
const RANK: Record<string, number> = { allow: 0, warn: 1, redact: 2, block: 3 };

export type GuardCheckRecord = {
	tenantId: string;
	/** The caller's label (`source` in the request), already validated. */
	client: string;
	/** SHIELD: security per app — the app's service.name, already validated; "" for none. */
	app?: string;
	inputType: InjectionSource;
	policy: GuardCheckPolicy;
	result: GuardCheckResult;
};

/** The guard decision attributes for the sensitive-data findings, or null when none acted. */
export function guardDecisionAttrs(record: GuardCheckRecord): Record<string, string> | null {
	const sensitive = record.result.findings.filter((f) => f.category !== "prompt_injection");
	const acting = sensitive.filter((f) => f.action !== "allow");
	if (!acting.length) return null;
	const action = acting.map((f) => GUARD_ACTION[f.action]).reduce((a, b) => (RANK[b] > RANK[a] ? b : a), "allow");
	const kinds = Array.from(new Set(sensitive.map((f) => f.type))).sort();
	return {
		"shield360.guard.event_id": randomBytes(16).toString("hex"),
		"shield360.guard.source": "sdk",
		"shield360.guard.client": record.client,
		...(record.app ? { "shield360.guard.app": record.app } : {}),
		"shield360.guard.name": GUARD_CHECK_NAME,
		"shield360.guard.action": action,
		"shield360.guard.target": record.inputType,
		"shield360.guard.kinds": kinds.join(","),
		// One entry per value found, the kind only: the count without the data.
		"shield360.guard.findings": JSON.stringify(sensitive.slice(0, 50).map((f) => ({ kind: f.type }))),
	};
}

let ruleCategories: Map<string, string> | null = null;
const categoryOf = (rule: string) => {
	ruleCategories ??= new Map(injectionRuleCatalog().map((r) => [r.id, r.category]));
	return ruleCategories.get(rule) || "unknown";
};

/** The detector's result as the injection table records it: rule ids, categories and score, no spans or snippets. */
function injectionResultOf(result: GuardCheckResult): InjectionResult {
	const matches = result.findings
		.filter((f) => f.category === "prompt_injection")
		.map((f) => ({ rule: f.type, category: categoryOf(f.type), weight: 0, spans: [], snippet: "" }));
	return {
		version: result.rulesVersion,
		score: result.injectionScore,
		threshold: 0,
		detected: matches.length > 0,
		categories: Array.from(new Set(matches.map((m) => m.category))).sort(),
		matches,
	};
}

/** Writes what one check decided. Never throws and never rejects. */
export async function recordGuardCheck(record: GuardCheckRecord): Promise<void> {
	const attrs = guardDecisionAttrs(record);
	if (attrs) {
		try {
			await ingestCollectorEvents({
				events: [{ name: COLLECTOR_EVENTS.guardDecision, time: new Date().toISOString(), attrs }],
				tenantId: record.tenantId,
				collectorId: GUARD_CHECK_COLLECTOR_ID,
			});
		} catch (err) {
			// The kind of failure only: never content or an error body.
			consoleLog(`guard check decision write failed: ${err instanceof Error ? err.name : "error"}`);
		}
	}
	const injection = injectionResultOf(record.result);
	if (injection.detected && record.policy.injection !== "off") {
		try {
			await recordInjectionEvent({
				tenantId: record.tenantId,
				source: record.inputType,
				mode: record.policy.injection,
				action: record.policy.injection === "block" ? "block" : "warn",
				result: injection,
				withSnippets: false,
				origin: "api",
				client: record.client,
				app: record.app,
			});
		} catch {
			// recordInjectionEvent does not throw; this is belt and braces.
		}
	}
}
