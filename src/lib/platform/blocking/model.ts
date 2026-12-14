// SHIELD: block everywhere — one block or challenge for one actor, scoped to
// paths and environments, fanned out to every layer that can enforce it:
// the Edge decisions feed, the Defend SDK feed, RASP and every attached
// external firewall. Each layer reports per target, honestly: applied,
// pending, failed (with the reason and a retry) or not supported (with
// why). Pure and client-safe: the dialog and the server both read it.

export const BLOCK_ACTOR_KINDS = ["ip", "asn", "country", "agent"] as const;
export type BlockActorKind = (typeof BLOCK_ACTOR_KINDS)[number];
export type BlockActor = { kind: BlockActorKind; value: string };

export const BLOCK_ACTIONS = ["block", "challenge"] as const;
export type BlockAction = (typeof BLOCK_ACTIONS)[number];

/** this environment / chosen environments / every environment of the project / every project of the organization. */
export const BLOCK_SCOPES = ["environment", "environments", "project", "organization"] as const;
export type BlockScopeKind = (typeof BLOCK_SCOPES)[number];
export type BlockScope = { kind: BlockScopeKind; databaseConfigIds?: string[]; projectId?: string };

// SHIELD: host agent — every host agent of the environment enforces single addresses in its host firewall.
export const BLOCK_LAYERS = ["edge", "defend_sdk", "rasp", "external_firewall", "host"] as const;
export type BlockLayerId = (typeof BLOCK_LAYERS)[number];

export const TARGET_STATUSES = ["applied", "pending", "failed", "not_supported", "removed"] as const;
export type TargetStatus = (typeof TARGET_STATUSES)[number];

/** Where an action came from: every caller goes through blockEverywhere. */
// SHIELD: host agent — an address a host agent caught.
export const BLOCK_ORIGINS = ["manual", "block_ip", "response_rule", "rasp_queue", "containment", "host_agent"] as const;
export type BlockOrigin = (typeof BLOCK_ORIGINS)[number];

export const TTL_CHOICES_MINUTES = [15, 60, 24 * 60, 7 * 24 * 60] as const;
export const DEFAULT_TTL_MINUTES = 60;
export const MAX_TTL_MINUTES = 7 * 24 * 60;
export const MAX_PATHS = 10;
export const MAX_CHOSEN_ENVIRONMENTS = 200;
export const REASON_MAX = 300;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
export const isValidId = (v: unknown): v is string => typeof v === "string" && ID.test(v);

/** A URL path prefix with nothing that could break out of a provider's expression. */
const PATH = /^\/[A-Za-z0-9._~!$&()*+,;=:@%/-]{0,255}$/;
export const isPath = (v: unknown): v is string => typeof v === "string" && PATH.test(v);

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(\/(3[0-2]|[12]?\d))?$/;
const IPV6 = /^[0-9a-fA-F:]{2,39}(\/(12[0-8]|1[01]\d|[1-9]?\d))?$/;

export function actorValid(actor: BlockActor): boolean {
	const v = actor.value;
	if (actor.kind === "ip") return IPV4.test(v) || (v.includes(":") && IPV6.test(v));
	if (actor.kind === "asn") return /^[1-9][0-9]{0,9}$/.test(v) && Number(v) <= 4294967295;
	if (actor.kind === "country") return /^[A-Z]{2}$/.test(v);
	return /^[A-Za-z0-9._:@-]{1,128}$/.test(v);
}

export type BlockRequest = {
	actor: BlockActor;
	action: BlockAction;
	paths: string[];
	scope: BlockScope;
	ttlMinutes: number;
	/** Where a layer cannot limit a block to paths, block the whole site there (off by default: never wider than asked). */
	widenPaths: boolean;
	reason: string | null;
};

export type BlockParseError = "body" | "actor" | "action" | "paths" | "scope" | "ttl" | "reason";
export type BlockParse = { ok: true; value: BlockRequest } | { ok: false; error: BlockParseError };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function parseBlockRequest(body: unknown): BlockParse {
	if (!isObject(body)) return { ok: false, error: "body" };
	const a = body.actor;
	if (!isObject(a) || typeof a.kind !== "string" || typeof a.value !== "string" || !(BLOCK_ACTOR_KINDS as readonly string[]).includes(a.kind)) return { ok: false, error: "actor" };
	const kind = a.kind as BlockActorKind;
	const raw = a.value.trim();
	const value = kind === "country" ? raw.toUpperCase() : kind === "asn" ? raw.replace(/^AS/i, "") : kind === "ip" ? raw.toLowerCase() : raw;
	const actor = { kind, value };
	if (!actorValid(actor)) return { ok: false, error: "actor" };
	const action = body.action === undefined ? "block" : body.action;
	if (action !== "block" && action !== "challenge") return { ok: false, error: "action" };
	const paths = body.paths === undefined ? [] : body.paths;
	if (!Array.isArray(paths) || paths.length > MAX_PATHS || !paths.every(isPath)) return { ok: false, error: "paths" };
	const s = body.scope === undefined ? { kind: "environment" } : body.scope;
	if (!isObject(s) || !(BLOCK_SCOPES as readonly string[]).includes(String(s.kind))) return { ok: false, error: "scope" };
	const scope: BlockScope = { kind: s.kind as BlockScopeKind };
	if (scope.kind === "environments") {
		if (!Array.isArray(s.databaseConfigIds) || !s.databaseConfigIds.length || s.databaseConfigIds.length > MAX_CHOSEN_ENVIRONMENTS || !s.databaseConfigIds.every(isValidId)) return { ok: false, error: "scope" };
		scope.databaseConfigIds = Array.from(new Set(s.databaseConfigIds as string[]));
	}
	if (scope.kind === "project" && s.projectId !== undefined) {
		if (!isValidId(s.projectId)) return { ok: false, error: "scope" };
		scope.projectId = s.projectId;
	}
	const ttl = body.ttlMinutes === undefined ? DEFAULT_TTL_MINUTES : body.ttlMinutes;
	if (typeof ttl !== "number" || !Number.isInteger(ttl) || ttl < 1 || ttl > MAX_TTL_MINUTES) return { ok: false, error: "ttl" };
	const reason = body.reason === undefined || body.reason === null ? null : body.reason;
	if (reason !== null && (typeof reason !== "string" || reason.length > REASON_MAX)) return { ok: false, error: "reason" };
	return { ok: true, value: { actor, action, paths: Array.from(new Set(paths as string[])), scope, ttlMinutes: ttl, widenPaths: body.widenPaths === true, reason: reason?.trim() || null } };
}

/** Why a target is not enforced, in words the dialog explains (messages BLOCK_REASON_*). */
export const TARGET_REASONS = [
	"actor_not_supported",
	"action_not_supported",
	"paths_not_supported",
	"layer_unavailable",
	"rasp_no_actor_list",
	"allow_listed",
	"protected",
	"caller_address",
	"invalid",
	"locked",
	"auth_failed",
	"forbidden",
	"not_found",
	"rate_limited",
	"quota",
	"rejected",
	"unavailable",
	"conflict",
	"misconfigured",
	"disabled",
	"error",
] as const;
export type TargetReason = (typeof TARGET_REASONS)[number];
export const asTargetReason = (v: unknown): TargetReason => ((TARGET_REASONS as readonly string[]).includes(String(v)) ? (v as TargetReason) : "error");

export type BlockTargetView = {
	id: string;
	layer: BlockLayerId;
	databaseConfigId: string | null;
	environmentName: string | null;
	projectName: string | null;
	/** The firewall's name, "Edge", "RASP" … */
	targetName: string;
	status: TargetStatus;
	reason: TargetReason | null;
	detail: string | null;
	retryable: boolean;
	/** Applied wider than asked (the whole site where paths were asked for). */
	widened: boolean;
	updatedAt: string;
	/** The host layer: how many hosts applied it, of those reporting, and each host that did not (and why). */
	hosts?: HostOutcomes;
};

export type HostOutcomes = { applied: number; total: number; problems: { hostname: string; status: string; reason: string | null }[] };

/** The host layer's outcome from each host's report (pure). total: hosts reporting, or more if more answered. */
export function hostOutcomes(reporting: number, results: { hostname: string; status: string; reason: string | null }[]): HostOutcomes {
	const applied = results.filter((r) => r.status === "applied").length;
	const problems = results
		.filter((r) => r.status !== "applied")
		.sort((a, b) => a.hostname.localeCompare(b.hostname))
		.slice(0, 20);
	return { applied, total: Math.max(reporting, results.length), problems };
}

export type BlockView = {
	id: string;
	actor: BlockActor;
	action: BlockAction;
	paths: string[];
	scope: BlockScopeKind;
	origin: BlockOrigin;
	reason: string | null;
	expiresAt: string;
	createdAt: string;
	undoneAt: string | null;
	expired: boolean;
	targets: BlockTargetView[];
	summary: Record<TargetStatus, number>;
};

export function summarize(targets: Pick<BlockTargetView, "status">[]): Record<TargetStatus, number> {
	const out = Object.fromEntries(TARGET_STATUSES.map((s) => [s, 0])) as Record<TargetStatus, number>;
	for (const t of targets) out[t.status]++;
	return out;
}

/** Targets in the order a person reads them: failures first, then pending, applied, not supported. */
export function orderTargets<T extends Pick<BlockTargetView, "status" | "layer" | "targetName">>(targets: T[]): T[] {
	const rank: Record<TargetStatus, number> = { failed: 0, pending: 1, applied: 2, removed: 3, not_supported: 4 };
	return [...targets].sort((a, b) => rank[a.status] - rank[b.status] || BLOCK_LAYERS.indexOf(a.layer) - BLOCK_LAYERS.indexOf(b.layer) || a.targetName.localeCompare(b.targetName));
}
