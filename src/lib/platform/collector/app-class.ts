import { catalogAppClass, normalizeVendor, type AiAppClass, type CatalogAdditions } from "@/lib/platform/collector/ai-catalog";

// SHIELD: what each installed application is — an AI tool, an application
// with AI built in, or not AI — decided once per application across the
// fleet, from what is known about it, strongest first:
//
//   admin       a reviewer of this environment classified it
//               (CatalogAdditions.installed, by identifier; then apps /
//               builtInApps / notAiApps, by the name the OS reports). It
//               overrides the catalogue for this environment only: decisions
//               are stored per database config.
//   catalog     the AI catalogue names it (ai-catalog.ts: AI_DESKTOP_APPS,
//               AI_BUILT_IN_APPS, by identifier or a collector's catalog id);
//               then a catalog id only the collector's compiled catalog
//               knows is an AI tool
//   evidence    the collector found AI libraries, SDKs or model files inside
//               it (cli/internal/collector/aisoftware/signatures.go): AI built in
//   classifier  the AI analyst's unknown-AI classification: likely AI (an open
//               finding awaiting review) or judged not AI (screened)
//
// An application none of these speaks for is unclassified, which every
// report treats as not AI.

export const APP_CLASS_SOURCES = ["catalog", "admin", "evidence", "classifier"] as const;
export type AppClassSource = (typeof APP_CLASS_SOURCES)[number];

export type InstalledAppFacts = {
	/** app (matched a collector catalog) | installed_app (anything else). */
	kind: string;
	identifier: string;
	catalogId?: string;
	name: string;
	vendor?: string;
	/** Signature IDs found inside it ("npm:openai", "model:onnx"). */
	evidence?: readonly string[];
};

/** What the analyst's classification said about installed apps, by identifier (lower case). */
export type ClassifierVerdicts = {
	likelyAi: Map<string, { vendor: string }>;
	notAi: Set<string>;
};

export const NO_VERDICTS: ClassifierVerdicts = { likelyAi: new Map(), notAi: new Set() };

export type AppClassification = { class: AiAppClass; source: AppClassSource; vendor: string; name: string } | null;

/** The identifier as decisions key it. */
export const installedKey = (identifier: string) => (identifier || "").trim().toLowerCase();

/** Signature IDs as kept: kind:name, lower case, at most 32. Anything else is dropped. */
const EVIDENCE_ID = /^(npm|py|lib|model):[a-z0-9@._/*-]{1,64}$/;
export function cleanEvidence(raw: unknown): string[] {
	const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [];
	const out = new Set<string>();
	for (const item of list) {
		if (typeof item !== "string") continue;
		const id = item.trim().toLowerCase();
		if (EVIDENCE_ID.test(id)) out.add(id);
		if (out.size >= 32) break;
	}
	return Array.from(out).sort();
}

/** SHIELD: a reviewer's decision on an application by the name the OS reports, or null. */
export function decidedByName(name: string, additions: CatalogAdditions): { class: AiAppClass; vendor: string } | null {
	const n = (name || "").trim();
	if (!n) return null;
	if (additions.notAiApps?.[n] !== undefined) return { class: "not_ai", vendor: "" };
	if (additions.apps[n] !== undefined) return { class: "ai_tool", vendor: additions.apps[n] };
	if (additions.builtInApps?.[n] !== undefined) return { class: "ai_built_in", vendor: additions.builtInApps[n] };
	return null;
}

/**
 * The class of one installed application. Precedence: a reviewer's decision
 * in this environment (by identifier, then by name) overrides the catalogue;
 * then the catalogue, a collector's own catalog id, evidence found inside
 * it, and the analyst.
 */
export function classifyInstalledApp(app: InstalledAppFacts, additions: CatalogAdditions, verdicts: ClassifierVerdicts = NO_VERDICTS): AppClassification {
	const key = installedKey(app.identifier);
	const vendor = normalizeVendor(app.vendor || "");
	const catalog = catalogAppClass({ identifier: app.identifier, catalogId: app.kind === "app" ? app.catalogId : undefined, name: app.name });

	const decided = key ? additions.installed?.[key] : undefined;
	if (decided) return { class: decided.class, source: "admin", vendor: decided.vendor || catalog?.vendor || vendor, name: decided.name || catalog?.name || app.name };
	const byName = decidedByName(app.name, additions) ?? (catalog ? decidedByName(catalog.name, additions) : null);
	if (byName) return { class: byName.class, source: "admin", vendor: normalizeVendor(byName.vendor) || catalog?.vendor || vendor, name: catalog?.name || app.name };

	if (catalog) return { class: catalog.class, source: "catalog", vendor: catalog.vendor || vendor, name: catalog.name || app.name };

	// The collector matched its own compiled catalog of AI products
	// (aisoftware/catalog.go), whose ids the platform's lists may not carry.
	if (app.kind === "app" && app.catalogId) return { class: "ai_tool", source: "catalog", vendor, name: app.name };

	if (cleanEvidence(app.evidence ?? []).length) return { class: "ai_built_in", source: "evidence", vendor, name: app.name };

	if (key && verdicts.notAi.has(key)) return { class: "not_ai", source: "classifier", vendor, name: app.name };
	const likely = key ? verdicts.likelyAi.get(key) : undefined;
	if (likely) return { class: "ai_tool", source: "classifier", vendor: likely.vendor || vendor, name: app.name };
	return null;
}

/** Whether a classification counts as AI anywhere it is reported. */
export const isAiClass = (c: AppClassification): c is NonNullable<AppClassification> & { class: "ai_tool" | "ai_built_in" } =>
	!!c && (c.class === "ai_tool" || c.class === "ai_built_in");
