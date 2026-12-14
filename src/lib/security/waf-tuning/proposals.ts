import { createHash } from "crypto";
import getMessage from "@/constants/messages";
import { isKnownCrsRule, RASP_TYPES_OF } from "@/lib/security/rules/compile";
import { ATTACK_CATEGORIES, normalisePath, type AttackCategory, type SecurityRule } from "@/lib/security/rules/model";
import { firstSegment } from "@/lib/security/rules/traffic";
import type { RaspAttackGroup } from "@/lib/security/rasp/attacks-shared";
import type { VulnerableComponent } from "@/lib/security/rasp/advisories";
import { draftRuleHref } from "./draft";
import type { Proposal, ProposalSeverity } from "./types";

// SHIELD: AI Defense — WAF tuning: proposals, deterministic. No model decides
// anything here; each proposal is a rule in the rules engine's own model,
// opened as a draft for a person to review, replay and save.
//
//   exclusion       a managed rule that flags clients who otherwise look like
//                   real users, on one path of one app: disable that rule
//                   there only (the narrowest exclusion the model has)
//   attack_block    RASP saw an attack type on a route and only monitored it:
//                   block that category on that route of that app
//   virtual_patch   an app runs a package with a known advisory that has a
//                   virtual patch, and nothing blocks virtual patches there
//
// A proposal the rule set already covers is not made.

export const MAX_EXCLUSIONS = 10;
export const MAX_PATCHES = 10;
/** Distinct real-looking clients a managed rule must flag on a path before an exclusion is proposed (one is enough when it is our own people or signed in). */
export const MIN_REAL_CLIENTS = 2;
export const MIN_FLAGS_FOR_ONE = 3;
/** RASP monitored events on a route before a block is proposed. */
export const MIN_MONITORED = 3;

export type Candidate = {
	client: string;
	network: string;
	country: string;
	kind: string;
	flagged: number;
	ok: number;
	hours: number;
	signed: number;
	ourPerson: boolean;
	hits: { path: string; app: string; rules: number[] }[];
};

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v: unknown, max = 128) => (typeof v === "string" ? v.slice(0, max) : v === null || v === undefined ? "" : String(v).slice(0, max));

/** Rows of the false-positive query, checked; hits are [path, app, "942100,941100"] tuples. */
export function toCandidates(rows: Record<string, unknown>[]): Candidate[] {
	return rows.map((r) => ({
		client: str(r.client, 64),
		network: str(r.network, 64),
		country: str(r.country, 2),
		kind: str(r.kind, 32),
		flagged: num(r.flagged),
		ok: num(r.ok),
		hours: num(r.hours),
		signed: num(r.signed),
		ourPerson: r.ourPerson === true || r.ourPerson === 1 || r.ourPerson === "1",
		hits: (Array.isArray(r.hits) ? r.hits : []).slice(0, 30).flatMap((h) => {
			const t = Array.isArray(h) ? h : h && typeof h === "object" ? Object.values(h as object) : [];
			const rules = str(t[2], 512)
				.split(",")
				.map((x) => Number(x.trim()))
				.filter((x) => Number.isInteger(x) && x > 0);
			return [{ path: str(t[0], 256) || "/", app: str(t[1]), rules }];
		}),
	}));
}

const proposalId = (parts: string[]) => `ai-${createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 12)}`;

function baseRule(id: string, name: string, note: string): Pick<SecurityRule, "id" | "name" | "enabled" | "note" | "changedAt" | "changedByUserId"> {
	return { id, name: name.slice(0, 120), enabled: true, note: note.slice(0, 200), changedAt: null, changedByUserId: null };
}

const covers = (rules: SecurityRule[], test: (r: SecurityRule) => boolean) => rules.some((r) => r.enabled && test(r));
const appCovered = (r: SecurityRule, app: string) => !r.target.apps.length || r.target.apps.includes(app);
const pathCovered = (r: SecurityRule, path: string) => !r.target.paths.length || r.target.paths.some((p) => path === p || path.startsWith(`${p}/`));

/** Narrow exclusions for managed rules that flag real-looking clients. */
export function exclusionProposals(candidates: Candidate[], existing: SecurityRule[]): Proposal[] {
	const m = getMessage();
	type Group = { ruleId: number; path: string; app: string; clients: Set<string>; flags: number; ours: number; signed: number; ok: number };
	const groups = new Map<string, Group>();
	for (const c of candidates) {
		const seen = new Set<string>();
		for (const h of c.hits) {
			for (const ruleId of h.rules) {
				if (!isKnownCrsRule(ruleId)) continue;
				const path = firstSegment(h.path);
				const key = `${ruleId}\u0000${path}\u0000${h.app}`;
				const g = groups.get(key) ?? { ruleId, path, app: h.app, clients: new Set(), flags: 0, ours: 0, signed: 0, ok: 0 };
				g.flags++;
				if (!seen.has(key)) {
					seen.add(key);
					g.clients.add(c.client);
					g.ok += c.ok;
					if (c.ourPerson) g.ours++;
					if (c.signed > 0) g.signed++;
				}
				groups.set(key, g);
			}
		}
	}
	const out: Proposal[] = [];
	for (const g of Array.from(groups.values()).sort((a, b) => b.clients.size - a.clients.size || b.flags - a.flags)) {
		const strongOne = (g.ours > 0 || g.signed > 0) && g.flags >= MIN_FLAGS_FOR_ONE;
		if (g.clients.size < MIN_REAL_CLIENTS && !strongOne) continue;
		const already = covers(existing, (r) => r.threat.kind === "managed_rule" && r.threat.ruleId === g.ruleId && (r.action.type === "disable" || r.action.type === "allow") && pathCovered(r, g.path) && (!g.app || appCovered(r, g.app)));
		if (already) continue;
		const id = proposalId(["exclusion", String(g.ruleId), g.path, g.app]);
		const rule: SecurityRule = {
			...baseRule(id, m.WAF_TUNING_EXCLUSION_NAME(g.ruleId, g.path), m.WAF_TUNING_NOTE),
			threat: { kind: "managed_rule", ruleId: g.ruleId },
			source: { kind: "any" },
			target: { apps: g.app ? [g.app] : [], paths: g.path === "/" ? [] : [g.path], methods: [] },
			action: { type: "disable" },
			enforcedAt: "edge",
		};
		const severity: ProposalSeverity = g.ours > 0 || g.clients.size >= 5 ? "warning" : "info";
		out.push({
			id,
			kind: "exclusion",
			severity,
			headline: m.WAF_TUNING_EXCLUSION_HEADLINE(g.ruleId, g.path, g.app, g.clients.size, g.ours),
			reason: m.WAF_TUNING_EXCLUSION_REASON(g.ok, g.signed),
			evidence: [
				{ label: m.WAF_TUNING_EVIDENCE_CLIENTS, value: g.clients.size },
				{ label: m.WAF_TUNING_EVIDENCE_FLAGS, value: g.flags },
				{ label: m.WAF_TUNING_EVIDENCE_OK, value: g.ok },
			],
			rule,
			replay: null,
			draftHref: draftRuleHref(rule),
			evidenceHref: "/security/waf/edge",
		});
		if (out.length >= MAX_EXCLUSIONS) break;
	}
	return out;
}

/** The rules engine's category for a RASP attack type: the one whose only check it is. */
export function categoryOfRaspType(type: string): AttackCategory | null {
	const exact = ATTACK_CATEGORIES.find((c) => RASP_TYPES_OF[c].length === 1 && RASP_TYPES_OF[c][0] === type);
	return exact ?? ATTACK_CATEGORIES.find((c) => (RASP_TYPES_OF[c] as string[]).includes(type)) ?? null;
}

const routePath = (route: string) => normalisePath(route) ?? normalisePath(firstSegment(route));

/** Blocks for attacks RASP only monitored, and virtual patches for vulnerable packages. */
export function patchProposals(groups: RaspAttackGroup[], vulnerable: VulnerableComponent[], existing: SecurityRule[]): Proposal[] {
	const m = getMessage();
	const out: Proposal[] = [];
	for (const g of [...groups].sort((a, b) => b.monitored - a.monitored)) {
		if (g.monitored < MIN_MONITORED || !g.app) continue;
		const category = categoryOfRaspType(g.attack);
		if (!category || category === "virtual_patch" || category === "deception") continue;
		const path = routePath(g.route);
		const already = covers(existing, (r) => r.action.type === "block" && (r.threat.kind === "any_attack" || (r.threat.kind === "attack" && r.threat.category === category)) && appCovered(r, g.app) && (!path || pathCovered(r, path)));
		if (already) continue;
		const id = proposalId(["block", category, g.app, path ?? ""]);
		const rule: SecurityRule = {
			...baseRule(id, m.WAF_TUNING_BLOCK_NAME(category, g.app, path ?? ""), m.WAF_TUNING_NOTE),
			threat: { kind: "attack", category },
			source: { kind: "any" },
			target: { apps: [g.app], paths: path && path !== "/" ? [path] : [], methods: [] },
			action: { type: "block" },
			enforcedAt: "auto",
		};
		out.push({
			id,
			kind: "attack_block",
			severity: g.monitored >= 10 ? "critical" : "warning",
			headline: m.WAF_TUNING_BLOCK_HEADLINE(category, g.app, g.route, g.monitored),
			reason: m.WAF_TUNING_BLOCK_REASON,
			evidence: [
				{ label: m.WAF_TUNING_EVIDENCE_MONITORED, value: g.monitored },
				{ label: m.WAF_TUNING_EVIDENCE_BLOCKED, value: g.blocked },
			],
			rule,
			replay: null,
			draftHref: draftRuleHref(rule),
			evidenceHref: `/security/rasp?${new URLSearchParams({ app: g.app, attack: g.attack }).toString()}`,
		});
		if (out.length >= MAX_PATCHES) return out;
	}
	const byApp = new Map<string, VulnerableComponent[]>();
	for (const v of vulnerable) if (v.virtualPatch && v.app) byApp.set(v.app, [...(byApp.get(v.app) ?? []), v]);
	for (const [app, list] of Array.from(byApp.entries())) {
		const already = covers(existing, (r) => r.action.type === "block" && r.threat.kind === "attack" && r.threat.category === "virtual_patch" && appCovered(r, app));
		if (already) continue;
		const id = proposalId(["virtual_patch", app]);
		const worst = list.some((v) => /critical|high/i.test(v.severity)) ? "critical" : "warning";
		const rule: SecurityRule = {
			...baseRule(id, m.WAF_TUNING_PATCH_NAME(app), m.WAF_TUNING_NOTE),
			threat: { kind: "attack", category: "virtual_patch" },
			source: { kind: "any" },
			target: { apps: [app], paths: [], methods: [] },
			action: { type: "block" },
			enforcedAt: "rasp",
		};
		out.push({
			id,
			kind: "virtual_patch",
			severity: worst,
			headline: m.WAF_TUNING_PATCH_HEADLINE(app, list.length, list[0].advisory, list[0].name),
			reason: m.WAF_TUNING_PATCH_REASON(list.map((v) => `${v.name} ${v.version}${v.fixed ? ` → ${v.fixed}` : ""}`).slice(0, 3).join(", ")),
			evidence: [{ label: m.WAF_TUNING_EVIDENCE_ADVISORIES, value: list.length }],
			rule,
			replay: null,
			draftHref: draftRuleHref(rule),
			evidenceHref: `/security/rasp?${new URLSearchParams({ app }).toString()}`,
		});
		if (out.length >= MAX_PATCHES) break;
	}
	return out;
}

const RANK: Record<ProposalSeverity, number> = { critical: 0, warning: 1, info: 2 };
export const orderProposals = (list: Proposal[]) => [...list].sort((a, b) => RANK[a.severity] - RANK[b.severity] || (b.replay?.attacks ?? 0) - (a.replay?.attacks ?? 0));
