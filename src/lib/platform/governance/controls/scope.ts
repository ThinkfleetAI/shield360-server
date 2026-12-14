import getMessage from "@/constants/messages";
import type { ControlEvidence } from "./checks";
import type { AppScope, CheckId, CheckResult, CheckScope, EvidenceSourceId, ReportScope } from "./types";

// SHIELD: compliance per app, and SDK-only monitoring — what a check's result
// means when the evidence was read for one app, or for an organisation that
// monitors its AI through the SDK alone.
//
// Pure. The controls engine is not forked: sources.ts reads the same sources
// with the app's filter where a source supports one, the checks run as they
// always do, and this file only labels each result and, for SDK-only
// organisations, answers the checks only a Collector could evidence.
//
// App scope. A source is read for the app alone when it can be narrowed to
// one service: its spans' evaluations, guard and injection events reported
// under its name, its inventory record, its impact assessments, the risks
// linked to it, and its EU AI Act classification. Everything else (policy
// settings, the audit log, alerting, vendors, the Statement of
// Applicability...) is the environment's as a whole, and a check that reads
// any of it is labelled organisation-wide rather than passed off as the app's.
//
// SDK-only. With no computer enrolled anywhere in the organisation, a check
// whose data comes only from Collectors (coding-agent sessions, enrolled
// devices, AI account readings) can never have evidence. Such a check that
// found nothing is not applicable, with the reason, rather than a gap; one
// that did find something (hooks can report coding agents without a
// Collector) keeps its status.

/** Sources only a Collector, browser extension or AI proxy feeds. */
export const COLLECTOR_ONLY_SOURCES: readonly EvidenceSourceId[] = ["coding_agents", "devices", "ai_accounts"];

/** Sources that are settings, not observations: they never decide which data a check is about. */
const SETTINGS_SOURCES: readonly EvidenceSourceId[] = ["enforcement"];

/** Sources sources.ts narrows to one app. */
export const APP_SCOPED_SOURCES: readonly EvidenceSourceId[] = ["inventory", "violations", "evaluations", "impact_assessments", "risk_register", "eu_ai_act"];

/**
 * Checks that read an app-scoped source for something the app alone does not
 * have: the inventory's vendors and keys, and the EU AI Act's literacy, Art. 5
 * screening of AI requests and serious incidents, which are the organisation's.
 */
const ORGANIZATION_WIDE_CHECKS: ReadonlySet<CheckId> = new Set<CheckId>([
	"third_party.vendors",
	"third_party.key_hygiene",
	"eu.literacy",
	"eu.prohibited_screening",
	"eu.incidents",
]);

const dataSources = (sources: readonly EvidenceSourceId[]) => sources.filter((s) => !SETTINGS_SOURCES.includes(s));

/** The check's data comes only from Collectors. */
export function collectorOnly(sources: readonly EvidenceSourceId[]): boolean {
	const data = dataSources(sources);
	return data.length > 0 && data.every((s) => COLLECTOR_ONLY_SOURCES.includes(s));
}

/** Whether a check on an app's report read that app's data, or the environment's. */
export function checkScope(id: CheckId, sources: readonly EvidenceSourceId[]): CheckScope {
	if (ORGANIZATION_WIDE_CHECKS.has(id)) return "organization";
	const data = dataSources(sources);
	return data.length > 0 && data.every((s) => APP_SCOPED_SOURCES.includes(s)) ? "app" : "organization";
}

/** A check's result, labelled for the app and answered for SDK-only monitoring. Returns a new object. */
export function scopeCheck(e: Pick<ControlEvidence, "scope" | "sdkOnly">, result: CheckResult): CheckResult {
	let out = result;
	if (e.sdkOnly && collectorOnly(result.sources) && (result.status === "no_evidence" || result.status === "not_applicable")) {
		out = { ...out, status: "not_applicable", reason: getMessage().CONTROLS_REASON_SDK_ONLY };
	}
	if (e.scope) out = { ...out, scope: checkScope(result.id, result.sources) };
	return out;
}

/** The report's scope: the app, and which sources were read for it alone. */
export function reportScope(scope: AppScope, read: readonly EvidenceSourceId[]): ReportScope {
	return {
		...scope,
		appSources: read.filter((s) => APP_SCOPED_SOURCES.includes(s)),
		organizationWideSources: read.filter((s) => !APP_SCOPED_SOURCES.includes(s)),
	};
}
