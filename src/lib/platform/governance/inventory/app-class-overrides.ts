import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { AI_APPS, catalogAppClass, isAiAppClass, isBuiltInAiAppName, normalizeVendor, type AiAppClass } from "@/lib/platform/collector/ai-catalog";
import { catalogName, clearAppDecision, decideCatalogEntry, type CatalogEntryRow } from "@/lib/platform/analyst/classify/overrides";
import type { CatalogDecision } from "@/lib/platform/analyst/types";

// SHIELD: a reviewer's classification of an application in one environment —
// AI tool, AI built in, or not AI — set from the AI inventory. It overrides
// the AI catalogue for that environment only (collector/app-class.ts): it is
// stored against the caller's database config, and every read is by that
// config, so no other environment's or organisation's classification changes.
// The same entries the AI analyst's findings decide (analyst_catalog_entries):
// an installed app by identifier (kind installed_app), or an app by the name
// the OS reports (kind app).

const MAX_IDENTIFIERS = 20;
const VENDOR = /^[a-z0-9][a-z0-9 ._-]{0,63}$/i;
const IDENTIFIER = /^[A-Za-z0-9._ :{}()+-]{1,200}$/;
const NAME = /^[^\u0000-\u001f\u007f]{1,128}$/;

export type AppClassTarget = { identifiers: string[]; name?: undefined } | { name: string; identifiers?: undefined };
export type AppClassOverrideInput = AppClassTarget & { class: AiAppClass; vendor?: string };

const decisionFor: Record<AiAppClass, CatalogDecision> = { ai_tool: "approve", ai_built_in: "built_in", not_ai: "reject" };
const classFor: Record<string, AiAppClass> = { approved: "ai_tool", built_in: "ai_built_in", rejected: "not_ai" };

/** What to classify: identifiers, or a name — exactly one. Unknown fields are refused. */
export function parseAppClassTarget(raw: Record<string, unknown>, allowed: string[]): [string | null, AppClassTarget | null] {
	const m = getMessage();
	if (Object.keys(raw).some((k) => !["identifiers", "name", ...allowed].includes(k))) return [m.INVENTORY_APP_CLASS_INVALID, null];
	const hasIds = raw.identifiers !== undefined;
	const hasName = raw.name !== undefined;
	if (hasIds === hasName) return [m.INVENTORY_APP_CLASS_INVALID, null];
	if (hasName) {
		if (typeof raw.name !== "string" || !NAME.test(raw.name.trim())) return [m.INVENTORY_APP_CLASS_INVALID, null];
		return [null, { name: raw.name.trim() }];
	}
	const ids = raw.identifiers;
	if (!Array.isArray(ids) || !ids.length || ids.length > MAX_IDENTIFIERS || ids.some((id) => typeof id !== "string" || !IDENTIFIER.test(id.trim()))) return [m.INVENTORY_APP_CLASS_INVALID, null];
	return [null, { identifiers: Array.from(new Set(ids.map((id) => (id as string).trim().toLowerCase()))) }];
}

/** A request body: { identifiers | name, class, vendor? }. */
export function parseAppClassOverride(input: unknown): [string | null, AppClassOverrideInput | null] {
	const m = getMessage();
	if (!input || typeof input !== "object" || Array.isArray(input)) return [m.INVENTORY_APP_CLASS_INVALID, null];
	const raw = input as Record<string, unknown>;
	const [err, target] = parseAppClassTarget(raw, ["class", "vendor"]);
	if (err || !target) return [err, null];
	if (!isAiAppClass(raw.class)) return [m.INVENTORY_APP_CLASS_INVALID, null];
	if (raw.vendor !== undefined && (typeof raw.vendor !== "string" || !VENDOR.test(raw.vendor.trim()))) return [m.ANALYST_CLASSIFY_INVALID_VENDOR, null];
	return [null, { ...target, class: raw.class, ...(raw.vendor !== undefined ? { vendor: normalizeVendor(String(raw.vendor)) } : {}) }];
}

const targets = (t: AppClassTarget): { kind: "app" | "installed_app"; name: string }[] =>
	t.name !== undefined ? [{ kind: "app", name: t.name }] : t.identifiers.map((id) => ({ kind: "installed_app" as const, name: id }));

/** The catalogue's class for a target, so a change can say what it overrides. */
export function catalogClassOf(kind: "app" | "installed_app", name: string): AiAppClass | null {
	if (kind === "installed_app") return catalogAppClass({ identifier: name })?.class ?? null;
	if (isBuiltInAiAppName(name)) return "ai_built_in";
	return Object.prototype.hasOwnProperty.call(AI_APPS, name) ? "ai_tool" : null;
}

/** Records the classification in the caller's environment. */
export async function setAppClass(scope: { organisationId: string; databaseConfigId: string; userId: string }, input: AppClassOverrideInput, now = new Date()): Promise<CatalogEntryRow[]> {
	const out: CatalogEntryRow[] = [];
	for (const t of targets(input)) {
		const decided = await decideCatalogEntry({
			organisationId: scope.organisationId,
			databaseConfigId: scope.databaseConfigId,
			kind: t.kind,
			name: t.name,
			decision: decisionFor[input.class],
			vendor: input.vendor ?? "",
			category: "other",
			findingId: null,
			userId: scope.userId,
			now,
		});
		if (decided.ok) out.push(decided.entry);
	}
	return out;
}

/** Removes the classification in the caller's environment, so the catalogue decides again. */
export async function clearAppClass(databaseConfigId: string, target: AppClassTarget): Promise<CatalogEntryRow[]> {
	const out: CatalogEntryRow[] = [];
	for (const t of targets(target)) {
		const removed = await clearAppDecision(databaseConfigId, t.kind, t.name);
		if (removed) out.push(removed);
	}
	return out;
}

export type AppClassOverrideView = {
	kind: "app" | "installed_app";
	name: string;
	class: AiAppClass;
	vendor: string;
	/** What the AI catalogue says, when it names the app: what this decision overrides. */
	catalogClass: AiAppClass | null;
	decidedAt: string | null;
};

/** The environment's reviewer classifications of applications. */
export async function listAppClassOverrides(databaseConfigId: string): Promise<AppClassOverrideView[]> {
	const rows = await prisma.analystCatalogEntry.findMany({
		where: { databaseConfigId, kind: { in: ["app", "installed_app"] }, status: { in: ["approved", "built_in", "rejected"] } },
		select: { kind: true, name: true, status: true, vendor: true, decidedAt: true },
		orderBy: { name: "asc" },
		take: 2_000,
	});
	return rows.map((row) => {
		const kind = row.kind === "installed_app" ? "installed_app" : "app";
		return {
			kind,
			name: catalogName(kind, row.name),
			class: classFor[row.status] ?? "not_ai",
			vendor: row.vendor || "",
			catalogClass: catalogClassOf(kind, row.name),
			decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
		};
	});
}

/** The organisation a database config belongs to, for the entry it is recorded under. */
export async function organisationOf(databaseConfigId: string): Promise<string | null> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { project: { select: { organisationId: true } } } });
	return config?.project?.organisationId ?? null;
}
