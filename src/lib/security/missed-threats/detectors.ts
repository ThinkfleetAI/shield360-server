import { createHash } from "crypto";
import getMessage from "@/constants/messages";
import { DEFAULT_THRESHOLDS, type MissedThresholds } from "./settings";
import type { DetectorId, MissedFinding, MissedSeverity } from "./types";

// SHIELD: AI Defense — what people miss: the detectors, deterministic. Each
// takes the rows of its query (queries.ts) and returns findings. Thresholds
// are the environment's (settings.ts: defaults, bounded overrides); nothing
// is decided by a model.
//
// People never appear: an actor is a hashed user id ("u:…") or a client
// network ("n:203.0.113.0"), and a finding names the route, the app or the
// destination, never who.

type Row = Record<string, unknown>;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : v === null || v === undefined ? "" : String(v).slice(0, max));

export type Window = { start: Date; end: Date };

/** The defaults; each environment may change them (settings.ts, per environment, within safe bounds). */
export const THRESHOLDS: MissedThresholds = DEFAULT_THRESHOLDS;

const fingerprintOf = (detector: DetectorId, parts: string[]) => `missed:${detector}:${createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 16)}`;

/** The trace explorer narrowed to one route of one app. */
export function tracesHref(app: string, route?: string): string {
	const q = new URLSearchParams();
	if (app) q.set("services", app);
	if (route) q.append("cf", ["SpanAttributes", "http.route", route].join("|"));
	return `/security/traces?${q.toString()}`;
}

function finding(detector: DetectorId, severity: MissedSeverity, app: string, subject: string, w: Window, text: { headline: string; why: string; nextStep: string }, evidence: MissedFinding["evidence"], href: string, key: string[]): MissedFinding {
	// SHIELD: security drill-down — traces open on the finding's own window, not the page's default range.
	const evidenceHref = href.startsWith("/security/traces?") ? `${href}${href.endsWith("?") ? "" : "&"}${new URLSearchParams({ tr: "CUSTOM", ts: w.start.toISOString(), te: w.end.toISOString() }).toString()}` : href;
	return { fingerprint: fingerprintOf(detector, [app, subject, ...key]), detector, severity, ...text, app, subject, evidence, evidenceHref, window: { start: w.start.toISOString(), end: w.end.toISOString() } };
}

/** Distributed low-and-slow credential stuffing: many networks, few failures each, on a sign-in route. */
export function detectCredentialStuffing(rows: Row[], w: Window, t: MissedThresholds["credential_stuffing"] = THRESHOLDS.credential_stuffing): MissedFinding[] {
	const m = getMessage();
	const byRoute = new Map<string, { app: string; route: string; failures: number; successes: number; networks: number; maxPer: number }>();
	for (const r of rows) {
		const key = `${str(r.app)}\u0000${str(r.route)}`;
		const g = byRoute.get(key) ?? { app: str(r.app), route: str(r.route), failures: 0, successes: 0, networks: 0, maxPer: 0 };
		g.failures += num(r.failures);
		g.successes += num(r.successes);
		g.networks++;
		g.maxPer = Math.max(g.maxPer, num(r.failures));
		byRoute.set(key, g);
	}
	const out: MissedFinding[] = [];
	for (const g of Array.from(byRoute.values())) {
		const ratio = g.failures / Math.max(1, g.failures + g.successes);
		// The "slow" part: most networks stay under a per-address limit. The median keeps one loud network from hiding it.
		if (g.failures < t.minFailures || g.networks < t.minNetworks || ratio < t.minFailureRatio) continue;
		const perNetwork = g.failures / g.networks;
		if (perNetwork > t.maxPerNetwork) continue;
		const severity: MissedSeverity = g.networks >= 100 || g.failures >= 1000 ? "critical" : "warning";
		out.push(
			finding(
				"credential_stuffing",
				severity,
				g.app,
				g.route,
				w,
				{ headline: m.MISSED_CRED_HEADLINE(g.app, g.route, g.failures, g.networks), why: m.MISSED_CRED_WHY(Math.round(perNetwork * 10) / 10), nextStep: m.MISSED_CRED_NEXT },
				[
					{ label: m.MISSED_EVIDENCE_FAILURES, value: g.failures },
					{ label: m.MISSED_EVIDENCE_NETWORKS, value: g.networks },
					{ label: m.MISSED_EVIDENCE_SUCCESSES, value: g.successes },
				],
				tracesHref(g.app, g.route),
				[]
			)
		);
	}
	return out;
}

/** One actor walking many object ids on one route, mostly refused or in sequence (BOLA-style). */
export function detectEnumeration(rows: Row[], w: Window, t: MissedThresholds["object_enumeration"] = THRESHOLDS.object_enumeration): MissedFinding[] {
	const m = getMessage();
	const out: MissedFinding[] = [];
	for (const r of rows) {
		const ids = num(r.ids);
		const requests = Math.max(1, num(r.requests));
		const refused = num(r.refused);
		const span = num(r.highId) - num(r.lowId) + 1;
		const sequential = span > 0 && num(r.highId) > 0 && ids / span >= t.minSequentialShare;
		if (ids < t.minIds || (refused / requests < t.minRefusedRatio && !sequential)) continue;
		const app = str(r.app);
		const route = str(r.route);
		const actor = str(r.actor, 64);
		const severity: MissedSeverity = refused / requests < 0.5 && ids >= 200 ? "critical" : "warning";
		out.push(
			finding(
				"object_enumeration",
				severity,
				app,
				route,
				w,
				{ headline: m.MISSED_ENUM_HEADLINE(app, route, ids, actor.startsWith("u:")), why: m.MISSED_ENUM_WHY(refused, requests, sequential), nextStep: m.MISSED_ENUM_NEXT },
				[
					{ label: m.MISSED_EVIDENCE_IDS, value: ids },
					{ label: m.MISSED_EVIDENCE_REQUESTS, value: requests },
					{ label: m.MISSED_EVIDENCE_REFUSED, value: refused },
				],
				tracesHref(app, route),
				[actor]
			)
		);
	}
	return out;
}

/** One actor pulling far more data than everyone else, spread over many hours so no single spike shows. */
export function detectExfiltration(rows: Row[], w: Window, t: MissedThresholds["gradual_exfiltration"] = THRESHOLDS.gradual_exfiltration): MissedFinding[] {
	const m = getMessage();
	const out: MissedFinding[] = [];
	for (const r of rows) {
		const bytes = num(r.bytes);
		const p95 = num(r.p95);
		if (num(r.actors) < t.minActors || bytes < t.minBytes || num(r.hours) < t.minHours || bytes < t.overP95 * Math.max(1, p95)) continue;
		const app = str(r.app);
		const actor = str(r.actor, 64);
		out.push(
			finding(
				"gradual_exfiltration",
				bytes >= 10 * t.minBytes ? "critical" : "warning",
				app,
				m.MISSED_EXFIL_SUBJECT,
				w,
				{ headline: m.MISSED_EXFIL_HEADLINE(app, bytes, num(r.hours), actor.startsWith("u:")), why: m.MISSED_EXFIL_WHY(Math.round(bytes / Math.max(1, p95))), nextStep: m.MISSED_EXFIL_NEXT },
				[
					{ label: m.MISSED_EVIDENCE_MB, value: Math.round(bytes / 1048576) },
					{ label: m.MISSED_EVIDENCE_HOURS, value: num(r.hours) },
					{ label: m.MISSED_EVIDENCE_REQUESTS, value: num(r.requests) },
				],
				tracesHref(app),
				[actor]
			)
		);
	}
	return out.slice(0, 10);
}

/** Server routes or outbound destinations nobody had seen in the two days before the last hour. */
export function detectFirstSeen(kind: "new_endpoint" | "new_destination", rows: Row[], w: Window, min: number = THRESHOLDS[kind].minRequests): MissedFinding[] {
	const m = getMessage();
	const out: MissedFinding[] = [];
	for (const r of rows) {
		const requests = num(r.requests);
		if (requests < min) continue;
		const app = str(r.app);
		const subject = str(r.subject);
		const isRoute = kind === "new_endpoint";
		out.push(
			finding(
				kind,
				isRoute ? "info" : num(r.bytesOut) > 10 * 1048576 ? "warning" : "info",
				app,
				subject,
				w,
				isRoute
					? { headline: m.MISSED_NEW_ROUTE_HEADLINE(app, subject, requests), why: m.MISSED_NEW_ROUTE_WHY, nextStep: m.MISSED_NEW_ROUTE_NEXT }
					: { headline: m.MISSED_NEW_DEST_HEADLINE(app, subject, requests), why: m.MISSED_NEW_DEST_WHY, nextStep: m.MISSED_NEW_DEST_NEXT },
				[{ label: m.MISSED_EVIDENCE_REQUESTS, value: requests }, ...(isRoute ? [] : [{ label: m.MISSED_EVIDENCE_MB_OUT, value: Math.round(num(r.bytesOut) / 1048576) }])],
				isRoute ? tracesHref(app, subject) : "/telemetry/external-apis",
				[]
			)
		);
	}
	return out.slice(0, 15);
}

/** A route behaving unlike its own last day: errors, latency or response size jumped. */
export function detectDrift(rows: Row[], w: Window, t: MissedThresholds["route_drift"] = THRESHOLDS.route_drift): MissedFinding[] {
	const m = getMessage();
	const out: MissedFinding[] = [];
	for (const r of rows) {
		const n1 = Math.max(1, num(r.n1));
		const n0 = Math.max(1, num(r.n0));
		const er1 = num(r.e1) / n1;
		const er0 = num(r.e0) / n0;
		const changes: string[] = [];
		if (er1 - er0 >= t.errorRateJump && num(r.e1) >= t.minErrors) changes.push(m.MISSED_DRIFT_ERRORS(Math.round(er0 * 100), Math.round(er1 * 100)));
		if (num(r.p0) > 0 && num(r.p1) >= t.latencyFactor * num(r.p0)) changes.push(m.MISSED_DRIFT_LATENCY(Math.round(num(r.p0)), Math.round(num(r.p1))));
		if (num(r.b0) > 0 && num(r.b1) >= t.bytesFactor * num(r.b0)) changes.push(m.MISSED_DRIFT_BYTES(Math.round(num(r.b1) / num(r.b0))));
		if (!changes.length) continue;
		const app = str(r.app);
		const route = str(r.route);
		out.push(
			finding(
				"route_drift",
				changes.length > 1 ? "warning" : "info",
				app,
				route,
				w,
				{ headline: m.MISSED_DRIFT_HEADLINE(app, route, changes), why: m.MISSED_DRIFT_WHY, nextStep: m.MISSED_DRIFT_NEXT },
				[
					{ label: m.MISSED_EVIDENCE_REQUESTS, value: num(r.n1) },
					{ label: m.MISSED_EVIDENCE_CLIENTS, value: num(r.c1) },
				],
				tracesHref(app, route),
				[changes.length > 1 ? "multi" : changes[0].split(" ")[0]]
			)
		);
	}
	return out.slice(0, 15);
}

const RANK: Record<MissedSeverity, number> = { critical: 0, warning: 1, info: 2 };
export const orderFindings = (list: MissedFinding[]) => [...list].sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.detector.localeCompare(b.detector));
