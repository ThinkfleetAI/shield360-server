// SHIELD: home posture — the "work done for you" funnel, the score tiles
// (coverage, risk exposure, open security alerts) and telemetry health on
// Home, and in the monthly managed report. Pure and client-safe: types, the
// arithmetic and the addresses each number opens. read.ts does the reads.
//
// Every figure is a count of records Shield360 already keeps; nothing here is
// estimated, and a part that could not be read is null (shown as unknown),
// never zero. There is no peer benchmark: no aggregate across organizations
// exists, so none is shown.
//
// Funnel (one window):
//   observed     telemetry records received (spans, logs, metrics), by UTC
//                day from the ingest ledger (IngestUsageDay)
//   events       security events the protection layers recorded: RASP
//                events, host agent detections and Edge automatic responses
//   detections   security alerts raised (kinds of the security prefixes)
//   triaged      of those, acknowledged, resolved or investigated by the
//                AI analyst
//   escalated    of those, still open, unacknowledged, warning or critical;
//                plus managed findings the provider opened in the window
//   prevented    beside the funnel: Edge clients blocked or challenged,
//                requests the SDK's RASP blocked, requests virtual patches
//                blocked
//
// Coverage (now): the share of apps behind Edge and with the SDK (RASP or
// guards) reporting, of enrolled host agents reporting, and of configured
// connectors active. A layer with nothing to measure (no apps, no host agent
// enrolled, no connector configured) is "not set up" and left out of the
// overall figure, which is the mean of the layers that apply.
//
// Risk exposure (now), 0–100, the sum of three capped parts:
//   known CVEs    up to 50 = 50 × (1 − e^(−P/25)), P the sum over open CVEs
//                 of severity (critical 4, high 3, medium 2, other 1)
//                 × KEV (3 when listed) × EPSS (2 at ≥ 0.5, 1.5 at ≥ 0.1)
//                 × reach (reached 1.5, called 1.25, not loaded 0.5)
//                 × protection (virtual patch 0.25, function guard 0.5,
//                 generic 0.75, upgrade only 1)
//   open alerts   up to 30 = 30 × (1 − e^(−A/15)), A the sum over open
//                 security alerts of critical 5, warning 2, info 0.5
//   coverage gap  up to 20 = 20 × (1 − coverage / 100)
// Bands: Low < 25, Medium < 50, High < 75, Critical from 75. A part that
// could not be read adds nothing and is named.

export const POSTURE_RANGES = ["24h", "7d", "30d"] as const;
export type PostureRange = (typeof POSTURE_RANGES)[number];
export const RANGE_MS: Record<PostureRange, number> = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 };
export const isPostureRange = (v: unknown): v is PostureRange => typeof v === "string" && (POSTURE_RANGES as readonly string[]).includes(v);

export const POSTURE_PARTS = ["funnel", "scores", "health"] as const;
export type PosturePart = (typeof POSTURE_PARTS)[number];

/** The window a range names, ending now. */
export function windowOf(range: PostureRange, now: Date): { start: Date; end: Date } {
	return { start: new Date(now.getTime() - RANGE_MS[range]), end: now };
}

/** The UTC day a time falls in (the ingest and virtual-patch ledgers count by UTC day). */
export function utcDay(at: Date): Date {
	return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}

// ------------------------------------------------------------------ funnel

export type FunnelStageId = "observed" | "events" | "detections" | "triaged" | "escalated";
export const FUNNEL_STAGES: readonly FunnelStageId[] = ["observed", "events", "detections", "triaged", "escalated"];

export type WorkFunnel = {
	start: string;
	end: string;
	/** null: could not be read, or outside the caller's role. */
	observed: number | null;
	events: { total: number; rasp: number | null; host: number | null; edge: number | null } | null;
	detections: number | null;
	triaged: number | null;
	escalated: { total: number; alerts: number; findings: number | null } | null;
	prevented: { edge: number | null; sdk: number | null; virtualPatches: number | null };
	/** Parts that could not be read (their numbers are null or partial). */
	unavailable: string[];
	/** Parts the caller's role does not reach. */
	restricted: string[];
};

export function stageValue(funnel: WorkFunnel, stage: FunnelStageId): number | null {
	switch (stage) {
		case "observed":
			return funnel.observed;
		case "events":
			return funnel.events?.total ?? null;
		case "detections":
			return funnel.detections;
		case "triaged":
			return funnel.triaged;
		case "escalated":
			return funnel.escalated?.total ?? null;
	}
}

/** A stage's share of the stage before it, in percent, when both are known and it is a share (not above 100). */
export function stageShare(funnel: WorkFunnel, stage: FunnelStageId): number | null {
	const i = FUNNEL_STAGES.indexOf(stage);
	if (i <= 0) return null;
	const now = stageValue(funnel, stage);
	const before = stageValue(funnel, FUNNEL_STAGES[i - 1]);
	if (now === null || before === null || before <= 0 || now > before) return null;
	return Math.round((now / before) * 1000) / 10;
}

/** Sums the known numbers; null when none is known. */
export function sumKnown(values: (number | null | undefined)[]): number | null {
	const known = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
	return known.length ? known.reduce((a, b) => a + b, 0) : null;
}

// ------------------------------------------------------------------ coverage

export type CoverageLayerId = "edge" | "sdk" | "host" | "connectors";
export const COVERAGE_LAYERS: readonly CoverageLayerId[] = ["edge", "sdk", "host", "connectors"];

export type CoverageLayer = {
	id: CoverageLayerId;
	/** How many are covered, of how many; null: could not be read. */
	covered: number | null;
	total: number | null;
	/** 0–100; null when not set up (nothing to measure) or not read. */
	score: number | null;
	state: "measured" | "not_set_up" | "unavailable" | "restricted";
};

export type Coverage = {
	/** Mean of the measured layers; null when none is. */
	score: number | null;
	layers: CoverageLayer[];
	/** Apps known to telemetry that have no layer at all (first few, for the breakdown). */
	uncoveredApps: string[];
};

export type CoverageInputs = {
	/** Apps telemetry knows; null: not read. */
	apps: string[] | null;
	/** Apps behind an Edge instance that checked in recently; null: not read or not reachable. */
	edgeApps: Set<string> | null;
	/** Apps whose SDK reported in the last day; null: not read. */
	sdkApps: Set<string> | null;
	hostAgents: { enrolled: number; reporting: number } | null;
	connectors: { configured: number; active: number } | null;
	restricted?: Partial<Record<CoverageLayerId, boolean>>;
};

const pct = (covered: number, total: number) => (total > 0 ? Math.round((covered / total) * 100) : 0);

function appLayer(id: "edge" | "sdk", apps: string[] | null, covered: Set<string> | null, restricted: boolean): CoverageLayer {
	if (restricted) return { id, covered: null, total: null, score: null, state: "restricted" };
	if (apps === null || covered === null) return { id, covered: null, total: apps?.length ?? null, score: null, state: "unavailable" };
	if (!apps.length) return { id, covered: 0, total: 0, score: null, state: "not_set_up" };
	const n = apps.filter((a) => covered.has(a)).length;
	return { id, covered: n, total: apps.length, score: pct(n, apps.length), state: "measured" };
}

function countLayer(id: "host" | "connectors", value: { total: number; covered: number } | null, restricted: boolean): CoverageLayer {
	if (restricted) return { id, covered: null, total: null, score: null, state: "restricted" };
	if (!value) return { id, covered: null, total: null, score: null, state: "unavailable" };
	if (value.total <= 0) return { id, covered: 0, total: 0, score: null, state: "not_set_up" };
	const covered = Math.min(value.covered, value.total);
	return { id, covered, total: value.total, score: pct(covered, value.total), state: "measured" };
}

export const UNCOVERED_SHOWN = 10;

export function computeCoverage(input: CoverageInputs): Coverage {
	const r = input.restricted ?? {};
	const layers: CoverageLayer[] = [
		appLayer("edge", input.apps, input.edgeApps, !!r.edge),
		appLayer("sdk", input.apps, input.sdkApps, !!r.sdk),
		countLayer("host", input.hostAgents ? { total: input.hostAgents.enrolled, covered: input.hostAgents.reporting } : null, !!r.host),
		countLayer("connectors", input.connectors ? { total: input.connectors.configured, covered: input.connectors.active } : null, !!r.connectors),
	];
	const measured = layers.filter((l) => l.state === "measured" && l.score !== null);
	const score = measured.length ? Math.round(measured.reduce((n, l) => n + (l.score as number), 0) / measured.length) : null;
	const uncoveredApps = (input.apps ?? []).filter((a) => !input.edgeApps?.has(a) && !input.sdkApps?.has(a)).slice(0, UNCOVERED_SHOWN);
	return { score, layers, uncoveredApps };
}

// ------------------------------------------------------------------ risk exposure

export type RiskBand = "low" | "medium" | "high" | "critical";
export const RISK_BANDS: { band: RiskBand; min: number }[] = [
	{ band: "critical", min: 75 },
	{ band: "high", min: 50 },
	{ band: "medium", min: 25 },
	{ band: "low", min: 0 },
];
export const riskBandOf = (score: number): RiskBand => RISK_BANDS.find((b) => score >= b.min)?.band ?? "low";

export const RISK_CAPS = { cves: 50, alerts: 30, coverage: 20 } as const;
export const RISK_SCALES = { cves: 25, alerts: 15 } as const;
export const CVE_SEVERITY_POINTS: Record<string, number> = { critical: 4, high: 3, medium: 2 };
export const CVE_KEV_FACTOR = 3;
export const CVE_REACH_FACTOR: Record<string, number> = { reached: 1.5, called: 1.25, not_loaded: 0.5 };
export const CVE_PROTECTION_FACTOR: Record<string, number> = { patched: 0.25, guarded: 0.5, generic: 0.75, upgrade: 1 };
export const ALERT_POINTS: Record<string, number> = { critical: 5, warning: 2, info: 0.5 };

/** One open CVE as the score reads it. */
export type CveRiskInput = { severity: string; kev: boolean; epss: number | null; reach?: string | null; coverage: string };

export const epssFactor = (epss: number | null) => (epss === null ? 1 : epss >= 0.5 ? 2 : epss >= 0.1 ? 1.5 : 1);

export function cvePoints(c: CveRiskInput): number {
	const severity = CVE_SEVERITY_POINTS[c.severity.toLowerCase()] ?? 1;
	return severity * (c.kev ? CVE_KEV_FACTOR : 1) * epssFactor(c.epss) * (CVE_REACH_FACTOR[c.reach ?? ""] ?? 1) * (CVE_PROTECTION_FACTOR[c.coverage] ?? 1);
}

export type CveSummary = { open: number; kev: number; critical: number; high: number; reached: number; upgradeOnly: number; points: number };

export function summarizeCves(cves: CveRiskInput[]): CveSummary {
	return {
		open: cves.length,
		kev: cves.filter((c) => c.kev).length,
		critical: cves.filter((c) => c.severity.toLowerCase() === "critical").length,
		high: cves.filter((c) => c.severity.toLowerCase() === "high").length,
		reached: cves.filter((c) => c.reach === "reached").length,
		upgradeOnly: cves.filter((c) => c.coverage === "upgrade").length,
		points: Math.round(cves.reduce((n, c) => n + cvePoints(c), 0) * 100) / 100,
	};
}

export type AlertCounts = { critical: number; warning: number; info: number; acknowledged: number };

export const alertPoints = (a: AlertCounts) => a.critical * ALERT_POINTS.critical + a.warning * ALERT_POINTS.warning + a.info * ALERT_POINTS.info;

const capped = (cap: number, raw: number, scale: number) => cap * (1 - Math.exp(-Math.max(0, raw) / scale));
const round1 = (n: number) => Math.round(n * 10) / 10;

export type RiskExposure = {
	score: number;
	band: RiskBand;
	/** Each part's points (null: not read, so it adds nothing). */
	parts: { cves: number | null; alerts: number | null; coverage: number | null };
	cves: CveSummary | null;
	alerts: AlertCounts | null;
	coverage: number | null;
	/** Parts that could not be read. */
	missing: ("cves" | "alerts" | "coverage")[];
};

export function computeRiskExposure(input: { cves: CveSummary | null; alerts: AlertCounts | null; coverage: number | null }): RiskExposure {
	const cves = input.cves ? round1(capped(RISK_CAPS.cves, input.cves.points, RISK_SCALES.cves)) : null;
	const alerts = input.alerts ? round1(capped(RISK_CAPS.alerts, alertPoints(input.alerts), RISK_SCALES.alerts)) : null;
	const coverage = input.coverage === null ? null : round1(RISK_CAPS.coverage * (1 - Math.max(0, Math.min(100, input.coverage)) / 100));
	const score = Math.max(0, Math.min(100, Math.round((cves ?? 0) + (alerts ?? 0) + (coverage ?? 0))));
	const missing: RiskExposure["missing"] = [];
	if (cves === null) missing.push("cves");
	if (alerts === null) missing.push("alerts");
	if (coverage === null) missing.push("coverage");
	return { score, band: riskBandOf(score), parts: { cves, alerts, coverage }, cves: input.cves, alerts: input.alerts, coverage: input.coverage, missing };
}

export type SecurityScores = {
	generatedAt: string;
	coverage: Coverage;
	risk: RiskExposure;
	/** Open (firing) security alerts now; null: outside the caller's role or not read. */
	openAlerts: AlertCounts | null;
	unavailable: string[];
	restricted: string[];
};

// ------------------------------------------------------------------ telemetry health

export type HealthKind = "sdk" | "edge" | "host" | "collectors" | "connectors";
export const HEALTH_KINDS: readonly HealthKind[] = ["sdk", "edge", "host", "collectors", "connectors"];
export type HealthState = "healthy" | "attention" | "disconnected";
export const HEALTH_STATES: readonly HealthState[] = ["healthy", "attention", "disconnected"];

export type HealthCounts = Record<HealthState, number>;

/**
 * When each kind is healthy, needs attention or is disconnected, by its last
 * report. Edge and host agents heartbeat every minute (fresh: 5 minutes, as
 * their own lists say); SDKs report components once a day; collectors on laptops sleep, so a day is still healthy.
 */
export const HEALTH_THRESHOLDS_MS: Record<Exclude<HealthKind, "connectors">, { healthy: number; attention: number }> = {
	// The SDK reports its components once a day (COMPONENTS_EVERY_MS in the
	// SDKs), so a quiet app is healthy for a day plus an hour's slack.
	sdk: { healthy: 25 * 3_600_000, attention: 3 * 86_400_000 },
	edge: { healthy: 5 * 60_000, attention: 86_400_000 },
	host: { healthy: 5 * 60_000, attention: 86_400_000 },
	collectors: { healthy: 86_400_000, attention: 7 * 86_400_000 },
};

export function healthOf(kind: Exclude<HealthKind, "connectors">, lastSeen: Date | string | null, now: Date, degraded = false): HealthState {
	if (!lastSeen) return "disconnected";
	const age = now.getTime() - new Date(lastSeen).getTime();
	const t = HEALTH_THRESHOLDS_MS[kind];
	if (!Number.isFinite(age)) return "disconnected";
	if (age <= t.healthy) return degraded ? "attention" : "healthy";
	return age <= t.attention ? "attention" : "disconnected";
}

/** A connector's stored status: active is healthy; failed or erroring needs attention; anything else (paused, disabled) is disconnected. */
export function connectorHealth(status: string): HealthState {
	const s = status.toLowerCase();
	if (s === "active" || s === "running") return "healthy";
	if (s === "failed" || s === "error" || s === "degraded") return "attention";
	return "disconnected";
}

/** A host agent as telemetry health reads it. */
export type HostAgentSeen = { lastHeartbeatAt: Date | null; sensor: string; node: string; cluster: string };

/**
 * The host agents still in service: an agent on a Kubernetes node that has
 * gone quiet is dropped only when its cluster still reports its nodes and no
 * longer lists that one, so the node left the cluster (autoscaling replaced
 * it). A quiet agent on a node that is still there stays, and needs attention.
 * liveNodes is null when node lists could not be read: nothing is dropped.
 */
export function hostAgentsInService<T extends HostAgentSeen>(agents: T[], liveNodes: Map<string, Set<string>> | null, now: Date): T[] {
	if (!liveNodes || liveNodes.size === 0) return agents;
	return agents.filter((a) => {
		if (!a.node || !a.cluster) return true;
		const nodes = liveNodes.get(a.cluster);
		if (!nodes || nodes.size === 0 || nodes.has(a.node)) return true;
		return healthOf("host", a.lastHeartbeatAt, now) === "healthy";
	});
}

export const emptyHealth = (): HealthCounts => ({ healthy: 0, attention: 0, disconnected: 0 });

export function countHealth(states: HealthState[]): HealthCounts {
	const out = emptyHealth();
	for (const s of states) out[s] += 1;
	return out;
}

export type TelemetryHealth = {
	generatedAt: string;
	/** null: not read, or outside the caller's role (named in restricted). */
	kinds: Record<HealthKind, HealthCounts | null>;
	unavailable: string[];
	restricted: string[];
};

// ------------------------------------------------------------------ drill-down addresses

export const POSTURE_LINKS = {
	observed: "/telemetry/usage",
	events: "/security/events",
	eventsRasp: "/security/events?layer=rasp",
	eventsHost: "/security/events?layer=host",
	responses: "/security/response-rules",
	detections: "/alerts?status=all",
	triaged: "/alerts?status=resolved",
	escalatedAlerts: "/alerts?status=open",
	findings: "/alerts/findings",
	knownCves: "/security/vulnerabilities",
	protection: "/waf-rasp",
	unprotected: "/waf-rasp?view=unprotected",
	notReporting: "/waf-rasp?view=not_reporting",
	apps: "/application-security",
	edgeInstances: "/security/waf/edge",
	computers: "/visibility/computers",
	connectors: "/connectors",
	openAlerts: "/alerts?status=open",
	acknowledgedAlerts: "/alerts?status=acknowledged",
} as const;

export const COVERAGE_LINKS: Record<CoverageLayerId, string> = {
	edge: POSTURE_LINKS.protection,
	sdk: POSTURE_LINKS.notReporting,
	host: POSTURE_LINKS.eventsHost,
	connectors: POSTURE_LINKS.connectors,
};

/** Where a health count opens: the fleet list of that kind (the SDK's narrowed to apps not reporting when it is not healthy). */
export function healthHref(kind: HealthKind, state: HealthState): string {
	switch (kind) {
		case "sdk":
			return state === "healthy" ? POSTURE_LINKS.protection : POSTURE_LINKS.notReporting;
		case "edge":
			return POSTURE_LINKS.edgeInstances;
		case "host":
			return POSTURE_LINKS.eventsHost;
		case "collectors":
			return POSTURE_LINKS.computers;
		case "connectors":
			return POSTURE_LINKS.connectors;
	}
}
