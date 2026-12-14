// SHIELD: data classification catalog — the shapes and the pure parts.
//
// One catalog of every data classification Shield360 knows: the data classes
// the data dictionary tags columns with, and the sensitive-data kinds the
// guards find. For each: the owner and sensitivity the organisation set, how
// it is handled (the enforcement policy for kinds, the data gateway's rules
// for classes — read, never set, here), and where it has been seen (lineage).
//
// Kept free of server imports so the screens can use it too.

import { AI_GUARD_KINDS, type AiGuardAction } from "@/lib/platform/collector/ai-guard";
import { DATA_CLASSES, DEFAULT_CLEAR_CLASSES, NEVER_RELEASED, type Authorization, type DataClass, type DictionaryTable } from "@/lib/platform/data-gateway/types";
import { classOfKind, isDataClassKey, isKind, nodeId, type LineageFlow } from "./types";

export const SENSITIVITY_LEVELS = ["public", "internal", "confidential", "restricted"] as const;
export type SensitivityLevel = (typeof SENSITIVITY_LEVELS)[number];

export const isSensitivity = (value: unknown): value is SensitivityLevel =>
	typeof value === "string" && (SENSITIVITY_LEVELS as readonly string[]).includes(value);

export const CLASS_SENSITIVITY: Readonly<Record<DataClass, SensitivityLevel>> = Object.freeze({
	public: "public",
	internal: "internal",
	customer: "confidential",
	pii: "restricted",
	financial: "restricted",
	secret: "restricted",
});

/** A kind's default sensitivity is its class's; a kind no class names is confidential. */
export function defaultSensitivity(key: string): SensitivityLevel {
	if (isDataClassKey(key)) return CLASS_SENSITIVITY[key];
	const cls = classOfKind(key);
	return cls ? CLASS_SENSITIVITY[cls] : "confidential";
}

export const ENFORCEMENT_CHANNEL_KEYS = ["browser", "proxy", "coding_agents"] as const;
export type CatalogChannel = (typeof ENFORCEMENT_CHANNEL_KEYS)[number];

/** How the data gateway treats a class until an authorization says otherwise. */
export type GatewayDefault = "released" | "denied" | "never_released";

export function gatewayDefault(cls: DataClass): GatewayDefault {
	if (NEVER_RELEASED.includes(cls)) return "never_released";
	return DEFAULT_CLEAR_CLASSES.includes(cls) ? "released" : "denied";
}

export const CATALOG_LIMITS = { ownerChars: 200, descriptionChars: 500, observedKinds: 50 } as const;

export type StoredClassification = {
	key: string;
	owner: string;
	sensitivity: string | null;
	description: string;
	updatedAt: Date | string | null;
};

export type CatalogSeen = {
	flows: number;
	events: number;
	consumers: number;
	destinations: number;
	lastSeen: string;
	/** Outcomes of the events the classification was involved in. */
	blocked: number;
	masked: number;
};

export type CatalogEntry = {
	key: string;
	family: "class" | "kind";
	/** The class a kind belongs to; null for a class, or a kind no class names. */
	parentClass: DataClass | null;
	owner: string;
	sensitivity: SensitivityLevel;
	/** True while nobody has set a sensitivity: it follows the default. */
	sensitivityIsDefault: boolean;
	description: string;
	/** Kinds: what each enforcement channel does with it under this environment's policy. */
	handling: Partial<Record<CatalogChannel, AiGuardAction>> | null;
	/** Classes: the data gateway's default, and how many authorizations release it clear or masked. */
	gateway: { default: GatewayDefault; clear: number; masked: number; columns: number } | null;
	/** Where it was seen in the window; null when it was not. */
	seen: CatalogSeen | null;
	updatedAt: string | null;
};

export type CatalogReport = {
	window: { start: string; end: string };
	entries: CatalogEntry[];
	summary: { entries: number; owned: number; seen: number; seenUnowned: number };
	canManage: boolean;
};

/** Where each classification was seen, from lineage flows. */
export function seenByClassification(flows: LineageFlow[]): Map<string, CatalogSeen> {
	const acc = new Map<string, CatalogSeen & { consumerSet: Set<string>; destinationSet: Set<string> }>();
	const add = (key: string, flow: LineageFlow, events: number) => {
		const s = acc.get(key) ?? { flows: 0, events: 0, consumers: 0, destinations: 0, lastSeen: "", blocked: 0, masked: 0, consumerSet: new Set<string>(), destinationSet: new Set<string>() };
		s.flows += 1;
		s.events += events;
		s.consumerSet.add(nodeId(flow.consumer));
		if (flow.destination) s.destinationSet.add(nodeId(flow.destination));
		if (flow.lastSeen > s.lastSeen) s.lastSeen = flow.lastSeen;
		s.blocked += flow.outcomes.blocked;
		s.masked += flow.outcomes.masked;
		acc.set(key, s);
	};
	for (const flow of flows) {
		for (const c of flow.classes) add(c, flow, flow.events);
		for (const [kind, n] of Object.entries(flow.kinds)) add(kind, flow, n);
	}
	const out = new Map<string, CatalogSeen>();
	for (const [key, { consumerSet, destinationSet, ...s }] of Array.from(acc.entries())) out.set(key, { ...s, consumers: consumerSet.size, destinations: destinationSet.size });
	return out;
}

export type CatalogInput = {
	stored: StoredClassification[];
	/** What a channel does with a kind under the environment's effective policy. */
	handlingOf: (channel: CatalogChannel, kind: string) => AiGuardAction;
	dictionary: DictionaryTable[];
	authorizations: Authorization[];
	flows: LineageFlow[];
};

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

/**
 * Every data class, every kind the guards know, and any other kind seen in
 * the window or given an entry: one row each, classes first.
 */
export function buildCatalog(input: CatalogInput): CatalogEntry[] {
	const stored = new Map(input.stored.map((s) => [s.key, s]));
	const seen = seenByClassification(input.flows);
	const enabled = input.authorizations.filter((a) => a.enabled);
	const columns = new Map<string, number>();
	for (const t of input.dictionary) for (const c of t.columns) columns.set(c.dataClass, (columns.get(c.dataClass) ?? 0) + 1);

	const observed = Array.from(new Set([...Array.from(seen.keys()), ...input.stored.map((s) => s.key)]))
		.filter((k) => isKind(k) && !isDataClassKey(k) && !(AI_GUARD_KINDS as readonly string[]).includes(k))
		.sort()
		.slice(0, CATALOG_LIMITS.observedKinds);
	const kinds = [...AI_GUARD_KINDS, ...observed];

	const entry = (key: string, family: "class" | "kind"): CatalogEntry => {
		const s = stored.get(key);
		const sensitivity = isSensitivity(s?.sensitivity) ? s!.sensitivity as SensitivityLevel : defaultSensitivity(key);
		return {
			key,
			family,
			parentClass: family === "kind" ? classOfKind(key) : null,
			owner: s?.owner ?? "",
			sensitivity,
			sensitivityIsDefault: !isSensitivity(s?.sensitivity),
			description: s?.description ?? "",
			handling:
				family === "kind"
					? Object.fromEntries(ENFORCEMENT_CHANNEL_KEYS.map((channel) => [channel, input.handlingOf(channel, key)]))
					: null,
			gateway:
				family === "class"
					? {
							default: gatewayDefault(key as DataClass),
							clear: enabled.filter((a) => a.clearClasses.includes(key as DataClass)).length,
							masked: enabled.filter((a) => a.maskedClasses.includes(key as DataClass)).length,
							columns: columns.get(key) ?? 0,
						}
					: null,
			seen: seen.get(key) ?? null,
			updatedAt: iso(s?.updatedAt),
		};
	};
	return [...DATA_CLASSES.map((c) => entry(c, "class")), ...kinds.map((k) => entry(k, "kind"))];
}

export function catalogSummary(entries: CatalogEntry[]): CatalogReport["summary"] {
	return {
		entries: entries.length,
		owned: entries.filter((e) => e.owner).length,
		seen: entries.filter((e) => e.seen).length,
		seenUnowned: entries.filter((e) => e.seen && !e.owner).length,
	};
}

export type ClassificationUpdate = { key: string; owner?: string; sensitivity?: SensitivityLevel | null; description?: string };

export type ParseResult = { ok: true; value: ClassificationUpdate } | { ok: false; field: "key" | "owner" | "sensitivity" | "description" | "body" };

/**
 * One entry's change from a request body. The key must be a data class or a
 * well-formed kind; text is trimmed and bounded; a null sensitivity returns
 * the entry to its default. Fields not given are left as they are.
 */
export function parseClassificationUpdate(body: unknown): ParseResult {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, field: "body" };
	const raw = body as Record<string, unknown>;
	const key = typeof raw.key === "string" ? raw.key.trim() : "";
	if (!isDataClassKey(key) && !isKind(key)) return { ok: false, field: "key" };
	const out: ClassificationUpdate = { key };
	if (raw.owner !== undefined) {
		if (typeof raw.owner !== "string" || raw.owner.length > CATALOG_LIMITS.ownerChars * 2) return { ok: false, field: "owner" };
		out.owner = raw.owner.trim().slice(0, CATALOG_LIMITS.ownerChars);
	}
	if (raw.description !== undefined) {
		if (typeof raw.description !== "string" || raw.description.length > CATALOG_LIMITS.descriptionChars * 2) return { ok: false, field: "description" };
		out.description = raw.description.trim().slice(0, CATALOG_LIMITS.descriptionChars);
	}
	if (raw.sensitivity !== undefined) {
		if (raw.sensitivity !== null && !isSensitivity(raw.sensitivity)) return { ok: false, field: "sensitivity" };
		out.sensitivity = raw.sensitivity as SensitivityLevel | null;
	}
	return { ok: true, value: out };
}
