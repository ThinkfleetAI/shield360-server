import { createHash, randomBytes } from "crypto";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { issuedKeyLabel } from "@/lib/platform/issued-key-label";

// SHIELD: agent model keys. An agent calls an AI provider through an Edge AI
// route with one of these instead of the provider's key. Edge checks the key
// against the list it reads from Shield360 (edgeKeyList), applies its limits
// and sends the request on with the provider key from its own environment:
// Shield360 never holds the provider key. A key is shown once; only its
// sha256 is kept, so a database read never yields a working key.
//
// What a key may do is the agent's own authorization narrowed by the key:
// the agent's approved models (when it is enrolled) and then the key's own
// models, the agent's daily and monthly spend and then the key's budget. A
// revoked, expired or killed agent's keys leave the list at once.

export const MODEL_KEY_PREFIX = "s360mk_";
const KEY_BYTES = 32;

export const MODEL_KEY_PERIODS = ["hour", "day", "month"] as const;
export type ModelKeyPeriod = (typeof MODEL_KEY_PERIODS)[number];

export const MODEL_KEY_LIMITS = { name: 100, vendors: 10, models: 50, modelMap: 20, model: 128, budgetUsd: 1_000_000, rpm: 100_000, expiresDays: 730, reason: 500 } as const;

const VENDOR = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const MODEL_PATTERN = /^[A-Za-z0-9._:/@*-]{1,128}$/;
const MODEL_NAME = /^[A-Za-z0-9._:/@-]{1,128}$/;

export class ModelKeyError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
		this.name = "ModelKeyError";
	}
}

export function hashModelKey(key: string): string {
	return createHash("sha256").update(key, "utf8").digest("hex");
}

const newKey = () => `${MODEL_KEY_PREFIX}${randomBytes(KEY_BYTES).toString("base64url")}`;

export type ModelKeySettings = {
	name: string;
	vendors: string[];
	models: string[];
	modelMap: Record<string, string>;
	budgetUsd: number | null;
	budgetPeriod: ModelKeyPeriod;
	requestsPerMinute: number | null;
	expiresAt: Date | null;
};

export type PublicModelKey = Omit<ModelKeySettings, "expiresAt"> & {
	id: string;
	agentId: string;
	label: string;
	expiresAt: string | null;
	revokedAt: string | null;
	revokeReason: string;
	lastUsedAt: string | null;
	createdAt: string;
	status: "active" | "expired" | "revoked";
};

type Row = {
	id: string;
	agentId: string;
	name: string;
	vendors: string[];
	models: string[];
	modelMap: unknown;
	budgetUsd: number | null;
	budgetPeriod: string;
	requestsPerMinute: number | null;
	expiresAt: Date | null;
	revokedAt: Date | null;
	revokeReason: string;
	lastUsedAt: Date | null;
	createdAt: Date;
};

const asMap = (v: unknown): Record<string, string> => {
	if (!v || typeof v !== "object" || Array.isArray(v)) return {};
	return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"));
};

function toPublic(row: Row, now = new Date()): PublicModelKey {
	return {
		id: row.id,
		agentId: row.agentId,
		label: issuedKeyLabel(MODEL_KEY_PREFIX, row.id),
		name: row.name,
		vendors: row.vendors,
		models: row.models,
		modelMap: asMap(row.modelMap),
		budgetUsd: row.budgetUsd,
		budgetPeriod: (MODEL_KEY_PERIODS as readonly string[]).includes(row.budgetPeriod) ? (row.budgetPeriod as ModelKeyPeriod) : "day",
		requestsPerMinute: row.requestsPerMinute,
		expiresAt: row.expiresAt?.toISOString() ?? null,
		revokedAt: row.revokedAt?.toISOString() ?? null,
		revokeReason: row.revokeReason,
		lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
		status: row.revokedAt ? "revoked" : row.expiresAt && row.expiresAt <= now ? "expired" : "active",
	};
}

function list(v: unknown, max: number, ok: (s: string) => boolean, map: (s: string) => string = (s) => s): string[] | null {
	if (v === undefined || v === null) return [];
	if (!Array.isArray(v) || v.length > max) return null;
	const out: string[] = [];
	for (const item of v) {
		if (typeof item !== "string") return null;
		const s = map(item.trim());
		if (!ok(s)) return null;
		if (!out.includes(s)) out.push(s);
	}
	return out;
}

/**
 * A key's settings from a request body, or a refusal. `partial` keeps fields
 * the body leaves out (an update); a create needs a name.
 */
export function parseModelKeySettings(body: unknown, base: ModelKeySettings | null, now = new Date()): ModelKeySettings {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new ModelKeyError(m.MALFORMED_INPUTS);
	const b = body as Record<string, unknown>;
	const out: ModelKeySettings = base
		? { ...base, modelMap: { ...base.modelMap } }
		: { name: "", vendors: [], models: [], modelMap: {}, budgetUsd: null, budgetPeriod: "day", requestsPerMinute: null, expiresAt: null };
	if (b.name !== undefined) {
		if (typeof b.name !== "string" || !b.name.trim() || b.name.trim().length > MODEL_KEY_LIMITS.name) throw new ModelKeyError(m.AGENT_MODEL_KEY_NAME_INVALID);
		out.name = b.name.trim();
	}
	if (!out.name) throw new ModelKeyError(m.AGENT_MODEL_KEY_NAME_INVALID);
	if (b.vendors !== undefined) {
		const v = list(b.vendors, MODEL_KEY_LIMITS.vendors, (s) => VENDOR.test(s), (s) => s.toLowerCase());
		if (!v) throw new ModelKeyError(m.AGENT_MODEL_KEY_VENDORS_INVALID);
		out.vendors = v;
	}
	if (b.models !== undefined) {
		const v = list(b.models, MODEL_KEY_LIMITS.models, (s) => MODEL_PATTERN.test(s));
		if (!v) throw new ModelKeyError(m.AGENT_MODEL_KEY_MODELS_INVALID);
		out.models = v;
	}
	if (b.modelMap !== undefined) {
		if (!b.modelMap || typeof b.modelMap !== "object" || Array.isArray(b.modelMap)) throw new ModelKeyError(m.AGENT_MODEL_KEY_MAP_INVALID);
		const entries = Object.entries(b.modelMap as Record<string, unknown>);
		if (entries.length > MODEL_KEY_LIMITS.modelMap) throw new ModelKeyError(m.AGENT_MODEL_KEY_MAP_INVALID);
		const map: Record<string, string> = {};
		for (const [from, to] of entries) {
			if (typeof to !== "string" || !MODEL_NAME.test(from.trim()) || !MODEL_NAME.test(to.trim()) || from.trim() === to.trim()) throw new ModelKeyError(m.AGENT_MODEL_KEY_MAP_INVALID);
			map[from.trim()] = to.trim();
		}
		out.modelMap = map;
	}
	if (b.budgetUsd !== undefined) {
		if (b.budgetUsd === null) out.budgetUsd = null;
		else if (typeof b.budgetUsd !== "number" || !Number.isFinite(b.budgetUsd) || b.budgetUsd <= 0 || b.budgetUsd > MODEL_KEY_LIMITS.budgetUsd) throw new ModelKeyError(m.AGENT_MODEL_KEY_BUDGET_INVALID);
		else out.budgetUsd = Math.round(b.budgetUsd * 100) / 100;
	}
	if (b.budgetPeriod !== undefined) {
		if (!(MODEL_KEY_PERIODS as readonly unknown[]).includes(b.budgetPeriod)) throw new ModelKeyError(m.AGENT_MODEL_KEY_BUDGET_INVALID);
		out.budgetPeriod = b.budgetPeriod as ModelKeyPeriod;
	}
	if (b.requestsPerMinute !== undefined) {
		if (b.requestsPerMinute === null) out.requestsPerMinute = null;
		else if (typeof b.requestsPerMinute !== "number" || !Number.isInteger(b.requestsPerMinute) || b.requestsPerMinute < 1 || b.requestsPerMinute > MODEL_KEY_LIMITS.rpm) throw new ModelKeyError(m.AGENT_MODEL_KEY_RATE_INVALID);
		else out.requestsPerMinute = b.requestsPerMinute;
	}
	if (b.expiresAt !== undefined) {
		if (b.expiresAt === null) out.expiresAt = null;
		else {
			const at = typeof b.expiresAt === "string" ? new Date(b.expiresAt) : null;
			const max = now.getTime() + MODEL_KEY_LIMITS.expiresDays * 86_400_000;
			if (!at || Number.isNaN(at.getTime()) || at <= now || at.getTime() > max) throw new ModelKeyError(m.AGENT_MODEL_KEY_EXPIRY_INVALID);
			out.expiresAt = at;
		}
	}
	return out;
}

async function agentOf(tenantId: string, agentId: string) {
	const agent = await prisma.agentIdentity.findFirst({ where: { id: agentId, databaseConfigId: tenantId }, select: { id: true, name: true, revokedAt: true } });
	if (!agent) throw new ModelKeyError(getMessage().AGENT_MODEL_KEY_AGENT_NOT_FOUND, 404);
	return agent;
}

export async function listModelKeys(tenantId: string, agentId: string): Promise<PublicModelKey[]> {
	await agentOf(tenantId, agentId);
	const rows = await prisma.agentModelKey.findMany({ where: { databaseConfigId: tenantId, agentId }, orderBy: [{ revokedAt: { sort: "asc", nulls: "first" } }, { createdAt: "desc" }] });
	return rows.map((r) => toPublic(r));
}

/** Creates a key. The returned key is never available again. */
export async function createModelKey(tenantId: string, agentId: string, userId: string, body: unknown, now = new Date()): Promise<{ key: PublicModelKey; secret: string }> {
	const m = getMessage();
	const agent = await agentOf(tenantId, agentId);
	if (agent.revokedAt) throw new ModelKeyError(m.AGENT_MODEL_KEY_AGENT_REVOKED, 409);
	const settings = parseModelKeySettings(body, null, now);
	const active = await prisma.agentModelKey.count({ where: { databaseConfigId: tenantId, agentId, revokedAt: null } });
	if (active >= 20) throw new ModelKeyError(m.AGENT_MODEL_KEY_TOO_MANY, 409);
	const secret = newKey();
	const row = await prisma.agentModelKey.create({
		data: { databaseConfigId: tenantId, agentId, tokenHash: hashModelKey(secret), createdByUserId: userId, ...settings },
	});
	return { key: toPublic(row, now), secret };
}

export async function updateModelKey(tenantId: string, agentId: string, keyId: string, body: unknown, now = new Date()): Promise<PublicModelKey> {
	const m = getMessage();
	const row = await prisma.agentModelKey.findFirst({ where: { id: keyId, agentId, databaseConfigId: tenantId } });
	if (!row) throw new ModelKeyError(m.AGENT_MODEL_KEY_NOT_FOUND, 404);
	if (row.revokedAt) throw new ModelKeyError(m.AGENT_MODEL_KEY_REVOKED, 409);
	const base = toPublic(row, now);
	const settings = parseModelKeySettings(body, { ...base, expiresAt: row.expiresAt }, now);
	const updated = await prisma.agentModelKey.update({ where: { id: row.id }, data: settings });
	return toPublic(updated, now);
}

/** Revokes a key for good: a revoked key never works again. */
export async function revokeModelKey(tenantId: string, agentId: string, keyId: string, userId: string, reason: string, now = new Date()): Promise<PublicModelKey> {
	const m = getMessage();
	const row = await prisma.agentModelKey.findFirst({ where: { id: keyId, agentId, databaseConfigId: tenantId } });
	if (!row) throw new ModelKeyError(m.AGENT_MODEL_KEY_NOT_FOUND, 404);
	if (row.revokedAt) return toPublic(row, now);
	const updated = await prisma.agentModelKey.update({
		where: { id: row.id },
		data: { revokedAt: now, revokedByUserId: userId, revokeReason: reason.trim().slice(0, MODEL_KEY_LIMITS.reason) },
	});
	return toPublic(updated, now);
}

// ── What Edge reads ──────────────────────────────────────────────────────

export type EdgeModelKey = {
	id: string;
	agentId: string;
	agent: string;
	/** sha256 of the key, hex. */
	hash: string;
	vendors: string[];
	/** The key's own models; empty: no narrowing by the key. */
	models: string[];
	/** The agent's approved models when it is enrolled (an empty list allows none); null when it is not. */
	agentModels: string[] | null;
	modelMap: Record<string, string>;
	budgets: { scope: "key" | "agent"; limitUsd: number; period: ModelKeyPeriod }[];
	requestsPerMinute: number | null;
	expiresAt: string | null;
};

/**
 * The keys Edge instances of an environment accept: not revoked, not
 * expired, of an agent that is neither revoked nor killed. The version is a
 * hash of the content, so Edge asks with If-None-Match and gets 304 when
 * nothing changed.
 */
export async function edgeKeyList(tenantId: string, now = new Date()): Promise<{ version: string; keys: EdgeModelKey[] }> {
	const rows = await prisma.agentModelKey.findMany({
		where: {
			databaseConfigId: tenantId,
			revokedAt: null,
			OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
			agent: { revokedAt: null, OR: [{ authorizationProfile: null }, { authorizationProfile: { killedAt: null } }] },
		},
		include: { agent: { select: { name: true, authorizationProfile: { select: { models: true, dailySpendUsd: true, monthlySpendUsd: true, killedAt: true } } } } },
		orderBy: { id: "asc" },
		take: 5000,
	});
	const keys: EdgeModelKey[] = rows
		.filter((r) => !r.agent.authorizationProfile?.killedAt)
		.map((r) => {
			const p = r.agent.authorizationProfile;
			const budgets: EdgeModelKey["budgets"] = [];
			if (r.budgetUsd) budgets.push({ scope: "key", limitUsd: r.budgetUsd, period: toPublic(r).budgetPeriod });
			if (p?.dailySpendUsd) budgets.push({ scope: "agent", limitUsd: p.dailySpendUsd, period: "day" });
			if (p?.monthlySpendUsd) budgets.push({ scope: "agent", limitUsd: p.monthlySpendUsd, period: "month" });
			return {
				id: r.id,
				agentId: r.agentId,
				agent: r.agent.name,
				hash: r.tokenHash,
				vendors: r.vendors,
				models: r.models,
				agentModels: p ? p.models : null,
				modelMap: asMap(r.modelMap),
				budgets,
				requestsPerMinute: r.requestsPerMinute,
				expiresAt: r.expiresAt?.toISOString() ?? null,
			};
		});
	const version = createHash("sha256").update(JSON.stringify(keys)).digest("hex").slice(0, 16);
	return { version, keys };
}

const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Marks keys an Edge instance saw used; ids of another environment are ignored. */
export async function recordModelKeysUsed(tenantId: string, ids: unknown, now = new Date()): Promise<number> {
	if (!Array.isArray(ids)) return 0;
	const clean = [...new Set(ids.filter((i): i is string => typeof i === "string" && KEY_ID.test(i)))].slice(0, 5000);
	if (!clean.length) return 0;
	const { count } = await prisma.agentModelKey.updateMany({ where: { databaseConfigId: tenantId, id: { in: clean } }, data: { lastUsedAt: now } });
	return count;
}
