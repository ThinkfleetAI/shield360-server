// SHIELD: AI system impact assessments — the pre-filled facts.
//
// Pure: given what each source returned for the asset over the period (or
// null when the source could not be read), builds the facts the assessment
// shows, each with its source and the page it came from. A source that could
// not be read makes its facts "unavailable", never zero.
//
// Data minimisation: people are counted by team, never named, and a team
// with fewer than MIN_TEAM_SIZE people is folded into "other"; linked risks
// and findings are carried by id, level and status, never by their titles.

import { assetHref } from "@/lib/platform/governance/inventory/links";
import { describeKey, toolKey } from "@/lib/platform/governance/inventory/keys";
import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";
import { MIN_TEAM_SIZE, type FactSource, type ImpactFact, type ImpactFacts } from "./types";

/** Sensitive-data decisions, counted per tool and outcome, and per tool and kind of data (an event can carry several kinds). */
export type GuardInput = { outcomes: { client: string; outcome: string; events: number }[]; kinds: { client: string; kind: string; events: number }[] };
/** A prompt-injection detection, counted per tool, agent and outcome. */
export type InjectionRow = { client: string; agent: string; outcome: string; events: number };
export type AccessInput = {
	grants: { resourceId: string; tools: string[] }[];
	findings: { issue: "idle-agent" | "unused-grant" | "unused-tools" | "all-tools"; tools?: string[] }[];
};
export type EvaluationRow = { evaluation: string; runs: number; flagged: number };
export type LinkedRisk = { id: string; category: string; level: string; status: string };
export type LinkedFinding = { id: string; severity: string; status: string };

/** Each source's answer: the rows, "not_applicable" when the asset cannot have any, or null when it could not be read. */
export type FactInputs = {
	key: string;
	periodDays: number;
	now: Date;
	/** Null: the inventory could not be read. */
	assets: InventoryAsset[] | null;
	/** user name → department; null when the directory could not be read. */
	departments: Map<string, string> | null;
	guard: GuardInput | null;
	injection: InjectionRow[] | null;
	access: AccessInput | "not_applicable" | null;
	evaluations: EvaluationRow[] | "not_applicable" | null;
	risks: LinkedRisk[] | null;
	findings: LinkedFinding[] | null;
};

const DAY_MS = 86_400_000;
const squash = (value: string) => (value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const day = (d: Date) => d.toISOString().slice(0, 10);

/** Whether a tool or agent named in an event is this asset. */
export function eventIsAsset(asset: { key: string; name: string }, client: string, agent = ""): boolean {
	if (client && toolKey(client) === asset.key) return true;
	const prefix = asset.key.slice(0, asset.key.indexOf(":"));
	if (prefix === "otel" || prefix === "gateway") {
		const name = squash(asset.name);
		if (!name) return false;
		return squash(client) === name || squash(agent) === name;
	}
	return false;
}

/** People by team: names in, counts out. Small teams are folded into "other". */
export function usersByTeam(people: string[], departments: Map<string, string>, otherLabel: string): { teams: { team: string; users: number }[]; withoutTeam: number } {
	const counts = new Map<string, number>();
	let withoutTeam = 0;
	for (const person of Array.from(new Set(people))) {
		const team = (departments.get(person) || "").trim();
		if (!team) {
			withoutTeam += 1;
			continue;
		}
		counts.set(team, (counts.get(team) ?? 0) + 1);
	}
	const teams: { team: string; users: number }[] = [];
	let other = 0;
	for (const [team, users] of Array.from(counts.entries())) {
		if (users >= MIN_TEAM_SIZE) teams.push({ team, users });
		else other += users;
	}
	teams.sort((a, b) => b.users - a.users || a.team.localeCompare(b.team));
	if (other) teams.push({ team: otherLabel, users: other });
	return { teams, withoutTeam };
}

function fact<K extends ImpactFact["id"]>(id: K, source: FactSource, href: string, data: ImpactFact<K>["data"]): ImpactFact<K> {
	return { id, source, href, available: data !== null, data };
}

export const OTHER_TEAMS = "other";

export function buildFacts(input: FactInputs): ImpactFacts {
	const { key, now } = input;
	const asset = input.assets?.find((a) => a.key === key) ?? null;
	const described = describeKey(key);
	const identity = { key, type: asset?.type ?? described.type, name: asset?.name ?? described.name, vendor: asset?.vendor ?? "", found: !!asset };
	const unavailable = new Set<FactSource>();
	const inventoryOk = input.assets !== null;
	if (!inventoryOk) unavailable.add("inventory");
	const prefix = key.slice(0, key.indexOf(":"));

	// Who uses it, and how much.
	let usage: ImpactFact<"usage">["data"] = null;
	if (inventoryOk) {
		const people = asset?.people ?? [];
		const teams = input.departments ? usersByTeam(people, input.departments, OTHER_TEAMS) : null;
		if (!input.departments) unavailable.add("directory");
		usage = {
			active: !!asset?.active,
			users: Math.max(people.length, asset?.reportedUsers ?? 0),
			usersByTeam: teams?.teams ?? [],
			usersWithoutTeam: teams ? teams.withoutTeam : people.length,
			teamsKnown: !!teams,
			machines: asset?.machines.length ?? 0,
			requests: asset?.usage.requests ?? 0,
			responses: asset?.usage.responses ?? 0,
			calls: asset?.usage.calls ?? 0,
			tokens: asset?.usage.tokens ?? 0,
			seconds: asset?.usage.seconds ?? 0,
			firstSeen: asset?.firstSeen ?? null,
			lastSeen: asset?.lastSeen ?? null,
		};
	}

	// Sensitive data the asset was sent, and what the guards did.
	let dataProtection: ImpactFact<"data_protection">["data"] = null;
	if (input.guard) {
		const mine = input.guard.outcomes.filter((r) => eventIsAsset(identity, r.client));
		const outcome = (o: string) => mine.filter((r) => r.outcome === o).reduce((n, r) => n + r.events, 0);
		const kinds = new Map<string, number>();
		for (const r of input.guard.kinds) if (r.kind && eventIsAsset(identity, r.client)) kinds.set(r.kind, (kinds.get(r.kind) ?? 0) + r.events);
		dataProtection = {
			// Allowed requests are not events; an event carrying two kinds counts once here.
			events: outcome("blocked") + outcome("masked") + outcome("warned") + outcome("sent_anyway"),
			blocked: outcome("blocked"),
			masked: outcome("masked"),
			warned: outcome("warned"),
			sentAnyway: outcome("sent_anyway"),
			kinds: Array.from(kinds.entries())
				.map(([kind, events]) => ({ kind, events }))
				.sort((a, b) => b.events - a.events || a.kind.localeCompare(b.kind)),
		};
	} else unavailable.add("data_protection");

	let injection: ImpactFact<"prompt_injection">["data"] = null;
	if (input.injection) {
		const mine = input.injection.filter((r) => eventIsAsset(identity, r.client, r.agent));
		const outcome = (o: string) => mine.filter((r) => r.outcome === o).reduce((n, r) => n + r.events, 0);
		injection = { detections: mine.reduce((n, r) => n + r.events, 0), blocked: outcome("blocked"), warned: outcome("warned"), notEnforceable: outcome("not_enforceable") };
	} else unavailable.add("prompt_injection");

	// The models and vendors behind it.
	let models: ImpactFact<"models">["data"] = null;
	if (inventoryOk) {
		const byKey = new Map((input.assets ?? []).map((a) => [a.key, a]));
		const related = (asset?.related ?? []).map((k) => byKey.get(k)).filter((a): a is InventoryAsset => !!a);
		const pick = (type: string) =>
			related
				.filter((a) => a.type === type)
				.map((a) => ({ key: a.key, name: a.name, status: a.status }))
				.sort((a, b) => a.name.localeCompare(b.name));
		const vendors = pick("vendor");
		// A vendor named on the asset but not related through a model still counts.
		if (asset?.vendor) {
			const vendorAsset = (input.assets ?? []).find((a) => a.type === "vendor" && squash(a.name) === squash(asset.vendor));
			if (vendorAsset && !vendors.some((v) => v.key === vendorAsset.key)) vendors.push({ key: vendorAsset.key, name: vendorAsset.name, status: vendorAsset.status });
		}
		models = { models: pick("model"), vendors };
	}

	let access: ImpactFact<"agent_access">["data"] = null;
	if (input.access === "not_applicable" && asset?.type === "agent" && prefix === "otel") {
		// An agent sending traces calls its tools from its own code: no gateway grant limits them.
		const tools = Number(asset.attributes?.tools?.[0] ?? 0) || 0;
		access = { applicable: true, grants: 0, resources: 0, tools, calls: asset.usage.calls ?? 0, unusedGrants: 0, unusedTools: 0, broadGrants: 0, idle: false, direct: true };
	} else if (input.access === "not_applicable") {
		access = { applicable: false, grants: 0, resources: 0, tools: 0, calls: 0, unusedGrants: 0, unusedTools: 0, broadGrants: 0, idle: false };
	} else if (input.access) {
		const findings = input.access.findings;
		access = {
			applicable: true,
			grants: input.access.grants.length,
			resources: new Set(input.access.grants.map((g) => g.resourceId)).size,
			tools: input.access.grants.reduce((n, g) => n + g.tools.length, 0),
			calls: asset?.usage.calls ?? 0,
			unusedGrants: findings.filter((f) => f.issue === "unused-grant").length,
			unusedTools: findings.filter((f) => f.issue === "unused-tools").reduce((n, f) => n + (f.tools?.length ?? 0), 0),
			broadGrants: findings.filter((f) => f.issue === "all-tools").length,
			idle: findings.some((f) => f.issue === "idle-agent"),
		};
	} else unavailable.add("agent_access");

	let evaluations: ImpactFact<"evaluations">["data"] = null;
	if (input.evaluations === "not_applicable") evaluations = { applicable: false, runs: 0, flagged: 0, byType: [] };
	else if (input.evaluations) {
		const byType = [...input.evaluations].sort((a, b) => b.runs - a.runs || a.evaluation.localeCompare(b.evaluation));
		evaluations = { applicable: true, runs: byType.reduce((n, t) => n + t.runs, 0), flagged: byType.reduce((n, t) => n + t.flagged, 0), byType };
	} else unavailable.add("evaluations");

	let risks: ImpactFact<"risks">["data"] = null;
	if (input.risks && input.findings) risks = { risks: input.risks, findings: input.findings };
	else unavailable.add("risk_register");

	let decision: ImpactFact<"decision">["data"] = null;
	if (inventoryOk) {
		const r = asset?.record ?? null;
		decision = {
			status: asset?.status ?? "not_covered",
			approval: asset?.approval ?? "not_covered",
			riskRating: r?.riskRating ?? null,
			hasOwner: !!r?.owner,
			reviewedAt: r?.reviewedAt ?? null,
			decidedAt: r?.decidedAt ?? null,
			decisionExpiresAt: r?.decisionExpiresAt ?? null,
			hasConditions: !!r?.conditions,
		};
	}

	const page = assetHref(key);
	const agentPage = prefix === "gateway" ? "/agent-access" : prefix === "mcp" ? "/mcp" : "/agent-access";
	const evaluationPage = "/evaluations";
	return {
		computedAt: now.toISOString(),
		period: { days: input.periodDays, from: day(new Date(now.getTime() - input.periodDays * DAY_MS)), to: day(now) },
		asset: identity,
		unavailable: Array.from(unavailable),
		facts: [
			fact("usage", "inventory", page, usage),
			fact("data_protection", "data_protection", "/compliance/data-protection", dataProtection),
			fact("prompt_injection", "prompt_injection", "/compliance/prompt-injection", injection),
			fact("models", "inventory", page, models),
			fact("agent_access", "agent_access", agentPage, access),
			fact("evaluations", "evaluations", evaluationPage, evaluations),
			fact("risks", "risk_register", "/compliance/risk-register", risks),
			fact("decision", "inventory", page, decision),
		],
	};
}

/** A stored facts snapshot, checked before it is shown: anything else reads as no facts. */
export function asFacts(value: unknown): ImpactFacts | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const v = value as Partial<ImpactFacts>;
	if (typeof v.computedAt !== "string" || !Array.isArray(v.facts) || !v.period || !v.asset) return null;
	return v as ImpactFacts;
}
