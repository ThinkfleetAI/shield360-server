import { isBrowserProcess, normalizeVendor, vendorForTool } from "@/lib/platform/collector/ai-catalog";
import { ch, num, readCollector, Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { attributableProvider } from "@/lib/platform/collector/shadow-ai";

// The approved list (its rule, enforcement and storage) lives in
// approved-models-policy.ts; this adds the report of use outside it.
export * from "@/lib/platform/governance/approved-models-policy";
import { isApproved, type ApprovedModelsPolicy } from "@/lib/platform/governance/approved-models-policy";

// ---------------------------------------------------------------- use outside the policy

export type UseEvidence = {
	/**
	 * usage: a coding tool reported the model. network: a process talked to the
	 * provider. guard: SHIELD — the approved-models check itself stopped or
	 * warned about a request (browser extension, AI proxy, coding agent).
	 */
	kind: "usage" | "network" | "guard";
	/** The tool or process, as a person would recognise it. */
	name: string;
	vendor: string;
	model: string;
	user: string;
	host: string;
	responses: number;
	tokens: number;
	first: string;
	last: string;
};

export type UnapprovedItem = {
	kind: UseEvidence["kind"];
	name: string;
	vendor: string;
	/** Empty for network evidence, which names no model. */
	model: string;
	/** Why it is outside the policy. */
	reason: "provider" | "model";
	people: string[];
	machines: string[];
	responses: number;
	tokens: number;
	firstSeen: string;
	lastSeen: string;
};

export type UnapprovedReport = {
	enabled: boolean;
	items: UnapprovedItem[];
	summary: { items: number; people: number; machines: number };
	/** SHIELD: the directory's display name of each person listed, where the directory has one. */
	names?: Record<string, string>;
};

/** Groups the evidence outside the policy, most used first. */
export function unapprovedFrom(policy: ApprovedModelsPolicy, evidence: UseEvidence[]): UnapprovedReport {
	if (!policy.enabled) return { enabled: false, items: [], summary: { items: 0, people: 0, machines: 0 } };
	type Acc = UnapprovedItem & { _people: Set<string>; _machines: Set<string> };
	const groups = new Map<string, Acc>();
	for (const e of evidence) {
		if (isApproved(policy, e.vendor, e.model)) continue;
		const vendor = normalizeVendor(e.vendor);
		const reason: UnapprovedItem["reason"] = policy.providers.includes(vendor) ? "model" : "provider";
		const key = `${e.kind}|${e.name}|${vendor}|${e.model.toLowerCase()}`;
		const item =
			groups.get(key) ??
			({
				kind: e.kind,
				name: e.name,
				vendor,
				model: e.model,
				reason,
				people: [],
				machines: [],
				responses: 0,
				tokens: 0,
				firstSeen: e.first,
				lastSeen: e.last,
				_people: new Set<string>(),
				_machines: new Set<string>(),
			} as Acc);
		if (e.user) item._people.add(e.user);
		if (e.host) item._machines.add(e.host);
		item.responses += e.responses;
		item.tokens += e.tokens;
		if (e.first && (!item.firstSeen || e.first < item.firstSeen)) item.firstSeen = e.first;
		if (e.last && e.last > item.lastSeen) item.lastSeen = e.last;
		groups.set(key, item);
	}
	const items = Array.from(groups.values())
		.map(({ _people, _machines, ...item }) => ({ ...item, people: Array.from(_people).sort(), machines: Array.from(_machines).sort() }))
		.sort((a, b) => b.people.length - a.people.length || b.tokens - a.tokens || a.name.localeCompare(b.name));
	return {
		enabled: true,
		items,
		summary: {
			items: items.length,
			people: new Set(items.flatMap((i) => i.people)).size,
			machines: new Set(items.flatMap((i) => i.machines)).size,
		},
	};
}

/** What the machines reported in the window, checked against the tenant's policy. */
export async function unapprovedUse(tenantId: string, window: Window, policy: ApprovedModelsPolicy): Promise<UnapprovedReport> {
	if (!policy.enabled) return unapprovedFrom(policy, []);
	const t = tenantPredicate(tenantId);
	const { vendorForModel } = await import("@/lib/platform/governance/inventory/assemble");
	const [usage, network, guarded] = await Promise.all([
		readCollector<Record<string, unknown>>(
			`SELECT tool, model, user_name, host_name, count() AS responses,
				sum(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) AS tokens,
				toString(min(timestamp)) AS first, toString(max(timestamp)) AS last
			FROM ${COLLECTOR_TABLES.usage} FINAL
			WHERE ${t} AND timestamp >= ${ch(window.start)} AND timestamp <= ${ch(window.end)} AND tool != ''
			GROUP BY tool, model, user_name, host_name`,
			tenantId
		),
		readCollector<Record<string, unknown>>(
			`SELECT provider, process, user_name, host_name, key_fingerprints != '' AS has_key,
				toString(min(first_seen)) AS first, toString(max(last_seen)) AS last
			FROM ${COLLECTOR_TABLES.networkObservations} FINAL
			WHERE ${t} AND last_seen >= ${ch(window.start)} AND first_seen <= ${ch(window.end)} AND provider != ''
			GROUP BY provider, process, user_name, host_name, has_key`,
			tenantId
		),
		// SHIELD: requests the approved-models check stopped or warned about. Without
		// these the panel said "every model is on the list" while the inbox and the
		// risk register showed unapproved models in use: they come from the guard.
		readCollector<Record<string, unknown>>(
			`SELECT client, model, user_name, host_name, count() AS responses,
				toString(min(occurred_at)) AS first, toString(max(occurred_at)) AS last
			FROM ${COLLECTOR_TABLES.guardEvents} FINAL
			WHERE ${t} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)} AND guard_name = 'approved-models' AND model != ''
			GROUP BY client, model, user_name, host_name`,
			tenantId
		).catch(() => [] as Record<string, unknown>[]),
	]);

	const evidence: UseEvidence[] = [];
	for (const row of usage) {
		const tool = String(row.tool ?? "");
		evidence.push({
			kind: "usage",
			name: tool,
			vendor: vendorForTool(tool),
			model: String(row.model ?? ""),
			user: String(row.user_name ?? ""),
			host: String(row.host_name ?? ""),
			responses: num(row.responses),
			tokens: num(row.tokens),
			first: String(row.first ?? ""),
			last: String(row.last ?? ""),
		});
	}
	for (const row of network) {
		const process = String(row.process ?? "");
		// Browser visits are the web list's, and an address shared with a
		// provider's other services proves nothing without a key (see shadow AI).
		if (isBrowserProcess(process)) continue;
		const vendor = attributableProvider(String(row.provider ?? ""), num(row.has_key) === 1);
		if (!vendor) continue;
		evidence.push({
			kind: "network",
			name: process || "unknown process",
			vendor,
			model: "",
			user: String(row.user_name ?? ""),
			host: String(row.host_name ?? ""),
			responses: 0,
			tokens: 0,
			first: String(row.first ?? ""),
			last: String(row.last ?? ""),
		});
	}
	for (const row of guarded) {
		const model = String(row.model ?? "");
		evidence.push({
			kind: "guard",
			name: String(row.client ?? "") || "unknown client",
			vendor: vendorForModel(model) || "unknown",
			model,
			user: String(row.user_name ?? ""),
			host: String(row.host_name ?? ""),
			responses: num(row.responses),
			tokens: 0,
			first: String(row.first ?? ""),
			last: String(row.last ?? ""),
		});
	}
	const report = unapprovedFrom(policy, evidence);
	return { ...report, names: await directoryNames(tenantId, report.items.flatMap((i) => i.people)) };
}

/** SHIELD: display names from the directory, for the people given; none when it cannot be read. */
export async function directoryNames(tenantId: string, people: string[]): Promise<Record<string, string>> {
	if (!people.length) return {};
	try {
		const { directoryByUser } = await import("@/lib/platform/identity/read");
		const directory = await directoryByUser(tenantId);
		const names: Record<string, string> = {};
		for (const person of Array.from(new Set(people))) {
			const name = directory.get(person)?.displayName;
			if (name) names[person] = name;
		}
		return names;
	} catch {
		return {};
	}
}
