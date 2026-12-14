// Inventory lifecycle — the shapes and the pure rules. Kept free of server
// imports so the screens can use them too.
//
// Modelled on Checkmk's service discovery and HW/SW inventory:
//
//   identity    the asset key (keys.ts): what an asset is, stable whatever is
//               learned about it.
//   comparator  a fingerprint of the asset type's material attributes
//               (COMPARED_ATTRIBUTES below). Usage, people, machines, counts
//               of requests and dates are never compared: they move every
//               hour and say nothing about what the asset is.
//
// Each hourly scan observes every asset and classifies it:
//
//   new        seen, and nobody has reviewed or accepted it yet: the
//              "pending review" queue. Its baseline follows what is seen
//              until someone accepts it.
//   unchanged  seen, and its material attributes match the accepted baseline.
//   changed    seen, and its material attributes differ from the accepted
//              baseline. The previous (baseline) and current attributes are
//              both kept so a reviewer sees the difference and can accept it.
//   vanished   not seen for the organisation's grace period, while every
//              source that used to report it is healthy.
//   unknown    not seen for the grace period, but a source that used to report
//              it is silent or could not be read: it might still be there.
//              Never called vanished on missing data (Checkmk refuses to
//              rediscover a host whose data sources failed).
//   retired    a reviewer acknowledged it is gone. It stays retired until it is
//              seen again, when it is new again.

import type { AssetType, EvidenceSource } from "../types";

export const LIFECYCLE_STATES = ["new", "unchanged", "changed", "vanished", "unknown", "retired"] as const;
export type LifecycleState = (typeof LIFECYCLE_STATES)[number];
export const isLifecycleState = (value: unknown): value is LifecycleState => typeof value === "string" && (LIFECYCLE_STATES as readonly string[]).includes(value);

/** The states that mean "it is there": the others count as removed in a snapshot delta. */
export const PRESENT_STATES: readonly LifecycleState[] = ["new", "unchanged", "changed"];
export const isPresent = (state: LifecycleState | null | undefined) => !!state && PRESENT_STATES.includes(state);

export const LIFECYCLE_ACTIONS = ["accept", "retire"] as const;
export type LifecycleAction = (typeof LIFECYCLE_ACTIONS)[number];

// ---------------------------------------------------------------- settings

export const DEFAULT_VANISH_GRACE_DAYS = 7;
export const MIN_VANISH_GRACE_DAYS = 1;
/** No longer than the inventory's own lookback (sources.ts LOOKBACK_DAYS). */
export const MAX_VANISH_GRACE_DAYS = 90;
export const DEFAULT_HISTORY_RETENTION_DAYS = 400;
export const MIN_HISTORY_RETENTION_DAYS = 30;
export const MAX_HISTORY_RETENTION_DAYS = 3 * 365 + 1;

export type LifecycleSettings = { vanishGraceDays: number; historyRetentionDays: number };

export const DEFAULT_LIFECYCLE_SETTINGS: LifecycleSettings = {
	vanishGraceDays: DEFAULT_VANISH_GRACE_DAYS,
	historyRetentionDays: DEFAULT_HISTORY_RETENTION_DAYS,
};

const clampInt = (value: unknown, min: number, max: number, fallback: number) => {
	const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback;
	return Math.min(max, Math.max(min, n));
};

/** Stored settings brought back inside their bounds; a missing row is the defaults. */
export function clampSettings(row: Partial<LifecycleSettings> | null | undefined): LifecycleSettings {
	return {
		vanishGraceDays: clampInt(row?.vanishGraceDays, MIN_VANISH_GRACE_DAYS, MAX_VANISH_GRACE_DAYS, DEFAULT_VANISH_GRACE_DAYS),
		historyRetentionDays: clampInt(row?.historyRetentionDays, MIN_HISTORY_RETENTION_DAYS, MAX_HISTORY_RETENTION_DAYS, DEFAULT_HISTORY_RETENTION_DAYS),
	};
}

export type SettingsField = keyof LifecycleSettings;

/**
 * A settings update as the API receives it: whole numbers within the bounds,
 * nothing else. Returns the name of the first field that is wrong.
 */
export function parseSettingsUpdate(body: unknown): [SettingsField | "body" | null, Partial<LifecycleSettings> | null] {
	if (!body || typeof body !== "object" || Array.isArray(body)) return ["body", null];
	const input = body as Record<string, unknown>;
	const out: Partial<LifecycleSettings> = {};
	const bounds: Record<SettingsField, [number, number]> = {
		vanishGraceDays: [MIN_VANISH_GRACE_DAYS, MAX_VANISH_GRACE_DAYS],
		historyRetentionDays: [MIN_HISTORY_RETENTION_DAYS, MAX_HISTORY_RETENTION_DAYS],
	};
	for (const field of Object.keys(bounds) as SettingsField[]) {
		if (input[field] === undefined) continue;
		const value = input[field];
		const [min, max] = bounds[field];
		if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) return [field, null];
		out[field] = value;
	}
	if (!Object.keys(out).length) return ["body", null];
	return [null, out];
}

// ---------------------------------------------------------------- the comparator

export type Attributes = Record<string, string[]>;

/**
 * What is compared for each asset type. Each attribute is a set of values,
 * filled in by assemble.ts from what the sources already read:
 *
 *   tool         vendor; the models it used; the providers it reached directly
 *   model        vendor; the providers it was reached through
 *   vendor       how it is paid for (subscription, connector, vendor keys);
 *                subscription plans
 *   api_key      vendor; the key's name and product
 *   agent        models; providers; tool count (traces); active grants and the
 *                linked application (agent gateway)
 *   mcp_server   kind (MCP server or API); enabled; the tool names in its
 *                catalogue; the endpoint's host (never its path or query)
 *   application  models; providers
 */
export const COMPARED_ATTRIBUTES: Record<AssetType, readonly string[]> = {
	tool: ["vendor", "models", "providers"],
	model: ["vendor", "providers"],
	vendor: ["paid", "plans"],
	api_key: ["vendor", "name", "product"],
	agent: ["models", "providers", "tools", "grants", "linked"],
	mcp_server: ["kind", "enabled", "tools", "endpoint"],
	application: ["models", "providers"],
};

const MAX_VALUES = 100;
const MAX_VALUE_LENGTH = 160;

/** The compared attributes of an asset, normalised: trimmed, lower-cased, distinct, sorted, capped. */
export function materialAttributes(type: AssetType, attributes: Attributes | null | undefined): Attributes {
	const out: Attributes = {};
	for (const field of COMPARED_ATTRIBUTES[type] ?? []) {
		const raw = attributes?.[field];
		const values = Array.isArray(raw) ? raw : [];
		out[field] = Array.from(
			new Set(
				values
					.filter((v): v is string => typeof v === "string")
					.map((v) => v.trim().toLowerCase().slice(0, MAX_VALUE_LENGTH))
					.filter(Boolean)
			)
		)
			.sort()
			.slice(0, MAX_VALUES);
	}
	return out;
}

/** Attributes read back from storage: only the compared fields, only strings. */
export function readAttributes(type: AssetType, value: unknown): Attributes {
	return materialAttributes(type, value && typeof value === "object" && !Array.isArray(value) ? (value as Attributes) : null);
}

/**
 * A 64-bit (16 hex characters) fingerprint of normalised attributes. Two
 * independent 32-bit FNV-1a passes; a change detector, not a security
 * measure, and the same in the browser and on the server.
 */
export function fingerprint(type: AssetType, attributes: Attributes): string {
	const canonical = JSON.stringify([type, ...(COMPARED_ATTRIBUTES[type] ?? []).map((f) => [f, attributes[f] ?? []])]);
	let h1 = 0x811c9dc5;
	let h2 = 0x01000193 ^ 0x5bd1e995;
	for (let i = 0; i < canonical.length; i++) {
		const c = canonical.charCodeAt(i);
		h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
		h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
		h2 ^= h2 >>> 15;
	}
	return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

export const isFingerprint = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{16}$/.test(value);

export type AttributeDiff = { field: string; added: string[]; removed: string[] };

/** What differs between the baseline and the current attributes, field by field. */
export function diffAttributes(type: AssetType, baseline: Attributes, current: Attributes): AttributeDiff[] {
	const out: AttributeDiff[] = [];
	for (const field of COMPARED_ATTRIBUTES[type] ?? []) {
		const before = new Set(baseline[field] ?? []);
		const after = new Set(current[field] ?? []);
		const added = Array.from(after).filter((v) => !before.has(v));
		const removed = Array.from(before).filter((v) => !after.has(v));
		if (added.length || removed.length) out.push({ field, added, removed });
	}
	return out;
}

// ---------------------------------------------------------------- source health

/** Sources that list what is configured: present in the source means present now. */
export const DECLARED_SOURCES: readonly EvidenceSource[] = ["gateway", "subscription", "vendor_keys"];
/** Sources whose rows come from enrolled collectors (machines and browsers). */
export const COLLECTOR_SOURCES: readonly EvidenceSource[] = ["collector_usage", "app_activity", "site_activity", "network", "installed"];

/**
 * What the scan knows about the health of the sources this run: each source
 * readable and reporting, each collector device reporting, and whether any
 * collector device is.
 */
export type SourceHealth = {
	sources: Partial<Record<EvidenceSource, boolean>>;
	/** Collector device id → reporting within the silence window and not revoked. */
	devices: Record<string, boolean>;
	anyDeviceReporting: boolean;
};

/**
 * Whether every source that last reported an asset is healthy now. An asset
 * with no known source cannot be judged, so it is not healthy. For collector
 * sources, every device that reported it must be reporting; when no device
 * is known, at least one device must be.
 */
export function sourcesHealthy(health: SourceHealth, sources: string[], devices: string[]): boolean {
	if (!sources.length) return false;
	for (const source of sources) {
		if (health.sources[source as EvidenceSource] !== true) return false;
		if ((COLLECTOR_SOURCES as readonly string[]).includes(source)) {
			if (devices.length ? !devices.every((id) => health.devices[id] === true) : !health.anyDeviceReporting) return false;
		}
	}
	return true;
}

// ---------------------------------------------------------------- classification

/** What a scan saw of one asset now. */
export type Observation = {
	type: AssetType;
	/** When the asset was last seen; null when this run has no sight of it. */
	observedAt: Date | null;
	/**
	 * SHIELD: the earliest use the sources hold, when known. A first sighting
	 * starts the lifecycle there rather than at the last use, so "First
	 * observed" never reads later than the asset's "First seen".
	 */
	firstSeen?: Date | null;
	attributes: Attributes;
	fingerprint: string;
	sources: string[];
	devices: string[];
};

/** The stored lifecycle of one asset (one AiInventoryObservation row, without its tenant). */
export type LifecycleRecord = {
	assetKey: string;
	assetType: AssetType;
	state: LifecycleState;
	baselineFingerprint: string;
	baselineAttributes: Attributes;
	currentFingerprint: string;
	currentAttributes: Attributes;
	sources: string[];
	devices: string[];
	firstObservedAt: Date;
	lastObservedAt: Date;
	changedAt: Date | null;
	vanishedAt: Date | null;
	acceptedAt: Date | null;
	acceptedByUserId: string | null;
	retiredAt: Date | null;
	retiredByUserId: string | null;
};

/** What the scan raises for a transition: changed and vanished alert; the rest are recorded only. */
export type Transition = "changed" | "vanished" | "reappeared" | null;

export type ClassifyInput = {
	key: string;
	prev: LifecycleRecord | null;
	obs: Observation | null;
	/** Someone recorded a review date for the asset (the register's reviewedAt). */
	reviewed: boolean;
	health: SourceHealth;
	graceDays: number;
	now: Date;
};

const DAY_MS = 86_400_000;
const later = (a: Date | null | undefined, b: Date | null | undefined) => (!a ? (b ?? null) : !b ? a : a > b ? a : b);

/**
 * The asset's next lifecycle and the transition it went through. Returns null
 * for an asset never observed, which is not tracked.
 */
export function classify({ key, prev, obs, reviewed, health, graceDays, now }: ClassifyInput): { next: LifecycleRecord; transition: Transition } | null {
	const graceStart = new Date(now.getTime() - graceDays * DAY_MS);
	const seen = obs?.observedAt && obs.observedAt <= now ? obs : null;

	if (!prev) {
		if (!seen?.observedAt) return null;
		const recent = seen.observedAt >= graceStart;
		const state: LifecycleState = recent
			? reviewed
				? "unchanged"
				: "new"
			: sourcesHealthy(health, seen.sources, seen.devices)
				? "vanished"
				: "unknown";
		return {
			next: {
				assetKey: key,
				assetType: seen.type,
				state,
				baselineFingerprint: seen.fingerprint,
				baselineAttributes: seen.attributes,
				currentFingerprint: seen.fingerprint,
				currentAttributes: seen.attributes,
				sources: seen.sources,
				devices: seen.devices,
				firstObservedAt: seen.firstSeen && seen.firstSeen < seen.observedAt ? seen.firstSeen : seen.observedAt,
				lastObservedAt: seen.observedAt,
				changedAt: null,
				vanishedAt: state === "vanished" ? now : null,
				// A recorded review accepts what is seen; kept, so it holds when the register entry is out of sight.
				acceptedAt: reviewed ? now : null,
				acceptedByUserId: null,
				retiredAt: null,
				retiredByUserId: null,
			},
			transition: null,
		};
	}

	// A sighting newer than the last one moves what is current.
	const fresh = !!seen?.observedAt && seen.observedAt > prev.lastObservedAt;
	const lastObservedAt = later(prev.lastObservedAt, seen?.observedAt) as Date;
	const base: LifecycleRecord = {
		...prev,
		assetType: seen?.type ?? prev.assetType,
		lastObservedAt,
		...(seen && (fresh || !prev.currentFingerprint)
			? { currentFingerprint: seen.fingerprint, currentAttributes: seen.attributes, sources: seen.sources, devices: seen.devices }
			: {}),
	};
	const recent = lastObservedAt >= graceStart;

	if (prev.state === "retired") {
		// Seen again after it was retired: it is back, and wants a review again.
		if (fresh && recent && seen?.observedAt && (!prev.retiredAt || seen.observedAt > prev.retiredAt)) {
			return {
				next: {
					...base,
					state: "new",
					baselineFingerprint: base.currentFingerprint,
					baselineAttributes: base.currentAttributes,
					changedAt: null,
					vanishedAt: null,
					acceptedAt: null,
					acceptedByUserId: null,
					retiredAt: null,
					retiredByUserId: null,
				},
				transition: "reappeared",
			};
		}
		return { next: base, transition: null };
	}

	if (recent) {
		const accepted = reviewed || !!prev.acceptedAt;
		if (!accepted) {
			// Nothing accepted yet: the baseline follows what is seen.
			return {
				next: { ...base, state: "new", baselineFingerprint: base.currentFingerprint, baselineAttributes: base.currentAttributes, changedAt: null, vanishedAt: null },
				transition: null,
			};
		}
		// A review recorded since counts as accepting the baseline.
		if (!base.acceptedAt) base.acceptedAt = now;
		if (base.currentFingerprint !== base.baselineFingerprint) {
			const again = prev.state !== "changed" || prev.currentFingerprint !== base.currentFingerprint;
			return {
				next: { ...base, state: "changed", changedAt: again ? now : (prev.changedAt ?? now), vanishedAt: null },
				transition: again ? "changed" : null,
			};
		}
		return { next: { ...base, state: "unchanged", changedAt: null, vanishedAt: null }, transition: null };
	}

	// Not seen for the grace period. Once vanished on healthy sources it stays
	// vanished; otherwise it is vanished only while every source that reported
	// it is healthy.
	if (prev.state === "vanished") return { next: base, transition: null };
	if (sourcesHealthy(health, base.sources, base.devices)) {
		return { next: { ...base, state: "vanished", vanishedAt: now }, transition: "vanished" };
	}
	return { next: { ...base, state: "unknown" }, transition: null };
}

/**
 * The state a reader sees between scans: a pending asset someone has since
 * recorded a review for no longer waits for one.
 */
export function viewState(record: Pick<LifecycleRecord, "state" | "currentFingerprint" | "baselineFingerprint">, reviewed: boolean): LifecycleState {
	if (record.state === "new" && reviewed) return record.currentFingerprint === record.baselineFingerprint ? "unchanged" : "changed";
	return record.state;
}

// ---------------------------------------------------------------- snapshots and deltas

/** One asset in a daily snapshot: key, type, name, vendor, state, fingerprint. */
export type SnapshotEntry = { k: string; t: AssetType; n: string; v: string; s: LifecycleState; f: string };

export const CHANGE_KINDS = ["added", "removed", "changed", "state"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export type SnapshotChange = {
	assetKey: string;
	assetType: AssetType;
	name: string;
	kind: ChangeKind;
	fromState: LifecycleState | null;
	toState: LifecycleState | null;
	fromFingerprint: string | null;
	toFingerprint: string | null;
};

export type SnapshotDelta = { added: number; removed: number; changed: number; stateChanges: number; changes: SnapshotChange[] };

/**
 * How one snapshot differs from the one before it:
 *
 *   added    present now, and absent or not present before
 *   removed  present before, and absent or not present now (vanished, unknown, retired)
 *   changed  present in both, with a different fingerprint
 *   state    any other change of state (new → unchanged, unknown → vanished …)
 */
export function diffSnapshots(previous: SnapshotEntry[], current: SnapshotEntry[]): SnapshotDelta {
	const before = new Map(previous.map((e) => [e.k, e]));
	const after = new Map(current.map((e) => [e.k, e]));
	const changes: SnapshotChange[] = [];
	const change = (kind: ChangeKind, prev: SnapshotEntry | undefined, next: SnapshotEntry | undefined) => {
		const ref = (next ?? prev) as SnapshotEntry;
		changes.push({
			assetKey: ref.k,
			assetType: ref.t,
			name: ref.n,
			kind,
			fromState: prev?.s ?? null,
			toState: next?.s ?? null,
			fromFingerprint: prev?.f ?? null,
			toFingerprint: next?.f ?? null,
		});
	};
	for (const key of Array.from(new Set([...Array.from(before.keys()), ...Array.from(after.keys())])).sort()) {
		const prev = before.get(key);
		const next = after.get(key);
		const was = isPresent(prev?.s);
		const is = isPresent(next?.s);
		if (is && !was) change("added", prev, next);
		else if (was && !is) change("removed", prev, next);
		else if (was && is && prev!.f !== next!.f) change("changed", prev, next);
		else if (prev && next && prev.s !== next.s) change("state", prev, next);
	}
	const count = (kind: ChangeKind) => changes.filter((c) => c.kind === kind).length;
	return { added: count("added"), removed: count("removed"), changed: count("changed"), stateChanges: count("state"), changes };
}

/** A stored snapshot's entries, keeping only well-formed ones. */
export function readSnapshotEntries(value: unknown): SnapshotEntry[] {
	if (!Array.isArray(value)) return [];
	return value.filter(
		(e): e is SnapshotEntry =>
			!!e && typeof e === "object" && typeof e.k === "string" && typeof e.t === "string" && typeof e.n === "string" && typeof e.v === "string" && isLifecycleState(e.s) && typeof e.f === "string"
	);
}

// ---------------------------------------------------------------- what the API returns

/** One asset's lifecycle as the asset page shows it. */
export type LifecycleView = {
	state: LifecycleState;
	baselineFingerprint: string;
	currentFingerprint: string;
	baseline: Attributes;
	current: Attributes;
	diff: AttributeDiff[];
	firstObservedAt: string;
	lastObservedAt: string;
	changedAt: string | null;
	vanishedAt: string | null;
	acceptedAt: string | null;
	retiredAt: string | null;
};

export function toView(record: LifecycleRecord, reviewed: boolean): LifecycleView {
	const iso = (d: Date | null) => (d ? d.toISOString() : null);
	return {
		state: viewState(record, reviewed),
		baselineFingerprint: record.baselineFingerprint,
		currentFingerprint: record.currentFingerprint,
		baseline: record.baselineAttributes,
		current: record.currentAttributes,
		diff: diffAttributes(record.assetType, record.baselineAttributes, record.currentAttributes),
		firstObservedAt: record.firstObservedAt.toISOString(),
		lastObservedAt: record.lastObservedAt.toISOString(),
		changedAt: iso(record.changedAt),
		vanishedAt: iso(record.vanishedAt),
		acceptedAt: iso(record.acceptedAt),
		retiredAt: iso(record.retiredAt),
	};
}

/** One day's entry in the inventory history. */
export type HistoryEntry = { day: string; assetCount: number; baseline: boolean; added: number; changed: number; removed: number; stateChanges: number };

/** One change as the history and the asset timeline show it. */
export type ChangeView = Omit<SnapshotChange, "assetType"> & { day: string; assetType: AssetType };

export type LifecycleCounts = Record<LifecycleState, number>;

export const emptyCounts = (): LifecycleCounts => Object.fromEntries(LIFECYCLE_STATES.map((s) => [s, 0])) as LifecycleCounts;
