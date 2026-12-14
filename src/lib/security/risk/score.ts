// SHIELD: risk scoring — a 0-100 score per entity (a client network, a
// person by pseudonym, an agent, an app) from its recent security signals.
// Deterministic and explainable: the same signals at the same moment always
// give the same score, and every point is attributed to a factor. AI never
// sets a score; it may only put the factors into words.
//
//   points     each signal is worth its base points (a critical detection 30,
//              a warning 12, an info 3; a threat-intel match up to 25 by the
//              indicator's confidence; an auth-failure burst 15; anomalous
//              behavior 15; a policy violation 8; a block or challenge 10; an
//              open case by its severity)
//   decay      halved every HALF_LIFE_HOURS (3 days); nothing older than
//              LOOKBACK_DAYS (14) counts
//   score      100 × (1 − e^(−raw / SCALE)): one fresh critical detection is
//              about 53, two about 78, and it never passes 100
//   factors    each category's share of the raw points, scaled to the score,
//              largest first, with how many signals and the latest one
//
// Client-safe and pure.

export { RISK_PATH } from "@/lib/security/automation/links";
export const RISK_API = "/api/security/risk";

export const ENTITY_TYPES = ["client_network", "person", "agent", "app"] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];
export const isEntityType = (v: unknown): v is EntityType => typeof v === "string" && (ENTITY_TYPES as readonly string[]).includes(v);

export const RISK_CATEGORIES = ["detection", "ioc_match", "auth_failure", "anomaly", "policy_violation", "containment", "case"] as const;
export type RiskCategory = (typeof RISK_CATEGORIES)[number];

export type Severity = "critical" | "warning" | "info";

/**
 * SHIELD: risk drill-down — the factors that can count for each kind of
 * entity: alerts name client networks, agents and apps; automatic responses
 * act on client networks; cases are about people. A factor not listed here
 * can never have records for that entity type.
 */
export const FACTORS_BY_TYPE: Readonly<Record<EntityType, readonly RiskCategory[]>> = {
	client_network: ["detection", "ioc_match", "anomaly", "policy_violation", "auth_failure", "containment"],
	agent: ["detection", "ioc_match", "anomaly", "policy_violation"],
	app: ["detection", "ioc_match", "anomaly", "policy_violation"],
	person: ["case"],
};
export const isRiskCategory = (v: unknown): v is RiskCategory => typeof v === "string" && (RISK_CATEGORIES as readonly string[]).includes(v);

export const HALF_LIFE_HOURS = 72;
export const LOOKBACK_DAYS = 14;
export const SCALE = 40;

export const RISK_LIMITS = {
	/** Entities kept per environment after each pass, riskiest first. */
	entitiesKept: 200,
	listed: 50,
	/** Signals read per pass. */
	signalsRead: 5000,
	minThreshold: 1,
	maxThreshold: 100,
	defaultThreshold: 70,
} as const;

export type RiskSignal = {
	entityType: EntityType;
	entityKey: string;
	/** What the screen shows: a network, "Person 3f9a1c", an agent or app name. */
	label: string;
	category: RiskCategory;
	severity?: Severity;
	/** 0-100, for threat-intel matches. */
	confidence?: number;
	at: Date;
	/** SHIELD: risk drill-down — the record the signal came from, so every point can be traced to it. */
	ref?: SignalRef;
};

/** SHIELD: risk drill-down — where a signal came from: an alert, an automatic response, or a case. */
export const SIGNAL_SOURCES = ["alert", "response_action", "case"] as const;
export type SignalSource = (typeof SIGNAL_SOURCES)[number];
export const isSignalSource = (v: unknown): v is SignalSource => typeof v === "string" && (SIGNAL_SOURCES as readonly string[]).includes(v);
/**
 * SHIELD: risk drill-down — `href` is the record's own detail page (an alert,
 * a response rule, a case); `eventHref` the raw security event behind an
 * alert (event replay), when the alert names one.
 */
export type SignalRef = { source: SignalSource; id: string; kind: string; title: string; href?: string; eventHref?: string };

export type RiskFactor = { category: RiskCategory; points: number; signals: number; latestAt: string };

export type EntityScore = { entityType: EntityType; entityKey: string; label: string; score: number; factors: RiskFactor[] };

const SEVERITY_POINTS: Record<Severity, number> = { critical: 30, warning: 12, info: 3 };
const CASE_POINTS: Record<Severity, number> = { critical: 25, warning: 15, info: 6 };

/** A signal's base points, before decay. */
export function basePoints(s: Pick<RiskSignal, "category" | "severity" | "confidence">): number {
	switch (s.category) {
		case "detection":
			return SEVERITY_POINTS[s.severity ?? "info"];
		case "ioc_match":
			return Math.max(5, Math.round(25 * Math.max(0, Math.min(100, s.confidence ?? 50)) / 100));
		case "auth_failure":
			return 15;
		case "anomaly":
			return 15;
		case "policy_violation":
			return 8;
		case "containment":
			return 10;
		case "case":
			return CASE_POINTS[s.severity ?? "info"];
	}
}

/** How much of a signal's points remain after `ageMs`: 1 now, ½ after a half-life, 0 past the lookback or in the future. */
export function decayFactor(ageMs: number): number {
	if (ageMs < 0) return 1;
	if (ageMs > LOOKBACK_DAYS * 86_400_000) return 0;
	return Math.pow(0.5, ageMs / (HALF_LIFE_HOURS * 3_600_000));
}

/** Raw (decayed) points to the 0-100 score. */
export const scoreOf = (raw: number) => (raw <= 0 ? 0 : Math.min(100, Math.round(100 * (1 - Math.exp(-raw / SCALE)))));

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Every entity's score at `now`, riskiest first (ties by label, so the order is stable). */
export function scoreEntities(signals: readonly RiskSignal[], now: Date): EntityScore[] {
	type Acc = { entityType: EntityType; entityKey: string; label: string; raw: number; by: Map<RiskCategory, { points: number; signals: number; latest: number }> };
	const entities = new Map<string, Acc>();
	for (const s of signals) {
		const weight = basePoints(s) * decayFactor(now.getTime() - s.at.getTime());
		if (weight <= 0) continue;
		const key = `${s.entityType}|${s.entityKey}`;
		let acc = entities.get(key);
		if (!acc) entities.set(key, (acc = { entityType: s.entityType, entityKey: s.entityKey, label: s.label, raw: 0, by: new Map() }));
		acc.raw += weight;
		const f = acc.by.get(s.category) ?? { points: 0, signals: 0, latest: 0 };
		f.points += weight;
		f.signals += 1;
		f.latest = Math.max(f.latest, s.at.getTime());
		acc.by.set(s.category, f);
	}
	const out: EntityScore[] = [];
	for (const acc of entities.values()) {
		const score = scoreOf(acc.raw);
		if (score <= 0) continue;
		const factors = Array.from(acc.by.entries())
			.map(([category, f]) => ({ category, points: round1((score * f.points) / acc.raw), signals: f.signals, latestAt: new Date(f.latest).toISOString() }))
			.sort((a, b) => b.points - a.points || a.category.localeCompare(b.category));
		out.push({ entityType: acc.entityType, entityKey: acc.entityKey, label: acc.label, score, factors });
	}
	return out.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label) || a.entityKey.localeCompare(b.entityKey));
}

/** Whether a score change crosses a threshold upwards (the playbook trigger). */
export const crossedUp = (previous: number, next: number, threshold: number) => previous < threshold && next >= threshold;

/** The network a client address belongs to, as Edge reports it when it hides full addresses: /24 for IPv4, /48 for IPv6. */
export function clientNetworkOf(address: string): string | null {
	const v = address.trim().toLowerCase();
	const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/\d{1,2})?$/.exec(v);
	if (v4) {
		const o = v4.slice(1, 5).map(Number);
		if (o.some((n) => n > 255)) return null;
		return `${o[0]}.${o[1]}.${o[2]}.0/24`;
	}
	if (/^[0-9a-f:]+(?:\/\d{1,3})?$/.test(v) && v.includes(":")) {
		const ip = v.split("/")[0];
		const halves = ip.split("::");
		if (halves.length > 2) return null;
		const head = halves[0] ? halves[0].split(":") : [];
		const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
		const groups = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail];
		if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
		return `${groups.slice(0, 3).map((g) => parseInt(g, 16).toString(16)).join(":")}::/48`;
	}
	return null;
}

export type RiskView = {
	entities: (EntityScore & { computedAt: string })[];
	counts: { high: number; medium: number; total: number };
	computedAt: string | null;
};

/** A score's band, for colour and counts. */
export const riskBand = (score: number): "high" | "medium" | "low" => (score >= 70 ? "high" : score >= 40 ? "medium" : "low");
