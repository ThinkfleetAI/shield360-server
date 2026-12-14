import { randomBytes } from "crypto";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { builtinPolicies, builtinPolicy } from "@/lib/security/sequence/definitions";
import { classify, type RawEvent } from "@/lib/security/sequence/classify";
import { compilePolicy, type DslError, type Program } from "@/lib/security/sequence/dsl";
import { scanSession, type PolicyMode, type RuntimePolicy } from "@/lib/security/sequence/evaluate";
import { PolicyError } from "./errors";
import type { PolicyScope } from "./scope";

// SHIELD: the sequence policies of a database config.
//
// Built-in policies ship in sequence.json; a row keeps only whether one is on
// and its mode. With no row a built-in is on in warn: violations are recorded
// and alerted on, nothing is stopped, so an organisation sees what block
// would stop before it chooses to. An organisation's own policies keep their
// rule (validated here, on the server, before it is saved) and test fixtures.

export const POLICY_MODES = ["off", "warn", "block"] as const;
export const SEVERITIES = ["info", "warning", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const DEFAULT_MODE: PolicyMode = "warn";

export const MAX_CUSTOM_POLICIES = 50;
export const MAX_FIXTURES = 20;
export const MAX_FIXTURE_EVENTS = 64;
const MAX_FIXTURES_BYTES = 200_000;
export const MAX_ALLOWED_DOMAINS = 100;
const NAME_MAX = 120;
const DESCRIPTION_MAX = 1000;

const OUTCOMES = new Set(["", "ok", "error", "blocked", "pending"]);
// A domain, optionally followed by a path prefix of up to two segments
// (github.com/acme, github.com/acme/app) so an organisation can allow its own
// GitHub organisation without allowing all of github.com. Older collectors
// read such an entry as a host that never matches: it allows nothing there.
const DOMAIN = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(\/[a-z0-9._-]{1,39}){0,2}$/;
const BAD_PATH_SEGMENT = /\/\.{1,2}(\/|$)/;
const MCP_SERVER = /^mcp:[a-z0-9_.-]{1,64}$/;
const KEY = /^(custom-[a-f0-9]{12}|[a-z0-9-]{1,64})$/;

export type Fixture = { name: string; expect: "violation" | "pass"; events: Omit<RawEvent, "id" | "ts">[] };

export type PolicyView = {
	key: string;
	builtin: boolean;
	name: string;
	description: string;
	severity: Severity;
	source: string;
	fixtures: Fixture[];
	enabled: boolean;
	mode: PolicyMode;
	/** What a runtime must see to evaluate it (results, user_turns). */
	uses: string[];
	updatedAt: string | null;
};

export type PolicySettings = { allowedDomains: string[] };

const isMode = (v: unknown): v is PolicyMode => typeof v === "string" && (POLICY_MODES as readonly string[]).includes(v);
const isSeverity = (v: unknown): v is Severity => typeof v === "string" && (SEVERITIES as readonly string[]).includes(v);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export const isPolicyKey = (v: unknown): v is string => typeof v === "string" && KEY.test(v);

type Row = {
	key: string;
	builtin: boolean;
	name: string;
	description: string;
	severity: string;
	source: string;
	fixtures: unknown;
	enabled: boolean;
	mode: string;
	updatedAt: Date;
};

function usesOf(source: string): string[] {
	const r = compilePolicy(source);
	return r.ok ? r.program.uses : [];
}

/** Built-ins (with any stored switch and mode), then the organisation's own. */
export async function listPolicies(databaseConfigId: string): Promise<PolicyView[]> {
	const rows = (await prisma.sequencePolicy.findMany({
		where: { databaseConfigId },
		orderBy: { createdAt: "asc" },
	})) as Row[];
	const byKey = new Map(rows.map((r) => [r.key, r]));
	const out: PolicyView[] = builtinPolicies().map((b) => {
		const row = byKey.get(b.id);
		return {
			key: b.id,
			builtin: true,
			name: b.name,
			description: b.description,
			severity: b.severity,
			source: b.source,
			fixtures: [],
			enabled: row ? row.enabled : true,
			mode: row && isMode(row.mode) ? row.mode : DEFAULT_MODE,
			uses: usesOf(b.source),
			updatedAt: row ? row.updatedAt.toISOString() : null,
		};
	});
	for (const row of rows) {
		if (row.builtin || builtinPolicy(row.key)) continue;
		out.push({
			key: row.key,
			builtin: false,
			name: row.name,
			description: row.description,
			severity: isSeverity(row.severity) ? row.severity : "warning",
			source: row.source,
			fixtures: parseFixtures(row.fixtures)[1] || [],
			enabled: row.enabled,
			mode: isMode(row.mode) ? row.mode : DEFAULT_MODE,
			uses: usesOf(row.source),
			updatedAt: row.updatedAt.toISOString(),
		});
	}
	return out;
}

export async function getSettings(databaseConfigId: string): Promise<PolicySettings> {
	const row = await prisma.sequencePolicySettings.findUnique({ where: { databaseConfigId } });
	return { allowedDomains: row?.allowedDomains || [] };
}

// ------------------------------------------------------------- validation

/** Test fixtures from a request or a stored row, or the reason they are not usable. */
export function parseFixtures(input: unknown): [string | null, Fixture[] | null] {
	const m = getMessage();
	if (input === undefined || input === null) return [null, []];
	if (!Array.isArray(input) || input.length > MAX_FIXTURES) return [m.SEQUENCE_INVALID_FIXTURES, null];
	let size = 0;
	try {
		size = JSON.stringify(input).length;
	} catch {
		return [m.SEQUENCE_INVALID_FIXTURES, null];
	}
	if (size > MAX_FIXTURES_BYTES) return [m.SEQUENCE_INVALID_FIXTURES, null];
	const out: Fixture[] = [];
	for (const raw of input) {
		if (!isRecord(raw)) return [m.SEQUENCE_INVALID_FIXTURES, null];
		const name = typeof raw.name === "string" ? raw.name.trim().slice(0, NAME_MAX) : "";
		if (!name || (raw.expect !== "violation" && raw.expect !== "pass")) return [m.SEQUENCE_INVALID_FIXTURES, null];
		if (!Array.isArray(raw.events) || !raw.events.length || raw.events.length > MAX_FIXTURE_EVENTS) return [m.SEQUENCE_INVALID_FIXTURES, null];
		const events: Fixture["events"] = [];
		for (const e of raw.events) {
			if (!isRecord(e) || (e.kind !== "tool" && e.kind !== "user")) return [m.SEQUENCE_INVALID_FIXTURES, null];
			const ev: Fixture["events"][number] = { kind: e.kind };
			const str = (key: "tool" | "server" | "serverDomain" | "result" | "text" | "outcome", max: number) => {
				const v = e[key];
				if (v === undefined) return true;
				if (typeof v !== "string" || v.length > max) return false;
				ev[key] = v;
				return true;
			};
			if (!str("tool", 200) || !str("server", 100) || !str("serverDomain", 253) || !str("result", 8192) || !str("text", 4096) || !str("outcome", 16)) {
				return [m.SEQUENCE_INVALID_FIXTURES, null];
			}
			if (ev.outcome !== undefined && !OUTCOMES.has(ev.outcome)) return [m.SEQUENCE_INVALID_FIXTURES, null];
			if (e.kind === "tool" && !ev.tool) return [m.SEQUENCE_INVALID_FIXTURES, null];
			if (e.args !== undefined) {
				if (!isRecord(e.args)) return [m.SEQUENCE_INVALID_FIXTURES, null];
				ev.args = e.args;
			}
			if (e.injection !== undefined) {
				if (typeof e.injection !== "boolean") return [m.SEQUENCE_INVALID_FIXTURES, null];
				ev.injection = e.injection;
			}
			events.push(ev);
		}
		out.push({ name, expect: raw.expect, events });
	}
	return [null, out];
}

export function parseAllowedDomains(input: unknown): [string | null, string[] | null] {
	const m = getMessage();
	if (!Array.isArray(input) || input.length > MAX_ALLOWED_DOMAINS) return [m.SEQUENCE_INVALID_DOMAINS, null];
	const out: string[] = [];
	for (const raw of input) {
		if (typeof raw !== "string") return [m.SEQUENCE_INVALID_DOMAINS, null];
		const v = raw.trim().toLowerCase();
		if (!v) continue;
		if (v.length > 253 || ((!DOMAIN.test(v) || BAD_PATH_SEGMENT.test(v)) && !MCP_SERVER.test(v))) return [m.SEQUENCE_INVALID_DOMAINS, null];
		if (!out.includes(v)) out.push(v);
	}
	return [null, out];
}

export type FixtureResult = { name: string; expect: "violation" | "pass"; passed: boolean; matches: { trigger: number; ids: string[] }[] };

/** Runs fixtures against a compiled policy, as the after-the-fact scan would. */
export function runFixtures(program: Program, fixtures: Fixture[], allowedDomains: string[] = []): FixtureResult[] {
	const policy: RuntimePolicy = { id: "fixture", name: "fixture", severity: "warning", mode: "warn", source: "", program };
	return fixtures.map((f) => {
		const events = f.events.map((e, i) => classify({ ...e, id: `e${i + 1}`, ts: i + 1 }, { allowedDomains }));
		const found = scanSession([policy], events, { userTurns: true, results: true });
		return {
			name: f.name,
			expect: f.expect,
			passed: (found.length > 0) === (f.expect === "violation"),
			matches: found.map((x) => ({ trigger: x.trigger, ids: x.match.ids })),
		};
	});
}

export type ValidationResult = { ok: boolean; error?: DslError; uses?: string[]; fixtures?: FixtureResult[] };

/** Compiles a rule and runs its fixtures, without saving anything. */
export function validatePolicy(source: unknown, fixtures: Fixture[], allowedDomains: string[] = []): ValidationResult {
	if (typeof source !== "string" || !source.trim()) return { ok: false, error: { code: "no_rule", line: 1, col: 1 } };
	const r = compilePolicy(source);
	if (!r.ok) return { ok: false, error: r.error };
	return { ok: true, uses: r.program.uses, fixtures: runFixtures(r.program, fixtures, allowedDomains) };
}

type CustomInput = { name: string; description: string; severity: Severity; source: string; fixtures: Fixture[]; enabled: boolean; mode: PolicyMode };

/** A custom policy from a request: every field checked, the rule compiled. */
export function parseCustomPolicy(input: unknown, partial = false): [string | null, Partial<CustomInput> | null, DslError | null] {
	const m = getMessage();
	if (!isRecord(input)) return [m.MALFORMED_INPUTS, null, null];
	const out: Partial<CustomInput> = {};
	if (input.name !== undefined || !partial) {
		const name = typeof input.name === "string" ? input.name.trim() : "";
		if (!name || name.length > NAME_MAX) return [m.SEQUENCE_INVALID_NAME, null, null];
		out.name = name;
	}
	if (input.description !== undefined) {
		if (typeof input.description !== "string" || input.description.length > DESCRIPTION_MAX) return [m.SEQUENCE_INVALID_DESCRIPTION, null, null];
		out.description = input.description.trim();
	} else if (!partial) out.description = "";
	if (input.severity !== undefined || !partial) {
		const severity = input.severity === undefined ? "warning" : input.severity;
		if (!isSeverity(severity)) return [m.SEQUENCE_INVALID_SEVERITY, null, null];
		out.severity = severity;
	}
	if (input.mode !== undefined || !partial) {
		const mode = input.mode === undefined ? DEFAULT_MODE : input.mode;
		if (!isMode(mode)) return [m.SEQUENCE_INVALID_MODE, null, null];
		out.mode = mode;
	}
	if (input.enabled !== undefined) {
		if (typeof input.enabled !== "boolean") return [m.SEQUENCE_INVALID_ENABLED, null, null];
		out.enabled = input.enabled;
	} else if (!partial) out.enabled = true;
	if (input.source !== undefined || !partial) {
		if (typeof input.source !== "string") return [m.SEQUENCE_INVALID_SOURCE, null, null];
		const r = compilePolicy(input.source);
		if (!r.ok) return [m.SEQUENCE_INVALID_SOURCE, null, r.error];
		out.source = input.source;
	}
	if (input.fixtures !== undefined || !partial) {
		const [err, fixtures] = parseFixtures(input.fixtures);
		if (err || !fixtures) return [err, null, null];
		out.fixtures = fixtures;
	}
	return [null, out, null];
}

// ------------------------------------------------------------- mutations

export async function createCustomPolicy(scope: PolicyScope, input: unknown): Promise<PolicyView> {
	const [err, parsed, dslError] = parseCustomPolicy(input);
	if (err || !parsed) throw new DslPolicyError(err || getMessage().MALFORMED_INPUTS, dslError);
	const count = await prisma.sequencePolicy.count({ where: { databaseConfigId: scope.databaseConfigId, builtin: false } });
	if (count >= MAX_CUSTOM_POLICIES) throw new PolicyError(getMessage().SEQUENCE_TOO_MANY_POLICIES, 400);
	const key = `custom-${randomBytes(6).toString("hex")}`;
	await prisma.sequencePolicy.create({
		data: {
			organisationId: scope.organisationId,
			projectId: scope.projectId,
			databaseConfigId: scope.databaseConfigId,
			key,
			builtin: false,
			name: parsed.name as string,
			description: parsed.description || "",
			severity: parsed.severity as string,
			source: parsed.source as string,
			fixtures: (parsed.fixtures || []) as object[],
			enabled: parsed.enabled !== false,
			mode: parsed.mode as string,
			createdByUserId: scope.userId,
			updatedByUserId: scope.userId,
		},
	});
	resetRuntimePolicies(scope.databaseConfigId);
	return (await listPolicies(scope.databaseConfigId)).find((p) => p.key === key) as PolicyView;
}

/** A built-in takes only enabled and mode; a custom policy takes any field. */
export async function updatePolicy(scope: PolicyScope, key: string, input: unknown): Promise<PolicyView> {
	const m = getMessage();
	if (!isPolicyKey(key)) throw new PolicyError(m.SEQUENCE_POLICY_NOT_FOUND, 404);
	if (!isRecord(input)) throw new PolicyError(m.MALFORMED_INPUTS, 400);
	const builtin = builtinPolicy(key);
	if (builtin) {
		const data: { enabled?: boolean; mode?: string } = {};
		if (input.enabled !== undefined) {
			if (typeof input.enabled !== "boolean") throw new PolicyError(m.SEQUENCE_INVALID_ENABLED, 400);
			data.enabled = input.enabled;
		}
		if (input.mode !== undefined) {
			if (!isMode(input.mode)) throw new PolicyError(m.SEQUENCE_INVALID_MODE, 400);
			data.mode = input.mode;
		}
		const extra = Object.keys(input).filter((k) => k !== "enabled" && k !== "mode");
		if (extra.length) throw new PolicyError(m.SEQUENCE_BUILTIN_READ_ONLY, 400);
		await prisma.sequencePolicy.upsert({
			where: { databaseConfigId_key: { databaseConfigId: scope.databaseConfigId, key } },
			create: {
				organisationId: scope.organisationId,
				projectId: scope.projectId,
				databaseConfigId: scope.databaseConfigId,
				key,
				builtin: true,
				name: builtin.name,
				severity: builtin.severity,
				enabled: data.enabled ?? true,
				mode: data.mode ?? DEFAULT_MODE,
				createdByUserId: scope.userId,
				updatedByUserId: scope.userId,
			},
			update: { ...data, updatedByUserId: scope.userId },
		});
	} else {
		const existing = await prisma.sequencePolicy.findFirst({ where: { databaseConfigId: scope.databaseConfigId, key, builtin: false } });
		if (!existing) throw new PolicyError(m.SEQUENCE_POLICY_NOT_FOUND, 404);
		const [err, parsed, dslError] = parseCustomPolicy(input, true);
		if (err || !parsed) throw new DslPolicyError(err || m.MALFORMED_INPUTS, dslError);
		await prisma.sequencePolicy.update({
			where: { id: existing.id },
			data: {
				...(parsed.name !== undefined ? { name: parsed.name } : {}),
				...(parsed.description !== undefined ? { description: parsed.description } : {}),
				...(parsed.severity !== undefined ? { severity: parsed.severity } : {}),
				...(parsed.source !== undefined ? { source: parsed.source } : {}),
				...(parsed.fixtures !== undefined ? { fixtures: parsed.fixtures as object[] } : {}),
				...(parsed.enabled !== undefined ? { enabled: parsed.enabled } : {}),
				...(parsed.mode !== undefined ? { mode: parsed.mode } : {}),
				updatedByUserId: scope.userId,
			},
		});
	}
	resetRuntimePolicies(scope.databaseConfigId);
	return (await listPolicies(scope.databaseConfigId)).find((p) => p.key === key) as PolicyView;
}

export async function deleteCustomPolicy(scope: PolicyScope, key: string): Promise<{ key: string }> {
	const m = getMessage();
	if (!isPolicyKey(key) || builtinPolicy(key)) throw new PolicyError(m.SEQUENCE_POLICY_NOT_FOUND, 404);
	const { count } = await prisma.sequencePolicy.deleteMany({ where: { databaseConfigId: scope.databaseConfigId, key, builtin: false } });
	if (!count) throw new PolicyError(m.SEQUENCE_POLICY_NOT_FOUND, 404);
	resetRuntimePolicies(scope.databaseConfigId);
	return { key };
}

export async function updateSettings(scope: PolicyScope, input: unknown): Promise<PolicySettings> {
	if (!isRecord(input)) throw new PolicyError(getMessage().MALFORMED_INPUTS, 400);
	const [err, allowedDomains] = parseAllowedDomains(input.allowedDomains);
	if (err || !allowedDomains) throw new PolicyError(err || getMessage().SEQUENCE_INVALID_DOMAINS, 400);
	await prisma.sequencePolicySettings.upsert({
		where: { databaseConfigId: scope.databaseConfigId },
		create: { databaseConfigId: scope.databaseConfigId, allowedDomains, updatedByUserId: scope.userId },
		update: { allowedDomains, updatedByUserId: scope.userId },
	});
	resetRuntimePolicies(scope.databaseConfigId);
	return { allowedDomains };
}

/** A rule that does not compile: the message, and where (for the editor). */
export class DslPolicyError extends PolicyError {
	constructor(
		message: string,
		readonly dsl: DslError | null
	) {
		super(message, 400);
	}
}

// ------------------------------------------------------------- runtimes

export type RuntimeSettings = { policies: RuntimePolicy[]; allowedDomains: string[] };

const TTL_MS = 30_000;
const cache = new Map<string, { at: number; value: RuntimeSettings }>();

/** Every enabled policy of a config, compiled, with its mode. Read at most every 30s per pod. */
export async function runtimePolicies(databaseConfigId: string): Promise<RuntimeSettings> {
	const hit = cache.get(databaseConfigId);
	if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
	const [views, settings] = await Promise.all([listPolicies(databaseConfigId), getSettings(databaseConfigId)]);
	const policies: RuntimePolicy[] = [];
	for (const v of views) {
		if (!v.enabled || v.mode === "off") continue;
		const r = compilePolicy(v.source);
		if (!r.ok) continue;
		policies.push({ id: v.key, name: v.name, severity: v.severity, mode: v.mode, source: v.source, program: r.program });
	}
	const value = { policies, allowedDomains: settings.allowedDomains };
	cache.set(databaseConfigId, { at: Date.now(), value });
	return value;
}

export function resetRuntimePolicies(databaseConfigId?: string) {
	if (databaseConfigId) cache.delete(databaseConfigId);
	else cache.clear();
}

/** What machines receive with their policy: the rules that are on, and the allowlist. */
export async function devicePolicyPayload(databaseConfigId: string) {
	const { policies, allowedDomains } = await runtimePolicies(databaseConfigId);
	return {
		allowedDomains,
		policies: policies.map((p) => ({ id: p.id, name: p.name, severity: p.severity, mode: p.mode, source: p.source })),
	};
}
