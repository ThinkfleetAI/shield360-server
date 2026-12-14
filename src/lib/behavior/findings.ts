import { createHash } from "crypto";
import { dedupePart } from "@/lib/alerts/place";
import {
	SEVERITY_RANK,
	type BehaviorCategory,
	type BehaviorEvidence,
	type BehaviorFindingKind,
	type BehaviorSettingsView,
	type BehaviorSeverity,
} from "@/lib/behavior/shared";

// SHIELD: behavior engine — what one run does with what it detected, given
// the findings already stored for the environment. Pure, so the rules are
// tested without a database:
//
//   new        a detection with no stored finding is created, open
//   repeat     an open or acknowledged finding is refreshed: value, evidence,
//              last seen, occurrences; its severity only ever rises while open
//   recurrence a resolved finding detected again is reopened
//   quiet      an open or acknowledged finding not detected for its quiet
//              period (30 minutes; six hours for a new log pattern) is
//              resolved by the engine — only when its own series was judged
//              this run (a current measurement, a ready baseline, enough
//              traffic), so a failed read or a missing measurement never
//              counts as recovery
//   stale      one not seen at all for STALE_MS is resolved whatever was read:
//              an app that stopped reporting cannot keep a finding open forever
//
// Alerts: a created or reopened finding at or above the organisation's
// alerting severity alerts, unless the same finding alerted within the
// cooldown; a refreshed one alerts only when its severity rose past what it
// last alerted at. Acknowledged findings alert again only on reaching
// critical. At most MAX_ALERTS_PER_RUN per environment, worst first; the rest
// stay findings. emitAlertEvent dedupes again by key and cooldown.

export const QUIET_MS: Record<BehaviorFindingKind, number> = {
	spike: 30 * 60_000,
	drop: 30 * 60_000,
	drift: 30 * 60_000,
	prediction: 30 * 60_000,
	new_pattern: 6 * 60 * 60_000,
};
export const MAX_ALERTS_PER_RUN = 10;
export const STALE_MS = 24 * 60 * 60_000;

/** The key a run marks a series judged by; `*` for entity and dimension marks a whole signal (log patterns). */
export const judgedKey = (signal: string, entity: string, dimension: string) => `${signal}\u0000${entity}\u0000${dimension}`;
export const ALL_OF = (signal: string) => judgedKey(signal, "*", "*");

export type Detection = {
	kind: BehaviorFindingKind;
	category: BehaviorCategory;
	signal: string;
	entity: string;
	dimension: string;
	severity: BehaviorSeverity;
	value: number;
	evidence: BehaviorEvidence;
	/** When the condition began (the bucket judged). */
	at: number;
};

export type StoredFinding = {
	id: string;
	dedupeKey: string;
	kind: string;
	signal: string;
	entity: string;
	dimension: string;
	severity: string;
	status: string;
	lastSeenAt: Date;
	alertedAt: Date | null;
	alertedSeverity: string | null;
};

/** The finding's identity within its environment: kind, signal, app and dimension. */
export function findingKey(d: Pick<Detection, "kind" | "signal" | "entity" | "dimension">): string {
	const digest = createHash("sha256").update(`${d.kind}\u0000${d.signal}\u0000${d.entity}\u0000${d.dimension}`).digest("hex").slice(0, 16);
	return `${d.kind}:${d.signal}:${dedupePart(d.entity, 64)}:${dedupePart(d.dimension, 32)}:${digest}`;
}

const rank = (s: string | null | undefined) => (s && s in SEVERITY_RANK ? SEVERITY_RANK[s as BehaviorSeverity] : -1);
const worse = (a: string, b: string): BehaviorSeverity => (rank(a) >= rank(b) ? a : b) as BehaviorSeverity;

export type FindingPlan = {
	create: (Detection & { key: string })[];
	refresh: (Detection & { key: string; id: string; severity: BehaviorSeverity })[];
	reopen: (Detection & { key: string; id: string })[];
	resolve: string[];
	alert: { key: string; severity: BehaviorSeverity; detection: Detection }[];
};

export function planFindings(
	stored: StoredFinding[],
	detections: Detection[],
	judged: Set<string>,
	settings: Pick<BehaviorSettingsView, "alertMinSeverity" | "cooldownMinutes">,
	now: number
): FindingPlan {
	const plan: FindingPlan = { create: [], refresh: [], reopen: [], resolve: [], alert: [] };
	const byKey = new Map(stored.map((f) => [f.dedupeKey, f]));
	const seen = new Set<string>();
	const floor = settings.alertMinSeverity === "off" ? Infinity : rank(settings.alertMinSeverity);
	const cooldownMs = settings.cooldownMinutes * 60_000;
	const candidates: FindingPlan["alert"] = [];

	for (const detection of detections) {
		const key = findingKey(detection);
		if (seen.has(key)) continue;
		seen.add(key);
		const existing = byKey.get(key);
		const coolingDown = !!existing?.alertedAt && now - existing.alertedAt.getTime() < cooldownMs;
		if (!existing) {
			plan.create.push({ ...detection, key });
			if (rank(detection.severity) >= floor) candidates.push({ key, severity: detection.severity, detection });
		} else if (existing.status === "resolved") {
			plan.reopen.push({ ...detection, key, id: existing.id });
			if (rank(detection.severity) >= floor && !coolingDown) candidates.push({ key, severity: detection.severity, detection });
		} else {
			const severity = worse(existing.severity, detection.severity);
			plan.refresh.push({ ...detection, key, id: existing.id, severity });
			const rose = rank(severity) > rank(existing.alertedSeverity);
			const acknowledged = existing.status === "acknowledged";
			if (rank(severity) >= floor && rose && (!acknowledged || severity === "critical")) candidates.push({ key, severity, detection });
		}
	}

	for (const finding of stored) {
		if (seen.has(finding.dedupeKey) || finding.status === "resolved") continue;
		const age = now - finding.lastSeenAt.getTime();
		const wasJudged = judged.has(judgedKey(finding.signal, finding.entity, finding.dimension)) || judged.has(ALL_OF(finding.signal));
		const quiet = QUIET_MS[finding.kind as BehaviorFindingKind] ?? QUIET_MS.spike;
		if ((wasJudged && age >= quiet) || age >= STALE_MS) plan.resolve.push(finding.id);
	}

	plan.alert = candidates.sort((a, b) => rank(b.severity) - rank(a.severity) || a.key.localeCompare(b.key)).slice(0, MAX_ALERTS_PER_RUN);
	return plan;
}
