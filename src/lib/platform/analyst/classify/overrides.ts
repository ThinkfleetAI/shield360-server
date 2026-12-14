import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { normalizeVendor, type InstalledAppDecision } from "@/lib/platform/collector/ai-catalog";
import { NO_VERDICTS, type ClassifierVerdicts } from "@/lib/platform/collector/app-class";
import { parseEvidence } from "../findings";
import { isAiCategory, isCatalogKind, type AiCategory, type CatalogDecision, type CatalogKind } from "../types";
import { isClassifiableDomain, isSharedInfrastructure, normaliseDomain, normaliseMcpServer } from "./catalogue";

// The environment's own additions to the AI catalogue, and what the
// classification was told (or worked out) not to suggest again.
//
//   approved   a reviewer said it is AI: shadow AI and the AI inventory count it
//              for this environment (catalogOverrides is their read path)
//   rejected   a reviewer said it is not, or not worth tracking: never suggested again
//   screened   the analyst judged an ambiguous name not AI: not asked about
//              again for SCREEN_DAYS, so the model is not paid to say it twice
//   built_in   SHIELD: a reviewer said it is an application with AI built in
//              (Notion, Slack): reported as such, never shadow AI on presence
//
// SHIELD: installed_app entries are keyed by the identifier the collector
// reported (bundle ID, executable, desktop-file id), lower case; a rejected
// one is "not AI" to the installed-app classification (collector/app-class.ts).
//
// SHIELD: approved apps and domains reach collectors in their policy's AI
// catalog (collector/device-catalog.ts): an approved domain is then timed in
// a browser and recognised as an AI app's service on the machine.

export const SCREEN_DAYS = 30;
const DAY_MS = 86_400_000;
const MAX_ENTRIES = 5_000;

export const CATALOG_STATUSES = ["approved", "rejected", "screened", "built_in"] as const;
export type CatalogStatus = (typeof CATALOG_STATUSES)[number];

/** A name as the catalogue keys it, per kind. */
export function catalogName(kind: CatalogKind, raw: string): string {
	if (kind === "domain") return normaliseDomain(raw);
	if (kind === "mcp_server") return normaliseMcpServer(raw);
	if (kind === "installed_app") return (raw || "").trim().toLowerCase();
	return (raw || "").trim();
}

const entryKey = (kind: CatalogKind, name: string) => `${kind}\u0000${kind === "app" || kind === "installed_app" ? name.toLowerCase() : name}`;

export type CatalogMemory = {
	/** Approved, rejected, or screened recently: not a candidate. */
	excluded: Set<string>;
	isExcluded: (kind: CatalogKind, name: string) => boolean;
};

/** What the classification must not suggest again in this environment. */
export async function catalogMemory(databaseConfigId: string, now: Date): Promise<CatalogMemory> {
	const rows = await prisma.analystCatalogEntry.findMany({
		where: { databaseConfigId },
		select: { kind: true, name: true, status: true, updatedAt: true },
		take: MAX_ENTRIES,
	});
	const excluded = new Set<string>();
	for (const row of rows) {
		if (!isCatalogKind(row.kind)) continue;
		if (row.status === "screened" && row.updatedAt.getTime() < now.getTime() - SCREEN_DAYS * DAY_MS) continue;
		excluded.add(entryKey(row.kind, row.name));
	}
	return { excluded, isExcluded: (kind, name) => excluded.has(entryKey(kind, catalogName(kind, name))) };
}

/** Records the analyst's "not AI" for names it was asked about, so it is not asked again for a while. */
export async function rememberScreened(organisationId: string, databaseConfigId: string, items: { kind: CatalogKind; name: string }[]): Promise<void> {
	for (const item of items) {
		const name = catalogName(item.kind, item.name);
		if (!name) continue;
		const existing = await prisma.analystCatalogEntry.findUnique({ where: { databaseConfigId_kind_name: { databaseConfigId, kind: item.kind, name } } });
		// A reviewer's decision is never overwritten by the analyst's.
		if (existing && existing.status !== "screened") continue;
		await prisma.analystCatalogEntry.upsert({
			where: { databaseConfigId_kind_name: { databaseConfigId, kind: item.kind, name } },
			create: { organisationId, databaseConfigId, kind: item.kind, name, status: "screened" },
			update: { status: "screened" },
		});
	}
}

// ------------------------------------------------------------------ decide

export type ClassificationDecisionInput = { decision: CatalogDecision; vendor?: string; category?: AiCategory };

const VENDOR = /^[a-z0-9][a-z0-9 ._-]{0,63}$/i;

/** A reviewer's decision from a request body, or why it is refused. Unknown fields are refused. */
export function parseClassificationDecision(input: unknown): [string | null, ClassificationDecisionInput | null] {
	const m = getMessage();
	if (!input || typeof input !== "object" || Array.isArray(input)) return [m.ANALYST_CLASSIFY_INVALID_DECISION, null];
	const raw = input as Record<string, unknown>;
	if (Object.keys(raw).some((k) => !["decision", "vendor", "category"].includes(k))) return [m.ANALYST_CLASSIFY_INVALID_DECISION, null];
	if (raw.decision !== "approve" && raw.decision !== "reject" && raw.decision !== "built_in") return [m.ANALYST_CLASSIFY_INVALID_DECISION, null];
	if (raw.vendor !== undefined && (typeof raw.vendor !== "string" || !VENDOR.test(raw.vendor.trim()))) return [m.ANALYST_CLASSIFY_INVALID_VENDOR, null];
	if (raw.category !== undefined && !isAiCategory(raw.category)) return [m.ANALYST_CLASSIFY_INVALID_CATEGORY, null];
	return [null, { decision: raw.decision, ...(raw.vendor !== undefined ? { vendor: normalizeVendor(String(raw.vendor)) } : {}), ...(raw.category !== undefined ? { category: raw.category as AiCategory } : {}) }];
}

/** SHIELD: an installed application's identifier as the collector reports one, lower case. */
const INSTALLED_ID = /^[a-z0-9._ :{}()+-]{1,200}$/;

export type CatalogEntryRow = NonNullable<Awaited<ReturnType<typeof prisma.analystCatalogEntry.findFirst>>>;

/**
 * Records a reviewer's decision on a classified name: approved into the
 * environment's catalogue, or rejected so it is not suggested again. Shared
 * infrastructure is refused whatever was asked: approving it would count
 * ordinary traffic as AI.
 */
export async function decideCatalogEntry(input: {
	organisationId: string;
	databaseConfigId: string;
	kind: CatalogKind;
	name: string;
	decision: CatalogDecision;
	vendor: string;
	category: AiCategory;
	findingId: string | null;
	userId: string;
	now?: Date;
}): Promise<{ ok: true; entry: CatalogEntryRow } | { ok: false; reason: "shared_infrastructure" | "invalid_name" }> {
	const name = catalogName(input.kind, input.name);
	if (!name || name.length > 253) return { ok: false, reason: "invalid_name" };
	if (input.kind === "domain") {
		if (!isClassifiableDomain(name)) return { ok: false, reason: "invalid_name" };
		if (input.decision !== "reject" && isSharedInfrastructure(name)) return { ok: false, reason: "shared_infrastructure" };
	}
	// SHIELD: "AI built in" is a class of application; a website or an MCP
	// server cannot be one.
	if (input.decision === "built_in" && input.kind !== "app" && input.kind !== "installed_app") return { ok: false, reason: "invalid_name" };
	if (input.kind === "installed_app" && !INSTALLED_ID.test(name)) return { ok: false, reason: "invalid_name" };
	const status: CatalogStatus = input.decision === "approve" ? "approved" : input.decision === "built_in" ? "built_in" : "rejected";
	const data = {
		status,
		vendor: input.vendor.slice(0, 64),
		category: input.category,
		findingId: input.findingId,
		decidedByUserId: input.userId,
		decidedAt: input.now ?? new Date(),
	};
	const entry = await prisma.analystCatalogEntry.upsert({
		where: { databaseConfigId_kind_name: { databaseConfigId: input.databaseConfigId, kind: input.kind, name } },
		create: { organisationId: input.organisationId, databaseConfigId: input.databaseConfigId, kind: input.kind, name, ...data },
		update: data,
	});
	return { ok: true, entry };
}

/**
 * SHIELD: removes a reviewer's decision on an application, in one environment
 * only, so the catalogue (or evidence, or the analyst) decides again. Returns
 * the removed entry, or null when there was none.
 */
export async function clearAppDecision(databaseConfigId: string, kind: "app" | "installed_app", rawName: string): Promise<CatalogEntryRow | null> {
	const name = catalogName(kind, rawName);
	if (!name) return null;
	const existing = await prisma.analystCatalogEntry.findUnique({ where: { databaseConfigId_kind_name: { databaseConfigId, kind, name } } });
	if (!existing || existing.status === "screened") return null;
	await prisma.analystCatalogEntry.delete({ where: { databaseConfigId_kind_name: { databaseConfigId, kind, name } } });
	return existing;
}

// --------------------------------------------------------------- read path

export type CatalogOverrides = {
	/** Approved desktop applications, by the name the OS reports, with their vendor. */
	apps: Record<string, string>;
	/** Approved domains with their vendor and category. */
	domains: Record<string, { vendor: string; category: AiCategory }>;
	/** Approved MCP servers. */
	mcpServers: string[];
	/** SHIELD: applications a reviewer said have AI built in, by the name the OS reports, with their vendor. */
	builtInApps: Record<string, string>;
	/** SHIELD: installed applications a reviewer classified, by identifier (lower case). */
	installed: Record<string, InstalledAppDecision>;
	/** SHIELD: applications a reviewer said are not AI, by the name the OS reports. */
	notAiApps: Record<string, true>;
};

export const EMPTY_OVERRIDES: CatalogOverrides = { apps: {}, domains: {}, mcpServers: [], builtInApps: {}, installed: {}, notAiApps: {} };

/**
 * What this environment approved into its AI catalogue: what shadow AI and
 * the AI inventory read alongside the built-in catalogue. Approved shared
 * infrastructure (approved before it was listed as such) is left out.
 */
export async function catalogOverrides(databaseConfigId: string): Promise<CatalogOverrides> {
	// SHIELD: built_in decisions, and apps and installed apps rejected as not AI, too.
	const rows = await prisma.analystCatalogEntry.findMany({
		where: { databaseConfigId, OR: [{ status: { in: ["approved", "built_in"] } }, { kind: { in: ["installed_app", "app"] }, status: "rejected" }] },
		select: { kind: true, name: true, vendor: true, category: true, status: true },
		take: MAX_ENTRIES,
	});
	const out: CatalogOverrides = { apps: {}, domains: {}, mcpServers: [], builtInApps: {}, installed: {}, notAiApps: {} };
	for (const row of rows) {
		const category: AiCategory = isAiCategory(row.category) ? row.category : "other";
		if (row.kind === "installed_app") {
			if (!row.name) continue;
			const cls = row.status === "approved" ? "ai_tool" : row.status === "built_in" ? "ai_built_in" : "not_ai";
			out.installed[row.name.toLowerCase()] = { class: cls, vendor: row.vendor || "", name: "" };
			continue;
		}
		// SHIELD: an app by name a reviewer said is not AI: overrides the catalogue here.
		if (row.status === "rejected") {
			if (row.kind === "app" && row.name) out.notAiApps[row.name] = true;
			continue;
		}
		if (row.status === "built_in") {
			if (row.kind === "app" && row.name) out.builtInApps[row.name] = row.vendor || normalizeVendor(row.name);
			continue;
		}
		if (row.kind === "app" && row.name) out.apps[row.name] = row.vendor || normalizeVendor(row.name);
		else if (row.kind === "domain" && isClassifiableDomain(row.name) && !isSharedInfrastructure(row.name)) out.domains[row.name] = { vendor: row.vendor || row.name, category };
		else if (row.kind === "mcp_server" && row.name) out.mcpServers.push(row.name);
	}
	return out;
}

/** The overrides, or none when they cannot be read: a report is never failed for them. */
export async function catalogOverridesOrEmpty(databaseConfigId: string): Promise<CatalogOverrides> {
	try {
		return await catalogOverrides(databaseConfigId);
	} catch {
		return EMPTY_OVERRIDES;
	}
}

/**
 * SHIELD: what the analyst's classification said about installed apps no
 * reviewer has decided yet: likely AI (an open finding) or not AI (screened),
 * by identifier. The lowest-precedence input to collector/app-class.ts.
 */
export async function installedVerdicts(databaseConfigId: string): Promise<ClassifierVerdicts> {
	const [screened, open] = await Promise.all([
		prisma.analystCatalogEntry.findMany({
			where: { databaseConfigId, kind: "installed_app", status: "screened" },
			select: { name: true },
			take: MAX_ENTRIES,
		}),
		prisma.analystFinding.findMany({
			where: { databaseConfigId, kind: "classification", status: { in: ["new", "acknowledged"] } },
			select: { evidence: true },
			take: 2_000,
		}),
	]);
	const out: ClassifierVerdicts = { likelyAi: new Map(), notAi: new Set(screened.map((r) => r.name.toLowerCase())) };
	for (const row of open) {
		const c = parseEvidence(row.evidence).classification;
		if (c?.subjectKind === "installed_app" && c.likelyAi) out.likelyAi.set(c.name.toLowerCase(), { vendor: c.vendor });
	}
	return out;
}

/** SHIELD: the verdicts, or none when they cannot be read. */
export async function installedVerdictsOrNone(databaseConfigId: string): Promise<ClassifierVerdicts> {
	try {
		return await installedVerdicts(databaseConfigId);
	} catch {
		return NO_VERDICTS;
	}
}
