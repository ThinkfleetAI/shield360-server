import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { readStoredEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { appNameOf } from "@/lib/security/app-identity";
// SHIELD: RASP environment defaults.
import { effectiveRaspSettings, getRaspDefaults, type RaspDefaults } from "./defaults";
import { storedRoutePatches } from "./route-patches";
import { DEFAULT_SINKS, parseSinkRulesInput, storedSinkRules } from "./sinks";
import {
	NEVER_BLOCKS,
	RASP_ATTACK_AGENT_DEFAULTS,
	RASP_ATTACK_AGENT_LIMITS,
	RASP_ATTACK_TYPES,
	RASP_DECEPTION_ACTIONS,
	RASP_DECEPTION_LIMITS,
	RASP_DEFAULT_MODES,
	RASP_LIMITS,
	defaultRaspSettings,
	isRaspAttackType,
	isDefaultAttackAgents,
	isRaspMode,
	type RaspAttackAgents,
	type RaspAttackType,
	type RaspDeception,
	type RaspDefaultMode,
	type RaspMode,
	type RaspSettings,
} from "./types";

// SHIELD: runtime protection (RASP) — one app's settings in an environment.
//
// Kept per database config and app (the app's service.name), never per
// person. The settings route checks the input here before anything is
// written; the signed config (config.ts) reads them back. Every value is
// bounded so the config the SDKs fetch stays small.

const COMMAND = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST = new RegExp(`^(?:\\*\\.)?(?:${LABEL}\\.)*${LABEL}$`);
// An absolute POSIX or Windows path, without control characters or a `..` segment.
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/])/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const PARENT = /(?:^|[\\/])\.\.(?:[\\/]|$)/;

// SHIELD: deception — a decoy path: printable path characters only (no %, ?,
// # or spaces), no empty, `.` or `..` segment. The SDKs compare it with the
// decoded request path, so it is stored decoded.
const DECOY = /^(?:\/[A-Za-z0-9._~!$&'()*+,;=:@-]+)+$/;
const DOT_SEGMENT = /\/\.{1,2}(?:\/|$)/;

/** A decoy path as stored (one trailing slash removed), or null when it is not one. */
export function normaliseDecoyPath(value: string): string | null {
	const path = value.endsWith("/") ? value.slice(0, -1) : value;
	if (value.length > RASP_DECEPTION_LIMITS.pathLength || !DECOY.test(path) || DOT_SEGMENT.test(path)) return null;
	return path;
}

type DeceptionInput = { ok: true; deception: RaspDeception | null } | { ok: false; error: string };

/** The decoy settings a request asks for; no paths is off (null). */
export function parseDeceptionInput(raw: unknown): DeceptionInput {
	const m = getMessage();
	if (raw === undefined || raw === null) return { ok: true, deception: null };
	if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: m.RASP_SETTINGS_DECEPTION_INVALID };
	const b = raw as Record<string, unknown>;
	const rawPaths = b.paths === undefined || b.paths === null ? [] : b.paths;
	if (!Array.isArray(rawPaths)) return { ok: false, error: m.RASP_SETTINGS_DECEPTION_INVALID };
	const paths: string[] = [];
	for (const [i, item] of rawPaths.entries()) {
		if (typeof item !== "string") return { ok: false, error: m.RASP_SETTINGS_DECEPTION_PATH_INVALID(i + 1) };
		const trimmed = item.trim();
		if (!trimmed) continue;
		const path = normaliseDecoyPath(trimmed);
		if (!path) return { ok: false, error: m.RASP_SETTINGS_DECEPTION_PATH_INVALID(i + 1) };
		if (!paths.includes(path)) paths.push(path);
	}
	if (paths.length > RASP_DECEPTION_LIMITS.paths) return { ok: false, error: m.RASP_SETTINGS_DECEPTION_TOO_MANY(RASP_DECEPTION_LIMITS.paths) };
	const action = b.action === undefined ? "monitor" : b.action;
	if (!(RASP_DECEPTION_ACTIONS as readonly unknown[]).includes(action)) return { ok: false, error: m.RASP_SETTINGS_DECEPTION_ACTION_INVALID };
	const ttl = b.ttlSeconds === undefined ? RASP_DECEPTION_LIMITS.ttlDefault : b.ttlSeconds;
	if (typeof ttl !== "number" || !Number.isInteger(ttl) || ttl < RASP_DECEPTION_LIMITS.ttlMin || ttl > RASP_DECEPTION_LIMITS.ttlMax) {
		return { ok: false, error: m.RASP_SETTINGS_DECEPTION_TTL_INVALID(RASP_DECEPTION_LIMITS.ttlMin, RASP_DECEPTION_LIMITS.ttlMax) };
	}
	// No paths means off, but a chosen action or time is kept for when paths are added.
	if (!paths.length && action === "monitor" && ttl === RASP_DECEPTION_LIMITS.ttlDefault) return { ok: true, deception: null };
	return { ok: true, deception: { paths, action: action as RaspDeception["action"], ttlSeconds: ttl } };
}

/**
 * SHIELD: deception — the environment's decoy paths (Edge settings), which every
 * app inherits, so a path is defined once. Only those the SDKs can match: Edge
 * takes a wider form of path than the signed config does.
 */
export async function inheritedDecoyPaths(databaseConfigId: string): Promise<string[]> {
	const row = await prisma.edgeSettings.findUnique({ where: { databaseConfigId }, select: { waf: true } });
	const paths = readStoredEdgeWaf(row?.waf ?? null).deception.paths.map(normaliseDecoyPath);
	return Array.from(new Set(paths.filter((p): p is string => !!p)));
}

/**
 * The app's settings with the environment's decoy paths added: its own first,
 * so they survive the limit. The action and time stay the app's own.
 */
export function withInheritedDecoys(settings: RaspSettings, inherited: string[]): RaspSettings {
	if (!inherited.length) return settings;
	const own = settings.deception;
	const paths = Array.from(new Set([...(own?.paths ?? []), ...inherited])).slice(0, RASP_DECEPTION_LIMITS.paths);
	return { ...settings, deception: { paths, action: own?.action ?? "monitor", ttlSeconds: own?.ttlSeconds ?? RASP_DECEPTION_LIMITS.ttlDefault } };
}

/** A stored deception value as settings; anything no longer valid is dropped, an empty list is off. */
export function storedDeception(raw: unknown): RaspDeception | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const b = raw as Record<string, unknown>;
	const paths = (Array.isArray(b.paths) ? b.paths : [])
		.map((p) => (typeof p === "string" ? normaliseDecoyPath(p) : null))
		.filter((p, i, all): p is string => !!p && all.indexOf(p) === i)
		.slice(0, RASP_DECEPTION_LIMITS.paths);
	if (!paths.length && b.action === undefined && b.ttlSeconds === undefined) return null;
	const ttl = typeof b.ttlSeconds === "number" && Number.isInteger(b.ttlSeconds) ? Math.min(Math.max(b.ttlSeconds, RASP_DECEPTION_LIMITS.ttlMin), RASP_DECEPTION_LIMITS.ttlMax) : RASP_DECEPTION_LIMITS.ttlDefault;
	return { paths, action: b.action === "block" ? "block" : "monitor", ttlSeconds: ttl };
}

type AttackAgentsInput = { ok: true; attackAgents: RaspAttackAgents | null } | { ok: false; error: string };

/**
 * SHIELD: AI attack agents — the threshold, mark time, Retry-After and
 * tripwire a request asks for; a field left out is its default, the defaults
 * are null (not stored, not sent).
 */
export function parseAttackAgentsInput(raw: unknown): AttackAgentsInput {
	const m = getMessage();
	if (raw === undefined || raw === null) return { ok: true, attackAgents: null };
	if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: m.RASP_SETTINGS_ATTACK_AGENTS_INVALID };
	const b = raw as Record<string, unknown>;
	const out: RaspAttackAgents = { ...RASP_ATTACK_AGENT_DEFAULTS };
	for (const key of ["threshold", "markTtlSeconds", "retryAfterSeconds"] as const) {
		const v = b[key];
		if (v === undefined) continue;
		const { min, max } = RASP_ATTACK_AGENT_LIMITS[key];
		if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) return { ok: false, error: m.RASP_SETTINGS_ATTACK_AGENTS_RANGE(m.RASP_ATTACK_AGENTS_FIELD_LABELS[key], min, max) };
		out[key] = v;
	}
	if (b.tripwire !== undefined && typeof b.tripwire !== "boolean") return { ok: false, error: m.RASP_SETTINGS_ATTACK_AGENTS_INVALID };
	out.tripwire = b.tripwire === true;
	return { ok: true, attackAgents: isDefaultAttackAgents(out) ? null : out };
}

/** SHIELD: AI attack agents — a stored value as settings; a field no longer in range is its default. */
export function storedAttackAgents(raw: unknown): RaspAttackAgents | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const b = raw as Record<string, unknown>;
	const pick = (key: "threshold" | "markTtlSeconds" | "retryAfterSeconds") => {
		const v = b[key];
		const { min, max } = RASP_ATTACK_AGENT_LIMITS[key];
		return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : RASP_ATTACK_AGENT_DEFAULTS[key];
	};
	const out: RaspAttackAgents = { threshold: pick("threshold"), markTtlSeconds: pick("markTtlSeconds"), retryAfterSeconds: pick("retryAfterSeconds"), tripwire: b.tripwire === true };
	return isDefaultAttackAgents(out) ? null : out;
}

export type RaspSettingsInput = { ok: true; settings: RaspSettings } | { ok: false; error: string };

const isBool = (v: unknown): v is boolean => typeof v === "boolean";

function list(raw: unknown, check: (value: string) => string | null, max: number): string[] | null {
	if (raw === undefined || raw === null) return [];
	if (!Array.isArray(raw) || raw.length > RASP_LIMITS.allowEntries) return null;
	const out: string[] = [];
	for (const item of raw) {
		if (typeof item !== "string") return null;
		const trimmed = item.trim();
		if (!trimmed) continue;
		if (trimmed.length > max) return null;
		const value = check(trimmed);
		if (value === null) return null;
		if (!out.includes(value)) out.push(value);
	}
	return out;
}

export const normaliseCommand = (value: string): string | null => (COMMAND.test(value) ? value : null);
export const normaliseHost = (value: string): string | null => {
	const host = value.toLowerCase().replace(/\.$/, "");
	return host.length <= RASP_LIMITS.host && HOST.test(host) ? host : null;
};
export const normaliseFileRoot = (value: string): string | null =>
	ABSOLUTE.test(value) && !CONTROL.test(value) && !PARENT.test(value) ? value : null;

/** The settings a request asks for, checked; the whole set is replaced. */
export function parseRaspSettingsInput(body: unknown): RaspSettingsInput {
	const m = getMessage();
	const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
	if (!b) return { ok: false, error: m.MALFORMED_INPUTS };
	const app = appNameOf(b.app);
	if (!app) return { ok: false, error: m.APP_SECURITY_APP_REQUIRED };
	const base = defaultRaspSettings(app);

	for (const key of ["enabled", "killSwitch", "snippets", "iast", "reportTargets", "followDefaults"] as const) {
		if (b[key] !== undefined && !isBool(b[key])) return { ok: false, error: m.RASP_SETTINGS_INVALID };
	}
	const mode = b.mode === undefined ? base.mode : b.mode;
	if (!(RASP_DEFAULT_MODES as readonly unknown[]).includes(mode)) return { ok: false, error: m.RASP_SETTINGS_MODE_INVALID };

	const attacks: Partial<Record<RaspAttackType, RaspMode>> = {};
	if (b.attacks !== undefined && b.attacks !== null) {
		if (typeof b.attacks !== "object" || Array.isArray(b.attacks)) return { ok: false, error: m.RASP_SETTINGS_MODE_INVALID };
		for (const [attack, value] of Object.entries(b.attacks as Record<string, unknown>)) {
			if (!isRaspAttackType(attack) || !isRaspMode(value)) return { ok: false, error: m.RASP_SETTINGS_MODE_INVALID };
			if (value === "block" && NEVER_BLOCKS.has(attack)) return { ok: false, error: m.RASP_SETTINGS_XSS_BLOCK };
			attacks[attack] = value;
		}
	}

	const allow = b.allow && typeof b.allow === "object" && !Array.isArray(b.allow) ? (b.allow as Record<string, unknown>) : b.allow === undefined ? {} : null;
	if (!allow) return { ok: false, error: m.RASP_SETTINGS_ALLOW_INVALID };
	const commands = list(allow.commands, normaliseCommand, RASP_LIMITS.command);
	const outboundHosts = list(allow.outboundHosts, normaliseHost, RASP_LIMITS.host);
	const fileRoots = list(allow.fileRoots, normaliseFileRoot, RASP_LIMITS.fileRoot);
	if (!commands) return { ok: false, error: m.RASP_SETTINGS_COMMAND_INVALID };
	if (!outboundHosts) return { ok: false, error: m.RASP_SETTINGS_HOST_INVALID };
	if (!fileRoots) return { ok: false, error: m.RASP_SETTINGS_ROOT_INVALID };

	const sinks = parseSinkRulesInput(b.sinks);
	if (!sinks.ok) {
		const n = sinks.index + 1;
		if (!Array.isArray(b.sinks)) return { ok: false, error: m.RASP_SETTINGS_SINKS_NOT_LIST };
		if (sinks.reason === "too_many") return { ok: false, error: m.RASP_SETTINGS_SINK_TOO_MANY(RASP_LIMITS.sinkRules - DEFAULT_SINKS.sinks.length) };
		if (sinks.reason === "duplicate") return { ok: false, error: m.RASP_SETTINGS_SINK_DUPLICATE(n) };
		if (sinks.reason === "builtin") return { ok: false, error: m.RASP_SETTINGS_SINK_BUILTIN(n) };
		return { ok: false, error: m.RASP_SETTINGS_SINK_INVALID(n) };
	}

	const deception = parseDeceptionInput(b.deception);
	if (!deception.ok) return { ok: false, error: deception.error };
	const attackAgents = parseAttackAgentsInput(b.attackAgents);
	if (!attackAgents.ok) return { ok: false, error: attackAgents.error };

	return {
		ok: true,
		settings: {
			app,
			enabled: isBool(b.enabled) ? b.enabled : base.enabled,
			killSwitch: isBool(b.killSwitch) ? b.killSwitch : base.killSwitch,
			snippets: isBool(b.snippets) ? b.snippets : base.snippets,
			mode: mode as RaspDefaultMode,
			attacks,
			allow: { commands, outboundHosts, fileRoots },
			sinks: sinks.rules,
			...(isBool(b.iast) ? { iast: b.iast } : {}),
			...(deception.deception ? { deception: deception.deception } : {}),
			...(isBool(b.reportTargets) ? { reportTargets: b.reportTargets } : {}),
			// SHIELD: AI attack agents — only when not the defaults.
			...(attackAgents.attackAgents ? { attackAgents: attackAgents.attackAgents } : {}),
			// SHIELD: RASP environment defaults — a save that does not say so keeps what it sends.
			followDefaults: b.followDefaults === true,
		},
	};
}

type Row = {
	app: string;
	enabled: boolean;
	killSwitch: boolean;
	snippets: boolean;
	mode: string;
	attacks: unknown;
	allowCommands: string[];
	allowHosts: string[];
	allowFileRoots: string[];
	sinks?: unknown;
	/** SHIELD: RASP decision queue — route patches (route-patches.ts). */
	patches?: unknown;
	iast?: boolean;
	/** SHIELD: deception — decoy paths (storedDeception). */
	deception?: unknown;
	reportTargets?: boolean;
	/** SHIELD: AI attack agents (storedAttackAgents). */
	attackAgents?: unknown;
	/** SHIELD: RASP environment defaults. */
	followDefaults?: boolean;
	updatedAt?: Date;
};

/** A stored row as settings; anything a later change made invalid falls back to its default. */
export function settingsOfRow(row: Row): RaspSettings {
	const base = defaultRaspSettings(row.app);
	const attacks: Partial<Record<RaspAttackType, RaspMode>> = {};
	const stored = row.attacks && typeof row.attacks === "object" && !Array.isArray(row.attacks) ? (row.attacks as Record<string, unknown>) : {};
	for (const attack of RASP_ATTACK_TYPES) {
		const value = stored[attack];
		if (isRaspMode(value)) attacks[attack] = value === "block" && NEVER_BLOCKS.has(attack) ? "monitor" : value;
	}
	const keep = (values: string[] | null | undefined, check: (v: string) => string | null) =>
		(values || []).map((v) => check(v)).filter((v): v is string => !!v).slice(0, RASP_LIMITS.allowEntries);
	return {
		app: row.app,
		enabled: row.enabled,
		killSwitch: row.killSwitch,
		snippets: row.snippets,
		mode: (RASP_DEFAULT_MODES as readonly string[]).includes(row.mode) ? (row.mode as RaspDefaultMode) : base.mode,
		attacks,
		allow: {
			commands: keep(row.allowCommands, normaliseCommand),
			outboundHosts: keep(row.allowHosts, normaliseHost),
			fileRoots: keep(row.allowFileRoots, normaliseFileRoot),
		},
		sinks: storedSinkRules(row.sinks),
		...withRoutePatches(row.patches),
		iast: row.iast === true,
		...withDeception(row.deception),
		reportTargets: row.reportTargets === true,
		...withAttackAgents(row.attackAgents),
		// SHIELD: RASP environment defaults — a row without the column follows them.
		followDefaults: row.followDefaults !== false,
	};
}

/** SHIELD: deception — the row's decoy paths, only when it has some. */
function withDeception(raw: unknown): Pick<RaspSettings, "deception"> {
	const deception = storedDeception(raw);
	return deception ? { deception } : {};
}

/** SHIELD: AI attack agents — the row's settings, only when they are not the defaults. */
function withAttackAgents(raw: unknown): Pick<RaspSettings, "attackAgents"> {
	const attackAgents = storedAttackAgents(raw);
	return attackAgents ? { attackAgents } : {};
}

/** SHIELD: RASP decision queue — the row's route patches, only when it has some. */
function withRoutePatches(raw: unknown): Pick<RaspSettings, "patches"> {
	const patches = storedRoutePatches(raw);
	return patches.length ? { patches } : {};
}

/**
 * The app's own settings (`settings`, what its editor shows), what it actually
 * gets once the environment defaults apply (`effective`, what the SDK is
 * sent) and those defaults.
 */
export type StoredRaspSettings = { settings: RaspSettings; effective: RaspSettings; defaults: RaspDefaults; saved: boolean; updatedAt: string | null };

/** The app's settings in this environment, or the defaults when none were saved. */
export async function getRaspSettings(databaseConfigId: string, app: string): Promise<StoredRaspSettings> {
	const [row, stored] = await Promise.all([prisma.raspSetting.findUnique({ where: { databaseConfigId_app: { databaseConfigId, app } } }), getRaspDefaults(databaseConfigId)]);
	const settings = row ? settingsOfRow(row) : defaultRaspSettings(app);
	return { settings, effective: effectiveRaspSettings(settings, stored.defaults), defaults: stored.defaults, saved: !!row, updatedAt: row?.updatedAt.toISOString() ?? null };
}

/**
 * Replaces the app's settings; returns them before and after, for the audit
 * record. Route patches belong to the decision queue (queue-store.ts) and are
 * kept as they are.
 */
export async function saveRaspSettings(
	databaseConfigId: string,
	settings: RaspSettings,
	userId: string | null
): Promise<{ before: RaspSettings | null; after: RaspSettings }> {
	const existing = await prisma.raspSetting.findUnique({ where: { databaseConfigId_app: { databaseConfigId, app: settings.app } } });
	const data = {
		enabled: settings.enabled,
		killSwitch: settings.killSwitch,
		snippets: settings.snippets,
		mode: settings.mode,
		attacks: settings.attacks,
		allowCommands: settings.allow.commands,
		allowHosts: settings.allow.outboundHosts,
		allowFileRoots: settings.allow.fileRoots,
		sinks: settings.sinks,
		iast: settings.iast === true,
		// SHIELD: deception — `{}` is off, and so is a block with no paths (the signed config leaves it out).
		deception: settings.deception ?? {},
		reportTargets: settings.reportTargets === true,
		// SHIELD: AI attack agents — `{}` is the defaults.
		attackAgents: settings.attackAgents ?? {},
		followDefaults: settings.followDefaults !== false,
		updatedByUserId: userId,
	};
	const row = await prisma.raspSetting.upsert({
		where: { databaseConfigId_app: { databaseConfigId, app: settings.app } },
		create: { databaseConfigId, app: settings.app, ...data },
		update: data,
	});
	return { before: existing ? settingsOfRow(existing) : null, after: settingsOfRow(row) };
}
