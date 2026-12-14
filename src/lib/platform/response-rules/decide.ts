import net from "net";
import { isPrivateAddress } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { isVerdict } from "@/lib/platform/response-rules/judge";
import { columnKey, type MetricColumn, type WindowRow } from "@/lib/platform/response-rules/query";
import {
	canonical,
	ENFORCING_ACTIONS,
	type AiAction,
	type ResponseActionKind,
	type ResponseGroup,
	type ResponseMode,
	type ResponseOutcome,
	type ResponseSettingsView,
	type ResponseTrigger,
	type StoredVerdict,
} from "@/lib/platform/response-rules/shared";

// SHIELD: response rules — what a tripped rule does. Pure.
//
// In this order, for one rule and one target:
//
//   1. cooldown        the rule acted on the target within its cooldown:
//                      nothing at all (not even a record)
//   2. allow list      the environment's allow list, or Edge's own allow
//                      list: skipped
//   3. protection      a private, loopback or reserved address, a network
//                      wider than /24 (IPv4) or /48 (IPv6), or an address
//                      someone used the console from: never challenged or
//                      blocked; the rule alerts instead
//   4. monitor         the rule records what it would have done
//   5. AI              the organisation turned AI auto-block on, the judge
//                      says attack with confidence at or above the
//                      organisation's threshold, and may take the action:
//                      acts at once, without approval. An unavailable or
//                      unsure judge falls through to the rule's own action
//   6. the rule        approval: waits for a person; else acts

export type RuleForDecision = {
	id: string;
	name: string;
	mode: ResponseMode;
	trigger: ResponseTrigger;
	groupBy: ResponseGroup;
	threshold: number;
	windowSeconds: number;
	action: ResponseActionKind;
	blockTtlMinutes: number;
	cooldownMinutes: number;
	requireApproval: boolean;
	/** SHIELD: RASP triggers — what the trigger counts (empty or absent: everything). */
	filter?: string[];
	/** SHIELD: one rules engine — false: the rule never asks the AI judge (absent: as the organization's setting says, as before). */
	aiJudge?: boolean;
	/** SHIELD: threshold scope — apps (service names) and first path segments counted (empty or absent: all). */
	apps?: string[];
	paths?: string[];
};

export type Hit = { rule: RuleForDecision; row: WindowRow; observed: number };

/** Every (rule, target) whose metric reached the rule's threshold. */
export function trippedHits(rules: RuleForDecision[], columns: MetricColumn[], rows: WindowRow[]): Hit[] {
	const hits: Hit[] = [];
	for (const rule of rules) {
		const column = columns.find((c) => columnKey(c.trigger, c.windowSeconds, c.filter, c.apps, c.paths) === columnKey(rule.trigger, rule.windowSeconds, rule.filter ?? [], rule.apps ?? [], rule.paths ?? []));
		if (!column) continue;
		for (const row of rows) {
			const observed = row.metrics[column.alias] ?? 0;
			if (observed >= rule.threshold) hits.push({ rule, row, observed });
		}
	}
	return hits;
}

export type Guard = {
	/** The environment's allow list (addresses, networks, "key:<id>") and Edge's own allow list. */
	allow: string[];
	/** Addresses people used the console from recently, and the caller's own. */
	protectedAddresses: ReadonlySet<string>;
};

/** The narrowest network a rule may challenge or block by itself. */
export const MIN_ACTION_PREFIX = { 4: 24, 6: 48 } as const;

function family(ip: string): 4 | 6 | 0 {
	const v = net.isIP(ip);
	return v === 4 ? 4 : v === 6 ? 6 : 0;
}

/** Whether `target` (an address or a network) lies inside `entry` (an address or a network). */
export function covers(entry: string, target: string): boolean {
	const [eip, elen] = canonical(entry).split("/");
	const [tip, tlen] = canonical(target).split("/");
	const ef = family(eip);
	const tf = family(tip);
	if (!ef || ef !== tf) return false;
	const full = ef === 4 ? 32 : 128;
	const eBits = elen === undefined ? full : Number(elen);
	const tBits = tlen === undefined ? full : Number(tlen);
	if (tBits < eBits) return false;
	const list = new net.BlockList();
	try {
		list.addSubnet(eip, eBits, ef === 4 ? "ipv4" : "ipv6");
		return list.check(tip, tf === 4 ? "ipv4" : "ipv6");
	} catch {
		return false;
	}
}

/** Whether any entry of the allow list covers the target. */
export function allowListed(kind: ResponseGroup, target: string, allow: readonly string[]): boolean {
	if (kind === "agent_key") return allow.includes(`key:${target}`);
	if (kind === "asn") return allow.includes(`as:${target}`);
	return allow.some((entry) => !entry.startsWith("key:") && !entry.startsWith("as:") && covers(entry, target));
}

export type Protection = "invalid" | "private" | "too_wide" | "console_address";

/** Why a client address must never be challenged or blocked automatically, or null. */
export function protectionOf(target: string, protectedAddresses: ReadonlySet<string>): Protection | null {
	const [ip, len] = canonical(target).split("/");
	const f = family(ip);
	if (!f) return "invalid";
	if (isPrivateAddress(ip)) return "private";
	if (len !== undefined && Number(len) < MIN_ACTION_PREFIX[f]) return "too_wide";
	for (const address of protectedAddresses) {
		if (covers(target, address) || covers(address, target)) return "console_address";
	}
	return null;
}

export type Decision = {
	outcome: ResponseOutcome;
	decidedBy: "rule" | "ai";
	/** The action that is (or would be) in force. */
	action: ResponseActionKind;
	reason: string | null;
};

/** Whether the judge should be asked: only when its answer could change what happens or what monitor mode records. */
export function wantsJudge(hit: Hit, settings: Pick<ResponseSettingsView, "aiAutoBlock" | "aiActions">): boolean {
	return settings.aiAutoBlock && settings.aiActions.length > 0 && hit.rule.groupBy === "client_ip" && hit.rule.aiJudge !== false;
}

/** What the judge may do for this rule: the strongest action the organisation allows it. */
export function aiActionFor(settings: Pick<ResponseSettingsView, "aiActions">): AiAction | null {
	if (settings.aiActions.includes("block")) return "block";
	if (settings.aiActions.includes("challenge")) return "challenge";
	return null;
}

/** Whether the verdict lets the judge act: attack, confident enough, and allowed to. */
export function aiMayAct(verdict: StoredVerdict | null | undefined, settings: Pick<ResponseSettingsView, "aiAutoBlock" | "aiThreshold" | "aiActions">): boolean {
	if (!settings.aiAutoBlock || !isVerdict(verdict)) return false;
	return verdict.isAttack && verdict.confidence >= settings.aiThreshold && aiActionFor(settings) !== null;
}

const outcomeOf = (action: ResponseActionKind): ResponseOutcome => (action === "block" ? "blocked" : action === "challenge" ? "challenged" : "alerted");

/** Steps 2 to 6 for one hit (the cooldown is the caller's: it needs the history). */
export function decide(hit: Hit, guard: Guard, settings: Pick<ResponseSettingsView, "aiAutoBlock" | "aiThreshold" | "aiActions">, verdict: StoredVerdict | null): Decision {
	const { rule } = hit;
	const target = hit.row.target;
	if (allowListed(rule.groupBy, target, guard.allow)) return { outcome: "skipped", decidedBy: "rule", action: rule.action, reason: "allow_listed" };
	const canEnforce = rule.groupBy === "client_ip";
	const protection = canEnforce ? protectionOf(target, guard.protectedAddresses) : null;
	const ai = canEnforce && !protection && aiMayAct(verdict, settings) ? aiActionFor(settings) : null;
	// What would be in force without monitor mode.
	let action: ResponseActionKind = ai ?? rule.action;
	let reason: string | null = null;
	if (ENFORCING_ACTIONS.includes(action) && (!canEnforce || protection)) {
		action = "alert";
		reason = protection ?? "not_an_address";
	}
	const decidedBy = ai && action === ai ? "ai" : "rule";
	if (rule.mode === "monitor") return { outcome: "monitored", decidedBy, action, reason };
	if (decidedBy === "ai") return { outcome: outcomeOf(action), decidedBy, action, reason: null };
	if (ENFORCING_ACTIONS.includes(action) && rule.requireApproval) return { outcome: "pending_approval", decidedBy, action, reason };
	return { outcome: outcomeOf(action), decidedBy, action, reason };
}

/** Whether a rule acted on a target recently enough that its cooldown holds. */
export function inCooldown(lastAt: Date | null | undefined, cooldownMinutes: number, now: Date): boolean {
	return !!lastAt && now.getTime() - lastAt.getTime() < cooldownMinutes * 60_000;
}
