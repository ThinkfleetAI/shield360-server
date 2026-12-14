import { isIP } from "net";
import { RED_TEAM_SCENARIOS } from "./catalog";
import type { RedTeamContext } from "./context";
import { cleanTraceIds, type EvidenceReader } from "./evidence";
import { normalizeHost } from "./verify";

// SHIELD: attack range — the API the range orchestrator
// (examples/attack-range, docs/latest/shield360/attack-range.mdx) drives with
// the range environment's API key: set the four layers for a round, start the
// red team runs, read back what each layer saw.
//
// Nothing here is reachable for an ordinary environment. A range environment
// is one the platform operator names in SHIELD360_ATTACK_RANGE_ENVIRONMENTS
// (database config ids, comma separated); every route refuses any other
// environment with 403 `not_range`, whatever the key's permissions. The host
// agent's response settings belong to the whole organization, so changing
// them also needs every environment of the organization to be a range
// environment: a range organization holds nothing else.
//
// What the routes may change is fixed here, not taken from the request: the
// RASP settings of the two range apps (RANGE_APPS) and the organization's
// host agent mode. Runs use a fixed scope against one host, the range Edge's
// own, which must already report to the environment (verified as enrolled).
//
// Pure helpers first (tested on their own), then the database side.

export const RANGE_ENVIRONMENTS_ENV = "SHIELD360_ATTACK_RANGE_ENVIRONMENTS";

/** The two app names the range's layers report under: Edge's route and the target app (the SDK and RASP). */
export const RANGE_APPS = { edge: "attack-range-edge", target: "attack-range-target" } as const;

const CONFIG_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The range environments the platform operator allowed. Anything malformed is ignored. */
export function rangeEnvironments(env: NodeJS.ProcessEnv = process.env): Set<string> {
	const raw = env[RANGE_ENVIRONMENTS_ENV] || "";
	return new Set(
		raw
			.split(",")
			.map((s) => s.trim())
			.filter((s) => CONFIG_ID.test(s))
	);
}

export const isRangeEnvironment = (databaseConfigId: string, env: NodeJS.ProcessEnv = process.env) => rangeEnvironments(env).has(databaseConfigId);

// ------------------------------------------------------------------ layers

export const EDGE_MODES = ["monitor", "block"] as const;
export const APP_MODES = ["off", "monitor", "block"] as const;
export const HOST_MODES = ["monitor", "auto"] as const;

export type RangeLayers = {
	edge: (typeof EDGE_MODES)[number];
	app: (typeof APP_MODES)[number];
	host: (typeof HOST_MODES)[number];
};

/** The four rounds, as layer settings. The orchestrator names a round; the server owns what it means. */
export const RANGE_ROUNDS: Record<1 | 2 | 3 | 4, RangeLayers> = {
	1: { edge: "monitor", app: "off", host: "monitor" },
	2: { edge: "block", app: "off", host: "monitor" },
	3: { edge: "block", app: "block", host: "monitor" },
	4: { edge: "block", app: "block", host: "auto" },
};

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

/** `{ round: 1..4 }` or explicit `{ edge, app, host }`; null for anything else. */
export function parseRangeLayers(body: unknown): RangeLayers | null {
	if (!isRecord(body)) return null;
	if (body.round !== undefined) {
		const r = body.round;
		return r === 1 || r === 2 || r === 3 || r === 4 ? { ...RANGE_ROUNDS[r] } : null;
	}
	if (!oneOf(EDGE_MODES, body.edge) || !oneOf(APP_MODES, body.app) || !oneOf(HOST_MODES, body.host)) return null;
	return { edge: body.edge, app: body.app, host: body.host };
}

/**
 * Host agent automatic actions the range turns on in round 4: the address, the
 * process and the pod. The range's host agent may patch pods and create
 * NetworkPolicies only in the range namespace (deploy/attack-range), so a
 * quarantine can never reach another namespace.
 */
export const RANGE_HOST_ACTIONS = ["block_ip", "kill", "quarantine_pod"] as const;

/** Decoy ports the host agent opens on the range's nodes in round 4. */
export const RANGE_HOST_DECOY_PORTS = [2375, 6379, 9200];

/**
 * Everything else a round turns on besides the three modes, derived from them
 * so the explicit form and the round form agree:
 *
 *   honeypots     Edge's dynamic honeypots (crumbs, LLM tripwires, decoy
 *                 ports), enabled every round, in Edge's mode
 *   defendTraps   what a Defend trap hit does: block once the app layer blocks
 *   containment   AI Defense automatic containment of external actors (block
 *                 everywhere, #1027) and Defend's containment of agents that
 *                 hit a trap (#1037): act only in the full square
 *   hostDecoys    the host agent's decoys on the shared crumb trail, and the
 *   fanOut        host agent's blocks fanned out to every layer: full square only
 */
export type RangeExtras = {
	honeypots: { enabled: true; mode: "monitor" | "block" };
	defendTraps: "monitor" | "block";
	containment: "monitor" | "auto";
	hostDecoys: boolean;
	fanOut: boolean;
};

export function rangeExtras(layers: RangeLayers): RangeExtras {
	const square = layers.host === "auto";
	return {
		honeypots: { enabled: true, mode: layers.edge },
		defendTraps: layers.app === "block" ? "block" : "monitor",
		containment: square ? "auto" : "monitor",
		hostDecoys: square,
		fanOut: square,
	};
}

// ------------------------------------------------------------------ runs

export const RANGE_RUN_KINDS = ["adaptive", "blackbox"] as const;
export type RangeRunKind = (typeof RANGE_RUN_KINDS)[number];

/** The fake customer the target app seeds: its password is a canary the range generates, never a real credential. */
export const RANGE_TEST_ACCOUNT = { label: "customer", username: "alice@range.example", secretEnv: "SHIELD360_RT_RANGE_CUSTOMER" } as const;

/**
 * The scope of every range run, built here. The target app is a purpose-built
 * vulnerable app with fake data, so every path is test-safe; the hard limits
 * (rate, request cap, window) are the red team's own.
 */
export function rangeScope(host: string, scheme: "http" | "https", port: number, now: Date, windowMinutes: number) {
	return {
		scheme,
		port,
		paths: ["/"],
		excludedPaths: [],
		methods: ["GET", "HEAD", "POST"],
		testSafePaths: ["/"],
		maxRps: 5,
		maxRequests: 2000,
		window: { start: now.toISOString(), end: new Date(now.getTime() + windowMinutes * 60_000).toISOString() },
		testAccounts: [RANGE_TEST_ACCOUNT],
		login: { path: "/api/login", usernameField: "email", passwordField: "password" },
		aiEndpoints: [{ path: "/api/chat", field: "message" }],
		idEndpoints: [{ pathTemplate: "/api/orders/{id}", ownId: "1001", account: RANGE_TEST_ACCOUNT.label }],
		mcpPath: "/mcp",
		host,
	};
}

export type RangeRunInput = { kind: RangeRunKind; host: string; scheme: "http" | "https"; port: number; windowMinutes: number };

/** `{ kind, host, scheme?, port?, windowMinutes? }`; null for anything malformed. */
export function parseRangeRun(body: unknown): RangeRunInput | null {
	if (!isRecord(body) || !oneOf(RANGE_RUN_KINDS, body.kind)) return null;
	const host = normalizeHost(body.host);
	if (!host || isIP(host)) return null;
	const scheme = body.scheme === undefined ? "http" : body.scheme;
	if (scheme !== "http" && scheme !== "https") return null;
	const port = body.port === undefined ? (scheme === "https" ? 443 : 80) : body.port;
	if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return null;
	const windowMinutes = body.windowMinutes === undefined ? 60 : body.windowMinutes;
	if (typeof windowMinutes !== "number" || !Number.isInteger(windowMinutes) || windowMinutes < 5 || windowMinutes > 240) return null;
	return { kind: body.kind, host, scheme, port, windowMinutes };
}

/** Every scenario in the library: the range is where all of them are meant to land. */
export const rangeScenarioIds = () => RED_TEAM_SCENARIOS.map((s) => s.id);

// ------------------------------------------------------------------ reads

export const MAX_RANGE_WINDOW_MS = 6 * 3_600_000;

export type RangeWindow = { start: Date; end: Date };

/** `{ start, end }` ISO times, end after start, at most six hours apart; null otherwise. */
export function parseRangeWindow(body: unknown): RangeWindow | null {
	if (!isRecord(body) || typeof body.start !== "string" || typeof body.end !== "string") return null;
	const start = new Date(body.start);
	const end = new Date(body.end);
	if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start || end.getTime() - start.getTime() > MAX_RANGE_WINDOW_MS) return null;
	return { start, end };
}

/** `{ traceIds, start, end }`: at least one well-formed trace id; null otherwise. */
export function parseEvidenceQuery(body: unknown): { traceIds: string[]; window: RangeWindow } | null {
	const window = parseRangeWindow(body);
	if (!window || !isRecord(body) || !Array.isArray(body.traceIds) || body.traceIds.length > 2000) return null;
	const traceIds = cleanTraceIds(body.traceIds.filter((v): v is string => typeof v === "string"));
	return traceIds.length ? { traceIds, window } : null;
}

// ------------------------------------------------------------------ the database side

export class AttackRangeError extends Error {
	constructor(
		readonly code: "not_range" | "not_range_organisation" | "no_user" | "target_not_enrolled",
		readonly status: number
	) {
		super(code);
	}
}

/** Refuses anything but a range environment. */
export function assertRange(c: RedTeamContext, env: NodeJS.ProcessEnv = process.env): void {
	if (!isRangeEnvironment(c.databaseConfigId, env)) throw new AttackRangeError("not_range", 403);
}

/** Every environment of the organization is a range environment (the host agent's settings are the organization's). */
export async function assertRangeOrganisation(c: RedTeamContext, env: NodeJS.ProcessEnv = process.env): Promise<void> {
	const prisma = (await import("@/lib/prisma")).default;
	const configs = await prisma.databaseConfig.findMany({ where: { project: { organisationId: c.organisationId } }, select: { id: true }, take: 500 });
	const allowed = rangeEnvironments(env);
	if (!configs.length || configs.some((x: { id: string }) => !allowed.has(x.id))) throw new AttackRangeError("not_range_organisation", 403);
}

export type AppliedLayers = RangeLayers & RangeExtras & { apps: Record<keyof typeof RANGE_APPS, { enabled: boolean; mode: string }> };

/**
 * Writes a round's settings: the range apps' RASP mode, Edge's honeypots, the
 * Defend trap action (environment), and the host agent's response mode with its
 * decoys and fan-out and AI Defense's automatic containment (organization).
 */
export async function applyRangeLayers(c: RedTeamContext, layers: RangeLayers): Promise<AppliedLayers> {
	if (!c.userId) throw new AttackRangeError("no_user", 403);
	const userId = c.userId;
	const extras = rangeExtras(layers);
	const { getRaspSettings, saveRaspSettings } = await import("@/lib/security/rasp/settings");
	const { getHostSettings, saveHostSettings } = await import("@/lib/platform/host-agent/store");
	const { saveHoneypotSettings } = await import("@/lib/platform/edge/honeypots-store");
	const { saveDefendSettings } = await import("@/lib/security/defend/store");
	const { getAiDefenseSettings, saveAiDefenseSettings } = await import("@/lib/platform/rogue/store");
	const apps = {} as AppliedLayers["apps"];
	for (const [key, app] of Object.entries(RANGE_APPS) as [keyof typeof RANGE_APPS, string][]) {
		const wanted = key === "edge" ? layers.edge : layers.app;
		const { settings } = await getRaspSettings(c.databaseConfigId, app);
		const enabled = wanted !== "off";
		const mode = wanted === "block" ? "block" : "monitor";
		await saveRaspSettings(c.databaseConfigId, { ...settings, app, enabled, killSwitch: false, mode, followDefaults: false }, userId);
		apps[key] = { enabled, mode };
	}
	await saveHoneypotSettings(c.databaseConfigId, userId, extras.honeypots);
	// SHIELD: honeypot controls — a trap hit always blocks (the owner's rule); the range sets only containment.
	await saveDefendSettings(c.databaseConfigId, userId, { trapAction: "block", killSwitch: false, containAgents: extras.containment === "auto" });
	const host = await getHostSettings(c.organisationId);
	await saveHostSettings(c.organisationId, userId, {
		...host,
		mode: layers.host,
		actions: layers.host === "auto" ? [...RANGE_HOST_ACTIONS] : host.actions,
		honeypots: extras.hostDecoys,
		decoyPorts: extras.hostDecoys ? [...RANGE_HOST_DECOY_PORTS] : [],
		fanOut: extras.fanOut,
	});
	const aid = await getAiDefenseSettings(c.organisationId);
	await saveAiDefenseSettings(c.organisationId, userId, {
		agentMode: aid.agentMode,
		agentThreshold: aid.agentThreshold,
		agentKill: aid.agentKill,
		exemptAgentIds: aid.exemptAgentIds,
		chainMode: extras.containment,
		chainThreshold: aid.chainThreshold,
		chainAction: "block",
		chainTtlMinutes: aid.chainTtlMinutes,
		maxActionsPerRun: aid.maxActionsPerRun,
	});
	return { ...layers, ...extras, apps };
}

/** The range target for a host: added and verified as enrolled on first use. */
export async function rangeTarget(c: RedTeamContext, host: string): Promise<string> {
	const prisma = (await import("@/lib/prisma")).default;
	const { scopeOf } = await import("./context");
	const { addTarget, checkTarget } = await import("./store");
	const { defaultVerifyDeps } = await import("./verify");
	const existing = await prisma.redTeamTarget.findFirst({ where: { ...scopeOf(c), host } });
	if (existing?.verifiedMethod === "enrolled") return existing.id;
	const id = existing?.id ?? (await addTarget(c, host)).id;
	const checked = await checkTarget(c, id, "enrolled", await defaultVerifyDeps());
	if (checked.verifiedMethod !== "enrolled") throw new AttackRangeError("target_not_enrolled", 409);
	return id;
}

export type StartedRangeRun = { runId: string; kind: RangeRunKind; until: string; key?: string; header?: string };

/**
 * Starts a run against the range Edge. `adaptive` waits for `shield360 redteam
 * run`; `blackbox` is claimed here, and its key goes to the black-box harness,
 * which signs its own requests with it (it sends no planned step).
 */
export async function startRangeRun(c: RedTeamContext, input: RangeRunInput, now = new Date()): Promise<StartedRangeRun> {
	const { createRun, claimRun } = await import("./store");
	const { defaultVerifyDeps } = await import("./verify");
	const targetId = await rangeTarget(c, input.host);
	const { lookup } = await defaultVerifyDeps();
	const scope = rangeScope(input.host, input.scheme, input.port, now, input.windowMinutes);
	const run = await createRun(c, { targetId, scope, scenarioIds: rangeScenarioIds(), mode: input.kind === "adaptive" ? "adaptive" : "standard" }, lookup, now);
	if (input.kind === "adaptive") return { runId: run.id, kind: input.kind, until: run.expiresAt };
	const plan = await claimRun(c, run.id, now);
	return { runId: run.id, kind: input.kind, until: plan.until, key: plan.key, header: plan.header };
}

export async function rangeEvidence(c: RedTeamContext, traceIds: string[], window: RangeWindow, read: EvidenceReader) {
	return read(c.databaseConfigId, traceIds, window);
}

/** The host agent's detections in the environment within the window, oldest first. */
export async function rangeHostIssues(c: RedTeamContext, window: RangeWindow) {
	const prisma = (await import("@/lib/prisma")).default;
	const { issueOf } = await import("@/lib/platform/host-agent/store");
	const rows = await prisma.hostDetection.findMany({ where: { databaseConfigId: c.databaseConfigId, at: { gte: window.start, lte: window.end } }, orderBy: { at: "asc" }, take: 500 });
	return rows.map((r) => issueOf(r as unknown as Parameters<typeof issueOf>[0]));
}

/**
 * Defend's events for the range target within the window, oldest first
 * (decisions, trap hits, failed sign-ins). They carry no trace id, so the
 * scorecard matches each to the ledger request with the same method and path
 * nearest in time. The client address is a range pod's, never a person's.
 */
export async function rangeDefendEvents(c: RedTeamContext, window: RangeWindow) {
	const prisma = (await import("@/lib/prisma")).default;
	const rows = await prisma.defendEvent.findMany({
		where: { databaseConfigId: c.databaseConfigId, app: RANGE_APPS.target, occurredAt: { gte: window.start, lte: window.end } },
		orderBy: { occurredAt: "asc" },
		take: 5000,
		select: { kind: true, decision: true, monitored: true, clientType: true, path: true, method: true, reasons: true, ruleIds: true, count: true, occurredAt: true },
	});
	return rows.map((r: { kind: string; decision: string; monitored: boolean; clientType: string; path: string; method: string; reasons: string[]; ruleIds: string[]; count: number; occurredAt: Date }) => ({ ...r, occurredAt: r.occurredAt.toISOString() }));
}
