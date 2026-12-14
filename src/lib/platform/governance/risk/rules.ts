import getMessage from "@/constants/messages";
import type { FeedCategory, FeedOutcome, FeedSeverity } from "@/lib/platform/compliance/violations-feed";
import { assetDisplayName } from "@/lib/platform/governance/inventory/display";
import { modelKey, toolKey } from "@/lib/platform/governance/inventory/keys";
import { assetHref } from "@/lib/platform/governance/inventory/links";
import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";
import type { AccountSignal } from "@/lib/platform/ai-accounts/signals";
import { NO_VIOLATIONS, type SeverityCounts } from "./score";
import { riskScore, type RiskCategory, type RiskEvidence, type RiskRule } from "./types";

// The rules that fill the risk register from what Shield360 observed.
//
// Each rule reads the AI inventory (as assembled for the register) or the
// violations of the last 30 days (aggregated per tool, model, outcome and
// severity) and says which risks they show. Nothing here queries anything, so
// each rule is tested on its own; the reads are in signals.ts and the
// inventory, and storing the results is scan.ts.
//
// A rule names each risk it finds with an autoKey — the rule and what it is
// about ("sensitive_data:cursor") — so the next run finds the same risk again
// and refreshes it instead of adding another. Likelihood follows how often and
// how recently it was seen; impact follows what was at stake.

/** One group of violations in the window: what, how it ended, how serious, which tool and model. */
export type ViolationSignal = {
	category: FeedCategory;
	outcome: FeedOutcome;
	severity: FeedSeverity;
	tool: string;
	/** The model asked for; only unapproved-model decisions carry one. */
	model: string;
	count: number;
	/** How many people, not who. */
	people: number;
	first: string | null;
	last: string | null;
};

export type RuleInput = {
	assets: InventoryAsset[];
	violations: ViolationSignal[];
	now: Date;
	/** The inventory's lookback, for evidence taken from it. */
	lookbackDays: number;
	/** The violations' window. */
	windowDays: number;
	/** SHIELD: AI account identity — personal and other-organisation accounts per tool (counts only). */
	accounts?: AccountSignal[];
};

export type RiskCandidate = {
	autoKey: string;
	source: RiskRule;
	title: string;
	description: string;
	category: RiskCategory;
	likelihood: number;
	impact: number;
	assetKeys: string[];
	evidence: RiskEvidence;
	/** When the evidence was last observed. */
	evidenceLastAt: Date | null;
};

/** Risks one run may create or refresh per database config; the worst are kept. */
export const MAX_CANDIDATES_PER_RUN = 200;
const MAX_AUTO_KEY = 256;
const DAY_MS = 86_400_000;

const clamp = (n: number) => Math.max(1, Math.min(5, Math.round(n)));
const parse = (iso: string | null | undefined) => {
	const t = iso ? Date.parse(iso) : NaN;
	return Number.isFinite(t) ? new Date(t) : null;
};
const daysSince = (iso: string | null | undefined, now: Date) => {
	const at = parse(iso);
	return at ? (now.getTime() - at.getTime()) / DAY_MS : Infinity;
};
const squash = (value: string) => (value || "").toLowerCase().replace(/[^a-z0-9._-]/g, "");
const autoKey = (rule: RiskRule, subject: string) => `${rule}:${subject}`.slice(0, MAX_AUTO_KEY);
const maxIso = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);
const minIso = (a: string | null, b: string | null) => (!a ? b : !b ? a : a < b ? a : b);

/**
 * How likely, from how often it was seen in the window: once 1, twice 2, five
 * times 3, 25 times 4, a hundred 5. Not seen for two weeks lowers it by one.
 */
export function likelihoodFromCount(count: number, last: string | null, now: Date): number {
	const base = count >= 100 ? 5 : count >= 25 ? 4 : count >= 5 ? 3 : count >= 2 ? 2 : 1;
	return clamp(daysSince(last, now) > 14 ? base - 1 : base);
}

/** How likely, from how many people use an asset and how recently. */
function likelihoodFromUse(asset: InventoryAsset, now: Date): number {
	const people = asset.people.length + asset.reportedUsers;
	const base = people >= 10 ? 5 : people >= 5 ? 4 : people >= 2 ? 3 : 2;
	return clamp(daysSince(asset.lastSeen, now) > 14 ? base - 1 : base);
}

const activity = (asset: InventoryAsset) => asset.usage.responses + asset.usage.requests + asset.usage.calls + asset.usage.samples;

function assetEvidence(asset: InventoryAsset, input: RuleInput, facts: RiskEvidence["facts"] = {}, link = assetHref(asset.key)): RiskEvidence {
	return {
		count: activity(asset),
		unit: "events",
		first: asset.firstSeen,
		last: asset.lastSeen,
		people: asset.people.length + asset.reportedUsers,
		machines: asset.machines.length,
		windowDays: input.lookbackDays,
		link,
		facts: { asset: asset.name, ...facts },
	};
}

/** The asset type mid-sentence: "Model" reads "model", but "AI tool" and "API key" keep their capitals. */
export function typeLabel(asset: Pick<InventoryAsset, "type">) {
	const m = getMessage();
	const label = m.INVENTORY_TYPE_LABELS[asset.type] || asset.type;
	return label
		.split(" ")
		.map((word) => (/^[A-Z][a-z]/.test(word) ? word.toLowerCase() : word))
		.join(" ");
}

// ---------------------------------------------------------------- inventory rules

/** A rejected asset still in use. */
export function rejectedInUse(input: RuleInput): RiskCandidate[] {
	const m = getMessage();
	return input.assets
		.filter((a) => a.status === "rejected" && a.active)
		.map((a) => ({
			autoKey: autoKey("rejected_in_use", a.key),
			source: "rejected_in_use" as const,
			title: m.RISK_AUTO_TITLE_REJECTED_IN_USE(typeLabel(a), a.name),
			description: m.RISK_AUTO_DESC_REJECTED_IN_USE,
			category: "unapproved_ai" as const,
			likelihood: clamp(daysSince(a.lastSeen, input.now) <= 7 ? 5 : daysSince(a.lastSeen, input.now) <= 30 ? 4 : 3),
			impact: 4,
			assetKeys: [a.key],
			evidence: assetEvidence(a, input),
			evidenceLastAt: parse(a.lastSeen),
		}));
}

/** Types people use directly; a model or vendor outside the list is reached through one of these. */
const SHADOW_TYPES = new Set(["tool", "application", "agent", "mcp_server"]);

/** In use, outside the approved list, and nobody has decided anything about it. */
export function shadowAi(input: RuleInput): RiskCandidate[] {
	const m = getMessage();
	return input.assets
		.filter((a) => a.status === "not_approved" && a.active && SHADOW_TYPES.has(a.type))
		.map((a) => ({
			autoKey: autoKey("shadow_ai", a.key),
			source: "shadow_ai" as const,
			title: m.RISK_AUTO_TITLE_SHADOW_AI(typeLabel(a), assetDisplayName(a)),
			description: m.RISK_AUTO_DESC_SHADOW_AI,
			category: "shadow_ai" as const,
			likelihood: likelihoodFromUse(a, input.now),
			impact: a.record?.riskRating === "high" ? 4 : 3,
			assetKeys: [a.key, ...a.related.filter((k) => k.startsWith("model:") || k.startsWith("vendor:"))].slice(0, 20),
			evidence: assetEvidence(a, input, { outside: a.outside.length }),
			evidenceLastAt: parse(a.lastSeen),
		}));
}

/** Used a lot, or rated high risk, and nobody is accountable for it. */
export function unownedAsset(input: RuleInput): RiskCandidate[] {
	const m = getMessage();
	return input.assets
		.filter((a) => a.active && a.status !== "retired" && !a.record?.owner)
		.filter((a) => a.record?.riskRating === "high" || a.people.length + a.reportedUsers >= 10 || activity(a) >= 1000)
		.map((a) => ({
			autoKey: autoKey("unowned_asset", a.key),
			source: "unowned_asset" as const,
			title: m.RISK_AUTO_TITLE_UNOWNED(typeLabel(a), a.name),
			description: m.RISK_AUTO_DESC_UNOWNED,
			category: "compliance" as const,
			likelihood: 3,
			impact: a.record?.riskRating === "high" ? 4 : 3,
			assetKeys: [a.key],
			evidence: assetEvidence(a, input, a.record?.riskRating ? { rating: a.record.riskRating } : {}),
			evidenceLastAt: parse(a.lastSeen),
		}));
}

/** An agent holding access the access review found it does not use. */
export function unusedAccess(input: RuleInput): RiskCandidate[] {
	const m = getMessage();
	return input.assets
		.filter((a) => (a.findings.accessFindings ?? 0) > 0)
		.map((a) => {
			const n = a.findings.accessFindings ?? 0;
			return {
				autoKey: autoKey("unused_access", a.key),
				source: "unused_access" as const,
				title: m.RISK_AUTO_TITLE_UNUSED_ACCESS(a.name),
				description: m.RISK_AUTO_DESC_UNUSED_ACCESS,
				category: "excessive_agency" as const,
				likelihood: n >= 5 ? 4 : n >= 2 ? 3 : 2,
				impact: 4,
				assetKeys: [a.key],
				evidence: { ...assetEvidence(a, input, {}, "/agent-access"), count: n, unit: "grants" as const },
				// The review is of standing access: it is evidence as of now.
				evidenceLastAt: input.now,
			};
		});
}

/** A recorded decision whose expiry has passed. */
export function decisionLapsed(input: RuleInput): RiskCandidate[] {
	const m = getMessage();
	return input.assets
		.filter((a) => a.decisionExpired && a.record?.decisionExpiresAt)
		.map((a) => {
			const status = a.record?.statusOverride ?? "";
			return {
				autoKey: autoKey("decision_lapsed", a.key),
				source: "decision_lapsed" as const,
				title: m.RISK_AUTO_TITLE_DECISION_LAPSED(typeLabel(a), a.name),
				description: m.RISK_AUTO_DESC_DECISION_LAPSED,
				category: "compliance" as const,
				likelihood: 3,
				impact: status === "exception" || status === "rejected" ? 3 : 2,
				assetKeys: [a.key],
				evidence: { ...assetEvidence(a, input, { decision: status, expired: (a.record?.decisionExpiresAt ?? "").slice(0, 10) }), count: 1, unit: "decisions" as const },
				evidenceLastAt: parse(a.record?.decisionExpiresAt),
			};
		});
}

const SERIOUS_KEY_ISSUES = new Set(["owner-disabled", "unowned", "owner-not-in-directory"]);

/** A live vendor key that key hygiene flagged. */
export function keyHygiene(input: RuleInput): RiskCandidate[] {
	const m = getMessage();
	return input.assets
		.filter((a) => a.type === "api_key" && (a.findings.keyIssues?.length ?? 0) > 0)
		.map((a) => {
			const issues = a.findings.keyIssues ?? [];
			const serious = issues.some((i) => SERIOUS_KEY_ISSUES.has(i));
			return {
				autoKey: autoKey("key_hygiene", a.key),
				source: "key_hygiene" as const,
				title: m.RISK_AUTO_TITLE_KEY_HYGIENE(a.name),
				description: m.RISK_AUTO_DESC_KEY_HYGIENE,
				category: "vendor" as const,
				likelihood: issues.includes("owner-disabled") ? 4 : 3,
				impact: serious ? 4 : 2,
				assetKeys: [a.key],
				evidence: { ...assetEvidence(a, input, { issues: issues.join(", ") }, "/costs?tab=keys"), count: issues.length, unit: "issues" as const },
				evidenceLastAt: input.now,
			};
		});
}

/**
 * SHIELD: AI account identity — an AI tool signed in to a personal account (or
 * another organisation's) instead of the company's: work done outside the
 * company's contract, retention terms and admin console. One risk per tool and
 * kind; the evidence is counts and plan tiers, never who.
 */
export function personalAiAccounts(input: RuleInput): RiskCandidate[] {
	const m = getMessage();
	return (input.accounts ?? [])
		.filter((s) => s.readings > 0)
		.map((s) => {
			const tool = m.AI_ACCOUNTS_TOOL_LABELS[s.tool] || s.tool;
			const recent = daysSince(s.last, input.now) <= 7;
			return {
				autoKey: autoKey("personal_ai_account", `${squash(s.tool)}:${s.kind}`),
				source: "personal_ai_account" as const,
				title: s.kind === "other_org" ? m.RISK_AUTO_TITLE_OTHER_ORG_AI_ACCOUNT(tool) : m.RISK_AUTO_TITLE_PERSONAL_AI_ACCOUNT(tool),
				description: m.RISK_AUTO_DESC_PERSONAL_AI_ACCOUNT,
				category: "shadow_ai" as const,
				likelihood: clamp((s.people >= 10 ? 5 : s.people >= 3 ? 4 : 3) - (recent ? 0 : 1)),
				impact: 3,
				assetKeys: [],
				evidence: {
					count: s.readings,
					unit: "accounts" as const,
					first: s.first,
					last: s.last,
					people: s.people,
					machines: s.machines,
					link: "/visibility/ai-accounts?risk=1",
					facts: { tool: s.tool, kind: s.kind, plans: s.plans.join(", ") || "-" },
				},
				evidenceLastAt: parse(s.last),
			};
		});
}

// ---------------------------------------------------------------- violation rules

export function violationsLink(category: FeedCategory) {
	return `/compliance/policies?tab=violations&category=${category}`;
}

type Group = { subject: string; tools: Set<string>; models: Set<string>; rows: ViolationSignal[] };

function groupBy(rows: ViolationSignal[], subjectOf: (row: ViolationSignal) => string): Group[] {
	const groups = new Map<string, Group>();
	for (const row of rows) {
		const subject = subjectOf(row);
		if (!subject) continue;
		const g = groups.get(subject) ?? { subject, tools: new Set(), models: new Set(), rows: [] };
		if (row.tool) g.tools.add(row.tool);
		if (row.model) g.models.add(row.model);
		g.rows.push(row);
		groups.set(subject, g);
	}
	return Array.from(groups.values());
}

function totals(rows: ViolationSignal[]) {
	let count = 0;
	let people = 0;
	let first: string | null = null;
	let last: string | null = null;
	const byOutcome: Record<string, number> = {};
	const bySeverity: Record<string, number> = {};
	for (const r of rows) {
		count += r.count;
		// People per group can overlap across rows; the largest is a floor, never an overcount.
		people = Math.max(people, r.people);
		first = minIso(first, r.first);
		last = maxIso(last, r.last);
		byOutcome[r.outcome] = (byOutcome[r.outcome] ?? 0) + r.count;
		bySeverity[r.severity] = (bySeverity[r.severity] ?? 0) + r.count;
	}
	return { count, people, first, last, byOutcome, bySeverity };
}

/** Inventory keys a group's tools and models stand for, where the inventory has them. */
function linkedKeys(group: Group, known: Set<string>): string[] {
	const keys = [...Array.from(group.tools).map(toolKey), ...Array.from(group.models).map(modelKey)];
	return Array.from(new Set(keys.filter((k) => known.has(k)))).slice(0, 20);
}

function violationEvidence(category: FeedCategory, t: ReturnType<typeof totals>, windowDays: number, facts: RiskEvidence["facts"]): RiskEvidence {
	const outcomeFacts = Object.fromEntries(Object.entries(t.byOutcome).map(([k, v]) => [k, v]));
	return { count: t.count, unit: "events", first: t.first, last: t.last, people: t.people, windowDays, link: violationsLink(category), facts: { ...facts, ...outcomeFacts } };
}

const SEVERITY_IMPACT: Record<FeedSeverity, number> = { critical: 5, warning: 4, info: 2 };
const worstSeverity = (rows: ViolationSignal[]): FeedSeverity =>
	rows.some((r) => r.severity === "critical") ? "critical" : rows.some((r) => r.severity === "warning") ? "warning" : "info";

/** Requests to a model or provider outside the approved list, warned or blocked. */
export function unapprovedModel(input: RuleInput, known: Set<string>): RiskCandidate[] {
	const m = getMessage();
	const rows = input.violations.filter((v) => v.category === "unapproved_model" && v.outcome !== "allowed");
	return groupBy(rows, (r) => (r.model ? r.model.trim().toLowerCase() : squash(r.tool))).map((g) => {
		const t = totals(g.rows);
		const through = g.rows.some((r) => r.outcome !== "blocked");
		const name = Array.from(g.models)[0] || Array.from(g.tools)[0] || g.subject;
		return {
			autoKey: autoKey("unapproved_model", g.subject),
			source: "unapproved_model" as const,
			title: m.RISK_AUTO_TITLE_UNAPPROVED_MODEL(name),
			description: m.RISK_AUTO_DESC_UNAPPROVED_MODEL,
			category: "unapproved_ai" as const,
			likelihood: likelihoodFromCount(t.count, t.last, input.now),
			impact: through ? 4 : 3,
			assetKeys: linkedKeys(g, known),
			evidence: violationEvidence("unapproved_model", t, input.windowDays, { model: name }),
			evidenceLastAt: parse(t.last),
		};
	});
}

/** Sensitive data a person was warned about, or sent anyway. Blocked and masked data never left. */
export function sensitiveData(input: RuleInput, known: Set<string>): RiskCandidate[] {
	const m = getMessage();
	const rows = input.violations.filter((v) => v.category === "sensitive_data" && (v.outcome === "warned" || v.outcome === "sent_anyway"));
	return groupBy(rows, (r) => squash(r.tool) || "unknown").map((g) => {
		const t = totals(g.rows);
		const sentAnyway = t.byOutcome.sent_anyway ?? 0;
		const tool = Array.from(g.tools)[0] || m.RISK_UNKNOWN_TOOL;
		return {
			autoKey: autoKey("sensitive_data", g.subject),
			source: "sensitive_data" as const,
			title: m.RISK_AUTO_TITLE_SENSITIVE_DATA(tool),
			description: m.RISK_AUTO_DESC_SENSITIVE_DATA,
			category: "data_leakage" as const,
			likelihood: clamp(likelihoodFromCount(t.count, t.last, input.now) + (sentAnyway ? 1 : 0)),
			impact: SEVERITY_IMPACT[worstSeverity(g.rows)],
			assetKeys: linkedKeys(g, known),
			evidence: violationEvidence("sensitive_data", t, input.windowDays, { tool }),
			evidenceLastAt: parse(t.last),
		};
	});
}

/** Prompt injection found in what an agent read or sent. */
export function promptInjection(input: RuleInput, known: Set<string>): RiskCandidate[] {
	const m = getMessage();
	const rows = input.violations.filter((v) => v.category === "prompt_injection");
	return groupBy(rows, (r) => squash(r.tool) || "unknown").map((g) => {
		const t = totals(g.rows);
		const through = g.rows.some((r) => r.outcome !== "blocked");
		const tool = Array.from(g.tools)[0] || m.RISK_UNKNOWN_TOOL;
		return {
			autoKey: autoKey("prompt_injection", g.subject),
			source: "prompt_injection" as const,
			title: m.RISK_AUTO_TITLE_PROMPT_INJECTION(tool),
			description: m.RISK_AUTO_DESC_PROMPT_INJECTION,
			category: "prompt_injection" as const,
			likelihood: likelihoodFromCount(t.count, t.last, input.now),
			impact: through ? 5 : 4,
			assetKeys: linkedKeys(g, known),
			evidence: violationEvidence("prompt_injection", t, input.windowDays, { tool }),
			evidenceLastAt: parse(t.last),
		};
	});
}

/** An agent took a sequence of actions a policy forbids. */
export function agentSequence(input: RuleInput, known: Set<string>): RiskCandidate[] {
	const m = getMessage();
	const rows = input.violations.filter((v) => v.category === "sequence");
	return groupBy(rows, (r) => squash(r.tool) || "unknown").map((g) => {
		const t = totals(g.rows);
		const severity = worstSeverity(g.rows);
		const tool = Array.from(g.tools)[0] || m.RISK_UNKNOWN_TOOL;
		return {
			autoKey: autoKey("agent_sequence", g.subject),
			source: "agent_sequence" as const,
			title: m.RISK_AUTO_TITLE_AGENT_SEQUENCE(tool),
			description: m.RISK_AUTO_DESC_AGENT_SEQUENCE,
			category: "excessive_agency" as const,
			likelihood: likelihoodFromCount(t.count, t.last, input.now),
			impact: severity === "critical" ? 5 : severity === "warning" ? 3 : 2,
			assetKeys: linkedKeys(g, known),
			evidence: violationEvidence("sequence", t, input.windowDays, { tool }),
			evidenceLastAt: parse(t.last),
		};
	});
}

// ---------------------------------------------------------------- all of them

/**
 * Every risk the findings show, worst first, at most MAX_CANDIDATES_PER_RUN.
 * An autoKey appears once.
 */
export function deriveRisks(input: RuleInput, max = MAX_CANDIDATES_PER_RUN): RiskCandidate[] {
	const known = new Set(input.assets.map((a) => a.key));
	const all = [
		...rejectedInUse(input),
		...shadowAi(input),
		...unapprovedModel(input, known),
		...sensitiveData(input, known),
		...promptInjection(input, known),
		...agentSequence(input, known),
		...unownedAsset(input),
		...unusedAccess(input),
		...decisionLapsed(input),
		...keyHygiene(input),
		...personalAiAccounts(input),
	];
	const seen = new Set<string>();
	return all
		.filter((c) => (seen.has(c.autoKey) ? false : (seen.add(c.autoKey), true)))
		.sort((a, b) => riskScore(b.likelihood, b.impact) - riskScore(a.likelihood, a.impact) || a.autoKey.localeCompare(b.autoKey))
		.slice(0, max);
}

/** Each inventory asset's violations in the window, by severity, from the tools and models they name. */
export function violationsByAsset(violations: ViolationSignal[], known: Set<string>): Map<string, SeverityCounts> {
	const out = new Map<string, SeverityCounts>();
	const add = (key: string, row: ViolationSignal) => {
		if (!known.has(key)) return;
		const c = out.get(key) ?? { ...NO_VIOLATIONS };
		c[row.severity] += row.count;
		out.set(key, c);
	};
	for (const row of violations) {
		if (row.outcome === "allowed") continue;
		if (row.tool) add(toolKey(row.tool), row);
		if (row.model) add(modelKey(row.model), row);
	}
	return out;
}
