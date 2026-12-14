// SHIELD: managed relay — exactly what may leave a customer install.
//
// The relay never sends a record as it is stored. It builds a raw summary
// (summary.ts) and passes it through RELAY_SCHEMA: an allow-list of sections
// and, in each, of fields with their type. A field that is not listed never
// leaves, whatever the raw summary held; a listed field whose value is not of
// its type is dropped; text is cleaned and capped; lists are capped.
//
// Three kinds of field are opt-in, off unless an admin turned them on:
//
//   titles      alert, incident and playbook titles (they can name a host,
//               an address or a person; people stay pseudonymised in titles
//               the product writes, but a title is still free text)
//   assetNames  environment, app and route names
//   notes       the organisation's own notes on a provider's findings
//
// Everything else is ids, severities, statuses, counts and times. Person
// names, emails, prompts, payloads and addresses are never in the schema.
// The console reads what arrives through the same schema (all opt-ins
// allowed, since the customer already chose), so an install that sent more
// would still have it dropped there. Pure and client-safe: the preview in
// Settings shows the output of redactSummary itself.

export const RELAY_OPT_INS = ["titles", "assetNames", "notes"] as const;
export type RelayOptIn = (typeof RELAY_OPT_INS)[number];
export const isRelayOptIn = (value: unknown): value is RelayOptIn => typeof value === "string" && (RELAY_OPT_INS as readonly string[]).includes(value);

type Field =
	| { type: "id"; optIn?: RelayOptIn }
	| { type: "text"; max: number; optIn?: RelayOptIn }
	| { type: "enum"; values: readonly string[]; optIn?: RelayOptIn }
	| { type: "date"; optIn?: RelayOptIn }
	| { type: "int"; optIn?: RelayOptIn }
	| { type: "bool"; optIn?: RelayOptIn }
	| { type: "names"; max: number; optIn?: RelayOptIn }
	| { type: "object"; fields: Record<string, Field>; optIn?: RelayOptIn };

type Section = { list: true; max: number; fields: Record<string, Field> } | { list: false; fields: Record<string, Field> };

const SEVERITY = ["critical", "high", "medium", "low", "info", "warning"] as const;
const id: Field = { type: "id" };
const date: Field = { type: "date" };
const int: Field = { type: "int" };
const count = (names: string[]): Record<string, Field> => Object.fromEntries(names.map((n) => [n, int]));
const FINDING_STATS: Field = {
	type: "object",
	fields: {
		...count(["open", "acknowledged", "withTarget", "metTarget", "overdueNow", "medianResponseMinutes", "resolved", "medianResolveMinutes"]),
		opened: { type: "object", fields: count(["critical", "high", "medium", "low", "info"]) },
	},
};
const ACTION_STATS: Field = { type: "object", fields: count(["requested", "approved", "declined", "expired", "executed", "undone", "reverted", "failed", "playbookRuns"]) };

/** Every section and field that may leave, and nothing else. */
export const RELAY_SCHEMA: Record<string, Section> = {
	grant: {
		list: false,
		fields: {
			tier: { type: "enum", values: ["watch", "guard", "guard_plus"] },
			expiresAt: date,
			timezone: { type: "text", max: 64 },
			responseTargets: {
				type: "object",
				fields: Object.fromEntries(
					["critical", "high", "medium", "low"].map((s) => [s, { type: "object", fields: { minutes: int, businessHours: { type: "bool" } } } as Field])
				),
			},
		},
	},
	environments: { list: true, max: 50, fields: { id, kind: { type: "text", max: 32 }, name: { type: "text", max: 120, optIn: "assetNames" } } },
	alerts: {
		list: true,
		max: 500,
		fields: {
			id,
			kind: { type: "text", max: 64 },
			severity: { type: "enum", values: SEVERITY },
			status: { type: "enum", values: ["firing", "resolved"] },
			environmentId: id,
			firedAt: date,
			lastSeenAt: date,
			resolvedAt: date,
			occurrences: int,
			acknowledged: { type: "bool" },
			title: { type: "text", max: 200, optIn: "titles" },
		},
	},
	incidents: {
		list: true,
		max: 500,
		fields: {
			id,
			severity: { type: "enum", values: SEVERITY },
			status: { type: "enum", values: ["new", "investigating", "escalated", "resolved", "dismissed"] },
			source: { type: "text", max: 32 },
			environmentId: id,
			createdAt: date,
			updatedAt: date,
			slaDueAt: date,
			closedAt: date,
			riskScore: int,
			title: { type: "text", max: 200, optIn: "titles" },
		},
	},
	findings: {
		list: true,
		max: 500,
		fields: {
			id,
			externalId: { type: "text", max: 128 },
			severity: { type: "enum", values: SEVERITY },
			category: { type: "text", max: 32 },
			status: { type: "enum", values: ["open", "acknowledged", "resolved", "dismissed"] },
			environmentId: id,
			createdAt: date,
			dueAt: date,
			firstResponseAt: date,
			statusChangedAt: date,
			resolvedAt: date,
			statusNote: { type: "text", max: 1000, optIn: "notes" },
		},
	},
	actions: {
		list: true,
		max: 300,
		fields: {
			id,
			ref: id,
			findingId: id,
			kind: { type: "enum", values: ["block_address", "virtual_patch", "route_waf_block", "revoke_device"] },
			source: { type: "enum", values: ["request", "playbook"] },
			status: { type: "enum", values: ["pending", "running", "undoing", "declined", "expired", "executed", "failed", "undone", "reverted"] },
			environmentId: id,
			createdAt: date,
			decidedAt: date,
			executedAt: date,
			undoneAt: date,
			expiresAt: date,
			failureReason: { type: "text", max: 120 },
		},
	},
	playbooks: {
		list: true,
		max: 100,
		fields: {
			id,
			template: { type: "enum", values: ["block_address", "virtual_patch_kev", "route_waf_block"] },
			environmentId: id,
			maxDurationMinutes: int,
			layer: { type: "enum", values: ["edge", "sdk"] },
			active: { type: "bool" },
			lastTriggeredAt: date,
			name: { type: "text", max: 120, optIn: "titles" },
			routes: { type: "names", max: 50, optIn: "assetNames" },
			apps: { type: "names", max: 50, optIn: "assetNames" },
		},
	},
	cves: {
		list: true,
		max: 50,
		fields: { environmentId: id, ...count(["open", "kev", "critical", "high", "unprotected", "monitor", "block", "upgradeOnly", "impactsFound"]) },
	},
	health: {
		list: true,
		max: 300,
		fields: { environmentId: id, kind: { type: "enum", values: ["machine", "browser", "proxy", "ide", "edge", "other"] }, ...count(["healthy", "attention", "disconnected"]) },
	},
	funnel: {
		list: false,
		fields: {
			windowDays: int,
			...count(["alertsRaised", "casesOpened", "casesEscalated", "findingsOpened", "actionsExecuted"]),
			prevented: { type: "object", fields: count(["edgeBlocked", "edgeChallenged", "virtualPatchesBlocking"]) },
		},
	},
	months: {
		list: true,
		max: 3,
		fields: {
			month: { type: "text", max: 7 },
			findings: FINDING_STATS,
			actions: ACTION_STATS,
			attacks: { type: "object", fields: count(["blocked", "challenged", "alerted"]) },
		},
	},
};

const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const NAME = /^[A-Za-z0-9_.:/@ -]{1,120}$/;
const MAX_INT = 1_000_000_000;

/** Text without control characters, trimmed and capped. */
const clean = (value: string, max: number) => value.replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, max);

function valueOf(field: Field, value: unknown, optIns: ReadonlySet<string>): unknown {
	if (value === null || value === undefined) return undefined;
	switch (field.type) {
		case "id":
			return typeof value === "string" && ID.test(value) ? value : undefined;
		case "text": {
			if (typeof value !== "string") return undefined;
			const text = clean(value, field.max);
			return text || undefined;
		}
		case "enum":
			return typeof value === "string" && field.values.includes(value) ? value : undefined;
		case "date": {
			const ms = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : NaN;
			return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
		}
		case "int":
			return typeof value === "number" && Number.isFinite(value) ? Math.max(-MAX_INT, Math.min(MAX_INT, Math.round(value))) : undefined;
		case "bool":
			return typeof value === "boolean" ? value : undefined;
		case "names":
			return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && NAME.test(v)).slice(0, field.max) : undefined;
		case "object":
			return value && typeof value === "object" && !Array.isArray(value) ? project(field.fields, value as Record<string, unknown>, optIns) : undefined;
	}
}

function project(fields: Record<string, Field>, raw: Record<string, unknown>, optIns: ReadonlySet<string>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [name, field] of Object.entries(fields)) {
		if (field.optIn && !optIns.has(field.optIn)) continue;
		if (!Object.prototype.hasOwnProperty.call(raw, name)) continue;
		const value = valueOf(field, raw[name], optIns);
		if (value !== undefined) out[name] = value;
	}
	return out;
}

/**
 * The summary as it may leave: only RELAY_SCHEMA's sections and fields, of
 * their types, and opt-in fields only when `optIns` names them. A section
 * that is absent stays absent (it was not read this time).
 */
export function redactSummary(raw: unknown, optIns: readonly string[] = []): Record<string, unknown> {
	const allowed = new Set(optIns.filter(isRelayOptIn));
	const out: Record<string, unknown> = {};
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
	const source = raw as Record<string, unknown>;
	for (const [name, section] of Object.entries(RELAY_SCHEMA)) {
		if (!Object.prototype.hasOwnProperty.call(source, name)) continue;
		const value = source[name];
		if (section.list) {
			if (!Array.isArray(value)) continue;
			out[name] = value
				.slice(0, section.max)
				.filter((row): row is Record<string, unknown> => !!row && typeof row === "object" && !Array.isArray(row))
				.map((row) => project(section.fields, row, allowed));
		} else if (value && typeof value === "object" && !Array.isArray(value)) {
			out[name] = project(section.fields, value as Record<string, unknown>, allowed);
		}
	}
	return out;
}

/** Every opt-in: how the console reads what a customer already chose to send. */
export const readRelaySummary = (raw: unknown) => redactSummary(raw, RELAY_OPT_INS);

/** The fields of each section, and the opt-in each needs: what Settings lists as "what is sent". */
export function relayFieldList(): { section: string; fields: { name: string; optIn: RelayOptIn | null }[] }[] {
	return Object.entries(RELAY_SCHEMA).map(([section, spec]) => ({
		section,
		fields: Object.entries(spec.fields).map(([name, field]) => ({ name, optIn: field.optIn ?? null })),
	}));
}
